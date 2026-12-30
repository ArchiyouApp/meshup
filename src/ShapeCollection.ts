/**
 *  ShapeCollection.ts
 *
 *  A generic, typed collection of Shape instances.
 *
 *  ShapeCollection<S extends Shape = Shape> is the single collection class.
 *  Use ShapeCollection<Solid> or ShapeCollection<Curve> for typed access.
 *  Curve-specific and Solid-specific methods are included here; they throw
 *  or no-op when called on the wrong shape type.
 * 
 */

import type { Axis, BasePlane, PointLike, ProjectEdgeOptions, RaycastHit, HlrStrategy,
    ProjectionOptions, ResolvedProjectionOptions } from './types';
import { resolveProjectionArgs, resolveProjectionOptions, isSolidType } from './types';

import { Vector } from './Vector';
import { Vertex } from './Vertex';
import { Solid } from './Solid';
import { Curve } from './Curve';
import { Style } from './Style';
import { Shape } from './Shape';
import type { AlignTarget } from './Shape';
import { Point } from './Point';
import { Bbox } from './Bbox';
import { Selector } from './Selector';
import type { SceneNode } from './SceneNode';
import { colSceneAdd, colSceneLayer, colSceneReplace, sceneCarry } from './sceneDecorators';

import { MeshJs } from './wasm/meshup';
import { GLTFBuilder } from './GLTFBuilder';

import { TOLERANCE, ISOMETRY_HLR_STRATEGY_DEFAULT, ISOMETRY_CAM_DEFAULT, EDGE_PROJECTION_DEFAULTS } from './constants';
import { gridCounts, moveUntilTouching } from './utils';
import { alignShapeByPoints } from './alignByPoints';
import type { AlignPoints } from './alignByPoints';

/** A Shape that SVG can draw as a FACE: a Solid or a Polygon lying on a plane parallel to XY.
 *
 *  Kept as a duck-typed check rather than `instanceof Polygon`: Polygon imports this module,
 *  so importing it back would make the cycle real and leave `Polygon extends Shape`
 *  undefined at load time. */
function isDrawableFace(shape: any): boolean
{
    return (isSolidType(shape?.type) || shape?.type === 'Polygon') && shape.isFlatOnXY?.() === true;
}

/*  Annotations in an exported drawing.

    A drawing is written once; a document view then needs the same drawing with its
    annotations sized for the page it is shown at (their text is set in millimeters — see
    the DIMENSION_*_MM settings on the host Annotator). Redrawing the geometry for that is
    wasteful — it is thousands of path strings — so the annotation block is delimited by
    these markers and `data-extents` publishes what the drawing spans without any margin,
    which is all a view needs to solve for its scale. See View._resolveShapesToSVGForPage(). */

/** Start marker of the annotation block inside an exported drawing */
export const ANNOTATIONS_SVG_START = '<!--annotations-->';
/** End marker of the annotation block inside an exported drawing */
export const ANNOTATIONS_SVG_END = '<!--/annotations-->';
/** Room left around a dimension for its value text, in page millimeters */
export const ANNOTATION_MARGIN_MM = 12;

//// FACES THAT TOUCH, IN PROJECTIONS ////

type Vec3 = [number, number, number];

/** A flat convex face: its outward normal and its corners, counter-clockwise around it */
interface ContactFace { normal: Vec3; points: Array<Vec3> }

const sub3 = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot3 = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross3 = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** Minimal interface a shape must satisfy to be held in a ShapeCollection. */
export interface CollectableShape {
    copy(): this
    bbox(): undefined|Bbox
    type?: string
    // Transform methods — present on all meshup shapes
    translate?(px: PointLike, dy?: PointLike, dz?: PointLike): this
    rotate?(deg: number, axis?: Axis|PointLike, origin?: PointLike): this
    rotateAround?(deg: number, axis?: Axis|PointLike, pivot?: PointLike): this
    rotateQuaternion?(qw: number|{ w: number, x: number, y: number, z: number }, x?: number, y?: number, z?: number): this
    scale?(factor: any, origin?: PointLike): this
    mirror?(dir: Axis|PointLike, pos?: PointLike): this
    // Styling
    color(c: any, g?: number, b?: number): this
    opacity?(o: number): this
    hide(): this
}

export class ShapeCollection<S extends CollectableShape = Shape>
{
    /** Array-like access: _setFakeArrayKeys() assigns the shapes onto numeric properties,
     *  so col[0] / col[1] work at runtime. Declared here so they type-check too. */
    [index: number]: S;

    _shapes: Array<S> = [];
    _groups = new Map<string, ShapeCollection<S>>();
    private _fakeArrayLength = 0;
    private _fakeGroupKeys = new Set<string>();

    //// SCENE BACKING ////
    // Set by the host modeler (Modeler.group()) to make this collection scene-backed:
    // its shapes (and groups) live under a dedicated layer node. Transient collections
    // (internal op results) keep these null and stay flat.
    _modeler: any = null;
    _layer: SceneNode<any> | null = null;
    _name = 'collection';
    /** Annotations linked to this collection (for the host annotator / DXF export). */
    annotations: Array<any> = [];
    /** How a projection (isometry, elevation, section) put 3D onto this flat drawing: the
     *  rotations it turned through and the shift that centered it. Null for anything that
     *  is not a projection. See {@link toScreen}. */
    _screen: { rotations: Array<{ x: number, y: number, z: number, w: number }>, offset: [number, number] } | null = null;

    //// IDENTITY ////

    isShape(): boolean { return false; }
    isShapeClass(): boolean { return true; }
    isShapeCollection(): boolean { return true; }

    constructor(...args: Array<CollectableShape | Array<any> | ShapeCollection<any>>)
    {
        args.forEach(arg => this.add(arg as any));
        this._setFakeArrayKeys();
    }

    /** Expose shapes as numeric index properties (col[0], col[1], ...) for array-like access.
     *  @param from the first shape that is new, when some were only added at the end: all of them
     *      again for every shape makes adding thousands one by one slow */
    _setFakeArrayKeys(from: number = 0): void
    {
        if (from > 0 && from === this._fakeArrayLength)
        {
            this._shapes.slice(from).forEach((shape, i) => { (this as any)[from + i] = shape; });
            this._fakeArrayLength = this._shapes.length;
            this._setFakeGroupKeys();
            return;
        }
        for (let i = this._shapes.length; i < this._fakeArrayLength; i++) { delete (this as any)[i]; }
        this._shapes.forEach((shape, i) => { (this as any)[i] = shape; });
        this._fakeArrayLength = this._shapes.length;
        this._setFakeGroupKeys();
    }

    /**
     * Expose groups as instance properties (col.insulation, col.studs, ...) for
     * direct access. Points at the live group collection so mutations like
     * .hide() propagate to the real shapes. Never overwrites existing
     * (real) properties; stale keys are removed when a group is gone.
     */
    _setFakeGroupKeys(): void
    {
        // drop keys whose group no longer exists
        this._fakeGroupKeys.forEach(k =>
        {
            if (!this._groups.has(k)) { delete (this as any)[k]; this._fakeGroupKeys.delete(k); }
        });
        this._groups.forEach((groupCol, name) =>
        {
            if (this._fakeGroupKeys.has(name)) { (this as any)[name] = groupCol; return; }
            if ((this as any)[name] === undefined) // don't clobber real props (shapes, methods, ...)
            {
                (this as any)[name] = groupCol;
                this._fakeGroupKeys.add(name);
            }
            else
            {
                console.warn(
                    `ShapeCollection: group key "${name}" conflicts with an existing property or method ` +
                    `and will not be accessible as a shortcut (col.${name}). ` +
                    `Rename the group to avoid the collision.`
                );
            }
        });
        // the outline of a projection was called 'silhouette' before: `sect.silhouette` still works
        const outlines = this._groups.get('outline');
        if (outlines && !this._groups.has('silhouette') && ((this as any).silhouette === undefined || this._fakeGroupKeys.has('silhouette')))
        {
            (this as any).silhouette = outlines;
            this._fakeGroupKeys.add('silhouette');
        }
    }

    //// STATIC FACTORIES ////

    static isShapeCollection(obj: any): obj is ShapeCollection
    {
        return obj instanceof ShapeCollection;
    }

    /** A collection from another kernel sharing this scene (a brep ShapeCollection): a
     *  shape-class object that hands out its members through toArray(). */
    static isForeignCollection(obj: any): boolean
    {
        return !!obj && typeof obj === 'object'
            && !ShapeCollection.isShapeCollection(obj)
            && obj.isShapeClass?.() === true
            && obj.isShapeCollection?.() === true
            && typeof obj.toArray === 'function';
    }

    /** A single shape from another kernel sharing this scene (a brep Solid, Edge, …): it
     *  declares itself with isShapeClass() and says it is not a collection. (Not "has no
     *  toArray()": a brep Vertex answers toArray() with its coordinates.) */
    static isForeignShape(obj: any): boolean
    {
        return !!obj && typeof obj === 'object'
            && !Shape.isShape(obj)
            && obj.isShapeClass?.() === true
            && obj.isShapeCollection?.() !== true;
    }

    static generate<S extends CollectableShape>(count: number, generator: (index: number) => S): ShapeCollection<S>
    {
        return new ShapeCollection<S>(...new Array(count).fill(null).map((_, i) => generator(i)));
    }

    /** Name every shape in a 1-D row `${name}1`, `${name}2`, … (no-op without a source name).
     *  Used by Solid/Curve row(). */
    static _nameRow(col: ShapeCollection<any>, name?: string): void
    {
        if (!name) return;
        let i = 0;
        col.toArray().forEach(s => (s as any).name?.(`${name}${++i}`));
    }

    /** Name every shape in a 3-D grid/array `${name}{x}{y}` (or `${name}{x}{y}{z}` when
     *  nz > 1), assuming x-outer / y-mid / z-inner iteration order. Used by Solid/Curve
     *  grid() and array(). */
    static _nameGrid(col: ShapeCollection<any>, name: string | undefined, _nx: number, ny: number, nz: number): void
    {
        if (!name) return;
        col.toArray().forEach((s, flat) =>
        {
            const zi = flat % nz;
            const yi = Math.floor(flat / nz) % ny;
            const xi = Math.floor(flat / (nz * ny));
            const suffix = nz > 1 ? `${xi + 1}${yi + 1}${zi + 1}` : `${xi + 1}${yi + 1}`;
            (s as any).name?.(`${name}${suffix}`);
        });
    }

    //// COLLECTION MANAGEMENT ////

    update(shapes: Array<S> | ShapeCollection<S>): void
    {
        this._shapes = (ShapeCollection.isShapeCollection(shapes) ? shapes.toArray() : shapes) as S[];
        this._setFakeArrayKeys();
    }

    /** Put what add() got in the list: a shape, or all shapes of a collection or an array, whatever is
     *  in those. A collection within an array was kept as one member, which no drawing knew what to do
     *  with. One by one: as arguments of one call more than some 100,000 overflow the stack.
     *  @param named gets the collections that have a name of their own */
    private _take(what: S | ShapeCollection<any> | Array<any>, named: Array<ShapeCollection<any>>): void
    {
        // A shape of THIS kernel, or of any other kernel that lives in the same scene: brep shapes
        // implement isShapeClass() for exactly this. Collections answer that too, but are no shape.
        if (Shape.isShape(what) || ShapeCollection.isForeignShape(what)) { this._shapes.push(what as S); }
        else if (Array.isArray(what)) { what.forEach(item => this._take(item, named)); }
        else if (ShapeCollection.isShapeCollection(what) || ShapeCollection.isForeignCollection(what))
        {
            const col = what as ShapeCollection<any>;
            if (ShapeCollection.isShapeCollection(col) && col._name && col._name !== 'collection') { named.push(col); }
            col.toArray().forEach(item => this._take(item, named));
            // its own dimension lines and labels; those of its shapes come with the shapes
            if (Array.isArray(col.annotations)) { this.addAnnotations(col.annotations); }
        }
        else
        {
            console.error(`ShapeCollection::add(): Invalid shape(s). Supply something [<Shape>|<ShapeCollection>|Array<Shape>]. Skipping:`, what);
        }
    }

    add(...shapes: Array<S | ShapeCollection<any> | Array<any>>): this
    {
        const before = this._shapes.length;
        // Sub-collections that carry a real name become groups of this collection - see below
        const namedCols: Array<ShapeCollection<any>> = [];

        shapes.forEach(shapeArg => this._take(shapeArg, namedCols));

        this._setFakeArrayKeys(before);

        // Scene-backed collections re-parent newly added shapes into their layer node.
        if (this._layer)
        {
            this._shapes.slice(before).forEach(s => this._layer!.addShape(s as any));
        }

        // A named sub-collection keeps its identity inside the parent: `table = collection(spine,
        // topPlanks)` gives `table.getGroup('spine')` / `table.spine` for free, and on a
        // scene-backed collection the group also becomes a sub-layer (same as addGroup()).
        // The shapes themselves are already added above, so tag rather than add them again.
        namedCols.forEach(col =>
        {
            // Tag with the raw shapes, never the collection itself: add() would see a named
            // collection again and recurse into tagGroup forever.
            this.tagGroup(col._name, col.toArray() as any);
            this._layer?.addLayer(col._name, col as any);
        });

        return this;
    }

    push(...shapes: Array<S | ShapeCollection<any> | Array<any>>): void
    {
        this.add(...shapes);
    }

    //// GROUPS ////

    addGroup(groupName: string, shapes: S | ShapeCollection<S>): this
    {
        this.add(shapes);
        if (!this._groups.has(groupName)) this._groups.set(groupName, new ShapeCollection<S>());
        this._groups.get(groupName)?.add(shapes);
        this._setFakeGroupKeys(); // group added after this.add()'s key refresh — sync now

        // Scene-backed: move this group's shapes into a named sub-layer under the layer node.
        if (this._layer)
        {
            const groupCol = this._groups.get(groupName);
            if (groupCol) this._layer.addLayer(groupName, groupCol as any);
        }
        return this;
    }

    /** Tag shapes that are already in this collection as members of a named
     *  group, without adding duplicate references to the parent.
     *
     *  Use this for cross-cutting classifications (e.g. outline ⊂ visible)
     *  where the group is a logical subset of shapes already tracked elsewhere.
     *  The caller is responsible for ensuring the shapes are already in `this`.
     */
    tagGroup(groupName: string, shapes: S | ShapeCollection<S>): this
    {
        if (!this._groups.has(groupName)) this._groups.set(groupName, new ShapeCollection<S>());
        this._groups.get(groupName)?.add(shapes);
        this._setFakeGroupKeys();
        return this;
    }

    removeGroup(groupName: string): void
    {
        const groupedShapes = this._groups.get(groupName);
        if (!groupedShapes)
        {
            console.error(`ShapeCollection::removeGroup(): No group '${groupName}'. Available:`, Array.from(this._groups.keys()));
            return;
        }
        this.remove(groupedShapes);
        this._groups.delete(groupName);
        this._setFakeGroupKeys(); // drop the now-stale fake key
    }

    /** The shapes of a named group, or undefined when there is no such group.
     *  Groups come from addGroup()/tagGroup() and from adding a NAMED sub-collection
     *  (see add()). Also reachable as a shortcut property: `table.spine`. */
    getGroup(groupName: string): ShapeCollection<S> | undefined
    {
        // the outline of a projection was called 'silhouette' before: scripts that ask for it still get it
        if (groupName === 'silhouette' && !this._groups.has('silhouette')) groupName = 'outline';
        const g = this._groups.get(groupName);
        if (!g) { console.error(`ShapeCollection::getGroup(): No group '${groupName}'. Available:`, Array.from(this._groups.keys())); return undefined; }
        return g;
    }

    /** Alias for getGroup() */
    group(groupName: string): ShapeCollection<S> | undefined
    {
        return this.getGroup(groupName);
    }

    /** Names of all groups in this collection. */
    groupNames(): Array<string>
    {
        return Array.from(this._groups.keys());
    }

    //// TYPE FILTERS ////

    /** The Solids in this collection, and the Solids of another kernel (brep) when it holds its
     *  shapes, as all() does there. */
    @sceneCarry
    solids(): ShapeCollection<Solid>
    {
        return new ShapeCollection<Solid>(...this._shapes.filter(s =>
            s instanceof Solid || (ShapeCollection.isForeignShape(s) && (s as any).type === 'Solid')) as unknown as Solid[]);
    }

    /** Alias for solids(): its name from before Mesh was renamed to Solid. */
    meshes(): ShapeCollection<Solid>
    {
        return this._solids();
    }

    /** (scene-free implementation of solids()) */
    _solids(): ShapeCollection<Solid>
    {
        return new ShapeCollection<Solid>(...this._shapes.filter(s => s instanceof Solid) as Solid[]);
    }

    curves(): ShapeCollection<Curve>
    {
        return new ShapeCollection<Curve>(...this._shapes.filter(s => s instanceof Curve) as Curve[]);
    }

    /** Only the Shapes that are visible (not hidden with hide())
     *
     *  NOT named visible(): projections (iso/elevation/section) put their line
     *  work in groups called 'visible', 'hidden' and 'outline', and a group
     *  is reachable as a shortcut property (iso.visible). A method of the same
     *  name would occupy that property and force the shortcut to be skipped.
     *  `only-` also disambiguates from the two other meanings the word carries:
     *  Shape.visible() (a boolean) and SceneNode.visible(v) (a setter).
     */
    @sceneCarry
    onlyVisible(): ShapeCollection<S>
    {
        return new ShapeCollection<S>(...this._shapes.filter(s => (s as any).style?.visible !== false));
    }

    /** Only the Shapes that are hidden with hide(). See onlyVisible() for the name. */
    @sceneCarry
    onlyHidden(): ShapeCollection<S>
    {
        return new ShapeCollection<S>(...this._shapes.filter(s => (s as any).style?.visible === false));
    }

    //// COPY / CLONE ////

    /** Deep copy of ShapeCollection, creating duplicates of Shapes */
    copy(): ShapeCollection<S>
    {
        return new ShapeCollection<S>(...this._shapes.map(s => s.copy() as S));
    }

    clone(): ShapeCollection<S>
    {
        return new ShapeCollection<S>(...this._shapes);
    }

    //// REMOVE ////

    remove(shape: S | ShapeCollection<S>): void
    {
        if (ShapeCollection.isShapeCollection(shape))
        {
            shape.shapes().forEach(s => this.remove(s as S));
        }
        else
        {
            this._shapes = this._shapes.filter(s => s !== shape);
            this._setFakeArrayKeys();
        }
    }

    //// ACCESSORS ////

    get(index: number): S | undefined { return this._shapes[index]; }

    /** Access a shape by index, or a range of shapes when `end` is given.
     *  - `at(i)`      → the shape at `i` (or undefined if out of range).
     *  - `at(i, end)` → a ShapeCollection of shapes from `i` to `end` INCLUSIVE.
     *  Negative indices count from the end (`at(-1)` = last), and a reversed range
     *  (`at(5, 2)`) is normalised to `at(2, 5)`. */
    at(index: number): S | undefined;
    at(index: number, end: number): ShapeCollection<S>;
    at(index: number, end?: number): S | undefined | ShapeCollection<S>
    {
        const n = this._shapes.length;
        const norm = (i: number) => (i < 0 ? n + i : i);

        if (end === undefined) { return this._shapes[norm(index)]; }

        let a = norm(index);
        let b = norm(end);
        if (a > b) { [a, b] = [b, a]; }
        a = Math.max(0, a);
        b = Math.min(n - 1, b);
        return new ShapeCollection<S>(...this._shapes.slice(a, b + 1));
    }

    first(): S
    {
        if (!this._shapes.length) throw new Error('ShapeCollection::first(): empty.');
        return this._shapes[0];
    }

    last(): S
    {
        if (!this._shapes.length) throw new Error('ShapeCollection::last(): empty.');
        return this._shapes[this._shapes.length - 1];
    }

    /** Select subshapes (faces/edges/vertices/shapes) with a selector string.
     *  The Selector supports 'collection' targets - see Selector.ts */
    @sceneCarry
    select(what: string)
    {
        // Shapes from another kernel answer the same selector language themselves; the meshup
        // Selector only reads meshup geometry, so hand those the string and gather the hits.
        const foreign = this._shapes.filter(s => ShapeCollection.isForeignShape(s));
        if (foreign.length)
        {
            const hits = new ShapeCollection<any>();
            // Selecting is a question about the GROUP (the left-most edge of these four), so ask
            // the other kernel's own collection class when the host exposes it; per shape only
            // as a fallback.
            const ForeignCollection = (foreign[0] as any)._modeler?.classes?.ShapeCollection;
            if (typeof ForeignCollection === 'function')
            {
                const r = new ForeignCollection(...foreign).select?.(what);
                if (r) hits.add(r);
            }
            else
            {
                foreign.forEach(s =>
                {
                    const r = (s as any).select?.(what);
                    if (r) hits.add(r);
                });
            }
            const own = this._shapes.filter(s => !ShapeCollection.isForeignShape(s));
            if (own.length)
            {
                const r = new Selector(what).execute(new ShapeCollection(own) as unknown as ShapeCollection<Shape>);
                if (r) hits.add(r);
            }
            Selector.warnIfEmpty(what, hits);
            return hits.checkSingle();
        }
        // Selector targets concrete meshup Shapes; S is only constrained to CollectableShape
        const result = new Selector(what).execute(this as unknown as ShapeCollection<Shape>);
        Selector.warnIfEmpty(what, result);
        return (result instanceof ShapeCollection) ? result.checkSingle() : result;
    }

    checkSingle(): S | this
    {
        if (this._shapes.length === 1) return this._shapes[0];
        return this;
    }

    shapes(): Array<S> { return this._shapes; }
    count(): number { return this._shapes.length; }
    get length(): number { return this._shapes.length ?? 0; }

    //// ITERATORS ////

    forEach(callback: (shape: S, index: number, array: S[]) => void): this
    {
        this._shapes.forEach(callback);
        return this;
    }

    filter(callback: (shape: S, index: number, array: S[]) => boolean): ShapeCollection<S>
    {
        return new ShapeCollection<S>(...this._shapes.filter(callback));
    }

    /** A new ShapeCollection without the given Shapes: every reference to them is left out.
     *  Takes Shapes, ShapeCollections (their groups included) and arrays of them. This
     *  collection stays as it is: remove() takes them out of it instead.
     *
     *  @example
     *  all().exclude(boards).color('grey')
     */
    @sceneCarry
    exclude(...shapes: Array<S | ShapeCollection<any> | Array<any>>): ShapeCollection<S>
    {
        const out = new Set<any>(new ShapeCollection<any>(...shapes).toArray());
        return this.filter(s => !out.has(s));
    }

    /** Sort the Shapes in a new ShapeCollection (does not mutate this one) */
    @sceneCarry
    sort(callback: (a: S, b: S) => number): ShapeCollection<S>
    {
        return new ShapeCollection<S>(...[...this._shapes].sort(callback));
    }

    /** Array API — with one deliberate difference from `Array.prototype.map`: when EVERY result
     *  is a Shape (or a ShapeCollection), the results come back as a ShapeCollection, so
     *  collection methods stay chainable the way they do off filter() and sort() —
     *  `verts.map(v => circle(15, v))` answers with a collection, not a bare Array.
     *  A callback that produces values (numbers, strings, Points, arrays) still answers with a
     *  plain Array, so `col.map(s => s.bbox().maxZ())` is unchanged. A single non-Shape result
     *  (a `null` from an op that failed, say) keeps the whole thing an Array rather than
     *  silently dropping that entry. An empty collection maps to an empty Array: there is
     *  nothing to judge the result type by, so that one case is the exception the static type
     *  cannot express — it still reads ShapeCollection. */
    map<T extends CollectableShape>(callback: (shape: S, index: number, array: S[]) => T): ShapeCollection<T>
    map<T>(callback: (shape: S, index: number, array: S[]) => T): T[]
    map<T>(callback: (shape: S, index: number, array: S[]) => T): T[] | ShapeCollection<any>
    {
        const results = this._shapes.map(callback);
        // The same pair add() accepts, so anything that would land in a collection is wrapped
        const allShapes = results.length > 0
            && results.every((r: any) => Shape.isShape(r) || r?.isShapeClass?.() === true);
        return allShapes ? new ShapeCollection(...(results as Array<any>)) : results;
    }

    reduce<T>(callback: (acc: T, shape: S, index: number, array: S[]) => T, initial: T): T
    {
        return this._shapes.reduce(callback, initial);
    }

    find(callback: (shape: S, index: number, array: S[]) => boolean): S | undefined
    {
        return this._shapes.find(callback);
    }

    every(callback: (shape: S, index: number, array: S[]) => boolean): boolean
    {
        return this._shapes.every(callback);
    }

    some(callback: (shape: S, index: number, array: S[]) => boolean): boolean
    {
        return this._shapes.some(callback);
    }

    isEmpty(): boolean { return this._shapes.length === 0; }

    /** All shapes as a plain array (shallow copy). */
    all(): Array<S> { return [...this._shapes]; }
    children(): Array<S> { return [...this._shapes]; }
    getShapes(): Array<S> { return [...this._shapes]; }

    is2D(): boolean { return this._shapes.every(s => (s as any).is2D?.()); }
    is3D(): boolean { return this._shapes.some(s => !(s as any).is2D?.()); }

    /** Iterate over named groups. If no groups exist, yields one "main" group containing all
     *  shapes. Callback receives (groupName, collection, index). */
    forEachGroup(fn: (groupName: string, col: ShapeCollection<S>, index: number) => void): this
    {
        if (this._groups.size === 0)
        {
            fn('main', this, 0);
            return this;
        }
        let i = 0;
        this._groups.forEach((groupCol, groupName) => fn(groupName, groupCol, i++));
        return this;
    }

    has(shape: S): boolean { return this._shapes.includes(shape); }

    addUnique(shapes: S | ShapeCollection<S> | Array<S>): this
    {
        const incoming = ShapeCollection.isShapeCollection(shapes)
            ? shapes.toArray()
            : Array.isArray(shapes) ? shapes : [shapes as S];
        incoming.forEach(s => { if (!this.has(s as S)) this._shapes.push(s as S); });
        this._setFakeArrayKeys();
        return this;
    }

    /** New ShapeCollection with duplicates removed.
     *  Vertices are compared by coordinate, other Shapes by identity.
     *  @param tolerance - coordinate tolerance for the Vertex comparison (default TOLERANCE) */
    @sceneCarry
    unique(tolerance?: number): ShapeCollection<S>
    {
        const kept: Array<S> = [];
        this._shapes.forEach(s =>
        {
            const isDupe = kept.some(k =>
                (k === s) ||
                ((k instanceof Vertex) && (s instanceof Vertex) && k.toPoint().equals(s.toPoint(), tolerance)));
            if (!isDupe) kept.push(s);
        });
        return new ShapeCollection<S>(...kept);
    }

    pop(): S | undefined
    {
        const s = this._shapes.pop();
        this._setFakeArrayKeys();
        return s;
    }

    //// BBOX / SPATIAL ////

    center(): Point
    {
        const bb = this.bbox();
        if (!bb) throw new Error('ShapeCollection::center(): collection is empty');
        return bb.center();
    }

    bbox(_includeAnnotations?: boolean): Bbox | undefined
    {
        let minX = Infinity, minY = Infinity, minZ = Infinity;
        let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
        this._shapes.forEach(shape =>
        {
            const bb = shape.bbox();
            if (!bb) return;
            const mn = bb.min(), mx = bb.max();
            if (mn.x < minX) minX = mn.x;  if (mx.x > maxX) maxX = mx.x;
            if (mn.y < minY) minY = mn.y;  if (mx.y > maxY) maxY = mx.y;
            if (mn.z < minZ) minZ = mn.z;  if (mx.z > maxZ) maxZ = mx.z;
        });
        if (!isFinite(minX)) return undefined;
        return new Bbox([minX, minY, minZ], [maxX, maxY, maxZ])._fromShape(this);
    }

    area(): number | undefined
    {
        let totalArea = 0;
        let hasArea = false;

        this._shapes.forEach(shape =>
        {
            const area = (shape as any).area?.();
            if (area === undefined) return;
            totalArea += area;
            hasArea = true;
        });

        if (!hasArea)
        {
            console.warn('ShapeCollection.area(): no shapes in the collection provide area.');
            return undefined;
        }

        return totalArea;
    }

    volume(): number | undefined
    {
        let totalVolume = 0;
        let hasVolume = false;

        this._shapes.forEach(shape =>
        {
            const volume = (shape as any).volume?.();
            if (volume === undefined) return;
            totalVolume += volume;
            hasVolume = true;
        });

        if (!hasVolume)
        {
            console.warn('ShapeCollection.volume(): no shapes in the collection provide volume.');
            return undefined;
        }

        return totalVolume;
    }

    /**
     * Returns the shape with the smallest distance to `to`.
     * For a PointLike, the distance is from each shape's bbox center to `to`.
     * For a CollectableShape, the bbox center of `to` is used as reference.
     * Throws if the collection is empty or the reference point cannot be resolved.
     */
    nearest(to: PointLike | CollectableShape): S
    {
        if (!this._shapes.length) throw new Error('ShapeCollection::nearest(): collection is empty.');

        const refPoint = (typeof (to as CollectableShape).bbox === 'function')
            ? (to as CollectableShape).bbox()?.center()
            : Point.from(to as PointLike);

        if (!refPoint) throw new Error('ShapeCollection::nearest(): could not determine reference point from `to`.');

        return this._shapes.reduce((best, shape) =>
        {
            const bestCenter = best.bbox()?.center();
            const shapeCenter = shape.bbox()?.center();
            if (!shapeCenter) return best;
            if (!bestCenter) return shape;
            return shapeCenter.distance(refPoint) < bestCenter.distance(refPoint) ? shape : best;
        });
    }

    //// TRANSFORMS ////

    translate(vecOrX: PointLike | number, dy?: number, dz?: number): this
    {
        this._shapes.forEach(shape => shape.translate?.(vecOrX, dy, dz));

        // What travels with the drawing: its projection transform and the annotations linked
        // to it, which would otherwise stay behind where the drawing was made
        if (this._screen || this.annotations.length)
        {
            const v = (typeof dy === 'number') ? Point.from(vecOrX as number, dy, dz ?? 0) : Point.from(vecOrX);
            if (this._screen)
            {
                this._screen.offset = [this._screen.offset[0] + v.x, this._screen.offset[1] + v.y];
            }
            this.annotations.forEach(a => a?.translate?.(v.x, v.y, v.z));
        }
        return this;
    }

    move(vecOrX: PointLike | number, dy?: number, dz?: number): this { return this.translate(vecOrX as any, dy, dz); }
    moveX(dx: number): this { return this.translate(dx, 0, 0); }
    moveY(dy: number): this { return this.translate(0, dy, 0); }
    moveZ(dz: number): this { return this.translate(0, 0, dz); }

    /** Move the whole collection along `direction` until one of its shapes touches `other`, or
     *  stops `gap` short of it. See {@link Shape.moveUntil}. */
    moveUntil(other: Shape | ShapeCollection<any>, direction: string | PointLike, gap: number = 0): this
    {
        const dir = typeof direction === 'string' ? direction : Point.from(direction).toArray() as [number, number, number];
        moveUntilTouching(this, other, dir, gap, () => Shape.distanceBetween(this, other), 'ShapeCollection.moveUntil()');
        return this;
    }

    moveTo(...args: any[]): this
    {
        const target = (args.length === 1)
            ? Point.from(args[0])
            : Point.from(args[0], args[1], args[2]);
        const bb = this.bbox();
        if (!bb) return this;
        const c = bb.center();
        return this.translate(target.x - c.x, target.y - c.y, target.z - c.z);
    }

    moveToX(x: number): this { const bb = this.bbox(); return bb ? this.translate(x - bb.center().x, 0, 0) : this; }
    moveToY(y: number): this { const bb = this.bbox(); return bb ? this.translate(0, y - bb.center().y, 0) : this; }
    moveToZ(z: number): this { const bb = this.bbox(); return bb ? this.translate(0, 0, z - bb.center().z) : this; }

    /** Place the collection on a given height based on the collection bbox,
     *  by default at 0. Used to place a set of shapes on the XY plane as one
     *  unit rather than floating each child independently.
     */
    place(z: number = 0): this
    {
        const bb = this.bbox();
        if (!bb) return this;
        return this.translate(0, 0, z - bb.min().z);
    }

    /** Move the whole collection so that the `pivot` point on its combined bbox lands on the
     *  `alignment` point of `other`. Same contract as Shape.align(), but the collection is
     *  moved as one unit — the shapes keep their positions relative to each other.
     *
     *  @example
     *    parts.align(base, 'bottom', 'top')      // sits the whole group on top of base
     *    parts.align(other, 'center', 'center')  // centres the group on other
     */
    align(other: AlignTarget, pivot: string | PointLike = 'center', alignment: string | PointLike = 'center'): this
    {
        const selfBbox = this.bbox();
        const toPos    = Shape.alignPointOf(other, alignment);
        if (!selfBbox || !toPos) return this;

        const fromPos = Shape.bboxPointOf(selfBbox, pivot);

        return this.translate(toPos.x - fromPos.x, toPos.y - fromPos.y, toPos.z - fromPos.z);
    }

    /** Alias for align() */
    alignTo(other: AlignTarget, pivot: string | PointLike = 'center', alignment: string | PointLike = 'center'): this
    {
        return this.align(other, pivot, alignment);
    }

    rotateX(angleDeg: number, origin?: PointLike): this { return this.rotate(angleDeg, 'x', origin); }
    rotateY(angleDeg: number, origin?: PointLike): this { return this.rotate(angleDeg, 'y', origin); }
    rotateZ(angleDeg: number, origin?: PointLike): this { return this.rotate(angleDeg, 'z', origin); }

    /** Turn all Shapes in this collection as a group around an axis through `origin`
     *  (default: the center of the collection) */
    rotate(angleDeg: number, axis: Axis | PointLike = 'z', origin?: PointLike): this
    {
        return this.rotateAround(angleDeg, axis, origin);
    }

    /** Turn all Shapes in this collection as a group around an axis through `pivot`
     *  (default: the center of the collection) */
    rotateAround(angleDeg: number, axis: Axis | PointLike = 'z', pivot?: PointLike): this
    {
        // NOTE: always resolve the pivot here, exactly as scale() resolves its origin, so the
        // collection turns as a whole instead of every Shape spinning about its own center —
        // and so a group of curves and a group of solids turn the same way (the shapes' own
        // defaults differ: rotate() is origin-based, rotateAround() is centre-based).
        const p = this._groupOrigin(pivot);
        this._shapes.forEach(shape => shape.rotateAround?.(angleDeg, axis, p));
        return this;
    }

    /** Move and turn this collection, as one, so points on it go to other points.
     *
     *  The first point lands on the first target, the second on the line to the second. With two
     *  points world Z stays as upright as it can; a third fixes the turn around that line.
     *
     *  @param sourcePoints - 2 or 3 reference points on the shape (current space)
     *  @param targetPoints - 2 or 3 corresponding destination points
     *  @param withScale    - also scale uniformly, so the second point lands too
     *
     *  @example
     *  table = collection(box(100, 60, 5), box(5, 5, 70).moveZ(-37))
     *  table.alignByPoints([[0, 0, 0], [50, 0, 0]], [[200, 0, 0], [200, 50, 0]])
     */
    alignByPoints(sourcePoints: AlignPoints, targetPoints: AlignPoints, withScale = false): this
    {
        this._shapes.forEach(shape => alignShapeByPoints(shape as any, sourcePoints, targetPoints, withScale));
        return this;
    }

    rotateQuaternion(wOrObj: number | { w: number, x: number, y: number, z: number }, x?: number, y?: number, z?: number): this
    {
        this.forEach(shape => shape.rotateQuaternion?.(wOrObj as any, x as any, y as any, z as any));
        return this;
    }

    /** Scale all Shapes in this collection as a group around an origin (default: center of the collection) */
    scale(factor: number | PointLike, origin?: PointLike): this
    {
        // NOTE: always resolve the origin here, so the collection scales as a whole
        // instead of every Shape scaling around its own center
        const o = this._groupOrigin(origin);
        this._shapes.forEach(shape => shape.scale?.(factor, o));
        return this;
    }

    /** The point a group transform turns or scales about: the one given, else the collection's
     *  own center (the world origin when there is nothing to take a center of). Resolved ONCE
     *  for the whole collection — that is what makes it a group transform. */
    private _groupOrigin(origin?: PointLike): PointLike
    {
        return origin ?? (this.isEmpty() ? new Point(0, 0, 0) : this.center());
    }

    mirror(dir: Axis | PointLike, pos?: PointLike): this
    {
        this._shapes.forEach(shape => shape.mirror?.(dir, pos));
        return this;
    }

    /** Mirror every shape across the plane x = `x` (default 0). */
    mirrorX(x?: number): this { this._shapes.forEach(s => (s as any).mirrorX?.(x)); return this; }
    /** Mirror every shape across the plane y = `y` (default 0). */
    mirrorY(y?: number): this { this._shapes.forEach(s => (s as any).mirrorY?.(y)); return this; }
    /** Mirror every shape across the plane z = `z` (default 0). */
    mirrorZ(z?: number): this { this._shapes.forEach(s => (s as any).mirrorZ?.(z)); return this; }

    /** Flatten every shape in the collection onto the plane perpendicular to `axis`, then
     *  drop the doubles that creates — both across shapes (two identical walls flattened
     *  onto the same rectangle) and within them (see Solid.flatten() / Curve.flatten()).
     *  Dropped shapes are removed from the scene; shapes that cannot be flattened are kept
     *  untouched. Mutates this collection.
     *
     *  @param axis  Axis to collapse along ('x' | 'y' | 'z', default 'z' — onto the XY plane).
     */
    flatten(axis: Axis = 'z'): this
    {
        const results = this._shapes.flatMap(s =>
        {
            // Solid.flatten() returns a replacement shape, Curve.flatten() flattens in place.
            if (typeof (s as any).flatten !== 'function')
            {
                console.warn(`ShapeCollection::flatten(): cannot flatten a ${(s as any).type ?? 'Shape'} — kept as is`);
                return [s];
            }
            const flat = (s as any).flatten(axis) ?? s;
            // A brep Shell or Solid flattens to a collection of Faces: take its members
            return (ShapeCollection.isShapeCollection(flat) || ShapeCollection.isForeignCollection(flat)
                ? flat.toArray() : [flat]) as S[];
        });

        // Shapes that were apart along the axis can flatten onto each other — keep the first
        // of each identical geometry (see Solid._flatKey() / Curve._flatKey()). Brep shapes
        // have a _flatKey() too; their id is `_id`, not `id()`.
        const seen = new Set<string>();
        const kept = results.filter(s =>
        {
            const key = (s as any)._flatKey?.() ?? (s as any).id?.() ?? (s as any)._id;
            if (seen.has(key)) { return false; }
            seen.add(key);
            return true;
        });
        const keptSet = new Set(kept);
        results.forEach(s => { if (!keptSet.has(s)) { (s as any).removeFromScene?.(); } });

        this._shapes = kept;
        this._setFakeArrayKeys();
        return this;
    }

    offset(distance: number, cornerType: 'sharp' | 'round' | 'smooth' = 'sharp'): ShapeCollection<Curve>
    {
        console.warn('ShapeCollection::offset(): Only Curve shapes are offset! Non-curve shapes will be ignored. TODO');

        return new ShapeCollection<Curve>(
            ...(this._shapes as any[])
                .map(curve => (curve as any).offset?.(distance, cornerType))
                .filter((r: any): r is Curve => r !== null && r !== undefined)
        );
    }

    //// STYLING ////

    color(c: string | [number, number, number]): this
    {
        this._shapes.forEach(shape => shape.color(c as any));
        return this;
    }

    opacity(opacity: number): this
    {
        this._shapes.forEach(shape => shape.opacity?.(opacity));
        return this;
    }

    alpha(a: number): this { return this.opacity(a); }

    /** Give every Shape in this Collection these classes, for drawings. See {@link Shape.addClass}. */
    addClass(...names: string[]): this
    {
        this._shapes.forEach(shape => (shape as any).addClass?.(...names));
        return this;
    }

    removeClass(...names: string[]): this
    {
        this._shapes.forEach(shape => (shape as any).removeClass?.(...names));
        return this;
    }

    /** Every class that a Shape in this Collection has, once each. */
    classes(): string[]
    {
        return [...new Set((this._shapes as any[]).flatMap(shape => shape.classes?.() ?? []))];
    }

    /** Separate every Solid in this collection into its geometrically isolated parts, returning
     *  a flat collection (non-mesh shapes and already-connected meshes pass through unchanged).
     *  Solid.subtract()/difference() already auto-separate, so this is mainly for chaining and
     *  for collections assembled by other means. Geometry only — no scene bookkeeping. */
    separateIsolated(): ShapeCollection<any>
    {
        const out = new ShapeCollection<any>();
        this._shapes.forEach(s =>
        {
            const parts = (s instanceof Solid) ? (s as any)._isolatedParts?.() : null;
            if (parts && parts.length) out.add(parts);
            else out.add(s as any);
        });
        return out;
    }

    /** Set dashed line */
    dashed(dash: number[] = [2, 2]): this
    {
        this._shapes.forEach(shape => (shape as any).dashed?.(dash));
        return this;
    }

    /** Draw every Shape in this Collection as an unbroken line — the counterpart of
     *  {@link dashed}. Sets the empty dash pattern EXPLICITLY on each shape, so it wins over
     *  a dashed layer above them. */
    continuous(): this
    {
        this._shapes.forEach(shape => (shape as any).continuous?.());
        return this;
    }

    /**
     * Line width in SCREEN PIXELS — not model units.
     *
     * Applied to every Shape in the Collection. It travels to the viewer as `BENTLEY_materials_line_style.width` and becomes a pixel
     * `linewidth` on the fat-line material, so a line keeps the same apparent weight however
     * far you zoom. `thickness(4)` is four pixels, not four millimetres.
     */
    strokeWidth(width: number): this
    {
        this._shapes.forEach(shape => (shape as any).strokeWidth?.(width));
        return this;
    }

    /** Alias for `strokeWidth()`. Reads more naturally for a curve. Screen pixels. */
    thickness(width: number): this { return this.strokeWidth(width); }

    /**
     * Give every Curve in this Collection the same gradient along its own length.
     *
     * Each shape runs the full ramp individually — this does NOT spread one ramp across the
     * collection — which is how `.color()` and `.dashed()` already behave.
     *
     * Shapes that cannot carry a gradient (Meshes, for now) are skipped, as with `.dashed()`.
     * See {@link Curve.colorGradient} for the accepted argument forms.
     */
    colorGradient(...args: Array<any>): this
    {
        this._shapes.forEach(shape => (shape as any).colorGradient?.(...args));
        return this;
    }

    /** Drop every style set on the Shapes in this Collection.
     *  See {@link Shape.resetStyle}. */
    resetStyle(): this
    {
        this._shapes.forEach(shape => (shape as any).resetStyle?.());
        return this;
    }

    /** Hide Shapes in Collection */
    hide(): this
    {
        this._shapes.forEach(shape => shape.hide());
        this._layer?.hide();
        return this;
    }

    /** Show Shapes in Collection */
    show(): this
    {
        const shapes = this._shapes as any[];
        shapes.forEach(shape => shape.show?.());
        this._layer?.visible(true);
        return this;
    }

    //// SCENE MANAGEMENT ////

    /** Name this collection. For scene-backed collections this also names the layer node.
     *  No argument returns the current name. Auto-named after the assigned variable while
     *  still holding the default 'collection' (see the host Runner auto-namer). */
    name(value: string): this
    name(): string
    name(value?: string): this | string
    {
        if (value === undefined) return this._name;
        this._name = value;
        if (this._layer) this._layer.name = value;
        return this;
    }

    /** Navigate to a scene node within this collection's layer. No argument → the layer
     *  root; dot-separated path → traverses descendants level by level. */
    node(searchStr?: string): SceneNode<any> | null
    {
        if (!this._layer) return null;
        if (!searchStr) return this._layer;

        let current: SceneNode<any> | undefined = this._layer;
        for (const part of searchStr.split('.'))
        {
            current = current.find(part);
            if (!current) return null;
        }
        return current ?? null;
    }

    /** Link annotations (dimension lines, labels) to this collection. Mirrors
     *  Shape.addAnnotations() and the brep ShapeCollection's, which is what the host
     *  annotator calls when it links an auto-dimension to the collection it measured. */
    addAnnotations(annotations: any | Array<any>): this
    {
        const list = Array.isArray(annotations) ? annotations : [annotations];
        list.forEach(a => { if (a && !this.annotations.includes(a)) this.annotations.push(a); });
        return this;
    }

    /** Every annotation linked to this collection or to a Shape in it. Mirrors the brep
     *  ShapeCollection's getAnnotations() — what toSVG() draws. */
    getAnnotations(): Array<any>
    {
        // A meshup Shape answers annotations(); a brep Shape in the collection holds them as an array
        const fromShapes = this._shapes.flatMap(s =>
        {
            const own = (s as any).annotations;
            return (typeof own === 'function' ? own.call(s) : own) ?? [];
        });
        return [...new Set([...this.annotations, ...fromShapes])];
    }

    /** Remove this collection's shapes (and layer node) from the scene. */
    removeFromScene(): this
    {
        const sceneShapes = this._shapes.filter(shape => Boolean((shape as any)?._node));
        if (!this._layer && sceneShapes.length === 0)
        {
            console.warn(`${this.constructor.name}.removeFromScene(): collection is not in the scene`);
            return this;
        }
        sceneShapes.forEach(shape => (shape as any).removeFromScene?.());
        if (this._layer) { this._layer.detach(); this._layer = null; }
        return this;
    }

    /** Mark this collection as temporary: every member shape becomes `tmp()` (sticky
     *  scene-suppression) and the layer node is detached. Returns `this`. */
    tmp(): this
    {
        this._shapes.forEach(shape => (shape as any).tmp?.());
        if (this._layer) { this._layer.detach(); this._layer = null; }
        return this;
    }

    /** Add every shape in this collection to the scene, clearing their sticky `tmp()` flag —
     *  the collection twin of Shape.addToScene(). `name` names the COLLECTION, not each member
     *  (naming every shape the same would make the scene unreadable). Returns `this`. */
    addToScene(name?: string, scene?: SceneNode): this
    {
        this._shapes.forEach(shape => (shape as any).addToScene?.(undefined, scene));
        if (name !== undefined) { this._name = name; }
        return this;
    }


    /** Merge all polygons into one Solid (without booleans).
     *
     *  The merged Solid TAKES THE PLACE of the collection's shapes in the scene: a merge is a
     *  replacement, not an extra shape beside the originals. Without that the result was a
     *  brand-new Solid that belonged to no scene at all, so `c.merge().color('red')` built the
     *  geometry and then showed nothing — and `.addToScene()` on it was a silent no-op too,
     *  because the fresh Solid carried no scene to go back to.
     *
     *  Use `_merged()` for the geometry alone: internal callers that merge scene shapes only to
     *  project them must not pull those shapes out of the scene. */
    @colSceneReplace
    merge(): any
    {
        // Shapes of another kernel have no polygons to merge: fuse them through that kernel's
        // own collection, as union() does (a brep collection answers with the fused Solid)
        const foreign = this._shapes.filter(s => ShapeCollection.isForeignShape(s));
        if (foreign.length)
        {
            const ForeignCollection = (foreign[0] as any)._modeler?.classes?.ShapeCollection;
            if (typeof ForeignCollection === 'function') return new ForeignCollection(...foreign).union();
        }
        return this._merged();
    }

    /** Merge all polygons into one Solid, leaving the scene alone (private). */
    _merged(): Solid
    {
        const allPolygons = this._shapes
            .filter(shape => shape instanceof Solid)
            .flatMap(shape =>
            {
                const inner = (shape as Solid).inner();
                return inner ? inner.polygons() : [];
            });
        if (!allPolygons.length) { console.error('ShapeCollection::merge(): No meshes. Returning empty mesh.'); return new Solid(); }
        return Solid.from(MeshJs.fromPolygons(allPolygons, {}));
    }

    //// BOOLEAN OPERATIONS ////

    /** Boolean union.
     *  - `union(other)`  : union all Meshes in this collection together with `other`
     *                      (mesh boolean), returning a single Solid.
     *  - `union()`       : no argument → merge the collection's own shapes *by type*.
     *                      Unions Meshes into one Solid and closed Curves into their
     *                      combined outline(s). Returns the single result when there is
     *                      only one, otherwise a ShapeCollection of the per-type results.
     *
     *  The result is a NEW shape: the shapes in the collection are left as they were (it used
     *  to be built into the first one, so `c.union()` changed `c.first()`). Like merge(), the
     *  result takes the place of the collection's shapes in the scene, on their layer. */
    @colSceneReplace
    union(other?: Solid | ShapeCollection<Solid>): Solid | Curve | ShapeCollection<any> | null
    {
        // Shapes of another kernel fuse through that kernel's own collection (see select())
        const foreign = this._shapes.filter(s => ShapeCollection.isForeignShape(s));
        if (foreign.length && other === undefined)
        {
            const ForeignCollection = (foreign[0] as any)._modeler?.classes?.ShapeCollection;
            if (typeof ForeignCollection === 'function') return new ForeignCollection(...foreign).union();
        }
        if (other === undefined) return this._unionByType();

        const meshesToUnion = this._solids().toArray();
        if (other instanceof Solid) meshesToUnion.push(other);
        else if (ShapeCollection.isShapeCollection(other)) meshesToUnion.push(...other._solids().toArray());
        else console.warn(`ShapeCollection::union(): Invalid argument. Only Solid or ShapeCollection allowed.`, other);
        if (!meshesToUnion.length) { console.warn('ShapeCollection::union(): No meshes. Returning empty mesh.'); return new Solid(); }
        return ShapeCollection._unionMeshes(meshesToUnion);
    }

    /** Union Meshes into a new Solid, built on a scene-free clone of the first: none of them
     *  changes and nothing enters the scene (the callers' decorators place the result). */
    private static _unionMeshes(meshes: Array<Solid>): Solid
    {
        return meshes.slice(1).reduce((acc, mesh) => acc.union(mesh), meshes[0]._copy());
    }

    /** Merge the collection's own shapes grouped by type: all Meshes union into a single
     *  Solid, all closed Curves union into their combined outline(s). Used by `union()`
     *  when called with no argument. */
    private _unionByType(): Solid | Curve | ShapeCollection<any> | null
    {
        const results: Array<Solid | Curve | ShapeCollection<Curve>> = [];

        // Meshes → single Solid
        if (this._solids().length) results.push(ShapeCollection._unionMeshes(this._solids().toArray()));

        // Curves → chained boolean union. NOTE: we don't use unionAll() here because
        // Curve.union() returns a single Curve, so chaining must keep that result as the
        // accumulator (unionAll mishandles this and drops curves after the first union).
        const curves = this.curves().toArray();
        if (curves.length)
        {
            // A scene-free clone, so the first Curve is not changed (or replaced in the scene)
            let acc: Curve | ShapeCollection<Curve> = curves[0]._copy();
            for (let i = 1; i < curves.length; i++)
            {
                if (!(acc instanceof Curve)) break; // disjoint result: stop chaining
                const next = acc.union(curves[i]);
                if (next) acc = next;
            }
            results.push(acc);
        }

        if (results.length === 0) { console.warn('ShapeCollection::union(): No Solid or Curve shapes to union.'); return null; }
        if (results.length === 1) return results[0] instanceof ShapeCollection ? results[0].checkSingle() as any : results[0];

        // Mixed types: flatten any curve-collection result into the combined collection
        const flat = results.flatMap(r => ShapeCollection.isShapeCollection(r) ? r.toArray() : [r]);
        return new ShapeCollection<any>(...flat as any[]);
    }

    /** Subtract `other` from every Solid in this collection, updating the collection IN PLACE.
     *  When a cut splits a member into genuinely-separate solids, that member is replaced by its
     *  pieces (both in `_shapes` and, when scene-attached, on the member's OWN layer — flat, not
     *  under a fresh group sub-layer). This is why we drive the internal, scene-skipping kernel
     *  ops (`_difference` + `_separateSolids`) directly instead of the scene-managing
     *  `Solid.subtract`: the latter discards the split pieces from the collection and parks them in
     *  a stray group node. */
    subtract(other: Solid | ShapeCollection<Solid>): this
    {
        const otherMeshes = ShapeCollection.isShapeCollection(other)
            ? (other as ShapeCollection<any>)._solids()
            : (other instanceof Solid ? new ShapeCollection<Solid>(other) : new ShapeCollection<Solid>());
        if (!otherMeshes.length) { console.warn('ShapeCollection::subtract(): No valid meshes. Returning original.'); return this; }

        const next: Array<CollectableShape> = [];
        this._shapes.forEach(shape =>
        {
            if (!(shape instanceof Solid)) { next.push(shape); return; }
            // Internal in-place difference (no scene-decorator side effects), then separate solids.
            // A member that is also one of the cutters is skipped there (self-subtraction).
            (shape as any)._difference(otherMeshes);
            const parts = ((shape as any)._separateSolids() as ShapeCollection<Solid>).toArray();
            if (parts.length > 1)
            {
                // The cut split this member: replace it with its pieces on its own layer, flat.
                const node = (shape as any)._node;
                const layer = node?.parent?.() ?? null;
                const scene = (shape as any)._scene ?? node?.root?.() ?? null;
                node?.detach?.();
                (shape as any)._node = null;
                parts.forEach(p =>
                {
                    if ((p as any)._modeler == null) (p as any)._modeler = (shape as any)._modeler ?? null;
                    if ((p as any)._scene == null) (p as any)._scene = scene;
                    layer?.addShape?.(p as any);
                });
                next.push(...(parts as Array<CollectableShape>));
            }
            else
            {
                // Single solid (possibly with cavities): mutated in place, stays where it was.
                next.push(shape);
            }
        });
        this._shapes = next as Array<S>;
        this._setFakeArrayKeys();
        return this;
    }

    /** Union all Solid shapes into a new Solid, which takes their place in the scene (see union()) */
    @colSceneReplace
    mergeAll(): Solid
    {
        const meshes = this._solids().toArray();
        if (!meshes.length) { console.warn('ShapeCollection::mergeAll(): No meshes. Returning empty mesh.'); return new Solid(); }
        return ShapeCollection._unionMeshes(meshes);
    }

    /** Union all Curve shapes sequentially (curve boolean union) */
    unionAll(): Array<Curve> | null
    {
        const curves = this.curves();
        if (!curves.length) return null;
        return curves.toArray().slice(1).reduce<Array<Curve>>(
            (acc, curve) =>
            {
                const next = (acc[0] as any)?.union(curve) as Array<Curve> | null;
                return next ?? acc;
            },
            [curves.get(0)!]
        );
    }

    /** The shapes in this collection that touch or intersect `other` — a filter, not a
     *  geometry operation (see intersections() for the intersection geometry itself).
     *  Shapes that only touch (a shared endpoint, an edge lying on `other`) count as
     *  intersecting, which is what selections like "edges on this bbox side" rely on. */
    intersecting(other: any, tolerance: number = TOLERANCE): ShapeCollection<any>
    {
        const others = ShapeCollection.isShapeCollection(other)
                            ? (other as ShapeCollection<any>).toArray()
                            : [other];

        return new ShapeCollection<any>(
            ...this._shapes.filter(shape =>
                others.some(o => ShapeCollection._touches(shape, o, tolerance)))
        );
    }

    /** Alias for intersecting() (brep API compat) */
    intersectors(other: any, tolerance: number = TOLERANCE): ShapeCollection<any>
    {
        return this.intersecting(other, tolerance);
    }

    /** Do two shapes touch or overlap? Distance-based where possible (so shapes that only
     *  touch still count), falling back to real intersection geometry. */
    private static _touches(shape: any, other: any, tolerance: number): boolean
    {
        const dist = (typeof shape?.distance === 'function')
                        ? shape.distance(other)
                        : (typeof other?.distance === 'function') ? other.distance(shape) : null;

        if (typeof dist === 'number' && Number.isFinite(dist))
        {
            return dist <= tolerance;
        }
        return ShapeCollection._pairIntersection(shape, other) !== null;
    }

    /** Intersect every shape in this collection with `other` (a Curve, Solid, or another
     *  ShapeCollection), aggregating all resulting intersections into one collection:
     *    - Curves yield their intersection Curves (curve∩curve outlines, curve∩mesh cuts)
     *    - Meshes yield the boolean-intersection volume (mesh∩mesh), a Solid per separate part
     *  When `other` is a collection, each of this collection's shapes is intersected with
     *  each of its shapes. Returns an empty ShapeCollection when there are no intersections. */
    /** Intersect every shape with `other`, aggregating results.
     *
     *  NON-REPLACING: the collection's own shapes stay in the scene exactly as they are; the
     *  results are NEW shapes added to the active layer, so they are visible without an
     *  explicit addToScene(). */
    @colSceneAdd
    intersections(other: Curve | Solid | ShapeCollection<any>): ShapeCollection<any>
    {
        return this._intersections(other);
    }

    /** Pure intersection geometry — never touches the scene. Used internally (intersection()). */
    private _intersections(other: Curve | Solid | ShapeCollection<any>): ShapeCollection<any>
    {
        const others = ShapeCollection.isShapeCollection(other) ? (other as ShapeCollection<any>).toArray() : [other];
        const result = new ShapeCollection<any>();
        this._shapes.forEach(shape =>
        {
            others.forEach(o =>
            {
                const hit = ShapeCollection._pairIntersection(shape, o);
                if (hit) result.add(hit as any);
            });
        });
        return result;
    }

    /** What this collection shares with `other`: the shape itself when it is one, a
     *  ShapeCollection when there are several, null if none — as intersection() of a single
     *  shape answers. Same non-replacing, added-to-the-active-layer contract as
     *  intersections(), which always gives a collection. */
    @colSceneAdd
    intersection(other: Curve | Solid | ShapeCollection<any>): Curve | Solid | ShapeCollection<any> | null
    {
        const all = this._intersections(other);
        return all.length ? all.checkSingle() as Curve | Solid | ShapeCollection<any> : null;
    }

    /** Extrude every shape in the collection, forwarding to each shape's own extrude() —
     *  which (when scene-attached) replaces the source with the extruded result on the active
     *  layer. Returns the results as a new collection. */
    extrude(amount?: number, direction?: PointLike): ShapeCollection<any>
    {
        const results = this._shapes
            .map(s => (s as any).extrude?.(amount, direction))
            .filter((r: any) => r != null);
        return new ShapeCollection<any>(...results);
    }

    /** Intersect a single shape with a single other shape, dispatched by kernel type.
     *  Returns the intersection geometry (a ShapeCollection<Curve>, a Solid, or a Curve),
     *  or null when they do not intersect / the pair is unsupported. */
    private static _pairIntersection(shape: CollectableShape, other: any): ShapeCollection<any> | Solid | Curve | null
    {
        // Curve (or any shape exposing intersections()) → intersection Curves. Go through the
        // undecorated _intersections(): the scene work is this collection's own decorator's job,
        // the per-shape one must not add the same results a second time.
        if (typeof (shape as any).intersections === 'function')
        {
            const hit = (shape as any)._intersections(other) as ShapeCollection<any> | null;
            // Two brep solids that touch answer with the edges they touch in: volumes only, as below
            const solids = (shape as any).type === 'Solid' && other?.type === 'Solid';
            const pieces = (hit?.toArray() ?? []).filter(s => !solids || s.type === 'Solid');
            return pieces.length ? new ShapeCollection<any>(...pieces) : null;
        }
        // Solid ∩ Solid → boolean-intersection volume. Work on a detached clone (not Solid.copy(),
        // which attaches a scene sibling) with the mutating _intersection(), to keep the
        // collection's meshes and the scene graph untouched.
        if (shape instanceof Solid && other instanceof Solid)
        {
            const clone = shape.inner()?.clone();
            if (!clone) return null;
            const volume = Solid.from(clone)._intersection(other);
            return (volume?.inner()?.triangleCount() ?? 0) > 0
                        ? (volume as any)._separateSolids() as ShapeCollection<Solid>
                        : null;
        }
        // Solid ∩ Curve → delegate to the Curve so we still get intersection Curves.
        if (shape instanceof Solid && typeof (other as any)?.intersections === 'function')
        {
            const hit = (other as Curve)._intersections(shape) as ShapeCollection<Curve> | null;
            return (hit && hit.length) ? hit : null;
        }
        return null;
    }

    private _visibleProjectionMeshes(includeHiddenShapes: boolean): Solid[]
    {
        const shapes = this._shapes as any[];
        const projectedShapes = includeHiddenShapes
            ? shapes
            : shapes.filter(shape => shape.style?.visible !== false);

        // Return DETACHED copies (no scene node): the projection internally calls decorated
        // Solid ops (isometry/section/merge) on these, which must not touch the scene graph.
        // This replaces the old SmartShapeCollection._toMeshCollection() "plain-ify" trick.
        return projectedShapes
            .filter((shape): shape is Solid => shape instanceof Solid)
            .map(shape => ShapeCollection._projectionCopy(shape));
    }

    /** The linear shapes in this collection — Curves that are drawn in their
     *  own right rather than being the edges of a solid.
     *
     *  A wireframe, a centreline or imported linework is geometry in the
     *  drawing like any other: a solid standing in front of it has to hide it,
     *  and it has to appear in the projection. Returns detached copies for the
     *  same reason {@link _visibleProjectionMeshes} does — the projection runs
     *  decorated ops that must not touch the scene graph.
     */
    private _visibleProjectionCurves(includeHiddenShapes: boolean): Curve[]
    {
        const shapes = this._shapes as any[];
        const projectedShapes = includeHiddenShapes
            ? shapes
            : shapes.filter(shape => shape.style?.visible !== false);

        return projectedShapes
            .filter((shape): shape is Curve => shape instanceof Curve)
            .map(shape => ShapeCollection._projectionCopy(shape));
    }

    /** Stable key for a Shape's explicitly-set style.
     *
     *  Shapes sharing a key can be projected in one call and styled together,
     *  which is what keeps style-per-shape from costing one occluder rebuild
     *  per shape.
     */
    private static _styleKey(shape: any): string
    {
        try { return JSON.stringify(ShapeCollection._sceneStyle(shape)); }
        catch { return '{}'; }
    }

    /** The explicit style a shape has in the scene: what its layers pass down
     *  (`layer('beams').color('red')`), with its own on top. A projection works on detached
     *  copies and draws into a layer of its own, so this is the style its line work has to
     *  carry. Visibility is left out of what the layers pass down: a drawing of a model whose
     *  layer is hidden should still show. */
    static _sceneStyle(shape: any): Record<string, any>
    {
        const { visible: _layerVisible, ...fromLayers } = shape?._node?.effectiveStyle?.()?.explicitData?.() ?? {};
        const style = new Style();
        style.merge(fromLayers);
        style.merge(shape?.style?.explicitData?.() ?? {});
        return style.explicitData();
    }

    /** A detached copy of `shape` to project, with its scene style (see {@link _sceneStyle})
     *  made its own: the copy is out of the scene, and would lose what its layers gave it. */
    private static _projectionCopy<T extends Solid | Curve>(shape: T): T
    {
        const copy = shape._copy() as T;
        copy.style.merge(ShapeCollection._sceneStyle(shape) as any);
        return copy;
    }

    /** `shapes` split by their explicit style, in the order the styles first appear. A
     *  projection is made per group, so each keeps its own style: merging meshes forgets
     *  which one an edge came from. */
    private static _groupByStyle<T>(shapes: T[]): T[][]
    {
        const groups = new Map<string, T[]>();
        shapes.forEach(shape =>
        {
            const key = ShapeCollection._styleKey(shape);
            groups.set(key, [...(groups.get(key) ?? []), shape]);
        });
        return [...groups.values()];
    }

    /** Copy a source Shape's explicit style onto everything in `target`.
     *
     *  Only the *explicit* entries travel: a projected edge that inherits a
     *  default would start overriding the scene's cascade with a value nobody
     *  asked for. This is what carries `.color('blue')` and `.dashed()` from a
     *  shape onto the line work the projection makes of it.
     */
    static _inheritStyle(target: ShapeCollection<any>, source: any): void
    {
        const data = ShapeCollection._sceneStyle(source);
        if (!data || Object.keys(data).length === 0) return;
        target.forEach((shape: any) => shape?.style?.merge?.(data));
    }

    /** Project free-standing Curves, hidden by `occluders`.
     *
     *  Returns an UNFLATTENED collection: the caller merges it into the mesh
     *  projection before flattening to screen, because that step recentres on
     *  the origin and doing it twice would pull the two apart.
     */
    private static _projectLinearShapes(
        curves: Curve[],
        occluders: Solid[],
        viewDir: Vector,
        planeNormal: Vector,
    ): ShapeCollection<any>
    {
        const result = new ShapeCollection<any>();
        if (!curves.length) return result;

        // One projection per distinct style, not per curve: the occluder set is
        // rebuilt on each call, so per-curve calls would rebuild it for every
        // edge of a wireframe.
        const byStyle = new Map<string, Curve[]>();
        for (const curve of curves)
        {
            const key = ShapeCollection._styleKey(curve);
            const group = byStyle.get(key);
            if (group) group.push(curve); else byStyle.set(key, [curve]);
        }

        const [vx, vy, vz] = viewDir.toArray();
        const [nx, ny, nz] = planeNormal.toArray();

        for (const group of byStyle.values())
        {
            const points: number[] = [];
            const counts: number[] = [];
            for (const curve of group)
            {
                // Tessellate so arcs and splines project as the shapes they
                // are; a straight Curve comes back as its two endpoints.
                const pts = curve.tessellate?.() ?? curve.points?.() ?? [];
                if (pts.length < 2) continue;
                for (const p of pts) points.push(p.x, p.y, p.z);
                counts.push(pts.length);
            }
            if (!counts.length) continue;

            // Same ownership rule as Solid._projectEdges: WASM takes the handles
            // by value, so clone or the caller's Meshes are consumed.
            const occJs = occluders
                .map(m => m.inner()?.clone?.())
                .filter((m): m is any => m != null);

            const r = MeshJs.projectPolylines(
                new Float64Array(points), new Uint32Array(counts),
                vx, vy, vz, 0, 0, 0, nx, ny, nz, occJs);
            if (!r) continue;

            // The solver returns every segment on its own; join the ones of
            // one smooth curve again.
            const hidden = Solid.projectedPolylinesToShapeCollection(
                Solid._joinPolylines(r.hiddenPolylines()).map(c => c.points));
            const visible = Solid.projectedPolylinesToShapeCollection(
                Solid._joinPolylines(r.visiblePolylines()).map(c => c.points));
            r.free?.();

            // The source shape's own styling rides along with its line work.
            ShapeCollection._inheritStyle(hidden, group[0]);
            ShapeCollection._inheritStyle(visible, group[0]);

            if (hidden.length) result.addGroup('hidden', hidden);
            if (visible.length) result.addGroup('visible', visible);
        }

        return result;
    }

    /** Project the outlines of the contact faces between touching cuboids, all
     *  in one call, hidden by the merged scene.
     *
     *  Each contact face used to be a small Solid of its own, projected against
     *  a copy of the whole scene per touching pair; that rebuilt the occluder
     *  set every time and was most of the cost of a drawing with many touching
     *  boxes. The outline edges of such a face are boundary edges, so as
     *  polylines they come out as the same visible, hidden and outline line
     *  work. Returns an UNFLATTENED collection, like
     *  {@link _projectLinearShapes}.
     */
    private static _projectContactOutlines(
        outlines: Array<Array<[number, number, number]>>,
        occluder: Solid,
        viewDir: Vector,
        planeNormal: Vector,
    ): ShapeCollection<any>
    {
        if (!outlines.length) return new ShapeCollection<any>();

        const [vx, vy, vz] = viewDir.toArray();
        const [nx, ny, nz] = planeNormal.toArray();
        // Same ownership rule as Solid._projectEdges: clone, or WASM consumes it.
        const occJs = [occluder.inner()?.clone?.()].filter((m): m is any => m != null);

        const r = MeshJs.projectPolylines(
            new Float64Array(outlines.flat(2)), new Uint32Array(outlines.map(o => o.length)),
            vx, vy, vz, 0, 0, 0, nx, ny, nz, occJs);
        if (!r) return new ShapeCollection<any>();

        const projected = Solid._projectionToShapeCollection(r);
        r.free?.();
        return projected;
    }

    private static _makeProjectionOptions(
        viewDirection: Vector,
        planeNormal: Vector,
        featureAngle: number,
        samples: number,
        strategy: HlrStrategy = ISOMETRY_HLR_STRATEGY_DEFAULT,
    ): ProjectEdgeOptions
    {
        return {
            viewDirection: viewDirection.toArray(),
            planeNormal: planeNormal.toArray(),
            planeOrigin: [0, 0, 0],
            featureAngle,
            samples,
            strategy,
        };
    }

    private static _bboxesTouch(a: Bbox | undefined, b: Bbox | undefined, tol: number = TOLERANCE): boolean
    {
        return !!a && !!b && a.distance(b) <= tol;
    }

    private static _appendProjectionGroups(target: ShapeCollection<any>, projected: ShapeCollection<any>): void
    {
        // Read _groups directly: a projection without hidden lines or outlines is normal,
        // and group() reports a missing group as an error
        const hidden = projected._groups.get('hidden');
        const visible = projected._groups.get('visible');
        const outlines = projected._groups.get('outline');
        if (hidden?.length) target.addGroup('hidden', hidden);
        if (visible?.length) target.addGroup('visible', visible);
        // the outline is a subset of visible — use tagGroup so the same Curve
        // objects aren't pushed into _shapes a second time (addGroup would duplicate them)
        if (outlines?.length) target.tagGroup('outline', outlines);
    }

    /** Decide which HLR algorithm this projection will actually run.
     *
     *  `'clip'` and `'painter'` are exact only for convex bodies that do not
     *  interpenetrate — convexity is what makes a shape's own line work a plain
     *  backface question, and disjointness is what gives every overlapping pair
     *  a well-defined front-to-back order. When the scene does not qualify the
     *  caller is told, rather than quietly getting a different drawing than the
     *  one they asked for; pass `fallback: true` to downgrade with a warning.
     */
    private static _resolveStrategy(meshes: Solid[], requested: HlrStrategy | undefined, fallback: boolean = false): HlrStrategy
    {
        const strategy = requested ?? ISOMETRY_HLR_STRATEGY_DEFAULT;
        if (strategy !== 'clip' && strategy !== 'painter') return strategy;

        const reason = ShapeCollection._perShapeBlocker(meshes);
        if (!reason) return strategy;

        if (fallback)
        {
            console.warn(`ShapeCollection: '${strategy}' does not apply here (${reason}) — falling back to '${ISOMETRY_HLR_STRATEGY_DEFAULT}'.`);
            return ISOMETRY_HLR_STRATEGY_DEFAULT;
        }
        throw new Error(
            `ShapeCollection: '${strategy}' projection requires convex, non-interpenetrating shapes (${reason}). `
            + `Use strategy 'exact' for general geometry, or pass { fallback: true } to downgrade automatically.`);
    }

    /** Why the per-shape strategies cannot run, or `null` if they can. */
    private static _perShapeBlocker(meshes: Solid[]): string | null
    {
        for (let i = 0; i < meshes.length; i++)
        {
            // Note `isCuboid()` is deliberately NOT used as a shortcut here: it
            // asks whether the vertices sit within an oriented box and touch its
            // faces, which a cube with a notch cut out of it also satisfies.
            // Convexity is the property that matters, so test it directly.
            if (!meshes[i].inner()?.isConvex?.()) return `shape ${i} is not convex`;
        }

        for (let i = 0; i < meshes.length; i++)
        {
            for (let j = i + 1; j < meshes.length; j++)
            {
                if (ShapeCollection._sharesVolume(meshes[i], meshes[j]))
                {
                    return `shapes ${i} and ${j} interpenetrate`;
                }
            }
        }
        return null;
    }

    /** Whether two shapes share interior volume, as opposed to merely touching.
     *
     *  Compares axis-aligned bounds and asks for positive overlap on all three
     *  axes. Two boxes flush against each other overlap on two axes and touch
     *  on the third, so they pass; two boxes actually driven into one another
     *  overlap on all three, so they do not.
     *
     *  For world-axis-aligned boxes — which is what these strategies are aimed
     *  at, and most of what Archiyou models are — this is exact. For rotated or
     *  rounded shapes it is conservative: two shapes whose bounding boxes
     *  overlap but whose bodies do not will be rejected even though the
     *  strategy would have drawn them correctly. Rejecting a scene it could
     *  have drawn is a recoverable annoyance (`fallback: true`, or use
     *  `'exact'`); accepting one it cannot would silently produce a wrong
     *  drawing, which is not.
     */
    private static _sharesVolume(a: Solid, b: Solid): boolean
    {
        const ba = a.bbox();
        const bb = b.bbox();
        if (!ba || !bb) return false;

        const overlaps = (
            aMin: number, aMax: number, bMin: number, bMax: number,
        ) => Math.min(aMax, bMax) - Math.max(aMin, bMin) > TOLERANCE;

        const aMin = ba.min(), aMax = ba.max();
        const bMin = bb.min(), bMax = bb.max();
        return overlaps(aMin.x, aMax.x, bMin.x, bMax.x)
            && overlaps(aMin.y, aMax.y, bMin.y, bMax.y)
            && overlaps(aMin.z, aMax.z, bMin.z, bMax.z);
    }

    /** Project each shape separately, with its siblings as occluders.
     *
     *  This is the alternative to merging everything into one solid first, and
     *  it is what the `'clip'` and `'painter'` strategies share:
     *
     *  - **No BSP merge.** The merge is the expensive, failure-prone step — it
     *    is what makes a large grid of boxes fall over — and it throws away
     *    which shape each edge came from.
     *  - **Per-shape identity survives**, so the result carries a `shape-N`
     *    group per source shape and the SVG can be grouped and ordered by them.
     *  - **Contact edges come out right for free.** Two boxes sharing a face
     *    each keep their own outline, and the shared face is coplanar with both
     *    so it hides neither — no nudging geometry toward the camera.
     *
     *  Occlusion is the exact solver's, so a sibling that is *behind* a shape
     *  fails the depth test and clips nothing. That is why no explicit
     *  front-to-back ordering is needed to decide what hides what; the ordering
     *  computed here is only for paint order and grouping.
     */
    private static _projectPerShape(
        meshes: Solid[],
        viewDir: Vector,
        planeNormal: Vector,
        hiddenLines: boolean,
        featureAngle: number,
        strategy: HlrStrategy,
        curves: Curve[] = [],
    ): ShapeCollection<any>
    {
        const order = ShapeCollection._depthOrder(meshes, viewDir);
        const painter = strategy === 'painter';
        const result = new ShapeCollection<any>();

        for (const i of order)
        {
            const mesh = meshes[i];

            // `'painter'` computes no inter-shape occlusion at all — that is
            // the whole point of it. Each shape is projected against nothing
            // but itself, and the opaque fill of whatever is drawn later
            // covers what is behind. `'clip'` instead asks the exact solver to
            // clip this shape against its siblings, which costs more but keeps
            // the output pure line work.
            const occluders = painter
                ? new ShapeCollection<Solid>()
                : new ShapeCollection<Solid>(...meshes.filter((_, j) => j !== i));

            const options = ShapeCollection._makeProjectionOptions(
                viewDir, planeNormal, featureAngle, 0, 'exact');
            const projected = mesh._projectEdges(options, occluders);

            if (!hiddenLines) projected.removeGroup('hidden');

            const own = new ShapeCollection<any>();

            // The fill goes in before this shape's own edges so it sits under
            // them, and after every farther shape so it covers them. Document
            // order is the paint order, and `order` is back to front.
            if (painter)
            {
                const fill = ShapeCollection._frontFaceOutlines(mesh, viewDir, planeNormal);
                if (fill.length)
                {
                    result.addGroup('fill', fill);
                    fill.forEach((s: any) => own.add(s));
                }
            }

            ShapeCollection._appendProjectionGroups(result, projected);

            // Tag everything this shape contributed so the SVG writer can emit
            // one group per shape, in the back-to-front order used here.
            for (const name of ['hidden', 'visible'])
            {
                const g = projected.group(name);
                if (g?.length) g.forEach((s: any) => own.add(s));
            }
            // This path knows exactly which shape produced which line work, so
            // each shape's own styling can travel with it.
            ShapeCollection._inheritStyle(own, meshes[i]);
            if (own.length) result.tagGroup(`shape-${i}`, own);
        }

        ShapeCollection._appendProjectionGroups(
            result, ShapeCollection._projectLinearShapes(curves, meshes, viewDir, planeNormal));

        return Solid._flattenProjectionToScreen(result, planeNormal);
    }

    /** Closed outlines of the faces of `mesh` that point at the viewer.
     *
     *  Painted opaque, these are what hides the shapes behind — so no
     *  occlusion has to be computed for them. Overlapping front faces of one
     *  convex body cover exactly its projected silhouette, which means the
     *  silhouette never has to be assembled as a single polygon: overpainting
     *  in one colour does it.
     */
    private static _frontFaceOutlines(
        mesh: Solid,
        viewDir: Vector,
        planeNormal: Vector,
    ): ShapeCollection<any>
    {
        const dir = viewDir.copy().normalize();
        const planeN = planeNormal.copy().normalize();
        const out = new ShapeCollection<any>();

        mesh.polygons().forEach((poly: any) =>
        {
            // Facing the viewer. Faces seen edge-on contribute no area and are
            // skipped so they cannot become zero-width slivers.
            if (poly.normal().dot(dir) <= TOLERANCE) return;

            const pts = poly.vertices().toArray().map((v: any) =>
            {
                // Same orthographic drop onto the projection plane the edge
                // projection uses, so fills and line work land together.
                const d = v.x * planeN.x + v.y * planeN.y + v.z * planeN.z;
                return [v.x - planeN.x * d, v.y - planeN.y * d, v.z - planeN.z * d];
            });
            if (pts.length < 3) return;

            const loop = Curve.Polyline([...pts, pts[0]]);
            if (loop) out.add(loop);
        });

        return out;
    }

    /** Indices of `meshes` ordered back to front along the view direction.
     *
     *  Depth is measured at the far corner of each shape's bounding box, so a
     *  shape is drawn only once everything it could sit in front of is down.
     *  For disjoint convex bodies under a parallel projection this agrees with
     *  the true occlusion order wherever the two shapes actually overlap on
     *  screen, which is the only place paint order is observable.
     */
    private static _depthOrder(meshes: Solid[], viewDir: Vector): number[]
    {
        const dir = viewDir.copy().normalize();
        const depth = meshes.map(m =>
        {
            const bbox = m.bbox();
            if (!bbox) return 0;
            // Largest projection of any bbox corner onto the view direction:
            // how close this shape's nearest possible point is to the viewer.
            const min = bbox.min();
            const max = bbox.max();
            return Math.max(min.x * dir.x, max.x * dir.x)
                 + Math.max(min.y * dir.y, max.y * dir.y)
                 + Math.max(min.z * dir.z, max.z * dir.z);
        });
        return meshes
            .map((_, i) => i)
            .sort((a, b) => depth[a] - depth[b]); // farthest first
    }

    private static _projectMergedProjectionWithContactFaces(
        meshes: Solid[],
        viewDir: Vector,
        planeNormal: Vector,
        hiddenLines: boolean,
        samples: number,
        featureAngle: number,
        strategy: HlrStrategy = ISOMETRY_HLR_STRATEGY_DEFAULT,
        curves: Curve[] = [],
    ): ShapeCollection<any>
    {
        // Merging forgets which mesh an edge came from, so meshes styled apart are projected
        // apart: one merged pass per style, hidden by the other styles' meshes too, and each
        // pass takes its style. Touching meshes of two styles are never merged, so each keeps
        // its own edges along the seam.
        const groups = ShapeCollection._groupByStyle(meshes);
        const iso = (groups.length === 1)
            ? ShapeCollection._projectMergedGroup(meshes, [], viewDir, planeNormal, samples, featureAngle, strategy)
            : new ShapeCollection<any>();
        if (groups.length === 1)
        {
            ShapeCollection._inheritStyle(iso, meshes[0]);
        }
        else
        {
            groups.forEach(group =>
            {
                const others = meshes.filter(m => !group.includes(m));
                const projected = ShapeCollection._projectMergedGroup(
                    group, others, viewDir, planeNormal, samples, featureAngle, strategy);
                ShapeCollection._inheritStyle(projected, group[0]);
                ShapeCollection._appendProjectionGroups(iso, projected);
            });
        }

        // Linear shapes are hidden by the solids but never occlude, and must be
        // merged in before flattening — that step recentres on the origin.
        ShapeCollection._appendProjectionGroups(
            iso, ShapeCollection._projectLinearShapes(curves, meshes, viewDir, planeNormal));

        if (!hiddenLines && iso._groups.has('hidden'))
        {
            iso.removeGroup('hidden');
        }

        return Solid._flattenProjectionToScreen(iso, planeNormal);
    }

    /** Whether a cuboid lies along the axes: then it is as big as its bbox */
    private static _fillsBbox(mesh: Solid): boolean
    {
        const box = mesh.bbox();
        if (!box) return false;
        const size = box.width() * box.depth() * box.height();
        return Math.abs(size - Math.abs(mesh.volume() ?? 0)) <= size * 1e-6;
    }

    /** The faces of a cuboid from its triangles: per normal, the corners in order around it */
    private static _planarFaces(mesh: Solid): Array<ContactFace>
    {
        const positions = mesh.inner()?.positions() ?? new Float64Array(0);
        const triangles = Array.from({ length: Math.floor(positions.length / 9) }, (_, t) =>
            [0, 3, 6].map(o => Array.from(positions.subarray(t * 9 + o, t * 9 + o + 3)) as Vec3));
        const byNormal = triangles.reduce((faces, [p, q, r]) =>
        {
            const cross = cross3(sub3(q, p), sub3(r, p));
            const length = Math.hypot(...cross);
            if (length < 1e-9) return faces; // a sliver has no normal
            const normal = cross.map(v => v / length) as Vec3;
            const key = normal.map(v => Math.round(v * 1e4) + 0).join();
            const face = faces.get(key) ?? { normal, points: [] as Array<Vec3> };
            face.points.push(p, q, r);
            return faces.set(key, face);
        }, new Map<string, ContactFace>());

        return [...byNormal.values()].map(({ normal, points }) =>
        {
            const unique = [...new Map(points.map(p => [p.map(v => Math.round(v * 1e4) + 0).join(), p])).values()];
            const centre = unique.reduce((sum, p) => sum.map((v, i) => v + p[i] / unique.length) as Vec3, [0, 0, 0] as Vec3);
            const u = sub3(unique[0], centre);
            const v = cross3(normal, u);
            const angle = (p: Vec3) => { const d = sub3(p, centre); return Math.atan2(dot3(d, v), dot3(d, u)); };
            return { normal, points: unique.sort((a, b) => angle(a) - angle(b)) };
        });
    }

    /** The outline of where two faces lie against each other, or null when they do not: `a` cut
     *  off along each side of `b` */
    private static _contactOutline(a: ContactFace, b: ContactFace, tolerance: number): Array<Vec3> | null
    {
        if (dot3(a.normal, b.normal) > -1 + 1e-6) return null;
        if (Math.abs(dot3(sub3(a.points[0], b.points[0]), b.normal)) > tolerance) return null;

        const outline = b.points.reduce((polygon, from, i) =>
        {
            const side = sub3(b.points[(i + 1) % b.points.length], from);
            const length = Math.hypot(...side);
            const inward = cross3(b.normal, side).map(v => v / length) as Vec3;
            const depth = polygon.map(p => dot3(sub3(p, from), inward));
            return polygon.flatMap((p, j) =>
            {
                const k = (j + 1) % polygon.length;
                const at = depth[j] / (depth[j] - depth[k]);
                const crossing = (depth[j] > 0) !== (depth[k] > 0)
                    ? [p.map((v, n) => v + (polygon[k][n] - v) * at) as Vec3]
                    : [];
                return depth[j] > 0 ? [p, ...crossing] : crossing;
            });
        }, a.points)
            .filter((p, i, all) => Math.hypot(...sub3(p, all[(i + 1) % all.length])) > tolerance);
        if (outline.length < 3) return null;

        // a contact along an edge or in a corner is no face: it has no width
        const area = Math.hypot(...outline.slice(1, -1).reduce((sum, p, i) =>
            cross3(sub3(p, outline[0]), sub3(outline[i + 2], outline[0])).map((v, n) => v + sum[n]) as Vec3, [0, 0, 0] as Vec3)) / 2;
        const longest = Math.max(...outline.map((p, i) => Math.hypot(...sub3(outline[(i + 1) % outline.length], p))));
        return area > longest * tolerance ? outline : null;
    }

    /** The merged-solid projection of `meshes`, hidden by `occluders` too, plus the outlines
     *  of the faces where cuboids in it touch. UNFLATTENED and unstyled: the caller combines
     *  the groups, then flattens once (flattening recentres on the origin). */
    private static _projectMergedGroup(
        meshes: Solid[],
        occluders: Solid[],
        viewDir: Vector,
        planeNormal: Vector,
        samples: number,
        featureAngle: number,
        strategy: HlrStrategy,
    ): ShapeCollection<any>
    {
        // _merged(): these meshes are in the scene and only merged to be projected as one -
        // merge() would replace them in the scene, deleting the model we are drawing.
        const merged = new ShapeCollection<Solid>(...meshes)._merged();
        const options = ShapeCollection._makeProjectionOptions(
            viewDir,
            planeNormal,
            featureAngle,
            samples,
            strategy,
        );
        const iso = merged._projectEdges(options, new ShapeCollection<Solid>(...occluders));

        const TOL = 1e-3;
        const AXES: Array<'x'|'y'|'z'> = ['x', 'y', 'z'];
        const isCube = meshes.map(mesh => typeof (mesh as any).isCuboid === 'function'
            ? (mesh as any).isCuboid()
            : false);
        const bboxes = meshes.map(mesh => mesh.bbox());
        const sourceShift = (globalThis as any).__ISO_SHIFT__ ?? 1;
        const faceShift = viewDir.copy().scale(Math.max(TOLERANCE * 100, sourceShift)).toArray();
        const contactOutlines: Array<Array<[number, number, number]>> = [];
        // A cuboid that fills its bbox lies along the axes, so its bbox has its faces. The faces
        // of one that is turned are read from its triangles (once per mesh, and only if it touches)
        const alongAxes = meshes.map((mesh, i) => isCube[i] && ShapeCollection._fillsBbox(mesh));
        const turnedFaces = new Map<number, Array<ContactFace>>();
        const facesOf = (i: number): Array<ContactFace> =>
        {
            if (!turnedFaces.has(i)) { turnedFaces.set(i, ShapeCollection._planarFaces(meshes[i])); }
            return turnedFaces.get(i)!;
        };

        const contactPoint = (
            touchAxis: 'x'|'y'|'z',
            touchPlane: number,
            u: 'x'|'y'|'z',
            uVal: number,
            v: 'x'|'y'|'z',
            vVal: number,
        ): Point =>
        {
            const coords: Record<'x'|'y'|'z', number> = { x: 0, y: 0, z: 0 };
            coords[touchAxis] = touchPlane;
            coords[u] = uVal;
            coords[v] = vVal;
            return new Point(coords.x, coords.y, coords.z);
        };

        meshes.forEach((_, index) =>
        {
            const a = bboxes[index];
            if (!a || !isCube[index]) return;

            meshes.slice(index + 1).forEach((__, offset) =>
            {
                const otherIndex = index + offset + 1;
                const b = bboxes[otherIndex];
                if (!b || !isCube[otherIndex]) return;
                if (a.distance(b) > TOL) return;

                if (!alongAxes[index] || !alongAxes[otherIndex])
                {
                    facesOf(index).forEach(faceA => facesOf(otherIndex).forEach(faceB =>
                    {
                        const outline = ShapeCollection._contactOutline(faceA, faceB, TOL);
                        if (!outline) return;
                        contactOutlines.push([...outline, outline[0]].map(p =>
                            [p[0] + faceShift[0], p[1] + faceShift[1], p[2] + faceShift[2]] as [number, number, number]));
                    }));
                    return;
                }

                let touchAxis: 'x'|'y'|'z'|null = null;
                let touchPlane = 0;
                AXES.some(axis =>
                {
                    const axisName = axis.toUpperCase();
                    const aMax = (a as any)['max' + axisName]();
                    const aMin = (a as any)['min' + axisName]();
                    const bMin = (b as any)['min' + axisName]();
                    const bMax = (b as any)['max' + axisName]();
                    if (Math.abs(aMax - bMin) < TOL)
                    {
                        touchAxis = axis;
                        touchPlane = aMax;
                        return true;
                    }
                    if (Math.abs(aMin - bMax) < TOL)
                    {
                        touchAxis = axis;
                        touchPlane = aMin;
                        return true;
                    }
                    return false;
                });
                if (!touchAxis) return;

                const others = AXES.filter(axis => axis !== touchAxis) as Array<'x'|'y'|'z'>;
                const u = others[0];
                const v = others[1];
                const uName = u.toUpperCase();
                const vName = v.toUpperCase();

                const cMinU = Math.max((a as any)['min' + uName](), (b as any)['min' + uName]());
                const cMaxU = Math.min((a as any)['max' + uName](), (b as any)['max' + uName]());
                const cMinV = Math.max((a as any)['min' + vName](), (b as any)['min' + vName]());
                const cMaxV = Math.min((a as any)['max' + vName](), (b as any)['max' + vName]());
                if (cMaxU - cMinU <= TOL || cMaxV - cMinV <= TOL) return;

                const p00 = contactPoint(touchAxis, touchPlane, u, cMinU, v, cMinV);
                const p10 = contactPoint(touchAxis, touchPlane, u, cMaxU, v, cMinV);
                const p11 = contactPoint(touchAxis, touchPlane, u, cMaxU, v, cMaxV);
                const p01 = contactPoint(touchAxis, touchPlane, u, cMinU, v, cMaxV);

                // Only the outline of the contact face is drawn. All outlines
                // are projected together below, against one occluder set for
                // the whole scene instead of one per touching pair.
                contactOutlines.push([p00, p10, p11, p01, p00].map(p =>
                    [p.x + faceShift[0], p.y + faceShift[1], p.z + faceShift[2]] as [number, number, number]));
            });
        });
        // The contact outlines are hidden by everything: this group and the other styles'
        const everything = (occluders.length && contactOutlines.length)
            ? new ShapeCollection<Solid>(...meshes, ...occluders)._merged()
            : merged;
        ShapeCollection._appendProjectionGroups(
            iso, ShapeCollection._projectContactOutlines(contactOutlines, everything, viewDir, planeNormal));

        return iso;
    }

    //// PROJECTIONS ////

    /** Shapes of another kernel have no polygons to project: that kernel's own collection projects
     *  them, with the same arguments - as in select(). Undefined when there are no such shapes. */
    private _foreignProjection(name: string, project: (col: any) => ShapeCollection<any>): ShapeCollection<any> | undefined
    {
        const foreign = this._shapes.filter(s => ShapeCollection.isForeignShape(s));
        const ForeignCollection = (foreign[0] as any)?._modeler?.classes?.ShapeCollection;
        if (!foreign.length || typeof ForeignCollection !== 'function') return undefined;

        if (foreign.length < this._shapes.length)
        {
            console.warn(`ShapeCollection::${name}(): This collection mixes shapes of two kernels. Only the ${foreign.length} of the other kernel are projected.`);
        }
        return project(new ForeignCollection(...foreign));
    }

    /** Isometric projection of the collection, added to the active scene layer.
     *
     *  @param cam      Direction from the origin toward the viewer. Default `[-1,-1,1]`.
     *  @param options  Projection settings — see {@link ProjectionOptions}: `{ hiddenLines: true }`
     *    keeps the occluded edges, `{ dims: false, labels: false }` leaves the dimension lines,
     *    labels and callouts of the shapes out of the drawing.
     *
     *  @example
     *  all().isometry([1, -1, 1], { dims: false, labels: false })
     */
    isometry(cam?: PointLike, options?: ProjectionOptions): ShapeCollection<any>;
    @colSceneAdd
    isometry(cam: PointLike = ISOMETRY_CAM_DEFAULT, ...args: any[]): ShapeCollection<any>
    {
        return this._iso(cam, resolveProjectionArgs(args, 'ShapeCollection.isometry(cam, options)'));
    }

    /** Internal isometric projection — skips scene management (no @scene* decorators fire), so
     *  it's safe to call from other ops and from exporters. The public isometry()/iso() wrap this
     *  with @colSceneAdd / @colSceneLayer('iso') to add the projection to the scene; calling those
     *  from an exporter pollutes the scenegraph of every later export in the same run.
     *
     *  @param options The method and the {@link ProjectionOptions}; whatever is left out, or given
     *    as `undefined`, takes its default from {@link PROJECTION_DEFAULTS}. */
    _iso(cam: PointLike = ISOMETRY_CAM_DEFAULT, options: Partial<ResolvedProjectionOptions> = {}): ShapeCollection<any>
    {
        const o = resolveProjectionOptions(options);
        const foreign = this._foreignProjection('isometry', col => col._isometry(cam, o));
        if (foreign) return foreign;

        const meshes = this._visibleProjectionMeshes(o.includeHiddenShapes);
        const curves = this._visibleProjectionCurves(o.includeHiddenShapes);
        if (!meshes.length && !curves.length)
        {
            return new ShapeCollection<any>();
        }
        // A lone mesh with no linear shapes has the fast single-mesh path.
        if (meshes.length === 1 && !curves.length)
        {
            return meshes[0].isometry(cam, o);
        }

        const camDirVec = Point.from(cam).toVector().normalize();
        const planeNormal = camDirVec.copy(); // toward the viewer, as _flattenProjectionToScreen takes it

        const strategy = ShapeCollection._resolveStrategy(meshes, o.method, o.fallback);
        if (strategy === 'clip' || strategy === 'painter')
        {
            return ShapeCollection._projectPerShape(
                meshes, camDirVec, planeNormal, o.hiddenLines, o.featureAngle, strategy, curves);
        }

        // Technique: project the merged solid first, then add touching-face
        // contact edges with a second HLR pass. The older per-mesh method
        // projected each mesh against siblings and shifted touching meshes
        // toward the camera; that preserved more contact edges, but it could
        // overexpose edges that should be hidden and was slower on dense assemblies.
        return ShapeCollection._projectMergedProjectionWithContactFaces(
            meshes,
            camDirVec,
            planeNormal,
            o.hiddenLines,
            o.samples,
            o.featureAngle,
            strategy,
            curves,
        );
    }

    /** Isometric projection of the collection, added to a dedicated 'iso' scene layer.
     *
     *  @param cam      Direction from the origin toward the viewer. Default `[-1,-1,1]`.
     *  @param options  Projection settings — see {@link ProjectionOptions}: `{ hiddenLines: true }`
     *    keeps the occluded edges, `{ dims: false, labels: false }` leaves the dimension lines,
     *    labels and callouts of the shapes out of the drawing.
     *
     *  @example
     *  all().iso([1, -1, 1], { dims: false, labels: false })
     */
    iso(cam?: PointLike, options?: ProjectionOptions): ShapeCollection<any>;
    @colSceneLayer('iso')
    iso(cam: PointLike = ISOMETRY_CAM_DEFAULT, ...args: any[]): ShapeCollection<any>
    {
        return this._iso(cam, resolveProjectionArgs(args, 'ShapeCollection.iso(cam, options)'));
    }

    /** Where a 3D point lands in this projection: the transform the isometry, elevation or
     *  section applied to the model, followed by any translation since. Null when this
     *  collection is not a projection.
     *
     *  ```ts
     *  iso = model.iso();
     *  iso.toScreen(model.bbox().max()); // the top corner, as drawn
     *  ```
     */
    toScreen(point: PointLike): Point | null
    {
        if (!this._screen) return null;
        const v = this._screen.rotations.reduce((acc, q) => acc.rotateQuaternion(q), Point.from(point).toVector());
        // The drawing lies on Z=0: the distance along the view is what a projection drops
        return Point.from(v.x + this._screen.offset[0], v.y + this._screen.offset[1], 0);
    }

    isoTest(
        cam: PointLike = ISOMETRY_CAM_DEFAULT,
        hiddenLines: boolean = false,
        includeHiddenShapes: boolean = false,
        samples: number = EDGE_PROJECTION_DEFAULTS.samples,
        featureAngle: number = EDGE_PROJECTION_DEFAULTS.featureAngle,
    ): ShapeCollection<any>
    {
        const meshes = this._visibleProjectionMeshes(includeHiddenShapes);
        if (!meshes.length)
        {
            return new ShapeCollection<any>();
        }
        if (meshes.length === 1)
        {
            return meshes[0].isometry(cam, { hiddenLines, samples, featureAngle });
        }

        const camDirVec = Point.from(cam).toVector().normalize();
        const planeNormal = camDirVec.copy().reverse();

        return ShapeCollection._projectMergedProjectionWithContactFaces(
            meshes,
            camDirVec,
            planeNormal,
            hiddenLines,
            samples,
            featureAngle,
        );
    }

    /** Orthographic elevation of the collection: its visible edges as seen from `from`, added
     *  to a dedicated 'elevation' scene layer. For the hidden edges too, use {@link project}.
     *
     *  @param from  Where to look from: a side ('front', 'back', 'left', 'right', 'top',
     *               'bottom', 'xy', 'xz', 'yz') or a direction like `[1, -1, 0]`.
     *  @param options Projection settings, like `{ hiddenLines: true }` or `{ method: 'raycast' }`
     *    — see {@link ProjectionOptions}.
     *  @returns ShapeCollection with groups 'visible', 'outline' (outer contour, subset of
     *    'visible'), and 'hidden' (only with `hiddenLines`).
     */
    elevation(from?: PointLike | BasePlane, options?: ProjectionOptions): ShapeCollection<any>;
    @colSceneLayer('elevation')
    elevation(from: PointLike | BasePlane = 'front', ...args: any[]): ShapeCollection<any>
    {
        return this._elevation(from, resolveProjectionArgs(args, 'ShapeCollection.elevation(from, options)'));
    }

    /** Plain orthographic projection of the collection: every edge as seen from `from`, the
     *  ones at the back too, flattened onto the view plane with each line drawn once. Added to
     *  a dedicated 'projection' scene layer.
     *
     *  There is no hidden-line pass, so it is fast, and nothing is hidden or dashed: for that,
     *  use {@link elevation} with `{ hiddenLines: true }`. The edges are chosen as for an
     *  elevation: creases sharper than `featureAngle`, and the outline of curved surfaces.
     *
     *  @param from  Where to look from: a side ('front', 'back', 'left', 'right', 'top',
     *               'bottom', 'xy', 'xz', 'yz') or a direction like `[1, -1, 0]`.
     *  @param options `featureAngle` and `includeHiddenShapes` — see {@link ProjectionOptions}.
     *    The others are about hiding lines, and have nothing to act on here.
     *  @returns ShapeCollection of the lines, with the outline tagged as group 'outline'.
     */
    project(from?: PointLike | BasePlane, options?: ProjectionOptions): ShapeCollection<any>;
    @colSceneLayer('projection')
    project(from: PointLike | BasePlane = 'front', ...args: any[]): ShapeCollection<any>
    {
        return this._projectFlat(from, resolveProjectionArgs(args, 'ShapeCollection.project(from, options)'));
    }

    /** Internal plain projection — skips scene management, like {@link _elevation}. */
    _projectFlat(from: PointLike | BasePlane = 'front', options: Partial<ResolvedProjectionOptions> = {}): ShapeCollection<any>
    {
        const o = resolveProjectionOptions(options);
        const foreign = this._foreignProjection('project', col => col._projectFlat(from, o));
        if (foreign) return foreign;

        const shapes: any[] = [
            ...this._visibleProjectionMeshes(o.includeHiddenShapes),
            ...this._visibleProjectionCurves(o.includeHiddenShapes),
        ];
        if (!shapes.length) return new ShapeCollection<any>();

        const viewDir = Solid._resolveViewDirection(from);
        const planeNormal = viewDir.copy().reverse();
        const [vx, vy, vz] = viewDir.toArray();
        const [nx, ny, nz] = planeNormal.toArray();

        // One call per style, so each line keeps the style of its shape. Nothing hides anything
        // here, so the calls are independent; a line two styles share is drawn in both.
        const result = new ShapeCollection<any>();
        ShapeCollection._groupByStyle(shapes).forEach(group =>
        {
            const meshes = group.filter(s => s instanceof Solid) as Solid[];
            // Curves go in as points: tessellated, so arcs and splines project as what they are
            const lines = group.filter(s => s instanceof Curve)
                .map(c => (c.tessellate?.() ?? c.points?.() ?? []).map((p: any) => [p.x, p.y, p.z]))
                .filter((line: any[]) => line.length >= 2);
            // Same ownership rule as Solid._projectEdges: clone, or WASM consumes the handles
            const meshJs = meshes.map(m => m.inner()?.clone?.()).filter((m): m is any => m != null);

            const r = MeshJs.projectFlat(meshJs,
                new Float64Array(lines.flat(2)), new Uint32Array(lines.map((l: any[]) => l.length)),
                vx, vy, vz, 0, 0, 0, nx, ny, nz, o.featureAngle);
            if (!r) return;
            const projected = ShapeCollection._flatLinesToCurves(r.visiblePolylines(), r.silhouetteIndices());
            r.free?.();

            ShapeCollection._inheritStyle(projected, group[0]);
            result.add(projected.toArray());
            const outlines = projected._groups.get('outline');
            if (outlines?.length) result.tagGroup('outline', outlines);
        });
        // The flatten takes the normal toward the viewer; the reversed one gives a mirror image
        return Solid._flattenProjectionToScreen(result, viewDir);
    }

    /** The lines of a plain projection as Curves, the outline tagged 'outline'. Lines that
     *  continue each other are joined (see Solid._joinPolylines), outline and others apart. */
    private static _flatLinesToCurves(lines: Array<Array<[number, number, number]>>, outlineIndices: Uint32Array): ShapeCollection<any>
    {
        const outline = new Set<number>(outlineIndices);
        const result = new ShapeCollection<any>();
        const outlines = new ShapeCollection<any>();
        [true, false].forEach(isOutline =>
            Solid._joinPolylines(lines.map((line, i) => (outline.has(i) === isOutline) ? line : null))
                .map(chain => Solid._polylineToCurve(chain.points))
                .forEach(curve =>
                {
                    if (!curve) return;
                    result.add(curve);
                    if (isOutline) outlines.add(curve);
                }));
        if (outlines.length) result.tagGroup('outline', outlines);
        return result;
    }

    /** Internal elevation projection — skips scene management, like {@link _iso}.
     *
     *  @param options The method and the {@link ProjectionOptions}; whatever is left out, or given
     *    as `undefined`, takes its default from {@link PROJECTION_DEFAULTS}. */
    _elevation(from: PointLike | BasePlane = 'front', options: Partial<ResolvedProjectionOptions> = {}): ShapeCollection<any>
    {
        const o = resolveProjectionOptions(options);

        const foreign = this._foreignProjection('elevation', col => col._elevation(from, o));
        if (foreign) return foreign;

        const meshes = this._visibleProjectionMeshes(o.includeHiddenShapes);
        if (!meshes.length)
        {
            return new ShapeCollection<any>();
        }
        const curves = this._visibleProjectionCurves(o.includeHiddenShapes);
        if (meshes.length === 1 && !curves.length)
        {
            return meshes[0].elevation(from, o);
        }

        const viewDir = Solid._resolveViewDirection(from);
        const planeNormal = viewDir.copy(); // toward the viewer, as _flattenProjectionToScreen takes it

        const strategy = ShapeCollection._resolveStrategy(meshes, o.method, o.fallback);
        if (strategy === 'clip' || strategy === 'painter')
        {
            return ShapeCollection._projectPerShape(
                meshes, viewDir, planeNormal, o.hiddenLines, o.featureAngle, strategy, curves);
        }

        return ShapeCollection._projectMergedProjectionWithContactFaces(
            meshes,
            viewDir,
            planeNormal,
            o.hiddenLines,
            o.samples,
            o.featureAngle,
            strategy,
            curves,
        );
    }

    /** Architectural section across every Solid in this collection, added to a dedicated
     *  'section' scene layer. See {@link Solid.section} for parameter semantics.
     */
    section(pivot: PointLike, normal?: PointLike | BasePlane, options?: ProjectionOptions): ShapeCollection<any>;
    @colSceneLayer('section')
    section(pivot: PointLike, normal: PointLike | BasePlane = [0, 0, 1], ...args: any[]): ShapeCollection<any>
    {
        return this._section(pivot, normal, resolveProjectionArgs(args, 'ShapeCollection.section(pivot, normal, options)'));
    }

    /** Internal section — skips scene management, like {@link _elevation}.
     *
     *  @param options The method and the {@link ProjectionOptions}; whatever is left out takes its
     *    default from {@link PROJECTION_DEFAULTS}. */
    _section(pivot: PointLike, normal: PointLike | BasePlane = [0, 0, 1], options: Partial<ResolvedProjectionOptions> = {}): ShapeCollection<any>
    {
        const o = resolveProjectionOptions(options);
        const foreign = this._foreignProjection('section', col => col._section(pivot, normal, o));
        if (foreign) return foreign;

        const meshes = this._visibleProjectionMeshes(o.includeHiddenShapes);
        if (!meshes.length)
        {
            return new ShapeCollection<any>();
        }
        if (meshes.length === 1)
        {
            return meshes[0]._section(pivot, normal, o);
        }

        // A section cuts the assembly into one solid, so there are no separate
        // shapes left to order — the per-shape strategies have nothing to do
        // here and Solid.section resolves them to 'exact'.
        const groups = ShapeCollection._groupByStyle(meshes);
        if (groups.length === 1)
        {
            const result = new ShapeCollection<Solid>(...meshes)
                ._merged() // scene-free merge: the source meshes must stay in the scene
                ._section(pivot, normal, o);
            ShapeCollection._inheritStyle(result, meshes[0]);
            return result;
        }

        // Styled apart: one section per style, hidden by the other styles' meshes too, so each
        // keeps its style (as in _projectMergedProjectionWithContactFaces); flattened once
        const sectionNormal = Solid._resolveViewDirection(normal);
        const result = new ShapeCollection<any>();
        groups.forEach(group =>
        {
            const others = meshes.filter(m => !group.includes(m));
            const cut = new ShapeCollection<Solid>(...group)._merged()._projectEdgesSection(
                {
                    pivot: Point.from(pivot),
                    normal: sectionNormal,
                    featureAngle: o.featureAngle,
                    samples: o.samples,
                    strategy: Solid._singleMeshStrategy(o.method),
                },
                new ShapeCollection<Solid>(...others));
            ShapeCollection._inheritStyle(cut, group[0]);
            const cutLines = cut._groups.has('cut') ? cut.group('cut') : undefined; // this style may not reach the plane
            if (cutLines?.length) result.addGroup('cut', cutLines);
            ShapeCollection._appendProjectionGroups(result, cut);
        });
        if (!o.hiddenLines) result.removeGroup('hidden');
        // the viewer looks along -normal: the normal points toward the viewer, as the flatten takes it
        return Solid._flattenProjectionToScreen(result, sectionNormal);
    }

    //// OUTPUTS ////

    /**
     * Serialize the collection's 2D curves to one SVG document.
     *
     * Line weight is SCALE-RELATIVE by default: it is derived from the drawing's own size
     * rather than fixed in model units. That is what makes the same stylesheet work for a
     * 10mm bracket and a 30m building — once the drawing is fitted into a view (a document
     * page, say), the stroke lands in the same fraction of the page either way, so a line
     * weight becomes a property of the paper instead of a property of the model.
     *
     * The stylesheet is also the SINGLE source of truth: per-curve presentation attributes
     * are emitted only where a shape genuinely deviates from the defaults (see
     * Style.toSvgAttrs omitDefaults). Previously every path carried BOTH a stroke-width
     * attribute and a conflicting CSS rule, four times apart, with CSS silently winning.
     *
     * @param options.strokeWidth - line width in MODEL units, overriding the derived one.
     * @param options.nonScalingStroke - pin stroke + dash to device pixels. Off by default;
     *      see Style.toSvgAttrs for why.
     */
    toSVG(options?: { strokeWidth?: number; nonScalingStroke?: boolean; unitsPerMm?: number }): string
    {
        /*  Curves AND faces. A face carries the same 2D drawing as its outline does, so a
            flatten() — which answers with Meshes, not Curves — used to serialize to the
            "no curves" placeholder below and look like a broken export. Only faces that LIE
            on a plane parallel to XY are taken: drawing a standing wall from above would
            collapse it to a line and say nothing about it (see Solid.isFlatOnXY). */
        const drawables: Array<any> = [
            ...this._shapes.filter(s => isDrawableFace(s)),
            ...this.curves().toArray(),
        ];

        if (drawables.length === 0)
        {
            console.warn(`ShapeCollection::toSVG(): nothing to export from ${this._shapes.length} shape(s). `
                + `SVG holds curves and faces lying flat on the XY plane \u2014 3D shapes need a `
                + `projection (isometry(), elevation(), section()) or a flatten() first.`);
            return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 20">
                            <text x="4" y="15" font-size="5" fill="red">ShapeCollection::toSVG() \u2014 nothing 2D to draw</text></svg>`;
        }

        const paths: string[] = [];
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;

        const curveToGroup = new Map<S, string>();
        this._groups.forEach((groupCol, groupName) =>
        {
            // A shape can be in several groups and gets one class, so later
            // groups win. The per-shape provenance tags the per-shape
            // strategies add (`shape-0`, `shape-1`, …) are registered last and
            // would otherwise displace the group that says how to *draw* the
            // curve — 'fill', 'hidden', 'outline'. Provenance is for
            // grouping and ordering, not styling, so it only fills a gap.
            const isProvenance = /^shape-\d+$/.test(groupName);
            groupCol.toArray().forEach(shape =>
            {
                if (isProvenance && curveToGroup.has(shape as S)) return;
                curveToGroup.set(shape as S, groupName);
            });
        });

        const styleOpts = { omitDefaults: true, nonScalingStroke: options?.nonScalingStroke === true };

        drawables.forEach(drawable =>
        {
            const groupName = curveToGroup.get(drawable as S);
            const cssClass = 'line' + (groupName ? ` ${groupName}` : '');
            paths.push(drawable.toSVGElem(cssClass, styleOpts));

            /*  Extents, straight off the geometry. This used to serialize every curve to a
                COMPLETE SVG document (Curve.toSVG()) purely to read its viewBox back out with
                a regex — a second full pass over the drawing, thrown away, per curve.

                The 5% pad below is Curve.toSVG()'s, kept so the framing does not shift: a
                curve's own document pads itself by 5% of its longest side. Padding is a
                property of the document, not of a curve in it, so it belongs with the rest of
                the framing — it moves there when the SVG assembler lands. */
            const bb = drawable.bbox?.();
            if (!bb) return;
            const w = bb.max().x - bb.min().x;
            const h = bb.max().y - bb.min().y;
            const pad = Math.max(w, h) * 0.05 || 1;
            // SVG's y axis points down: model y [min,max] is svg y [-max,-min]
            const vx = +(bb.min().x - pad).toFixed(6);
            const vy = +(-bb.max().y - pad).toFixed(6);
            const vw = +(w + 2 * pad).toFixed(6);
            const vh = +(h + 2 * pad).toFixed(6);

            if (vx < minX) minX = vx;   if (vy < minY) minY = vy;
            if (vx + vw > maxX) maxX = vx + vw;  if (vy + vh > maxY) maxY = vy + vh;
        });

        /*  Annotations (dimension lines, labels) are NOT drawn here. They are host-app
            objects — core's Annotator owns them — and meshup never imports core. The host
            takes this method over at load time and assembles the document itself: geometry
            from here, annotations from the annotator, one frame and one stylesheet around
            both (see core's modeler/SVGExporter.ts). Drawing them here as well is what gave
            the two kernels two different answers for the same drawing.

            The extents are still published: they say what the line-work spans, which is what
            a document view needs to work out the scale it can show it at. */
        const extents = (isFinite(minX)) ? [minX, minY, maxX - minX, maxY - minY] : null;

        if (!isFinite(minX)) { minX = 0; minY = 0; maxX = 1; maxY = 1; }
        const vb = `${minX} ${minY} ${maxX - minX} ${maxY - minY}`;
        // Scale-relative line weight. The divisor is chosen so that a drawing fitted to a
        // page lands around 0.25mm — a normal technical line weight — whatever the model's
        // real size, since the view scale is (page size / drawing size) and this is
        // (drawing size / 800): the two cancel.
        const drawingSize = Math.max(maxX - minX, maxY - minY) || 1;
        const strokeWidth = options?.strokeWidth ?? drawingSize / 800;
        // Dashes tied to the line weight, so hidden lines keep the same rhythm at any size.
        const dash = `${+(strokeWidth * 12).toFixed(4)} ${+(strokeWidth * 8).toFixed(4)}`;

        const style = '<style>'
            + `.line{fill:none;stroke:black;stroke-width:${+strokeWidth.toFixed(4)};`
            + 'stroke-linecap:round;stroke-linejoin:round}'
            + `.hidden{stroke:#888;stroke-dasharray:${dash}}`
            // Opaque face fills, emitted only by the 'painter' strategy. They
            // carry no stroke of their own: they exist to cover the shapes
            // drawn before them, which is that strategy's entire occlusion
            // mechanism. Paper-white rather than transparent for that reason.
            + '.fill{fill:#fff;stroke:none}'
            + '</style>';
        const dataAttrs = extents ? ` data-extents="${extents.map(n => +n.toFixed(4)).join(' ')}"` : '';

        return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb}"${dataAttrs}>${style}${paths.join('')}</svg>`;
    }


    /** All vertices of all shapes in this collection (Curve control/segment vertices,
     *  Polygon and Solid corner vertices). Vertices in the collection are passed through. */
    @sceneCarry
    vertices(): ShapeCollection<Vertex>
    {
        const verts: Array<Vertex> = [];
        this._shapes.forEach(s =>
        {
            if (s instanceof Vertex){ verts.push(s); return; }
            const sub = (s as any).vertices?.() as ShapeCollection<Vertex>|Array<Vertex>|undefined;
            if (!sub) return;
            verts.push(...(Array.isArray(sub) ? sub : sub.toArray()));
        });
        return new ShapeCollection<Vertex>(...verts);
    }

    /** Returns all start/end vertices of curves in this collection */
    curveVertices(): Array<Vertex>
    {
        const pts: Vertex[] = [];
        this._shapes.forEach(c => { pts.push((c as any).start?.(), (c as any).end?.()); });
        return pts.filter(Boolean);
    }

    @sceneCarry
    toMesh(): ShapeCollection<Solid>
    {
        const meshes = this._shapes
            .map(curve => (curve as any).toMesh?.())
            // a shape from another kernel is its own mesh (brep Shape.toMesh() returns itself)
            .filter((mesh: any) => ShapeCollection.isForeignShape(mesh) || mesh?.validate?.()) as Solid[];
        return new ShapeCollection<Solid>(...meshes);
    }


    //// CURVE-SPECIFIC ////

    /** Merge connected curves in this collection into as few Curve/CompoundCurve objects as possible. */
    combine(): ShapeCollection<Curve>
    {
        const curves = this.curves().toArray();
        if (curves.length === 0) return new ShapeCollection<Curve>();
        if (curves.length === 1) return new ShapeCollection<Curve>(curves[0]);

        const chains = this._buildChains(curves.map(c => [c]) as Curve[][]);
        const combined = chains.map(chain => this._chainToCurve(chain));
        return new ShapeCollection<Curve>(...combined);
    }

    /** Connect curves in this collection into one, bridging small gaps where needed. */
    connect(): ShapeCollection<Curve>
    {
        const combined = this.combine();

        const endpoints = combined.curves().toArray().flatMap(curve =>
        {
            const start = curve.start();
            const end   = curve.end();
            return [
                { point: start, otherPoint: end,   curve },
                { point: end,   otherPoint: start,  curve },
            ] as Array<{ point: Vertex; otherPoint: Vertex; curve: Curve } | null>;
        });

        const connectingLines: Curve[] = [];

        endpoints.forEach((curEndPoint, p) =>
        {
            if (curEndPoint === null) return;

            const closest = { endpoint: null as { point: Vertex; curve: Curve } | null, dist: Infinity, index: undefined as number | undefined };

            endpoints.forEach((ep, idx) =>
            {
                if (ep === null) return;
                if (curEndPoint.point !== ep.point && curEndPoint.otherPoint !== ep.point)
                {
                    const d1 = new Point(curEndPoint.point).distance(new Point(ep.point));
                    const d2 = new Point(curEndPoint.otherPoint).distance(new Point(ep.point));
                    if (d1 < closest.dist && d1 !== 0 && d1 < d2)
                    {
                        closest.dist = d1;
                        closest.endpoint = ep;
                        closest.index = idx;
                    }
                }
            });

            if (closest.endpoint)
            {
                connectingLines.push(Curve.Line(curEndPoint.point, closest.endpoint.point));
                if (closest.index !== undefined)
                {
                    endpoints[p] = null;
                    endpoints[closest.index] = null;
                }
            }
        });


        return new ShapeCollection<Curve>(
            ...combined.curves().toArray(),
            ...connectingLines,
        ).combine();
    }

    /**
     *  Group curves into ordered end-to-start connected chains.
     *  Tries both orientations of each candidate.
     */
    private _buildChains(chains: Array<Array<Curve>>, tolerance: number = 1e-3): Array<Array<Curve>>
    {
        const startNumChains = chains.length;
        let newChains: Array<Array<Curve>> = [];

        chains.forEach((curChain, i) =>
        {
            if (curChain.length)
            {
                if (i === 0) newChains.push(curChain);
                chains[i] = [];

                const curStart = curChain[0].start();
                const curEnd   = curChain.at(-1)!.end();

                chains.forEach((otherChain, j) =>
                {
                    if (otherChain.length === 0 || otherChain === curChain) return;

                    const otherStart = otherChain[0].start();
                    const otherEnd   = otherChain.at(-1)!.end();

                    chains[j] = [];

                    if (new Point(curStart).distance(new Point(otherStart)) <= tolerance)
                    {
                        newChains[i]?.unshift(...otherChain.map(c => c._copy().reverse()).reverse());
                    }
                    else if (new Point(curStart).distance(new Point(otherEnd)) <= tolerance)
                    {
                        newChains[i]?.unshift(...otherChain);
                    }
                    else if (new Point(curEnd).distance(new Point(otherStart)) <= tolerance)
                    {
                        newChains[i]?.push(...otherChain);
                    }
                    else if (new Point(curEnd).distance(new Point(otherEnd)) <= tolerance)
                    {
                        newChains[i]?.push(...otherChain.map(c => c._copy().reverse()).reverse());
                    }
                    else
                    {
                        newChains.push(otherChain);
                    }
                });
            }
        });

        if (newChains.length < startNumChains)
        {
            newChains = this._buildChains(newChains, tolerance);
        }
        return newChains;
    }

    /**
     *  Convert a connected chain into the simplest representation:
     *   - Single curve          → as-is
     *   - All collinear degree-1 → single Polyline
     *   - Mixed / non-linear    → CompoundCurve
     */
    private _chainToCurve(chain: Array<Curve>): Curve
    {
        if (chain.length === 1) return chain[0];
        const merged = this._mergeCollinearSegments(chain);
        if (merged.length === 1) return merged[0];
        return Curve.Compound(merged);
    }

    /**
     *  Walk a chain and merge consecutive collinear degree-1 segments into single polylines.
     */
    private _mergeCollinearSegments(chain: Array<Curve>): Array<Curve>
    {
        const TOLERANCE = 1e-6;
        const result: Curve[] = [];
        let run: Point[] = [];

        const flushRun = () =>
        {
            if (run.length >= 2) result.push(Curve.Polyline(run));
            run = [];
        };

        chain.forEach(curve =>
        {
            if (!curve.isCompound() && curve.degree() === 1)
            {
                const cps = curve.controlPoints();
                cps.slice(0, -1).forEach((segStart, k) =>
                {
                    const segEnd = cps[k + 1];
                    const dx = segEnd.x - segStart.x;
                    const dy = segEnd.y - segStart.y;
                    const dz = segEnd.z - segStart.z;
                    const len = Math.sqrt(dx * dx + dy * dy + dz * dz);
                    if (len < TOLERANCE) return;
                    const segDir = new Vector(dx / len, dy / len, dz / len);

                    if (run.length === 0)
                    {
                        run.push(segStart, segEnd);
                    }
                    else
                    {
                        const prev = run.at(-2)!;
                        const last = run.at(-1)!;
                        const px = last.x - prev.x;
                        const py = last.y - prev.y;
                        const pz = last.z - prev.z;
                        const plen = Math.sqrt(px * px + py * py + pz * pz);
                        const prevDir = plen > TOLERANCE
                            ? new Vector(px / plen, py / plen, pz / plen)
                            : segDir;

                        const cross = prevDir.copy().cross(segDir);
                        if (cross.length() < TOLERANCE)
                        {
                            run.push(segEnd);
                        }
                        else
                        {
                            flushRun();
                            run.push(segStart, segEnd);
                        }
                    }
                });
            }
            else
            {
                flushRun();
                result.push(curve);
            }
        });
        flushRun();
        return result;
    }

    //// MESH-SPECIFIC (BVH) ////

    hits(other: Solid | ShapeCollection<Solid>): Array<[Solid, Solid]>
    {
        const aList = this._solids().toArray();
        const bList = other instanceof Solid ? [other] : other._solids().toArray();
        return aList.flatMap(a => bList.filter(b => a.hits(b)).map(b => [a, b] as [Solid, Solid]));
    }

    raycast(
        origin: [number, number, number],
        direction: [number, number, number],
        maxDist = Infinity,
        all = true,
    ): Array<{ mesh: Solid; hit: RaycastHit }> | { mesh: Solid; hit: RaycastHit } | null
    {
        const results = this._solids().toArray()
            .map(mesh => ({ mesh, hit: mesh.raycast(origin, direction, maxDist, false) }))
            .filter((r): r is { mesh: Solid; hit: RaycastHit } => r.hit !== null)
            .sort((a, b) => a.hit.distance - b.hit.distance);
        if (all) return results;
        return results[0] ?? null;
    }

    distanceTo(other: Solid | ShapeCollection<Solid>): number
    {
        const aList = this._solids().toArray();
        const bList = other instanceof Solid ? [other] : other._solids().toArray();
        return aList.reduce((minSoFar, a) =>
        {
            if (minSoFar === 0) return 0;
            return bList.reduce((m, b) => { if (m === 0) return 0; return Math.min(m, a.distanceTo(b)); }, minSoFar);
        }, Infinity);
    }

    closestPair(other: ShapeCollection<Solid>): { mesh1: Solid; mesh2: Solid; distance: number } | null
    {
        const aList = this._solids().toArray();
        const bList = other._solids().toArray();
        if (!aList.length || !bList.length) return null;
        return aList.flatMap(a => bList.map(b => ({ mesh1: a, mesh2: b, distance: a.distanceTo(b) })))
            .reduce((best, pair) => best === null || pair.distance < best.distance ? pair : best, null as { mesh1: Solid; mesh2: Solid; distance: number } | null);
    }

    _projectEdges(_options: ProjectEdgeOptions): void
    {
        throw new Error('ShapeCollection::_projectEdges(): not yet implemented');
    }

    //// PATTERNS ////

    /** Copy this collection count times in a line along direction with spacing */
    row(count: number, spacing: number = 10, direction: PointLike | Axis = 'x'): ShapeCollection<S>
    {
        if(!Point.isPointLike(direction)){ throw new Error(`ShapeCollection::row(): Invalid direction: ${direction}`); }
        
        const dirVec = Vector.from(direction).normalize();
        const bbox = this.bbox();
        if(!bbox){ throw new Error(`ShapeCollection::row(): Cannot determine bounding box of an empty collection.`); }
        const offsetSize = new Vector(bbox.width(), bbox.depth(), bbox.height())
                                    .scale(dirVec)
                                    .length();

        const result = new ShapeCollection<S>();

        new Array(count).fill(null).forEach((_, i) =>
        {
            const s = (i === 0) ? this : this.copy();
            result.add(s.move(dirVec.copy().scale(i * (offsetSize + spacing))));
        });

        return result;
    }

    /** Copy this collection in a 3D grid, spaced uniformly or per axis.
     *
     *  Counts are floored and clamped to at least 1: `grid(4, 3, 0)` reads as "a flat 4x3
     *  grid in XY", not "no copies at all" - a zero count on the unused axis used to return
     *  an empty collection, so nothing showed up in the scene.
     *
     *  `spacing` is the distance between copy ORIGINS (unlike row(), where it is the gap
     *  between bounding boxes). The shapes of this collection form the cell at [0,0,0]
     *  themselves (like row()), so the scene never gets a duplicate set on top of them. */
    grid(cx: number = 2, cy: number = 2, cz: number = 1, spacing: number | PointLike = 10): ShapeCollection<S>
    {
        const [nx, ny, nz] = gridCounts([cx, cy, cz], `${this.constructor.name}::grid()`);

        const spacingPoint = typeof spacing === 'number'
            ? [spacing, spacing, spacing] as [number, number, number]
            : Point.from(spacing).toArray() as [number, number, number]
        const result = new ShapeCollection<S>();
        for (let iz = 0; iz < nz; iz++)
        for (let iy = 0; iy < ny; iy++)
        for (let ix = 0; ix < nx; ix++)
        {
            const cell = (ix === 0 && iy === 0 && iz === 0) ? this : this.copy();
            cell.translate(
                ix * spacingPoint[0],
                iy * spacingPoint[1],
                iz * spacingPoint[2],
            );
            // Add the raw shapes: a named source collection handed to add() as a collection
            // would be tagged as a group, which the (unnamed) copies of it never are.
            result.add(cell.toArray());
        }
        return result;
    }

    replicate(num: number, transform: (collection: ShapeCollection<S>, index: number, prev: ShapeCollection<S> | undefined) => ShapeCollection<S>): ShapeCollection<S>
    {
        const { shapes } = Array.from({ length: num }, (_, i) => i).reduce<{ shapes: S[]; prev: ShapeCollection<S> | undefined }>(
            ({ shapes, prev }, i) =>
            {
                const transformed = transform(this.copy(), i, prev);
                return { shapes: [...shapes, ...transformed.toArray()], prev: transformed };
            },
            { shapes: [], prev: undefined }
        );
        return new ShapeCollection<S>(...shapes);
    }

    //// HLR POST-PROCESSING ////

    /**
     * For every pair of touching axis-aligned cuboid meshes in `meshes`,
     * compute the perimeter of their shared face analytically and append
     * each visible perimeter edge to the `iso`/`elev` projection's 'visible'
     * group. Bypasses the HLR ray-cast for these edges, eliminating the
     * cross-mesh clip-discretisation noise that produced dangling/missing
     * contact-perimeter polylines.
     *
     * Visibility per edge is decided the same way the Rust HLR's
     * `should_keep_edge` decides it: silhouette (one adjacent face front-,
     * the other back-facing) is always visible; both-front-facing feature
     * edges (90° between adjacent cuboid faces always passes the typical
     * `featureAngle` threshold) are visible too; both-back-facing edges sit
     * behind the solid and are skipped.
     *
     * Only triggers for meshes whose `isCuboid()` is true AND whose bboxes
     * touch on exactly one axis (a face contact, not an edge or corner
     * contact). Non-axis-aligned cuboids fall back to plain HLR — this is
     * the fast common path that covers the user's beam-grid case.
     */
    static _addCuboidContactPerimeters(
        iso: ShapeCollection<any>,
        meshes: Solid[],
        viewDir: Vector,
        planeNormal: Vector,
        featureAngle: number,
    ): void
    {
        const TOL = 1e-3;
        const FEATURE_THRESH_RAD = Math.max(featureAngle, 0) * Math.PI / 180;
        const SIN_THRESH = Math.sin(FEATURE_THRESH_RAD);
        const AXES: Array<'x'|'y'|'z'> = ['x', 'y', 'z'];

        // Cache isCuboid() + bbox(); cuboid detection tessellates.
        const isCube = meshes.map(m => typeof (m as any).isCuboid === 'function'
            ? (m as any).isCuboid()
            : false);
        const bboxes = meshes.map(m => m.bbox());

        const projectToPlane = (x: number, y: number, z: number): Point =>
        {
            const d = x * planeNormal.x + y * planeNormal.y + z * planeNormal.z;
            return new Point(x - d * planeNormal.x,
                             y - d * planeNormal.y,
                             z - d * planeNormal.z);
        };

        const isVisibleEdge = (n0: Vector, n1: Vector): boolean =>
        {
            const d0 = n0.x * viewDir.x + n0.y * viewDir.y + n0.z * viewDir.z;
            const d1 = n1.x * viewDir.x + n1.y * viewDir.y + n1.z * viewDir.z;
            // Silhouette: front+back pair → always visible.
            if (d0 * d1 < 0) return true;
            // Both back-facing: edge is behind the solid → hidden.
            if (d0 <= 0 && d1 <= 0) return false;
            // Both front-facing: visible only if it's a genuine feature
            // edge (adjacent face normals make an angle > featureAngle).
            const cross = Math.hypot(
                n0.y * n1.z - n0.z * n1.y,
                n0.z * n1.x - n0.x * n1.z,
                n0.x * n1.y - n0.y * n1.x);
            return cross > SIN_THRESH;
        };

        const addPolyline = (a: Point, b: Point) =>
        {
            const line = Curve.Line([a.x, a.y, a.z], [b.x, b.y, b.z]);
            iso.addGroup('visible', line as any);
        };

        for (let i = 0; i < meshes.length; i++)
        {
            const a = bboxes[i];
            if (!a || !isCube[i]) continue;

            for (let j = i + 1; j < meshes.length; j++)
            {
                const b = bboxes[j];
                if (!b || !isCube[j]) continue;
                if (a.distance(b) > TOL) continue;

                // Find the axis where the two bboxes touch on a face, plus
                // the sign — `+1` means a.max[t] == b.min[t], `-1` the reverse.
                let touchAxis: 'x'|'y'|'z'|null = null;
                let touchPlane = 0;
                let aOutwardSign: 1 | -1 = 1;
                for (const t of AXES)
                {
                    if (Math.abs((a as any)['max' + t.toUpperCase()]() - (b as any)['min' + t.toUpperCase()]()) < TOL)
                    {
                        touchAxis = t;
                        touchPlane = (a as any)['max' + t.toUpperCase()]();
                        aOutwardSign = 1;
                        break;
                    }
                    if (Math.abs((a as any)['min' + t.toUpperCase()]() - (b as any)['max' + t.toUpperCase()]()) < TOL)
                    {
                        touchAxis = t;
                        touchPlane = (a as any)['min' + t.toUpperCase()]();
                        aOutwardSign = -1;
                        break;
                    }
                }
                if (!touchAxis) continue; // edge/corner contact, not face — skip

                const others = AXES.filter(x => x !== touchAxis) as Array<'x'|'y'|'z'>;
                const u = others[0];
                const v = others[1];

                const aMinU = (a as any)['min' + u.toUpperCase()]();
                const aMaxU = (a as any)['max' + u.toUpperCase()]();
                const bMinU = (b as any)['min' + u.toUpperCase()]();
                const bMaxU = (b as any)['max' + u.toUpperCase()]();
                const aMinV = (a as any)['min' + v.toUpperCase()]();
                const aMaxV = (a as any)['max' + v.toUpperCase()]();
                const bMinV = (b as any)['min' + v.toUpperCase()]();
                const bMaxV = (b as any)['max' + v.toUpperCase()]();

                const cMinU = Math.max(aMinU, bMinU);
                const cMaxU = Math.min(aMaxU, bMaxU);
                const cMinV = Math.max(aMinV, bMinV);
                const cMaxV = Math.min(aMaxV, bMaxV);
                if (cMaxU - cMinU <= TOL || cMaxV - cMinV <= TOL) continue; // degenerate

                // Build the contact face's outward normal on A's side
                // (points toward B). Use that to classify each perimeter
                // edge: each is between A's contact face and an A side face.
                const makeAxisN = (axis: 'x'|'y'|'z', sign: 1 | -1): Vector =>
                    new Vector(axis === 'x' ? sign : 0,
                               axis === 'y' ? sign : 0,
                               axis === 'z' ? sign : 0);
                const nT = makeAxisN(touchAxis, aOutwardSign);

                const point = (uVal: number, vVal: number): Point =>
                {
                    const coords: Record<string, number> = { x: 0, y: 0, z: 0 };
                    coords[touchAxis!] = touchPlane;
                    coords[u] = uVal;
                    coords[v] = vVal;
                    return projectToPlane(coords.x, coords.y, coords.z);
                };

                // 4 perimeter edges of the contact rectangle. For each,
                // determine the OTHER adjacent face normal (apart from nT)
                // from A's perspective so visibility can be classified.
                const edges: Array<{ a: Point; b: Point; nSide: Vector }> = [
                    // along u at v=cMinV → adjacent to A's -v face
                    { a: point(cMinU, cMinV), b: point(cMaxU, cMinV),
                      nSide: makeAxisN(v, cMinV === aMinV ? -1 : 1) },
                    // along u at v=cMaxV → adjacent to A's +v face
                    { a: point(cMinU, cMaxV), b: point(cMaxU, cMaxV),
                      nSide: makeAxisN(v, cMaxV === aMaxV ? 1 : -1) },
                    // along v at u=cMinU → adjacent to A's -u face
                    { a: point(cMinU, cMinV), b: point(cMinU, cMaxV),
                      nSide: makeAxisN(u, cMinU === aMinU ? -1 : 1) },
                    // along v at u=cMaxU → adjacent to A's +u face
                    { a: point(cMaxU, cMinV), b: point(cMaxU, cMaxV),
                      nSide: makeAxisN(u, cMaxU === aMaxU ? 1 : -1) },
                ];

                edges.forEach(e =>
                {
                    if (isVisibleEdge(nT, e.nSide)) addPolyline(e.a, e.b);
                });
            }
        }
    }

    //// EXPORT ////

    toString(): string
    {
        return `<ShapeCollection shapes="${this._shapes.length}"${(Array.from(this._groups.keys()).length > 0) ? ' groups="' + Array.from(this._groups.keys()).join(',') + '"' : ''} types="${[...new Set(this._shapes.map(s => s.type))].join(',')}">`;
    }

    async toGLTF(up: Axis = 'z'): Promise<string>
    {
        const builder = new GLTFBuilder(up, 'scene');
        this._shapes.forEach((shape, i) => builder.add(shape as any, `shape_${i}`));
        if (builder.isEmpty()) console.warn('ShapeCollection::toGLTF(): No exportable shapes found.');
        return builder.applyExtensions().toGLTF();
    }

    async toGLB(up: Axis = 'z'): Promise<Uint8Array>
    {
        const builder = new GLTFBuilder(up, 'scene');
        this._shapes.forEach((shape, i) => builder.add(shape as any, `shape_${i}`));
        if (builder.isEmpty()) console.warn('ShapeCollection::toGLB(): No exportable shapes found.');
        return builder.applyExtensions().toGLB();
    }

    toArray(): Array<S> 
    { 
        return this.shapes(); 
    }
}
