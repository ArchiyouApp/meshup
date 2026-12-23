/**
 *  Shape.ts
 *
 *  Abstract base class for all geometry types in Meshup (Solid, Curve, Polygon, Vertex).
 *
 *  Provides:
 *    - id()           — UUID for this instance
 *    - type()         — 'Solid' | 'Curve' | 'Polygon' | 'Vertex', implemented by each subclass
 *    - subtype()      — finer classification, implemented by each subclass
 *    - Shape.isShape() — type guard
 *    - Common transforms: translate, move, rotate, scale, mirror, copy (abstract)
 *    - Delegate shorthands: move, moveX/Y/Z, rotateX/Y/Z (concrete, call abstract translate/rotateAround)
 */

import { Style } from './Style';
import { SceneNode } from './SceneNode';
import { activeLayerOf } from './sceneDecorators';
import { Bbox } from './Bbox';

import type { PointLike, Axis } from './types';
import { isPointLike, isSolidType } from './types';
import type { ShapeCollection } from './ShapeCollection';
import type { Curve } from './Curve';
import { Point } from './Point';

import { uuid, nodeToString, moveUntilTouching } from './utils';

/** Anything align()/alignTo() can be aimed at: a Shape, a ShapeCollection (both have a
 *  bbox()), or a bare point (treated as a zero-size bbox at that location). */
export type AlignTarget = Shape | ShapeCollection<any> | Point | PointLike;

export abstract class Shape
{
    private _id: string;
    abstract readonly type: 'Curve' | 'Solid' | 'Polygon' | 'Vertex';
    _node: SceneNode | null = null;
    style: Style = new Style();
    metadata: Record<string, any> = {};

    /** Opaque back-reference to the host modeler (set by the app when a shape is adopted
     *  into a scene). meshup only carries and propagates it — it NEVER calls into it; the
     *  host uses it to reach app modules (annotator/materials/…) from any shape. */
    _modeler: any = null;
    /** Assigned material name (see the host's materials module). Set via `.material('wood')`. */
    _material?: string;
    /** What this shape is as a part of a build, set by the host's products module. Opaque to
     *  meshup: it only carries it to a copy, so a copied stud is still a stud. */
    _product?: unknown;
    /** True when this shape's name was inherited from a copy() source; the host auto-namer
     *  may then rename it after the variable it is assigned to. */
    _nameInherited?: boolean;
    /** Serial id: the order in which this shape entered the scene, stamped once on adoption
     *  by SceneNode.setShape() from the provider the host installed on the scene root. 0
     *  means never adopted (a detached or tmp() shape, or a bare meshup scene with no host).
     *
     *  Unlike `_id` — a fresh uuid on every run — this is reproducible: the same script with
     *  the same params, kernel and meshup version numbers its shapes identically. It is NOT
     *  reproducible across a change that adds or removes a shape, which shifts every sid
     *  adopted after it, so it complements the scene path for cross-run identity rather than
     *  replacing it. */
    _sid: number = 0;
    /** The sid of the shape this one was copied from, when it is a copy. Provenance only —
     *  a copy always earns its own `_sid`. */
    _sidFrom?: number;
    /** Sticky flag set by `tmp()`: while true, scene decorators and copy() do no scene
     *  bookkeeping for this shape and mark any shape derived from it `tmp()` too. */
    _suppressScene?: boolean;
    /** The scene root this shape belongs to, kept even while the shape is detached (`_node`
     *  null). Sub-shape accessors (segments/start/vertices/…) hand back fresh, unattached
     *  shapes; carrying the root is what lets a later scene op on such a shape still resolve
     *  the active layer. Cleared by removeFromScene() — a shape taken out of the scene must
     *  not find its way back in. */
    _scene: SceneNode | null = null;

    constructor()
    {
        this._id = uuid();
    }

    inner():any
    {
        throw new Error('Shape::inner(): method not implemented for base Shape class.');
    }

    /** Annotations (dimension lines, labels) linked to this Shape by the host app.
     *  meshup itself never reads these — it only keeps the two-sided link intact. */
    _annotations: Array<any> = [];

    /** Link annotation(s) to this Shape (host-app side of the two-sided annotation link) */
    addAnnotations(annotations: any|Array<any>): this
    {
        // NOTE: several from()-constructors use Object.create and skip field initializers
        if (!this._annotations){ this._annotations = []; }
        const list = Array.isArray(annotations) ? annotations : [annotations];
        list.forEach(a => { if (a && !this._annotations.includes(a)) this._annotations.push(a); });
        return this;
    }

    /** Annotations linked to this Shape */
    annotations(): Array<any>
    {
        return this._annotations ?? [];
    }

     //// ABSTRACT: implemented by subclasses ////

    abstract is2D(): boolean;
    abstract bbox(): Bbox | undefined;

    abstract translate(px: PointLike | number, dy?: number, dz?: number): this;
    abstract rotate(angleDeg: number, axis?: Axis | PointLike, pivot?: PointLike): this;
    abstract rotateAround(angleDeg: number, axis: Axis | PointLike, pivot?: PointLike): this;
    abstract rotateQuaternion(wOrObj: number | { w: number; x: number; y: number; z: number }, x?: number, y?: number, z?: number): this;
    abstract scale(factor: number | PointLike, origin?: PointLike): this;
    abstract mirror(dir: Axis | PointLike, pos?: PointLike): this;
    abstract mirrorX(x?: number): this;
    abstract mirrorY(y?: number): this;
    abstract mirrorZ(z?: number): this;

    /** Pure kernel clone — never touches the scene graph. Implemented by each subclass.
     *  Use this for throwaway/internal copies inside kernel operations. */
    abstract _copy(): this;

    /** Public copy. Clones via `_copy()`, then — unless this shape is `tmp()` — adds the
     *  clone to the active layer. `copy()` means "give me a new shape", and new shapes render:
     *  the clone is attached whenever a layer is reachable, which includes copying a DETACHED
     *  but scene-derived shape (`curve.segments().first().copy()`) via the carried `_scene`.
     *  The clone inherits the opaque `_modeler` and is flagged `_nameInherited` so the host
     *  auto-namer can rename it after its variable.
     *
     *  Inside kernel operations use `_copy()` instead — it is the pure clone and never touches
     *  the scene. Do NOT reach for `tmp()` there: `_suppressScene` is sticky and propagates to
     *  every derived shape, so a tmp'd internal copy would suppress the real result too. */
    copy(): this
    {
        const c = this._copy();   // _copy() carries _sidFrom; the clone earns its own sid on adoption
        c._modeler = this._modeler;
        c._scene = this._node?.root() ?? this._scene;
        c._nameInherited = true;
        c._material = this._material;
        c._product = this._product;

        if (this._suppressScene)
        {
            c._suppressScene = true;
            return c;
        }

        const layer = activeLayerOf(this);
        if (layer) (layer as SceneNode).addShape(c as any);
        return c;
    }

    abstract length(): number | undefined;
    abstract area(): number | undefined;
    abstract volume(): number | undefined;


    //// IDENTITY ////

    id(): string
    {
        return this._id;
    }

    /** Serial id: the order this shape entered the scene, or 0 if it never did. See `_sid`. */
    sid(): number
    {
        return this._sid;
    }

    /** Carry provenance from the source of a clone. The clone keeps sid 0 until it is
     *  adopted, where it earns its own — this only records where it came from. */
    _inheritSid(from: { _sid?: number, _sidFrom?: number }): this
    {
        this._sidFrom = from._sid || from._sidFrom;
        return this;
    }

    /** Overwrite this shape's id. Ids are minted per construction, so a shape rebuilt from
     *  a saved document would otherwise come back with a fresh uuid and lose every reference
     *  to it (scene links, host selection, undo entries). Deserialisers call this to restore
     *  identity; nothing else should. */
    setId(id: string): this
    {
        this._id = id;
        return this;
    }

    node(): SceneNode | null
    {
        return this._node;
    }

    //// SCENE MEMBERSHIP ////

    /** Add this shape to the scene, under the active layer of the scene it is bound to.
     *  Clears the sticky `tmp()` flag — `addToScene()` is the documented way back in.
     *
     *  `scene` may be given explicitly (the usual case for a host that owns a root and is
     *  adding a freshly built, never-attached shape); otherwise the shape's own node/carried
     *  root is used. Returns `this` even when no scene is reachable, so it stays chainable. */
    addToScene(name?: string, scene?: SceneNode): this
    {
        this._suppressScene = false;
        if (name !== undefined) this.name(name);

        if (scene) this._scene = scene;

        // Active layer when the root tracks one, else the root itself — a scene without any
        // layer set up must still accept shapes, or addToScene() would silently do nothing.
        const root = scene ?? this._node?.root() ?? this._scene ?? null;
        const layer = activeLayerOf(this) ?? root;
        if (layer) (layer as SceneNode).addShape(this as any);

        return this;
    }

    /** Remove this shape from the scene (detaches its SceneNode). Returns `this`. */
    removeFromScene(): this
    {
        this._node?.detach();
        this._node = null;
        this._scene = null;
        return this;
    }

    /** Mark this shape as temporary: detach it from the scene AND set a sticky
     *  `_suppressScene` flag so that every subsequent scene op (copy/extrude/split/…) on it
     *  is a no-op and every shape derived from it is `tmp()` too. Ideal for building helper
     *  geometry inside advanced methods. `addToScene()` (host) clears the flag. Returns `this`. */
    tmp(): this
    {
        this._suppressScene = true;
        return this.removeFromScene();
    }

    //// SHAPECOLLECTION API ////

    /** The first shape of a single Shape is the Shape itself.
     *
     *  Ops that MAY split — `cutoffBy()`, `difference()`, `intersections()` — answer with one
     *  Shape or with a ShapeCollection depending on the geometry, and a script cannot know which
     *  in advance. `first()` lets the same line read either: `post.cutoffBy(diagonal).first()`.
     *  brep's Shape carries the same method for the same reason. */
    first(): this
    {
        return this;
    }

    //// CLASSIFICATION ////

    /** True for curve-like shapes: mesh Curve (brep Edge/Wire once wired). */
    isCurve(): boolean
    {
        const t = this.type as string;
        return t === 'Curve' || t === 'Edge' || t === 'Wire';
    }

    /** Whether this Shape has extent along all three axes — the complement of is2D(), which
     *  Solid and Curve each define from their bbox. Kept on the base class because callers
     *  outside meshup (the host annotator deciding which way to offset a dimension line) ask
     *  any Shape, and a missing method there is a crash, not a `false`. */
    is3D(): boolean
    {
        return !(this as any).is2D?.();
    }

    /** True for solid-like shapes: a Solid ('Mesh' is its type from before the rename), or a
     *  brep Shell. */
    isSolid(): boolean
    {
        const t = this.type as string;
        return isSolidType(t) || t === 'Shell';
    }

    get shapeKind(): 'closed' | 'linear'
    {
        return this.isCurve() ? 'linear' : 'closed';
    }

    /** Get or set a name for this shape (stored in metadata).
     *  - Called with a string: sets the name and returns this (chainable).
     *  - Called with no arguments: returns the current name or undefined.
     */
    name(n: string): this;
    name(): string | undefined;
    name(n?: string): this | string | undefined
    {
        if (n !== undefined)
        {
            this.metadata.name = n;
            // Keep the scene node label in sync so the scenegraph/viewer show the name.
            if (this._node) this._node.name = n;
            // An explicit / auto-assigned name is authoritative: clear the inherited flag.
            this._nameInherited = false;
            return this;
        }
        return this.metadata.name as string | undefined;
    }

    /** The name a flattened copy of this shape goes by: its own with 'Flat' after it (purlin →
     *  purlinFlat), once. Undefined when this shape has no name. */
    _flatName(): string | undefined
    {
        const name = this.name();
        return name ? (name.endsWith('Flat') ? name : `${name}Flat`) : undefined;
    }

    /** Give `flat`, what flattening this shape made, its name (see _flatName): inherited, as a
     *  copy's is, so `x = shape.flatten()` is still named after its variable */
    _nameFlat(flat: Shape): void
    {
        const name = this._flatName();
        if (!name) return;
        flat.name(name);
        flat._nameInherited = true;
    }

    subtype(): string|null 
    { 
        return (this.metadata?.subtype as string) ?? null;
    } 

    /** Implement this and ShapeCollection allows it */
    isShapeClass(): boolean
    {
        return true;
    }

    /** A single Shape is no ShapeCollection. Both answer this, so a script can ask it of the
     *  result of an operation that gives either: intersection(), difference(), select(). */
    isShapeCollection(): boolean
    {
        return false;
    }

    //// TYPE GUARD ////

    static isShape(o: unknown): o is Shape
    {
        return o instanceof Shape;
    }

    static isShapeCollection(o: unknown): o is ShapeCollection
    {
        return false;
    }

    //// TRANSFORM SHORTHANDS ////

    move(px: PointLike | number, dy?: number, dz?: number): this
    {
        return this.translate(px, dy, dz);
    }

    /** Move this shape along `direction` until it touches `other`, or stops `gap` short of it.
     *
     *  It meets the true shape, not its bbox: a lath pushed up under a tilted seat ends against the
     *  seat's underside, a bar slid toward a leaning board ends against the board. So a part can be
     *  placed against another without working out the angles and offsets yourself.
     *
     *  `direction` is a vector or one of 'up', 'down', 'left', 'right', 'front', 'back' (front is
     *  -y, back +y). It throws when moving that way never touches `other` (they pass each other,
     *  or `other` is behind); a shape that already touches stays where it is. `other` may be a
     *  shape or a collection: it stops at the first one it touches.
     *
     *  @example
     *    seat = box(500, 450, 15).rotateX(-12).moveZ(400)
     *    bar = box(560, 30, 30).move(0, -150, 0).moveUntil(seat, 'up')   // under the seat's front
     *    floor = box(1000, 1000, 10)
     *    shelf = box(600, 300, 18).moveZ(500).moveUntil(floor, 'down', 5) // 5 above the floor
     */
    moveUntil(other: Shape | ShapeCollection<any>, direction: string | PointLike, gap: number = 0): this
    {
        const dir = typeof direction === 'string' ? direction : Point.from(direction).toArray() as [number, number, number];
        moveUntilTouching(this, other, dir, gap, () => Shape.distanceBetween(this, other), `${this.constructor.name.replace(/^_/, '')}.moveUntil()`);
        return this;
    }

    /** Distance from a shape to a shape or to the nearest member of a collection: 0 when touching.
     *  @internal */
    static distanceBetween(shape: Shape | ShapeCollection<any>, other: Shape | ShapeCollection<any>): number
    {
        const items = (s: any) => (typeof s?.toArray === 'function' ? s.toArray() : [s]) as Array<any>;
        return Math.min(...items(shape).flatMap(a => items(other).map(b =>
        {
            if (typeof a.distance !== 'function') { throw new Error(`moveUntil(): a ${a.constructor?.name} cannot measure its distance`); }
            return a.distance(b);
        })));
    }

    moveX(dx: number): this { return this.translate(dx, 0, 0); }
    moveY(dy: number): this { return this.translate(0, dy, 0); }
    moveZ(dz: number): this { return this.translate(0, 0, dz); }

    /** Move this shape so its bbox centre lands on `target` */
    moveTo(target: PointLike | number, py?: number, pz?: number): this
    {
        const bb = this.bbox();
        if (!bb) return this;
        const c = bb.center();
        const t = Point.from(target as PointLike, py, pz);
        return this.translate(t.x - c.x, t.y - c.y, t.z - c.z);
    }

    moveToX(x: number): this { const bb = this.bbox(); return bb ? this.translate(x - bb.center().x, 0, 0) : this; }
    moveToY(y: number): this { const bb = this.bbox(); return bb ? this.translate(0, y - bb.center().y, 0) : this; }
    moveToZ(z: number): this { const bb = this.bbox(); return bb ? this.translate(0, 0, z - bb.center().z) : this; }

    rotateX(angleDeg: number, pivot?: PointLike): this { return this.rotateAround(angleDeg, 'x', pivot); }
    rotateY(angleDeg: number, pivot?: PointLike): this { return this.rotateAround(angleDeg, 'y', pivot); }
    rotateZ(angleDeg: number, pivot?: PointLike): this { return this.rotateAround(angleDeg, 'z', pivot); }

    //// ALIGNMENT ////

    /** Translate this shape so that the `pivot` point on its own bbox coincides with
     *  the `alignment` point on `other`'s bbox.
     *
     *  Both `pivot` and `alignment` accept:
     *  - A keyword string combining any of: left, right, front, back, top, bottom
     *    (unspecified axes default to the centre of that axis)
     *  - 'start' or 'end' on a Curve: its end points instead of a bbox point
     *  - A PointLike [x%, y%, z%] where 0 = min-side and 1 = max-side
     *
     *  `other` may be a Shape, a Point, or a raw PointLike; a point is treated as a
     *  zero-size bbox at that location (as if it were a Vertex).
     *
     *  @example
     *    box.align(shelf, 'bottom', 'top')  // sits box on top of shelf
     *    box.align(other, 'center', 'center') // centres box on other
     *    box.align(curve.middle(), 'lefttop') // align to a bare point
     *    edge.align(point, 'end')           // puts the end of edge on point
     */
    align(other: AlignTarget, pivot: string | PointLike = 'center', alignment: string | PointLike = 'center'): this
    {
        const fromPos = Shape.alignPointOf(this, pivot);
        const toPos   = Shape.alignPointOf(other, alignment);
        if (!fromPos || !toPos) return this;

        return this.translate(toPos.x - fromPos.x, toPos.y - fromPos.y, toPos.z - fromPos.z);
    }

    /** Alias for align() */
    alignTo(other: AlignTarget, pivot: string | PointLike = 'center', alignment: string | PointLike = 'center'): this
    {
        return this.align(other, pivot, alignment);
    }

    /** Bbox of anything an alignment can target: a Shape, a ShapeCollection, or a bare point.
     *  A Point / PointLike behaves like a Vertex: a zero-size bbox at that location. */
    static bboxOf(target: AlignTarget): Bbox | undefined
    {
        if (typeof (target as { bbox?: unknown })?.bbox === 'function')
        {
            return (target as { bbox(): Bbox | undefined }).bbox();
        }
        const p = new Point(target as Point | PointLike);
        return new Bbox([p.x, p.y, p.z], [p.x, p.y, p.z]);
    }

    /** Resolve an alignment spec on anything align() can target: 'start'/'end' on a Curve
     *  are its end points, any other spec a point on the target's bbox (see bboxPointOf). */
    static alignPointOf(target: AlignTarget, spec: string | PointLike): Point | undefined
    {
        if ((spec === 'start' || spec === 'end') && (target as Shape)?.type === 'Curve')
        {
            return (target as Curve)[spec]().toPoint();
        }
        const bb = Shape.bboxOf(target);
        return bb ? Shape.bboxPointOf(bb, spec) : undefined;
    }

    /** Resolve an alignment spec — a corner keyword ('lefttop') or a [x%, y%, z%] triple —
     *  to a world-space Point on `bb`. */
    static bboxPointOf(bb: Bbox, spec: string | PointLike): Point
    {
        return isPointLike(spec) ? Shape.bboxPercToPoint(bb, spec) : bb.corner(spec as string);
    }

    /** Resolve a [x%, y%, z%] percentage triple to a world-space Point within `bb`. */
    static bboxPercToPoint(bb: Bbox, perc: PointLike): Point
    {
        const p = new Point(perc);
        return new Point(
            bb.minX() + p.x * bb.width(),
            bb.minY() + p.y * bb.depth(),
            bb.minZ() + p.z * bb.height(),
        );
    }

    //// STYLING ////

    color(color: number | string, g?: number, b?: number): this
    {
        if (typeof color === 'number' && typeof g === 'number' && typeof b === 'number')
        {
            this.style.color = [color, g, b];
        }
        else
        {
            this.style.color = color as string;
        }
        return this;
    }

    opacity(opacity: number): this
    {
        this.style.opacity = opacity;
        return this;
    }

    alpha(a: number): this { return this.opacity(a); }

    /** Say what this shape is, for drawings: `stud.addClass('wood')`. A drawing writes the
     *  classes on its line work, and the styler draws them (`styler.set('cut.wood', { weight: 0.5 })`).
     *  Classes travel to the sections and elevations made of the shape. */
    addClass(...names: string[]): this
    {
        this.style.addClass(...names);
        return this;
    }

    removeClass(...names: string[]): this
    {
        this.style.removeClass(...names);
        return this;
    }

    /** The classes of this shape (see {@link addClass}). Those of its layers are added when it is drawn. */
    classes(): string[]
    {
        return this.style.classes;
    }

    hasClass(name: string): boolean
    {
        return this.style.hasClass(name);
    }

    /**
     * Line width in SCREEN PIXELS — not model units.
     *
     * It travels to the viewer as `BENTLEY_materials_line_style.width` and becomes a pixel
     * `linewidth` on the fat-line material, so a line keeps the same apparent weight however
     * far you zoom. `thickness(4)` is four pixels, not four millimetres.
     */
    strokeWidth(width: number): this
    {
        this.style.strokeWidth = width;
        return this;
    }

    /** Alias for `strokeWidth()`. Reads more naturally for a curve. Screen pixels. */
    thickness(width: number): this { return this.strokeWidth(width); }

    hide(): this
    {
        this.style.visible = false;
        return this;
    }

    show(): this
    {
        this.style.visible = true;
        return this;
    }

    /** Drop every style set on this Shape, back to the defaults.
     *
     *  A fresh {@link Style} rather than a cleared one, so the "explicitly set"
     *  bookkeeping resets too: after this the Shape contributes nothing of its
     *  own to the scene's style cascade, exactly as if it had never been styled.
     *  That is the difference between this and setting the properties back to
     *  their default values by hand, which would keep overriding a parent.
     */
    resetStyle(): this
    {
        this.style = new Style();
        return this;
    }

    //// SELECTING ////

    select(_what: string)
    {
        throw new Error('select() method not implemented for base Shape class.');
    }

    //// OUTPUT ////

    toString(): string
    {
        return `<Shape id=${this.id()} type=${this.type} subtype=${this.subtype()} ${this.nodeString()}>`;
    }

    /** Scene membership of this Shape, as shown by every toString(): the node holding it,
     *  or that it is not in the scene at all. */
    nodeString(): string
    {
        return nodeToString(this._node);
    }

    async toGLB(up: Axis = 'z'): Promise<Uint8Array|undefined>
    {
        throw new Error('toGLB() method not implemented for base Shape class.');
    }

    async toGLTF(up: Axis = 'z'): Promise<string|undefined>
    {
        throw new Error('toGLTF() method not implemented for base Shape class.');
    }

    toSVG(): string
    {
        throw new Error('toSVG() method not implemented for base Shape class.');
    }
}
