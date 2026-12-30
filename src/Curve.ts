/**
 *  Curve.ts
 *   wrapper around hypercurve
 * 
 */

import { ANGLE_COMPARE_TOLERANCE, BASE_PLANE_NAME_TO_PLANE, TOLERANCE, ISOMETRY_CAM_DEFAULT } from './constants';
import { getQuality } from './quality';

import { SketchJs, Curve3DJs } from "./wasm/meshup";

import { ShapeCollection, getCsgrs, Solid, Importer } from './index';
import { meshFromFaces } from './Solid'; // used at call time only, so the import cycle is harmless
import { Shape } from './Shape';
import type { SceneNode } from './SceneNode';
import { sceneReplace, sceneAdd, sceneUpdate, sceneCarry, sceneReplaceOrKeep, sceneLayer } from './sceneDecorators';
import type { CsgrsModule, PointLike, Axis, BasePlane, CurveCornerSelection, OrientationXY, HlrStrategy,
    ProjectionOptions, SpanParams, SpanEllipse, SpanPoint, CurveData, PointData, AxisDirection, RowFillDistribute } from './types';
import { isPointLike, isBasePlane, isAxis, resolveProjectionArgs } from './types'
import { Point } from './Point';
import { Vector } from './Vector';
import { Vertex } from './Vertex';
import { Bbox } from './Bbox';
import { OBbox } from './OBbox';
import { Polygon } from './Polygon';
import { Style } from './Style';

import { rad, shortestArcAxisAngle, primaryOrthoXYAngle, gridCounts, rowFillOffsets } from "./utils";
import { GLTFBuilder } from './GLTFBuilder';
import { Selector } from './Selector';
import { alignShapeByPoints } from './alignByPoints';
import type { AlignPoints } from './alignByPoints';


/** Chord tolerance used when locating perpendicular feet.
 *
 *  Much finer than the kernel's display tolerance, because this search needs more from the
 *  polyline than looking right: a candidate foot is accepted only when the connector meets the
 *  *segment direction* within PERPENDICULAR_ANGLE_TOLERANCE (~1°), and a chord's direction
 *  differs from the curve's true tangent by roughly the angle the curve turns across it. Sample
 *  a curve too coarsely and every genuine foot is thrown out as if it were a corner — the chord
 *  it was found on simply does not point where the curve does. At this tolerance the kernel
 *  lays ~500 samples along a span, turning well under a degree per chord.
 *
 *  Note the kernel reads a chord tolerance as a fraction of the span, not as a distance in
 *  model units, so this stays meaningful whether a script works in metres or millimetres. */
const PERPENDICULAR_CHORD_TOLERANCE = 1e-6;

/** How far off a right angle a connector may be (~1°) and still count as perpendicular. Wide
 *  enough to absorb the chord tolerance above, narrow enough to reject corners. */
const PERPENDICULAR_ANGLE_TOLERANCE = Math.sin(rad(1));

/** Least number of samples along a curve when looking for perpendicular feet. Keeps coarse
 *  polylines (a rectangle tessellates to its four corners) from hiding the feet on their edges. */
const PERPENDICULAR_MIN_SAMPLES = 64;

/** Relative size below which the orthogonality measure counts as exactly zero — well under any
 *  real signal, well over floating point noise. */
const PERPENDICULAR_ZERO_TOLERANCE = 1e-9;

/** How finely a loft subdivides a curved segment, counted per full turn: a whole circle becomes
 *  this many ring steps, a quarter-circle fillet a quarter of them. Straight segments are lofted
 *  as they are, so a rectangle stays four faces however high this is.
 *
 *  Read from the quality profile at call time, so `setQuality()` reaches a loft written before
 *  it. @see {@link QualitySettings.loftSegmentsPerTurn} */
const loftSegmentsPerTurn = (): number => getQuality().loftSegmentsPerTurn;
/** Arc-length positions (0..1) of loft samples closer together than this are taken as one. */
const LOFT_PARAM_TOLERANCE = 1e-9;

/** How finely a revolve subdivides its sweep, counted per full turn: a 360° revolve becomes
 *  this many rings of faces, a 90° one a quarter of them. Matches the loft count, so a circle
 *  comes out equally smooth whether it was lofted or revolved.
 *  @see {@link QualitySettings.revolveSegmentsPerTurn} */
const revolveSegmentsPerTurn = (): number => getQuality().revolveSegmentsPerTurn;

/** Relative tolerance for the lengths and cosines a revolve tests: a point this close to the
 *  axis (against the profile's own reach) counts as sitting on it, and a direction this close
 *  to perpendicular to a plane normal counts as lying in that plane. */
const REVOLVE_RELATIVE_TOLERANCE = 1e-6;

/** Below this share of its own reach squared, a profile ring encloses no area worth speaking
 *  of and is treated as flat — a straight profile has no winding to orient its walls by. */
const REVOLVE_FLAT_RING_TOLERANCE = 1e-9;

/** A sweep smaller than this many degrees is no sweep at all, and one this close to 360°
 *  is a full turn that needs no caps. */
const REVOLVE_ZERO_ANGLE = 1e-9;

/** The bboxes measured, per kernel curve: `[minX, minY, minZ, maxX, maxY, maxZ]`.
 *
 *  A Curve3DJs is never changed in place (it has no `&mut self` method: a transform makes a new
 *  one), so what it measured stays true for as long as it lives, and a WeakMap lets the entry go
 *  with it. Measuring is exact and so not cheap (hyperreal arithmetic, a similarity transform per
 *  world axis: about 5 µs for a line, 60 µs for an arc), and the same curves are measured again
 *  and again, by dimension lines, the SVG export, projections: the working drawings of
 *  ur_tiny_diy measured 4,700 curves 35,000 times. */
const CURVE_BBOXES = new WeakMap<Curve3DJs, ArrayLike<number>>();

/** What an intersection with a Curve can be made of: a Curve wherever the two shapes overlap
 *  along a length, a Vertex wherever they only cross. */
export type CurveIntersection = Curve | Vertex

export class Curve extends Shape
{
    /** Below this length a curve is considered degenerate (zero-length) and rejected. */
    static readonly ZERO_LENGTH_TOLERANCE = 1e-7;

    /** Below this, a boolean's output region encloses nothing — see _isDegenerateRegion(). It is
     *  an area/perimeter RATIO, not a size, so it means the same at any model scale. */
    static readonly DEGENERATE_REGION_RATIO = 1e-6;

    /** A gap narrower than this fraction of a shape's own size is not geometry — it is the
     *  rounding the coordinates themselves carry (a few ULP), and nothing can be authored,
     *  measured or manufactured at that width. See _cutoffClosedByRegion(). */
    static readonly UNREPRESENTABLE_GAP_RATIO = 1e-15;

    // inherits: _id, _node, style, metadata from Shape
    /** The curve geometry — a native hypercurve-backed planar 3D curve. */
    _curve: Curve3DJs|undefined = undefined;

    constructor()
    {
        super();
        // TODO
    }

    // Add a getter that always references the global state
    get _csgrs(): CsgrsModule
    {
        return getCsgrs(); // Always gets the current global instance
    }

    /** Get internal curve with checking */
    inner(): Curve3DJs
    {
        if (!this._curve)
        {
            throw new Error('Curve::inner(): Curve not initialized');
        }

        return this._curve;
    }

    /** Get inner WASM pointer — useful for debugging only. Use id() for stable identity. */
    wasmPtr(): number
    {
        return (this.inner() as any).__wbg_ptr;
    }

    /** Update internal curve. Holes live in the kernel curve, so they come with it: whatever
     *  holes `c` has replace this Curve's. Kernel curves are never mutated in place (every
     *  operation, withHole() included, returns a new one), so sharing `c`'s with it is safe. */
    update(c:Curve|Curve3DJs): this
    {
        if(c instanceof Curve)
        {
            this._curve = c._curve;
        }
        else if(c instanceof Curve3DJs)
        {
            this._curve = c;
        }
        return this
    }

    /** Get interior hole curves (if any, e.g. from boolean difference creating a hole).
     *
     *  The holes belong to the kernel curve, which transforms them together with the
     *  boundary. What comes back are fresh COPIES: changing one does not change this Curve —
     *  use addHole() / removeHoles() for that. */
    holes(): Array<Curve>
    {
        if (!this._curve) { return []; }
        return (this._curve.holes() as Array<Curve3DJs>).map(h => Curve.fromCsgrs(h));
    }

    /** Check if this curve has interior holes */
    hasHoles(): boolean
    {
        return !!this._curve && this._curve.holeCount() > 0;
    }

    /** Add an interior hole curve. A copy of the hole's geometry is taken, so the hole Curve
     *  passed in stays independent; it must be closed. */
    addHole(hole: Curve): this
    {
        return this.update(this.inner().withHole(hole.inner()));
    }

    /** Drop all interior holes, keeping the boundary. */
    removeHoles(): this
    {
        return this.hasHoles() ? this.update(this.inner().withoutHoles()) : this;
    }

    /** Copy the given holes onto this Curve, replacing any it has — for the operations that
     *  rebuild the boundary from scratch (resampling) but keep the region's holes. */
    private _setHoles(holes: Array<Curve>): this
    {
        this.removeHoles();
        holes.forEach(h => this.addHole(h));
        return this;
    }

    override _copy(): this
    {
        const newCurve = new Curve();
        newCurve._curve = this._curve?.clone();
        newCurve.style.merge(this.style.explicitData() as any);
        newCurve.metadata = { ...this.metadata }; // copy metadata (name, subtype), like Solid and Polygon do

        newCurve._inheritSid(this);

        // Scene registration is handled by Shape.copy() — _copy() is the pure clone.
        return newCurve as this;
    }

    /** Replicate this Curve a given number of times and return in a ShapeCollection<Curve> */
    replicate(num: number, transform: (curve: Curve, index: number, prev:Curve|undefined) => Curve): ShapeCollection<Curve>
    {
        const newCurves = new ShapeCollection<Curve>();
        new Array(num).fill(0).map((_, i) => 
        {
            const newCurve = transform(
                                this.copy(), 
                                i, 
                                i > 0 ? newCurves.get(i - 1) : undefined);
            if(newCurve) newCurves.add(newCurve);
        });
        return newCurves;
    }

    /** Arrange copies of this Curve in a 3-D array.
     *  @param sizes   Number of copies along [x, y, z] axes (default [2, 2, 1]).
     *                 Non-integer values are floored; values < 1 map to 1.
     *  @param offsets Distance between copy origins along [x, y, z].
     *                 Defaults to the bbox extent on each axis so copies are placed adjacent.
     *  @returns ShapeCollection<Curve> containing all copies (the original sits at [0,0,0]).
     */
    array(sizes: PointLike = [2, 2, 1], offsets?: PointLike): ShapeCollection<Curve>
    {
        const s = Point.from(sizes);
        const nx = Math.max(1, Math.floor(s.x));
        const ny = Math.max(1, Math.floor(s.y));
        const nz = Math.max(1, Math.floor(s.z));

        const bb = this.bbox();
        const defaultOff = bb ? new Vector(bb.width(), bb.depth(), bb.height()) : new Vector(1, 1, 1);
        const off = offsets ? Vector.from(offsets) : defaultOff;

        const curves = new ShapeCollection<Curve>();
        for (let x = 0; x < nx; x++)
        {
            for (let y = 0; y < ny; y++)
            {
                for (let z = 0; z < nz; z++)
                {
                    const curve = this.copy();
                    curve.translate(x * off.x, y * off.y, z * off.z);
                    curves.add(curve);
                }
            }
        }
        ShapeCollection._nameGrid(curves, this.name() as string | undefined, nx, ny, nz);
        return curves;
    }

    //// CREATION ////
    /*
        We use factory methods for it's clean syntax
    */

    /** Wrap a native hypercurve {@link Curve3DJs} as a meshup `Curve`. */
    static fromCsgrs(curve: Curve3DJs): Curve
    {
        if(!curve) { throw new Error('Curve::fromCsgrs(): Invalid curve'); }
        const newCurve = new Curve();
        newCurve._curve = curve;
        return newCurve;
    }

    /** Alias of {@link fromCsgrs}: the internal representation is now `Curve3DJs`. */
    static fromCurve3D(c: Curve3DJs): Curve
    {
        return Curve.fromCsgrs(c);
    }

    /** Convert a csgrs `SketchJs` (2-D geometry) into meshup `Curve`s.
     *
     *  Each ring from `SketchJs.rings()` becomes one polyline `Curve` on the XY
     *  plane (z = 0). Polygon exteriors and holes come back as separate
     *  `closed: true` rings; LineStrings/Lines as `closed: false`. Degenerate
     *  rings are skipped.
     *
     *  This is the inverse of {@link Sketch._toSketchJs} and the bridge the
     *  {@link Importer} uses for SVG / GeoJSON / DXF import.
     *
     *  NOTE: rings are returned as a flat collection — hole↔exterior nesting is
     *  not reconstructed, and source styling (SVG colors etc.) is not carried by
     *  `rings()` and is therefore dropped.
     */
    static fromSketchJs(sketch: SketchJs): ShapeCollection<Curve>
    {
        if(!sketch) { throw new Error('Curve::fromSketchJs(): Invalid SketchJs'); }

        const rings = Solid._extractSketchRings(sketch); // { points:[[x,y]...], closed }[]
        const curves = new ShapeCollection<Curve>();

        rings.forEach((ring) =>
        {
            if(!ring.points || ring.points.length < 2) { return; } // need at least 2 points
            const pts: Array<[number, number, number]> = ring.points.map(([x, y]) => [x, y, 0]);

            // Defensively close a ring flagged closed whose endpoints don't coincide
            // (geo exteriors already repeat the first point, so this is usually a no-op).
            if(ring.closed)
            {
                const [fx, fy, fz] = pts[0];
                const [lx, ly, lz] = pts[pts.length - 1];
                if(Math.hypot(fx - lx, fy - ly, fz - lz) > Curve.ZERO_LENGTH_TOLERANCE)
                {
                    pts.push([fx, fy, fz]);
                }
            }

            try { curves.add(Curve.Polyline(pts)); }
            catch(e){ console.warn('Curve.fromSketchJs(): skipped a degenerate ring:', (e as Error)?.message); }
        });

        return curves;
    }

    static Line(start: PointLike, end: PointLike): Curve
    {
        if(!isPointLike(start) || !isPointLike(end)){ throw new Error('Curve.Line(): Invalid start or end point. Please supply a PointLike: [x,y], [x,y,z], Point, Vector etc'); }
        const startPt = Point.from(start);
        const endPt = Point.from(end);
        if(startPt.distance(endPt) < Curve.ZERO_LENGTH_TOLERANCE)
        {
            throw new Error(`Curve.Line(): Cannot create a zero-length line — start and end are the same point (${startPt.toString()}). Please supply two distinct points.`);
        }
        return this.Polyline([startPt, endPt]); // We can use polyline here
    }

    /** Make a polyline curve with corners given by control points */
    static Polyline(controlPoints: PointLike|Array<PointLike>, ...args: Array<PointLike>): Curve
    {
        if(!isPointLike(controlPoints) && !(Array.isArray(controlPoints) && controlPoints.every(isPointLike)))
        {
            throw new Error('Curve.Polyline(): Invalid control points. Please supply PointLike(s) as arguments or an array of PointLike.');
        }

        // For flat args: Curve.Polyline(p1,p2,p3)
        if(isPointLike(controlPoints))
        {
            controlPoints = [controlPoints, ...(args?.filter(p => isPointLike(p)) || [])];
        }
        else
        {
            controlPoints = controlPoints as Array<PointLike>; // already in correct format
        }

        // Reject degenerate input that would produce a zero-length curve: fewer than two
        // points, or all points coincident (cumulative path length ~ 0).
        const points = (controlPoints as Array<PointLike>).map(p => Point.from(p));
        const totalLength = points.reduce((sum, p, i) => i === 0 ? 0 : sum + points[i - 1].distance(p), 0);
        if(points.length < 2 || totalLength < Curve.ZERO_LENGTH_TOLERANCE)
        {
            throw new Error(`Curve.Polyline(): Cannot create a zero-length curve — the ${points.length} supplied point(s) are coincident (e.g. ${points[0]?.toString()}). Please supply at least two distinct points.`);
        }

        // A polyline is closed when its last point returns to the first (e.g. rings
        // from SketchJs / boolean results); otherwise it is an open path.
        const closed = points.length > 2
            && points[0].distance(points[points.length - 1]) < Curve.ZERO_LENGTH_TOLERANCE;
        return Curve.fromCsgrs(
            getCsgrs()?.Curve3DJs?.makePolyline(
                points.map(p => p.toPoint3Js()),
                closed,
            )
        );
    }

    /** Make a NURBS curve by interpolating through given points */
    static Interpolated(...args: Array<PointLike|Array<PointLike>>): Curve
    {
        // arguments can be flat [p1, p2, p3] or all in first args [[p1, p2, p3]]
        const controlPoints = (args.length === 1 && Array.isArray(args[0]) && args[0].some(isPointLike))
                                ? args[0].filter(isPointLike).map(p => Point.from(p)) // BEWARE: one coord can be a PointLike move(10) → [10,0,0]
                                : args.filter(isPointLike).map(p => Point.from(p));
                                
        if(controlPoints.length < 3)
        {
            throw new Error(`Curve.Interpolated(): At least 3 control points are required. Got: ${controlPoints.length}: ${controlPoints.map(p => p.toString()).join(', ')}. Please supply PointLikes (p1,p2,p3) or [p1,p2,p3].`);
        }

        return Curve.fromCsgrs(
            getCsgrs()
                ?.Curve3DJs?.makeInterpolated(
                        controlPoints.map(p => new Point(p).toPoint3Js()),
                        3,
            )
        );
    }

    static Circle(radius:number = 50, center:PointLike = [0,0,0], normal:PointLike = [0,0,1]): Curve
    {
        if(!isPointLike(center) || typeof radius !== 'number' || !isPointLike(normal))
        { 
            throw new Error('Curve.Circle(): Invalid center, radius, or normal. Please supply a PointLike for center and normal, and a number for radius.');
        }

        return Curve.fromCsgrs(
                getCsgrs()
                    ?.Curve3DJs?.makeCircle(
                        radius,
                        Point.from(center).toPoint3Js(),
                        Point.from(normal).toVector3Js()
                    )
                );

    }

    /** A helix about `direction` through `pivot`, as brep's `helix()`: it starts at `radius`
     *  along OCC's X direction for that axis (+X for +Z), turns `angle` degrees (right hand,
     *  or left with `lefthand`) and rises `height`. With `coneSemiAngle` (degrees) it runs on a
     *  cone: per turn the radius grows by `pitch·sin α` and the height by `pitch·cos α`, so it
     *  ends `height·cos α` high, as on brep. An exact helix: its length, points and
     *  tangents are those of the curve; drawn and swept with the quality profile's
     *  `curveSegmentsPerTurn` points a turn (at least 8). */
    static Helix(radius: number = 50, height: number = 100, angle: number = 360, pivot: PointLike = [0,0,0],
                 direction: PointLike = [0,0,1], lefthand: boolean = false, coneSemiAngle?: number): Curve
    {
        if([radius, height, angle].some(n => typeof n !== 'number' || !Number.isFinite(n)) || !isPointLike(pivot) || !isPointLike(direction))
        {
            throw new Error('Curve.Helix(): Invalid input. Please supply numbers for radius, height and angle, and PointLikes for pivot and direction.');
        }
        return Curve.fromCsgrs(getCsgrs().Curve3DJs.makeHelix(radius, height, angle,
                        Point.from(pivot).toPoint3Js(), Point.from(direction).toVector3Js(), lefthand, coneSemiAngle ?? null));
    }

    /** Build a full ellipse (closed) with semi-axes `radiusX` (major direction)
     *  and `radiusY` (minor direction), its major axis rotated `rotation` degrees
     *  in-plane, centred at `center`, in the plane whose normal is `normal`.
     *  Backed by exact rational conic spans (not a sampled polyline). */
    static Ellipse(radiusX:number = 50, radiusY:number = 25, center:PointLike = [0,0,0], rotation:number = 0, normal:PointLike = [0,0,1]): Curve
    {
        if(typeof radiusX !== 'number' || typeof radiusY !== 'number' || typeof rotation !== 'number' || !isPointLike(center) || !isPointLike(normal))
        {
            throw new Error('Curve.Ellipse(): Invalid arguments. Supply numbers for radiusX, radiusY and rotation (degrees), and PointLike for center and normal.');
        }

        return Curve.fromCsgrs(
                getCsgrs()
                    ?.Curve3DJs?.makeEllipse(
                        radiusX,
                        radiusY,
                        rad(rotation),
                        Point.from(center).toPoint3Js(),
                        Point.from(normal).toVector3Js()
                    )
                );
    }

    /** Build an elliptical arc (a portion of an ellipse) from `startAngle` to
     *  `endAngle` (degrees, in the pre-rotation ellipse parameter). A full 360°
     *  sweep yields a closed ellipse. Semi-axes `radiusX`/`radiusY`, major axis
     *  rotated `rotation` degrees in-plane, centred at `center`. */
    static EllipticalArc(radiusX:number = 50, radiusY:number = 25, startAngle:number = 0, endAngle:number = 360, center:PointLike = [0,0,0], rotation:number = 0, normal:PointLike = [0,0,1]): Curve
    {
        if(typeof radiusX !== 'number' || typeof radiusY !== 'number' || typeof startAngle !== 'number' || typeof endAngle !== 'number' || !isPointLike(center) || !isPointLike(normal))
        {
            throw new Error('Curve.EllipticalArc(): Invalid arguments. Supply numbers for radii and angles (degrees), and PointLike for center and normal.');
        }

        return Curve.fromCsgrs(
                getCsgrs()
                    ?.Curve3DJs?.makeEllipticalArc(
                        radiusX,
                        radiusY,
                        rad(rotation),
                        rad(startAngle),
                        rad(endAngle),
                        Point.from(center).toPoint3Js(),
                        Point.from(normal).toVector3Js()
                    )
                );
    }

    /** Build an arc (a portion of a circle).
     *
     *  Two methods are available:
     *
     *  - `'threepoint': `start`, `mid`, `end` are three points on the arc.
     *     The three points must not be collinear.
     *
     *  - `'tangent'`: `start` is the start point, `mid` is the tangent direction at start,
     *     and `end` is the end point. The tangent must not be parallel to start→end.
     */
    static Arc(start: PointLike, mid: PointLike, end: PointLike, method: 'threepoint'|'tangent' = 'tangent'): Curve
    {
        if (!isPointLike(start) || !isPointLike(mid) || !isPointLike(end))
        {
            throw new Error('Curve.Arc(): Invalid start, mid, or end point. Please supply PointLike values.');
        }

        if (method === 'tangent')
        {
            return Curve._arcFromTangent(Point.from(start), Vector.from(mid), Point.from(end));
        }

        return Curve._arcFromThreePoints(Point.from(start), Point.from(mid), Point.from(end));
    }

    /** Three-point arc: start, mid-point, end all lie on the arc.
     *
     *  Straight to hypercurve, which builds a circular arc through three points natively and
     *  rejects collinear input itself. There used to be a `_circumcenter` here, forty lines of
     *  f64 perpendicular-bisector solving with a three-way determinant pivot — every number it
     *  produced was then discarded, because the arc is built from the three points. */
    private static _arcFromThreePoints(A: Point, B: Point, C: Point): Curve
    {
        return Curve.fromCsgrs(getCsgrs().Curve3DJs.makeArc(A.toPoint3Js(), B.toPoint3Js(), C.toPoint3Js()));
    }

    /** Tangent arc: start point, tangent direction at start, end point.
     *
     *  The one genuinely TypeScript-side arc construction, because hypercurve has no
     *  start/tangent/end constructor: this converts that spelling into the three-point one it
     *  does have, by intersecting the normal at `A` with the perpendicular bisector of the
     *  chord to find the centre, then reflecting a chord midpoint onto the circle to get a
     *  through-point on the side the tangent bends towards. Only the through-point escapes —
     *  the centre and radius are scaffolding, and the arc itself is hypercurve's. */
    private static _arcFromTangent(A: Point, tangent: Vector, C: Point): Curve
    {
        const tanUnit = tangent.normalize();
        const chord = Vector.from(C.x - A.x, C.y - A.y, C.z - A.z);

        if (chord.length() < 1e-10)
        {
            throw new Error('Curve.Arc(): start and end are the same point.');
        }

        // The plane normal is the cross product of the tangent and the chord
        const rawNormal = tanUnit.copy().cross(chord);
        if (rawNormal.length() < 1e-10)
        {
            throw new Error('Curve.Arc(): tangent is parallel to start→end — no arc can be defined.');
        }
        const normalUnit = rawNormal.normalize();

        // The centre lies on the line through A perpendicular to the tangent in the plane, and
        // on the perpendicular bisector of the chord. Solve for their meeting point.
        const perpAtA = normalUnit.copy().cross(tanUnit).normalize();
        const midAC = Vector.from((A.x + C.x) / 2, (A.y + C.y) / 2, (A.z + C.z) / 2);
        const perpBisector = normalUnit.copy().cross(chord.normalize()).normalize();
        const t = _solveRayMeet(A, perpAtA, midAC, perpBisector);
        if (t === null)
        {
            throw new Error('Curve.Arc(): tangent and chord do not determine a centre.');
        }

        const center = new Point(A.x + t * perpAtA.x, A.y + t * perpAtA.y, A.z + t * perpAtA.z);
        const radius = Math.hypot(A.x - center.x, A.y - center.y, A.z - center.z);

        // A point on the circle above the chord's midpoint, then the far one if the tangent
        // bends the other way. Either is a valid "through" point for the three-point arc.
        const toMid = Vector.from(midAC.x - center.x, midAC.y - center.y, midAC.z - center.z)
            .normalize().scale(radius);
        const near = new Point(center.x + toMid.x, center.y + toMid.y, center.z + toMid.z);
        const centerFromA = Vector.from(center.x - A.x, center.y - A.y, center.z - A.z);
        const B = centerFromA.dot(perpAtA) > 0
            ? near
            : new Point(2 * center.x - near.x, 2 * center.y - near.y, 2 * center.z - near.z);

        return Curve._arcFromThreePoints(A, B, C);
    }

    /** Create a closed rectangle centered at a given position on an optional base plane.
     *  @param width  - size along the local X axis of the plane
     *  @param height - size along the local Y axis of the plane
     *  @param center - centre of the rectangle (default: origin)
     *  @param plane  - base plane the rectangle lies on (default: 'xy')
     */
    static Rect(width: number, height: number, center: PointLike = [0, 0, 0], plane: BasePlane = 'xy'): Curve
    {
        if (typeof width !== 'number' || typeof height !== 'number')
        {
            throw new Error('Curve.Rect(): width and height must be numbers.');
        }

        const c = Point.from(center);
        const def = BASE_PLANE_NAME_TO_PLANE[plane];
        const xDir = Vector.from(def.xDir as [number, number, number]);
        const yDir = Vector.from(def.yDir as [number, number, number]);

        const hw = width / 2;
        const hh = height / 2;

        const p0 = new Point(c.x - hw * xDir.x - hh * yDir.x, c.y - hw * xDir.y - hh * yDir.y, c.z - hw * xDir.z - hh * yDir.z);
        const p1 = new Point(c.x + hw * xDir.x - hh * yDir.x, c.y + hw * xDir.y - hh * yDir.y, c.z + hw * xDir.z - hh * yDir.z);
        const p2 = new Point(c.x + hw * xDir.x + hh * yDir.x, c.y + hw * xDir.y + hh * yDir.y, c.z + hw * xDir.z + hh * yDir.z);
        const p3 = new Point(c.x - hw * xDir.x + hh * yDir.x, c.y - hw * xDir.y + hh * yDir.y, c.z - hw * xDir.z + hh * yDir.z);

        return Curve.Polyline([p0, p1, p2, p3, p0]);
    }

    /** Create a closed rectangle defined by two opposite corner points.
     *  The rectangle lies on the given base plane; if omitted, the plane is inferred
     *  from the axis with the smallest span between the two points.
     *  @param from  - first corner
     *  @param to    - opposite corner
     *  @param plane - optional base plane override
     */
    static RectBetween(from: PointLike, to: PointLike, plane?: BasePlane): Curve
    {
        if (!isPointLike(from) || !isPointLike(to))
        {
            throw new Error('Curve.RectBetween(): from and to must be PointLike values.');
        }

        const a = Point.from(from);
        const b = Point.from(to);
        const dx = Math.abs(b.x - a.x);
        const dy = Math.abs(b.y - a.y);
        const dz = Math.abs(b.z - a.z);
        const resolvedPlane = plane
            ?? ((dz <= dy && dz <= dx) ? 'xy' as const
                : (dy <= dx) ? 'xz' as const
                : 'yz' as const);
        const def = BASE_PLANE_NAME_TO_PLANE[resolvedPlane];
        const xDir = Vector.from(def.xDir as [number, number, number]);
        const yDir = Vector.from(def.yDir as [number, number, number]);

        // Project both corners onto the plane's local axes
        const ax = a.x * xDir.x + a.y * xDir.y + a.z * xDir.z;
        const ay = a.x * yDir.x + a.y * yDir.y + a.z * yDir.z;
        const bx = b.x * xDir.x + b.y * xDir.y + b.z * xDir.z;
        const by = b.x * yDir.x + b.y * yDir.y + b.z * yDir.z;

        // Normal component: average of the two points so the rect sits between them
        const nDir = Vector.from(def.normal as [number, number, number]);
        const an = a.x * nDir.x + a.y * nDir.y + a.z * nDir.z;
        const bn = b.x * nDir.x + b.y * nDir.y + b.z * nDir.z;
        const avgN = (an + bn) / 2;

        const toWorld = (u: number, v: number): Point =>
            new Point(
                u * xDir.x + v * yDir.x + avgN * nDir.x,
                u * xDir.y + v * yDir.y + avgN * nDir.y,
                u * xDir.z + v * yDir.z + avgN * nDir.z,
            );

        const p0 = toWorld(ax, ay);
        const p1 = toWorld(bx, ay);
        const p2 = toWorld(bx, by);
        const p3 = toWorld(ax, by);

        return Curve.Polyline([p0, p1, p2, p3, p0]);
    }

    /** Create a closed regular polygon: `sides` equal sides around `center`, with a corner on the
     *  local X axis of the plane. Made by the kernel (csgrs `regularNGon`).
     *  @param sides  - number of sides, 3 or more
     *  @param radius - from the centre to a corner, or with `to: 'flats'` to the middle of a side
     *                  (half the width across flats, the size of the wrench for a nut)
     *  @param center - centre of the polygon (default: origin)
     *  @param to     - what `radius` reaches: 'corners' (default) or 'flats'
     *  @param plane  - base plane the polygon lies on (default: 'xy')
     */
    static RegularPolygon(sides: number = 6, radius: number = 50, center: PointLike = [0, 0, 0],
                          to: 'corners'|'flats' = 'corners', plane: BasePlane = 'xy'): Curve
    {
        if (!Number.isInteger(sides) || sides < 3 || typeof radius !== 'number' || !(radius > 0) || !isPointLike(center))
        {
            throw new Error('Curve.RegularPolygon(): Invalid input. Please supply a whole number of 3 or more sides, a radius above 0 and a PointLike for center.');
        }
        if (to !== 'corners' && to !== 'flats')
        {
            throw new Error(`Curve.RegularPolygon(): Unknown '${to}': the radius is to the 'corners' or to the 'flats'.`);
        }

        const toCorner = (to === 'flats') ? radius / Math.cos(Math.PI / sides) : radius;
        return Curve._outlineOnPlane(getCsgrs().SketchJs.regularNGon(sides, toCorner, null), center, plane, 'Curve.RegularPolygon()');
    }

    /** Create a closed star: `points` points at `outerRadius`, with the corners between them at
     *  `innerRadius`. The first point is on the local X axis of the plane. Made by the kernel
     *  (csgrs `star`). Also the section of a fluted pin or a star recess.
     *  @param points      - number of points, 2 or more
     *  @param outerRadius - from the centre to a point
     *  @param innerRadius - from the centre to a corner between two points
     *  @param center      - centre of the star (default: origin)
     *  @param plane       - base plane the star lies on (default: 'xy')
     */
    static Star(points: number = 5, outerRadius: number = 50, innerRadius: number = 25, center: PointLike = [0, 0, 0],
                plane: BasePlane = 'xy'): Curve
    {
        if (!Number.isInteger(points) || points < 2 || !(outerRadius > 0) || !(innerRadius > 0) || !isPointLike(center))
        {
            throw new Error('Curve.Star(): Invalid input. Please supply a whole number of 2 or more points, radii above 0 and a PointLike for center.');
        }

        return Curve._outlineOnPlane(getCsgrs().SketchJs.star(points, outerRadius, innerRadius, null), center, plane, 'Curve.Star()');
    }

    /** Create an arc around a centre, from `startAngle` to `endAngle`: a part of a circle, or of
     *  an ellipse with `radius` as `[radiusX, radiusY]`. Angles are in degrees, counterclockwise
     *  from the local X axis of the plane; a full turn gives the closed circle or ellipse.
     *  A part of a circle is an exact arc, a part of an ellipse an exact conic. Both stay
     *  what they are when they are joined to other curves (connect(), Compound()).
     *  @param center     - centre of the circle or ellipse
     *  @param radius     - radius, or `[radiusX, radiusY]` along the plane's own axes
     *  @param startAngle - where the arc starts (degrees)
     *  @param endAngle   - where the arc ends (degrees)
     *  @param plane      - base plane the arc lies on (default: 'xy')
     */
    static ArcAround(center: PointLike = [0, 0, 0], radius: number|[number, number] = 50, startAngle: number = 0,
                     endAngle: number = 90, plane: BasePlane = 'xy'): Curve
    {
        const [radiusX, radiusY] = Array.isArray(radius) ? radius : [radius, radius];
        if (!isPointLike(center) || !(radiusX > 0) || !(radiusY > 0) || !Number.isFinite(startAngle) || !Number.isFinite(endAngle) || startAngle === endAngle)
        {
            throw new Error('Curve.ArcAround(): Invalid input. Please supply a PointLike for center, a radius (or [radiusX, radiusY]) above 0, and two different angles in degrees.');
        }

        const def = Curve._basePlane(plane, 'Curve.ArcAround()');
        const normal = Vector.from(def.xDir).cross(Vector.from(def.yDir)).toArray();
        const whole = Math.abs(endAngle - startAngle) >= 360;

        if (radiusX !== radiusY)
        {
            return Curve.EllipticalArc(radiusX, radiusY, startAngle, whole ? startAngle + 360 : endAngle, center, 0, normal);
        }
        if (whole)
        {
            return Curve.Circle(radiusX, center, normal);
        }

        // a part of a circle: through its start, its middle and its end
        const c = Point.from(center);
        const [start, mid, end] = [startAngle, (startAngle + endAngle) / 2, endAngle]
            .map(angle => [radiusX * Math.cos(rad(angle)), radiusX * Math.sin(rad(angle))])
            .map(([u, v]) => Curve._onPlane(u, v, c, def));
        return Curve._arcFromThreePoints(start, mid, end);
    }

    /** The definition of a base plane by its name, or an error that names the caller */
    static _basePlane(plane: BasePlane, caller: string): { normal: [number, number, number], xDir: [number, number, number], yDir: [number, number, number] }
    {
        const def = BASE_PLANE_NAME_TO_PLANE[plane];
        if (!def)
        {
            throw new Error(`${caller}: Unknown plane '${plane}'. Use one of: ${Object.keys(BASE_PLANE_NAME_TO_PLANE).join(', ')}.`);
        }
        return def;
    }

    /** The point (u, v) of a base plane's own axes, around `center`, as a point in space */
    static _onPlane(u: number, v: number, center: Point, def: { xDir: [number, number, number], yDir: [number, number, number] }): Point
    {
        return new Point(
            center.x + u * def.xDir[0] + v * def.yDir[0],
            center.y + u * def.xDir[1] + v * def.yDir[1],
            center.z + u * def.xDir[2] + v * def.yDir[2]);
    }

    /** The outline of a flat csgrs sketch (its first ring) as a closed polyline on a base plane,
     *  around `center`. The sketch is freed. */
    static _outlineOnPlane(sketch: SketchJs, center: PointLike, plane: BasePlane, caller: string): Curve
    {
        const def = Curve._basePlane(plane, caller);
        const [ring] = Solid._extractSketchRings(sketch);
        (sketch as any).free?.();
        if (!ring || ring.points.length < 4)
        {
            throw new Error(`${caller}: The kernel made no outline from these sizes.`);
        }

        const c = Point.from(center);
        const corners = ring.points.map(([u, v]) => Curve._onPlane(u, v, c, def));
        // csgrs repeats the first point as the last: the very same Point closes the polyline exactly
        return Curve.Polyline([...corners.slice(0, -1), corners[0]]);
    }

    /** Build a CompoundCurve from an ordered array of connecting Curves.
     *  Rebuilds a joined polyline through the concatenated control points.
     */
    static Compound(curves: Array<Curve>): Curve
    {
        if(!Array.isArray(curves) || curves.length === 0)
        {
            throw new Error('Curve.Compound(): Supply a non-empty array of Curves.');
        }

        // Join the exact spans; gaps are bridged with straight connectors by the kernel.
        // This used to concatenate controlPoints() into one polyline, which — because
        // controlPoints() yields span endpoints — replaced every arc with its chord.
        const [first, ...rest] = curves;
        if(rest.length === 0){ return first.copy(); }
        try
        {
            // Fold one at a time: concat() borrows its operand. It used to take the whole
            // array, which wasm-bindgen unwraps by consuming each element — so every input
            // curve was freed here and the caller's next use of one threw
            // "null pointer passed to rust".
            const joined = rest.reduce(
                (acc: Curve3DJs, c: Curve) => acc.concat(c.inner()),
                first.inner(),
            );
            return Curve.fromCsgrs(joined);
        }
        catch (e)
        {
            // Non-coplanar operands have no common plane to join in; fall back to a
            // polyline through the spans' endpoints, as before.
            console.warn(`Curve.Compound(): native join failed ("${e}"); falling back to a polyline.`);
            const pts: Point[] = [];
            for(const c of curves)
            {
                for(const p of c.controlPoints())
                {
                    if(pts.length === 0 || pts[pts.length - 1].distance(p) > Curve.ZERO_LENGTH_TOLERANCE)
                    {
                        pts.push(p);
                    }
                }
            }
            return Curve.Polyline(pts.map(p => [p.x, p.y, p.z] as [number, number, number]));
        }
    }


    //// PROPERTIES ////

    /** Return the SceneNode this curve belongs to, or null. */
    node(): SceneNode | null { return this._node; }
    override readonly type = 'Curve' as const;

    /** Classify this curve as 'Line'|'Arc'|'Circle'|'Rect'|'Polyline'|'Spline'|'Ellipse'.
     *  Delegates to the native segment-based classification in {@link Curve3DJs}. */
    subtype(): 'Line'|'Arc'|'Circle'|'Rect'|'Polyline'|'Spline'|'Ellipse'|'Compound'
    {
        return this.inner().subtype() as 'Line'|'Arc'|'Circle'|'Rect'|'Polyline'|'Spline'|'Ellipse';
    }

    /** A curve is "compound" when it has more than one native segment. */
    isCompound():boolean
    {
        return this.inner().segmentCount() > 1;
    }

    /** Get control points (native segment vertices) of the Curve */
    controlPoints(): Array<Point>
    {
        return this.inner()
                ?.controlPoints()
                ?.map(p => Point.from(p));
    }

    /** Alias for controlPoints */
    points(): Array<Point>
    {
        return this.controlPoints();
    }

    /** The spline's knot vector.
     *
     *  A curve carried by a single NURBS span (e.g. from {@link Curve.Interpolated})
     *  returns its real knot vector. Line/arc geometry has no explicit knot vector — it is
     *  re-parameterised by arc length — so that falls back to the parameter domain `[0, 1]`.
     */
    knots(): Array<number>
    {
        const k = Array.from(this.inner().knots());
        return k.length ? k : Array.from(this.inner().knotsDomain());
    }

    knotsDomain():Array<number>|undefined
    {
        return Array.from(this.inner().knotsDomain());
    }

    /** The spline's per-control-point weights.
     *
     *  A curve carried by a single NURBS span returns its real weights. Native line/arc
     *  geometry carries none (an arc is exact, not a weighted rational control net), so
     *  that returns an empty array. */
    weights(): Array<number>
    {
        return Array.from(this.inner().weights());
    }

    spans(): ShapeCollection<Curve>
    {
        if(!this.isCompound())
        {
            // If not compound, return self as single span for consistent API
            return new ShapeCollection<Curve>(this);
        }
        return new ShapeCollection<Curve>(
            this.inner().spans().map(span => Curve.fromCsgrs(span))
        );
    }

    /** Whether this curve is curved anywhere — a circular arc, or any conic, Bézier or
     *  spline span. False for pure line work. */
    hasArcs(): boolean
    {
        return this.inner().hasArcs();
    }

    /** Number of exact spans. */
    segmentCount(): number
    {
        return this.inner().segmentCount();
    }

    /** Every exact span, described by the parameters a file format needs to write it.
     *
     *  One entry per span, in order, matching {@link segmentCount}. Each is tagged by
     *  `kind`, and arcs and conics carry the centre, radius, sweep and axes of the circle
     *  or ellipse they lie on.
     *
     *  Use this, not the other accessors, when writing a file. They answer coarser
     *  questions: {@link subtype} names the whole curve and has no name for "lines and
     *  arcs mixed"; {@link controlPoints} returns span endpoints, which for an arc is its
     *  chord; {@link knots} and {@link weights} are empty unless the whole curve is one
     *  NURBS span. Writers built on those had to guess, and guessed wrong — an arc's
     *  radius was re-derived from a circumcircle of tessellation samples, and a filleted
     *  rectangle was written as a malformed DXF SPLINE built from its chords.
     */
    spanParams(): Array<SpanParams>
    {
        return this.inner().spanParams() as Array<SpanParams>;
    }

    /** {@link spanParams}, with consecutive conic spans of the same ellipse merged.
     *
     *  hypercurve splits an ellipse into spans of at most 90° so every conic weight stays
     *  positive, so a full ellipse arrives as four spans of one shape. A format that has
     *  an ellipse primitive (DXF `ELLIPSE`, SVG `A`) wants that back as one entity, and
     *  both writers want it identically — hence one implementation here rather than two
     *  that drift.
     *
     *  Spans that are not conics, and conics whose ellipse could not be reconstructed,
     *  pass through untouched.
     *
     *  @param opts.maxSweep  Largest arc, in radians, a merged conic span may cover.
     *         Formats differ in what a single primitive can say: DXF's `ELLIPSE` carries a
     *         full turn happily, while an SVG `A` cannot — its endpoints would coincide and
     *         renderers drop the command — so the SVG writer passes `Math.PI` and gets two
     *         half-ellipses instead of one degenerate arc. Defaults to no limit.
     */
    exportSpans(opts: { maxSweep?: number } = {}): Array<SpanParams>
    {
        const maxSweep = opts.maxSweep ?? Infinity;
        const spans = this.spanParams();
        const out: Array<SpanParams> = [];

        for (const span of spans)
        {
            const prev = out[out.length - 1];
            if (span.kind === 'conic' && span.ellipse && prev?.kind === 'conic' && prev.ellipse
                && Curve._sameEllipse(prev.ellipse, span.ellipse)
                && Curve._mergedSweep(prev.ellipse, span.ellipse) <= maxSweep + 1e-9)
            {
                // Both spans run the same way around the same ellipse, so the merged arc
                // simply ends where this one does.
                //
                // The end parameter is stated as start + sweep rather than copied from the
                // span. Parameters come from atan2, so a full turn would arrive back at its
                // own start value and describe a zero-length arc — a whole ellipse written
                // to DXF as `41=0 42=0` is an empty entity.
                const sweep = Curve._mergedSweep(prev.ellipse, span.ellipse);
                const endParam = prev.ellipse.startParam
                    + (prev.ellipse.ccw ? sweep : -sweep);
                out[out.length - 1] = { ...prev, end: span.end, mid: span.mid,
                    ellipse: { ...prev.ellipse, endParam } };
                continue;
            }
            out.push(span);
        }

        // A closed curve's spans wrap, so the last may continue into the first. Subject to
        // the same cap: without it a full ellipse capped to two half-turns above would be
        // folded straight back into one, which is what this option exists to prevent.
        if (out.length > 1 && this.isClosed())
        {
            const [first] = out;
            const last = out[out.length - 1];
            if (first.kind === 'conic' && first.ellipse && last.kind === 'conic' && last.ellipse
                && Curve._sameEllipse(first.ellipse, last.ellipse)
                && Curve._mergedSweep(last.ellipse, first.ellipse) <= maxSweep + 1e-9)
            {
                const sweep = Curve._mergedSweep(last.ellipse, first.ellipse);
                const endParam = last.ellipse.startParam + (last.ellipse.ccw ? sweep : -sweep);
                out[0] = { ...last, end: first.end, mid: first.mid,
                    ellipse: { ...last.ellipse, endParam } };
                out.pop();
            }
        }
        return out;
    }

    /** Arc covered, in radians, by merging conic span `b` onto the end of span `a`. */
    private static _mergedSweep(a: SpanEllipse, b: SpanEllipse): number
    {
        const turn = Math.PI * 2;
        // Wraps into (0, 2*PI], not [0, 2*PI): a span is never degenerate, so coincident
        // ends mean a full turn, not a zero one. Mapping that to 0 made a whole ellipse
        // look like the smallest possible arc and slip past every sweep limit.
        const wrap = (x: number) =>
        {
            const r = ((x % turn) + turn) % turn;
            return r <= 1e-12 ? turn : r;
        };
        // Parameters always increase counter-clockwise; `ccw` says whether the span is
        // travelled that way.
        return a.ccw ? wrap(b.endParam - a.startParam) : wrap(a.startParam - b.endParam);
    }

    /** Whether two conic spans lie on the same ellipse and run the same way round it. */
    private static _sameEllipse(a: SpanEllipse, b: SpanEllipse): boolean
    {
        if (a.ccw !== b.ccw) { return false; }
        // Relative to the ellipse's own size, so the test means the same thing on a 2 mm
        // fillet and a 20 m arc.
        const scale = Math.hypot(a.majorAxis[0], a.majorAxis[1], a.majorAxis[2]) || 1;
        const near = (p: SpanPoint, q: SpanPoint) =>
            Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) <= scale * 1e-9;
        return near(a.center, b.center) && near(a.majorAxis, b.majorAxis)
            && Math.abs(a.ratio - b.ratio) <= 1e-9;
    }


    //// CALCULATED PROPERTIES ////
    /*
        NOTES:
            - We use getter this.inner() to have error checking if _curve is undefined
    */

    isClosed(): boolean
    {
        return this.inner()?.closed() ?? false;
    }

    isPlanar(): boolean
    {
        return this.getOnPlane() !== null;
    }

    /** Whether this curve is straight (all defining vertices collinear).
     *
     *  Answered from native geometry, never from a tessellation: an arc-bearing curve is
     *  straight by definition never, and for line-only geometry the defining vertices ARE
     *  the curve, so testing them is exact as well as O(segments) instead of O(samples).
     */
    isStraight(tolerance: number = 1e-6): boolean
    {
        // A single native line span is the answer outright.
        if (this.subtype() === 'Line') { return true; }
        // Any arc span makes the curve curved, whatever its vertices look like.
        if (this.inner().hasArcs()) { return false; }

        const pts = this.controlPoints();
        if (pts.length < 2) { return false; }

        const a = pts[0];
        const b = pts[pts.length - 1];
        const dir = Vector.from(b.x - a.x, b.y - a.y, b.z - a.z);
        if (dir.length() < tolerance) { return false; } // degenerate / closed
        dir.normalize();

        for (let i = 1; i < pts.length - 1; i++)
        {
            const ap = Vector.from(pts[i].x - a.x, pts[i].y - a.y, pts[i].z - a.z);
            if (dir.copy().cross(ap).length() > tolerance) { return false; }
        }
        return true;
    }

        /** Whether the curve crosses itself away from its own shared vertices.
     *
     *  hypercurve decides this with the predicates its intersection kernel uses, so a bulge
     *  that grazes a leg is found from the arc rather than from however finely it happened to
     *  be sampled. This used to project onto the curve's plane and run an O(n²) crossing test
     *  over a tessellation in TypeScript. */
    selfIntersecting(tolerance: number = 1e-6): boolean
    {
        void tolerance; // decided exactly; there is no tolerance to spend
        try { return this.inner().selfIntersects(undefined); }
        catch (e)
        {
            console.warn(`Curve::selfIntersecting(): ${e}. Returning false.`);
            return false;
        }
    }

    /** Get the plane of the Curve as { normal, x, y }.
     *  The local axes are aligned to the closest global axes.
     *  Returns null if the curve is not planar.
     */
    getOnPlane(tolerance: number = 1e-6): { normal: Vector, x: Vector, y: Vector } | null
    {
        // A straight line is planar-ambiguous (it lies in infinitely many planes). The
        // WASM getOnPlane() always defaults such a line to the XY plane, which is wrong
        // when the line actually lies in another coordinate plane (e.g. XZ) — offset()
        // then collapses it and the hit finder finds no crossings. Detect an axis-aligned
        // coordinate plane from a constant coordinate and use that instead. This runs
        // for both single (Nurbs) and compound representations of a straight line, since
        // offset() returns a degree-1 CompoundCurve.
        if (this.isStraight(tolerance))
        {
            const axisPlane = this._straightLineCoordPlane(tolerance);
            if (axisPlane) return axisPlane;
            // else: fully diagonal line — genuinely ambiguous, fall through to defaults
        }

        // Native curve: derive the plane normal from three non-collinear tessellated
        // points, verify the whole curve is coplanar (rejecting a genuinely non-planar
        // 3D path), then align the local axes to the closest global axes.
        const pts = this.tessellate();
        if (pts.length < 3) { return null; }
        const ab = Vector.from(pts[1].x - pts[0].x, pts[1].y - pts[0].y, pts[1].z - pts[0].z);
        let normal: Vector | null = null;
        for (let i = 2; i < pts.length; i++)
        {
            const ac = Vector.from(pts[i].x - pts[0].x, pts[i].y - pts[0].y, pts[i].z - pts[0].z);
            const candidate = ab.copy().cross(ac);
            if (candidate.length() > tolerance) { normal = candidate.normalize(); break; }
        }
        if (!normal) { return null; }

        // A plane normal is sign-ambiguous (a plane has two opposite normals). For a
        // *closed* curve, canonicalize a near-axis-aligned normal toward the positive
        // cardinal axis so its normal() is stable regardless of vertex winding. Open
        // curves keep their winding-derived normal (their orientation is meaningful,
        // e.g. a sketch polyline on the 'front' plane whose normal is −Y).
        if (this.isClosed())
        {
            const ax = Math.abs(normal.x), ay = Math.abs(normal.y), az = Math.abs(normal.z);
            const dom = (ax >= ay && ax >= az) ? normal.x : (ay >= az ? normal.y : normal.z);
            const nearCardinal = Math.max(ax, ay, az) > 1 - 1e-6;
            if (nearCardinal && dom < 0) { normal = normal.scale(-1); }
        }

        const o = pts[0].toVector();
        const planeTol = Math.max(tolerance, 1e-4);
        for (const p of pts)
        {
            if (Math.abs(p.toVector().subtract(o).dot(normal)) > planeTol) { return null; } // non-planar
        }
        return this._frameFromNormal(normal, tolerance);
    }

    /** Get normal of planar Curve, returns null if not planar 
     *  IMPORTANT: This method returns consistent normals independent of curve orientation
                Use normalOrientation() to get orientation-dependent normal if needed
    */
    normal(): Vector|null
    {
        const plane = this.getOnPlane();
        if(!plane){ console.error(`Curve::normal(): Curve is not planar.`); return null; }
        return plane ? plane.normal : null;
    }

    /** Get normal based on curve orientation, returns null if not planar */
    normalOrientation(): Vector|null
    {
        if(!this.isPlanar()){ console.error(`Curve::normalOrientation(): Curve is not planar.`); return null; }
        // Use well-separated tessellation points (control points can be < 3 for arcs/
        // circles). Three spread-out points give a reliable winding-dependent normal.
        const pnts = this.tessellate();
        if(pnts.length < 3){ return this.normal(); }
        const i1 = Math.floor(pnts.length / 3);
        const i2 = Math.floor((2 * pnts.length) / 3);
        const v1 = pnts[i1].toVector().subtract(pnts[0].toVector());
        const v2 = pnts[i2].toVector().subtract(pnts[i1].toVector());
        const c = v1.cross(v2);
        return c.length() > 1e-9 ? c.normalize() : this.normal();
    }

    length(): number
    {
        // hypercurve native engine: exact per-segment length (lines exact, arcs via
        // radius·angle).
        return this.inner().length();
    }

    /** Net area enclosed by this curve: the boundary area minus any interior holes
     *  (e.g. from a boolean difference where the subtrahend lands fully inside).
     *  Only valid for closed planar curves; warns and returns undefined otherwise. */
    area(): number | undefined
    {
        if (!this.isClosed())
        {
            console.warn('Curve.area(): curve is not closed — area is undefined.');
            return undefined;
        }
        if (!this.isPlanar())
        {
            console.warn('Curve.area(): curve is not planar — area is undefined.');
            return undefined;
        }
        // hypercurve's exact planar area, minus any interior holes. For polynomial and
        // rational spans that is a Green integral in exact rationals, so an ellipse gives
        // exactly pi*a*b.
        //
        // No fallback. There used to be a 3D shoelace over the tessellation here, which
        // answered a *different question* — the area of the polygon through the sample points
        // — and returned it under the same name, so a circle quietly came back short. An area
        // that cannot be computed exactly is `undefined`, which every caller already handles.
        try
        {
            return this.inner().regionArea();
        }
        catch (e)
        {
            console.warn('Curve.area(): hypercurve could not measure this curve:', e);
            return undefined;
        }
    }

    /** Curves have no volume — returns undefined */
    volume(): undefined
    {
        console.warn('Curve.volume(): curves are 1D and have no volume.');
        return undefined;
    }

    /** Start point of the curve (arc-length parameter 0). */
    @sceneCarry
    start(): Vertex
    {
        return new Vertex(new Point(this.inner().pointAt(0)));
    }

    /** End point of the curve (arc-length parameter 1). */
    @sceneCarry
    end(): Vertex
    {
        return new Vertex(new Point(this.inner().pointAt(1)));
    }

    /** Point at the midpoint of the curve by arc length */
    middle(): Point|null
    {
        return this.pointAtPerc(0.5);
    }

    degree(): number|null
    {
        return this.inner().degree();
    }

    /** Get maximum degree over the native segments. */
    maxDegree(): number
    {
        return this.inner().degree();
    }

    /** Native curves are uniformly (arc-length) parameterised, so there are no
     *  mixed per-span degrees to guard against. */
    compoundMixedDegrees(): boolean
    {
        return false;
    }

    paramAtLength(length: number): number|null
    {
        return this.inner().paramAtLength(length);
    }

    paramClosestToPoint(point: PointLike): number|null
    {
        try
        {
            return this.inner()?.paramClosestToPoint(new Point(point).toPoint3Js());
        }
        catch (e)
        {
            if(this.subtype() === 'Circle')
            {
                // all params are closest, just return start of domain for consistency
                console.warn('Curve::paramClosestToPoint(): Curve is a circle, all parameters are equally close. Returning start of domain.');
                return 0;
            }
            console.error('Curve::paramClosestToPoint(): Error:', e);
            return null;
        }
    }

    pointAtParam(p: number): Point
    {
        return new Point(
            this.inner().pointAt(p));
    }

    pointAtLength(length: number): Point|null
    {
        const param = this.paramAtLength(length);
        if(param === null) { return null; }
        return this.pointAtParam(param);
    }

    /** Get point at given percentage of the curve length */
    pointAtPerc(perc: number): Point|null
    {
        const length = this.length();
        if(length === 0) { return null; }
        return this.pointAtLength(perc * length);
    }

    /** The tangent direction of a STRAIGHT Curve, as a normalised Vector.
     *
     *  A straight Curve has one tangent along its whole length, so it needs no point to be
     *  asked at. Anything that curves has a different tangent at every point of it: there is
     *  no single answer to give, so `tangent()` warns and returns null and `tangentAt(point)`
     *  is the method to use. Falling back to the start→end chord would be worse than nothing —
     *  on an arc that direction is the curve's tangent nowhere except by accident, and on a
     *  closed curve it is the zero vector.
     *
     *  Straightness is read from the native geometry (`isStraight()`), so a Polyline whose
     *  vertices happen to be collinear answers too — it has one tangent just as a Line does.
     */
    tangent(): Vector|null
    {
        if(!this.isStraight())
        {
            console.warn(`Curve::tangent(): a ${this.subtype()} has a different tangent at every point of it. Use tangentAt(point) instead.`);
            return null;
        }

        const dir = this.direction();
        if(dir.length() === 0)
        {
            console.warn('Curve::tangent(): this Curve has zero length, so it has no tangent direction.');
            return null;
        }
        return dir.normalize();
    }

    /** Get the tangent direction at the closest point on the curve to the given point.
     *  Returns a normalised Vector, or null if the closest parameter cannot be found.
     *
     *  On a straight Curve the answer is the same everywhere — `tangent()` gives it without
     *  needing a point.
     */
    tangentAt(point: PointLike): Vector|null
    {
        const param = this.paramClosestToPoint(point);
        if(param === null){ return null; }
        return Vector.from(this.inner().tangentAt(param));
    }

    /** Find the point on this Curve where the line from the given point to that point
     *  is perpendicular to the Curve (the foot of the perpendicular).
     *
     *  By default the *nearest* such point is returned. Some points have no perpendicular foot at
     *  all — beyond the end of a line, or straight out from the corner of a rectangle — and then
     *  the closest point on the Curve is returned instead.
     *
     *  Pass `all = true` to get every perpendicular foot instead (a circle seen from outside
     *  has two, a wavy curve can have many), sorted by distance ascending. That list contains
     *  only genuine perpendicular feet and may be empty.
     *
     *  NOTE: feet are computed on the curve's tessellation, so on arcs and ellipses they are
     *  accurate to the kernel chord tolerance (~1e-4).
     *
     *  @param point - the point to drop the perpendicular from
     *  @param all - return every perpendicular foot instead of only the nearest one
     */
    perpendicularPointTo(point: PointLike): Point|null;
    perpendicularPointTo(point: PointLike, all: true): Array<Point>;
    perpendicularPointTo(point: PointLike, all?: boolean): Point|Array<Point>|null;
    perpendicularPointTo(point: PointLike, all: boolean = false): Point|Array<Point>|null
    {
        if(!isPointLike(point)){ throw new Error(`Curve::perpendicularPointTo(): Please supply a PointLike. Got: ${point}`); }

        const from = Point.from(point);
        const feet = this._perpendicularFeet(from);

        if(all){ return feet.map(f => f.point); }
        if(feet.length){ return feet[0].point; }

        // Nothing on this Curve is perpendicular to `point`: fall back to the closest point on it
        const param = this.paramClosestToPoint(from);
        return (param === null) ? null : this.pointAtParam(param);
    }

    /** Subdivide a polyline until no segment is longer than a fraction of the whole, so that every
     *  straight run carries interior points whose tangent is the run's own direction. */
    private _densified(poly: Array<Point>): Array<Point>
    {
        const total = poly.reduce( (acc, p, i) => (i === 0) ? 0 : acc + p.distance(poly[i-1]), 0);
        const maxLength = total / PERPENDICULAR_MIN_SAMPLES;
        if(maxLength <= 0){ return poly; }

        return poly.slice(0, -1).reduce( (acc:Array<Point>, a, i) =>
        {
            const ab = poly[i+1].toVector().subtract(a);
            const steps = Math.max(1, Math.ceil(ab.length() / maxLength));
            // NOTE: only the start of each segment — the next segment contributes its own start
            return acc.concat(Array.from({ length: steps }, (_, k) => ab.copy().scale(k / steps).add(a).toPoint()));
        }, []).concat(poly[poly.length-1]);
    }

    /** All perpendicular feet from a point onto this Curve, sorted by distance ascending.
     *
     *  Runs on the same tessellated polyline that pointAtParam() interpolates over. A foot is a
     *  point where the connector is orthogonal to the tangent, i.e. a zero of
     *  g(s) = (C(s) − from) · T(s) — which covers both the near feet (a local minimum of the
     *  distance) and the far ones (a local maximum, e.g. the back of a circle).
     *
     *  Every zero of g is located by a sign change between two consecutive tessellation vertices
     *  and then verified against the segment's own direction. That verification is what keeps
     *  corners out: g jumps across a corner and produces a sign change there, but the curve has no
     *  tangent at a corner so nothing through it is perpendicular to the Curve.
     */
    private _perpendicularFeet(from: Point): Array<{ point: Point, distance: number }>
    {
        // Drop repeated points so every segment has a direction, then split up long segments: a
        // coarse polyline such as a rectangle only holds its corners, and a corner has no usable
        // tangent — without intermediate points the feet on its straight runs cannot be seen.
        const pts = this._densified(
                this.tessellate(PERPENDICULAR_CHORD_TOLERANCE).reduce( (acc:Array<Point>, p) =>
                    (acc.length && acc[acc.length-1].equals(p, Curve.ZERO_LENGTH_TOLERANCE)) ? acc : acc.concat(p), []));
        if(pts.length < 2){ return []; }

        // A closed tessellation repeats its first point, making its seam an interior junction
        const wraps = pts[0].equals(pts[pts.length-1]);

        const segs = pts.slice(0, -1).map( (a, i) =>
        {
            // NOTE: Vector math mutates in place (subtracted/scaled are aliases, not copies),
            // so every operand below is a freshly built Vector
            const ab = pts[i+1].toVector().subtract(a);
            const len = ab.length();
            return { a, len, dir: ab.normalize() }; // ab is ours, normalising it in place is safe
        });

        if(segs.every( s => s.len <= 0 )){ return []; }

        // Tangent at every vertex: the mean of the segment directions meeting there
        const tangents = pts.map( (_, i) =>
        {
            const before = (i > 0) ? segs[i-1] : (wraps ? segs[segs.length-1] : null);
            const after = (i < segs.length) ? segs[i] : (wraps ? segs[0] : null);
            if(!before){ return (after as { dir:Vector }).dir.copy(); }
            if(!after){ return before.dir.copy(); }
            const mean = before.dir.copy().add(after.dir);
            return (mean.length() > Curve.ZERO_LENGTH_TOLERANCE) ? mean.normalize() : after.dir.copy();
        });

        const dists = pts.map( p => p.distance(from) );
        // g = (vertex − from) · tangent. Values that are zero but for rounding are snapped, so a
        // foot landing exactly on a vertex — the seam of a circle, say — still reads as a sign
        // change instead of two same-sign neighbours a few ulps apart.
        const g = pts.map( (p, i) =>
        {
            const value = p.toVector().subtract(from).dot(tangents[i]);
            return (Math.abs(value) <= PERPENDICULAR_ZERO_TOLERANCE * dists[i]) ? 0 : value;
        });

        // Equidistant from the whole curve and perpendicular everywhere: the centre of a circle
        if(wraps
            && (Math.max(...dists) - Math.min(...dists)) < Curve.ZERO_LENGTH_TOLERANCE
            && g.every( (v, i) => Math.abs(v) <= PERPENDICULAR_ANGLE_TOLERANCE * dists[i] ))
        {
            console.warn('Curve::perpendicularPointTo(): Every point on this Curve is perpendicular to the given point. Returning the start of the domain.');
            return [{ point: pts[0], distance: dists[0] }];
        }

        /** Keep a candidate only when the connector really is orthogonal to the curve there */
        const isPerpendicular = (point: Point, dir: Vector, distance: number): boolean =>
                (distance <= Curve.ZERO_LENGTH_TOLERANCE)
                || (Math.abs(point.toVector().subtract(from).dot(dir)) <= PERPENDICULAR_ANGLE_TOLERANCE * distance);

        const feet: Array<{ point: Point, distance: number }> = [];

        // Zeros of g between two vertices. `<= 0` on the left end so a zero sitting exactly on a
        // vertex is claimed by one pair only.
        segs.forEach( (s, i) =>
        {
            const [gA, gB] = [g[i], g[i+1]];
            if(!((gA <= 0 && gB > 0) || (gA >= 0 && gB < 0))){ return; }
            const u = (gA === gB) ? 0 : gA / (gA - gB);
            const point = s.dir.copy().scale(u * s.len).add(s.a).toPoint();
            const distance = point.distance(from);
            if(!isPerpendicular(point, s.dir, distance)){ return; } // a corner, not a foot
            feet.push({ point, distance });
        });

        // The ends of an open curve are feet too when the connector happens to meet them at a right
        // angle (the ends of a half circle seen from its axis), and no sign change reveals those.
        if(!wraps)
        {
            [{ i: 0, s: segs[0] }, { i: pts.length-1, s: segs[segs.length-1] }]
                .forEach( end =>
                {
                    const point = pts[end.i];
                    if(!isPerpendicular(point, end.s.dir, dists[end.i])){ return; }
                    if(feet.some( f => f.point.equals(point, PERPENDICULAR_CHORD_TOLERANCE) )){ return; }
                    feet.push({ point, distance: dists[end.i] });
                });
        }

        return feet.sort( (a, b) => a.distance - b.distance );
    }

    /** Minimum distance to another PointLike or Curve
     *  Returns null if the closest parameter cannot be determined.
     */
    distance(to: PointLike|Curve|Solid|Polygon): number|null
    {
        if(isPointLike(to))
        {
            return this._distanceToPoint(Point.from(to));
        }
        else if(to instanceof Curve)
        {
            return this._distanceToCurve(to);
        }
        // Surface shapes measure curve↔surface distance themselves (Polygon → its mesh).
        else if(to instanceof Solid)
        {
            return to.distanceTo(this);
        }
        else if(to instanceof Polygon)
        {
            return to.toMesh().distanceTo(this);
        }
        return null;
    }

    /** Find the closest pair of points between this curve and another.
     *  Uses coarse sampling + multi-seed alternating closest-point refinement.
     *  Returns [pointOnThis, pointOnOther], or null if it cannot be determined.
     */
    closestPoints(other: Curve): [Point, Point]|null
    {
        const NUM_SAMPLES = 30;
        const NUM_SEEDS = 3;
        const MAX_ACI_ITER = 15;
        const ACI_TOL = 1e-10;

        // 1. Sample both curves uniformly
        const domainA = this.inner().knotsDomain();
        const domainB = other.inner().knotsDomain();
        const samplesA: Array<{ param: number, pt: Point }> = [];
        const samplesB: Array<{ param: number, pt: Point }> = [];

        Array.from({ length: NUM_SAMPLES + 1 }, (_, i) =>
        {
            const tA = domainA[0] + (domainA[1] - domainA[0]) * i / NUM_SAMPLES;
            const tB = domainB[0] + (domainB[1] - domainB[0]) * i / NUM_SAMPLES;
            samplesA.push({ param: tA, pt: this.pointAtParam(tA) });
            samplesB.push({ param: tB, pt: other.pointAtParam(tB) });
        });

        // 2. Find top-k closest pairs as seeds
        const seeds: Array<{ distSq: number, paramA: number, paramB: number }> = [];
        samplesA.forEach(a =>
        {
            samplesB.forEach(b =>
            {
                const dx = a.pt.x - b.pt.x;
                const dy = a.pt.y - b.pt.y;
                const dz = a.pt.z - b.pt.z;
                const distSq = dx * dx + dy * dy + dz * dz;

                if (seeds.length < NUM_SEEDS)
                {
                    seeds.push({ distSq, paramA: a.param, paramB: b.param });
                    seeds.sort((a, b) => b.distSq - a.distSq);
                }
                else if (distSq < seeds[0].distSq)
                {
                    seeds[0] = { distSq, paramA: a.param, paramB: b.param };
                    seeds.sort((a, b) => b.distSq - a.distSq);
                }
            });
        });

        if (seeds.length === 0) return null;

        // 3. Refine each seed with alternating closest-point iteration
        let bestDist = Infinity;
        let bestPair: [Point, Point]|null = null;

        seeds.forEach(seed =>
        {
            let ptA = this.pointAtParam(seed.paramA);
            let ptB = other.pointAtParam(seed.paramB);
            let prevDist = Infinity;

            for (let i = 0; i < MAX_ACI_ITER; i++) // perf: keep as loop (convergence with break)
            {
                const paramB = other.paramClosestToPoint(ptA);
                if (paramB === null) break;
                ptB = other.pointAtParam(paramB);

                const paramA = this.paramClosestToPoint(ptB);
                if (paramA === null) break;
                ptA = this.pointAtParam(paramA);

                const dist = ptA.distance(ptB);
                if (Math.abs(prevDist - dist) < ACI_TOL) { prevDist = dist; break; }
                prevDist = dist;
            }

            if (prevDist < bestDist)
            {
                bestDist = prevDist;
                bestPair = [ptA, ptB];
            }
        });

        return bestPair;
    }

    private _distanceToCurve(other: Curve): number|null
    {
        const pair = this.closestPoints(other);
        if (!pair) return null;
        return pair[0].distance(pair[1]);
    }

    private _distanceToPoint(point: PointLike): number|null
    {
        if(!isPointLike(point)){ throw new Error(`Curve::distance(): Please supply a PointLike. Got: ${point}`); }
        const param = this.paramClosestToPoint(point);
        if (param === null) return null;
        return Point.from(this.pointAtParam(param)).distance(Point.from(point));
    }

    /** Get Bbox from Curve. 
     *  NOTE: If Curve is in 3D space, returns a 3D Bbox - if Curve is planar or not
     */
    bbox():undefined|Bbox
    {
        const inner = this.inner();
        let b = CURVE_BBOXES.get(inner); // measured before: see CURVE_BBOXES
        if (!b)
        {
            b = inner?.bbox();
            if (b) CURVE_BBOXES.set(inner, b);
        }
        return (b && b.length >= 6)
            ? new Bbox([b[0], b[1], b[2]], [b[3], b[4], b[5]])._fromShape(this)
            : undefined;
    }

    /** Get the oriented bounding box of this Curve: the tightest (minimum-area) box around a
     *  planar curve, the PCA box for a curve that runs through 3D. */
    obbox(): OBbox
    {
        return OBbox.fromCurve(this);
    }

    /** Whether this Curve is essentially a cuboid (rectangle in 2D).
     *
     *  A single line is 1D and never a cuboid. For 2D-or-bigger curves, builds
     *  the OBB and checks every tessellated point: each point must
     *  sit on the OBB surface — within ±halfExtent on every non-zero axis and
     *  touching at least one face — within `tolerance`. Arcs / circles /
     *  splines / non-rect polylines fail; tessellated rectangles pass even
     *  when sides are subdivided.
     */
    isCuboid(tolerance: number = 0.5): boolean
    {
        // An arc span can never lie on an OBB face, so bail before obbox() — otherwise a
        // circle is tessellated to hundreds of points twice over only to be rejected.
        if (this.inner().hasArcs()) { return false; }

        const obb = this.obbox();
        if (obb.is1D()) return false;
        const halfExtents = obb.halfExtents();
        const axes        = obb.axes();
        const c           = obb.center();
        const activeAxis: Array<0|1|2> = [0,1,2].filter(i => halfExtents[i] > tolerance) as Array<0|1|2>;
        if (activeAxis.length < 2) return false;

        // Tessellate at a tolerance tighter than the cuboid tolerance so arcs
        // and splines are sampled finely enough to be flagged as non-cuboid.
        const pts = this.tessellate(Math.min(tolerance * 0.5, getQuality().curveChordTolerance));
        if (!pts || pts.length === 0) return false;

        for (const v of pts)
        {
            const dx = v.x - c.x, dy = v.y - c.y, dz = v.z - c.z;
            let onAFace = false;
            for (const i of activeAxis)
            {
                const a = axes[i];
                const proj = dx * a.x + dy * a.y + dz * a.z;
                if (Math.abs(proj) > halfExtents[i] + tolerance) return false;
                if (Math.abs(Math.abs(proj) - halfExtents[i]) < tolerance) onAFace = true;
            }
            if (!onAFace) return false;
        }
        return true;
    }

    /** Whether this curve lies in a 2D plane (zero extent on one axis) */
    is2D(): boolean
    {
        const bb = this.bbox();
        if (!bb) return false;
        return bb.width() === 0 || bb.depth() === 0 || bb.height() === 0;
    }

    /** Direction vector from start to end point; not normalised unless `normalize` is true
     *  (as in the brep kernel) */
    direction(normalize: boolean = false): Vector
    {
        const v = Vector.from(this.end()).subtract(Vector.from(this.start()));
        return normalize ? v.normalize() : v;
    }

    //// SELECT ////

    /** Select (sub)shapes from this Curve using a selector string (see Selector.ts).
     *  Supported shapes for a Curve target: `vertex` (control points),
     *  `curve`/`wire` (the curve itself or its spans).
     *  Selectors are greedy: an underspecified selector returns every match.
     *  A ShapeCollection result is collapsed to the single shape when there is
     *  exactly one match (checkSingle), and an empty result warns.
     *  Selecting does not add anything to the scene - it hands back a reference to
     *  geometry that is already there. `select(…).copy()` is what puts a new shape in. */
    @sceneCarry
    select(what: string)
    {
        const result = new Selector(what).execute(this);
        Selector.warnIfEmpty(what, result);
        return (result instanceof ShapeCollection) ? result.checkSingle() : result;
    }

    /** Corner vertices along this Curve, in order.
     *  - a straight line or single arc/spline span yields [start, end]
     *  - polylines and rects yield every corner (segment junction) vertex
     *  Coincident consecutive points (including the wrap for closed curves) are
     *  collapsed, so a closed rect returns its 4 distinct corners. */
    @sceneCarry
    vertices(): ShapeCollection<Vertex>
    {
        const EPS = 1e-6;
        const segs = this.segments().toArray();

        // Ordered list of candidate points: each segment's start, plus the final
        // end for open curves (a closed curve's final end coincides with the start).
        const points: Point[] = segs.map(seg => new Point(seg.start()));
        if (!this.isClosed() && segs.length > 0)
        {
            points.push(new Point(segs[segs.length - 1].end()));
        }

        // Collapse consecutive duplicates, and the wrap-around pair for closed curves.
        const unique: Point[] = [];
        for (const p of points)
        {
            if (unique.length === 0 || unique[unique.length - 1].distance(p) > EPS)
            {
                unique.push(p);
            }
        }
        if (this.isClosed() && unique.length > 1 && unique[0].distance(unique[unique.length - 1]) <= EPS)
        {
            unique.pop();
        }

        return new ShapeCollection<Vertex>(...unique.map(p => new Vertex(p)));
    }

    /** Split a degree-1 span into its individual line segments.
     *  Coincident consecutive control points are skipped: joining curves (see connect()
     *  and ShapeCollection.combine()) can leave zero-length pieces behind, and those are
     *  no edges - Curve.Line() would refuse them anyway. */
    private _lineSegmentsOfSpan(span: Curve): Curve[]
    {
        const cps = span.controlPoints();
        return cps.slice(0, -1)
                    .map((cp, i) => [cp, cps[i + 1]] as [Point, Point])
                    .filter(([from, to]) => from.distance(to) >= Curve.ZERO_LENGTH_TOLERANCE)
                    .map(([from, to]) => Curve.Line(from, to));
    }

    /** Return all atomic segments of this Curve.
     *  - degree-1 spans (polylines) are split into individual line segments (N CPs → N-1 edges)
     *  - higher-degree spans (arcs, splines) are returned as-is, one per span
     */
    @sceneCarry
    segments(): ShapeCollection<Curve>
    {
        const segs: Curve[] = this.spans().toArray().flatMap(span =>
        {
            const inner = span.inner();
            if (inner.degree() === 1)
            {
                return this._lineSegmentsOfSpan(span);
            }
            return [span];
        });
        return new ShapeCollection<Curve>(...segs);
    }

    /** For BREP compatibility: alias for segments() */
    @sceneCarry
    edges(): ShapeCollection<Curve>
    {
        return this.segments();
    }

    /** Copy a range of this Curve's atomic segments (see segments()) and combine them
     *  into a single Curve.
     *
     *  Segments are taken in forward order from `fromIndex` to `toIndex` (both inclusive).
     *  When `fromIndex > toIndex` the range wraps around the end of a *closed* curve
     *  (its last segment joins back to its first), e.g. `segment(-1, 0)` on a closed rect
     *  returns the last + first edge. Wrapping an open curve is an error.
     *
     *  @param fromIndex - first segment index (inclusive, 0-based). Negative indexes count from the end.
     *  @param toIndex   - last segment index (inclusive). Defaults to fromIndex (single segment). Negative indexes count from the end.
     *  @returns a single Curve — one span stays a plain Curve, multiple spans become a CompoundCurve.
     */
    @sceneAdd
    segment(fromIndex: number, toIndex: number = fromIndex): Curve
    {
        // Build the atomic segments as FRESH, plain-meshup Curves (never Smart*, never
        // scene-bound). Do NOT route through the public segments()/copy() — on a Smart
        // subclass those are scene-decorated, which would both pollute the scene and,
        // after Curve.Compound() consumes the pieces' kernel pointers, leave freed shapes
        // in the scene (→ "null pointer passed to rust" on the next kernel call).
        const segs = this._atomicSegments();
        const n = segs.length;
        if (n === 0) { throw new Error('Curve::segment(): Curve has no segments.'); }

        // Resolve negative indices relative to the end
        const from = fromIndex < 0 ? n + fromIndex : fromIndex;
        const to   = toIndex   < 0 ? n + toIndex   : toIndex;

        if (from < 0 || from >= n || to < 0 || to >= n)
        {
            throw new Error(`Curve::segment(): index range [${fromIndex}, ${toIndex}] out of bounds — Curve has ${n} segment(s).`);
        }

        // Forward, inclusive. from > to wraps around the end of a closed curve.
        let picked: Curve[];
        if (from <= to)
        {
            picked = segs.slice(from, to + 1);
        }
        else if (this.isClosed())
        {
            picked = [...segs.slice(from), ...segs.slice(0, to + 1)];
        }
        else
        {
            throw new Error(`Curve::segment(): fromIndex (${fromIndex}) resolves after toIndex (${toIndex}) but the curve is open — cannot wrap around. Pass indices in ascending order.`);
        }

        return picked.length === 1 ? picked[0] : Curve.Compound(picked);
    }

    /** Atomic segments as fresh, plain-meshup Curves — same decomposition as segments()
     *  but each piece is a brand-new kernel curve safe to consume (e.g. hand to
     *  Curve.Compound). Bypasses any Smart* override so internal callers never touch the
     *  scene or alias `this`'s kernel curve. */
    private _atomicSegments(): Curve[]
    {
        return this.spans().toArray().flatMap(span =>
        {
            const inner = span.inner();
            if (inner.degree() === 1)
            {
                return this._lineSegmentsOfSpan(span);
            }
            // Clone so combining/consuming the segment never frees this curve's span.
            return [Curve.fromCsgrs(inner.clone())];
        });
    }

    /** Center point of this curve's bounding box */
    center(): Point
    {
        const bb = this.bbox();
        if (bb) return bb.center();
        // Fallback: midpoint along the curve
        return this.pointAtPerc(0.5) ?? new Point(this.start());
    }

    /** Tessellate the curve into a series of points.
     *
     *  How dense the result is comes from the quality profile — see `setQuality()` — which
     *  sizes an arc by how far it *turns*, so a circle costs the same at any radius.
     *
     *  @param tol - chord deviation as a **fraction of the span's own size**, overriding the
     *      profile for this call. Not a distance in model units: `1e-4` means "within 0.01%
     *      of the radius", which is the same request whether the model is in metres or in
     *      millimetres. Roughly, `1e-2` → 22 facets per full turn, `1e-3` → 70, `1e-4` → 222.
     *  @returns array of points representing the tessellated curve
     */
    tessellate(tol?: number): Array<Point>
    {
        // Left out, the tolerance is NOT filled in from the profile here: the kernel holds
        // the same profile (setQuality() pushes it) and reads its facets-per-turn dial
        // directly. Passing the profile's tolerance instead would silently override that
        // dial with the count the tolerance implies — `curveSegmentsPerTurn: 64` would draw
        // a circle with 72 facets, because 1e-3 works out to 70 per turn.
        return this.inner().tessellate(tol)
            .map(p => Point.from(p));
    }

    /** Create new Curve by tessellating any (compound) curve with degree > 1 into a degree-1 polyline,
     *  then run `mergeColinearLines()` to collapse redundant collinear segments.
     *  Curves that are already fully degree-1 are returned unchanged.
     *  @param tol - tessellation tolerance; defaults to the quality profile's.
     */
    toDegree1(tol?: number): Curve
    {
        const maxDeg = this.maxDegree();
        if (maxDeg !== null && maxDeg <= 1) return this;

        const pts = this.tessellate(tol);
        if (pts.length < 2) return this;

        return Curve.Polyline(pts).mergeColinearLines();
    }


    //// OPERATIONS ////

    override translate(px: PointLike | number, dy?: number, dz?: number): this
    {
        // NOTE: because PointLike matches [number], we need to check y and z first
        const vec = (typeof dy === 'number' && (typeof dz === 'number' || dz === undefined)) 
                        ? Point.from(px, dy, dz ?? 0) 
                        : Point.from(px); // throws error if invalid

        if(!vec){ throw new Error('Curve.translate(): Invalid translation input. Please use PointLike or valid offset coordinates.'); }
        // the kernel curve carries its holes, so they travel with the boundary
        this.update(this.inner().translate(vec.toVector3Js()));
        return this;
    }

    /** Translate by plain components — the pivot shuffle of rotateAround() / scale(). Holes
     *  go along: they are part of the kernel curve. */
    private _shift(dx: number, dy: number, dz: number): this
    {
        return this.update(this.inner().translate(new Point(dx, dy, dz).toVector3Js()));
    }

    /** Move the curve so its bbox center lands at the given point */
    /** Move this Curve so its bbox centre lands on `target`. Takes loose coordinates too
     *  (`moveTo(200, 475, 0)`) - this override used to drop everything but the first
     *  argument, silently moving the Curve to y=0/z=0 while Solid.moveTo() did the right thing. */
    moveTo(target: PointLike | number, py?: number, pz?: number): this
    {
        const bb = this.bbox();
        if (!bb) return this;
        const c = bb.center();
        const t = Point.from(target as PointLike, py, pz);
        return this.translate(t.x - c.x, t.y - c.y, t.z - c.z);
    }

    moveToX(x: number): this
    {
        const bb = this.bbox();
        return bb ? this.translate(x - bb.center().x, 0, 0) : this;
    }

    moveToY(y: number): this
    {
        const bb = this.bbox();
        return bb ? this.translate(0, y - bb.center().y, 0) : this;
    }

    moveToZ(z: number): this
    {
        const bb = this.bbox();
        return bb ? this.translate(0, 0, z - bb.center().z) : this;
    }

    /** Rotate the given curve a specified angle (in degrees) around an axis through the WORLD
     *  ORIGIN — the explicitly origin-based turn, as on Solid and Polygon. Pass a pivot, or use
     *  rotateAround() / rotateX() / rotateY() / rotateZ(), to turn about the curve's own centre. */
    override rotate(angle: number, axis: Axis | PointLike = 'z', pivot: PointLike = [0, 0, 0]): this
    {
        return this.update(this.rotateAround(angle, axis, pivot));
    }

    /** Rotate Curve by angleDeg around an axis through a pivot point.
     *  Uses Rodrigues' rotation formula on control points — works for any axis.
     *  @param angleDeg - rotation angle in degrees
     *  @param axis     - 'x' | 'y' | 'z' or an arbitrary direction vector (PointLike)
     *  @param pivot    - point the axis passes through (default: this Curve's own center)
     */
    override rotateAround(angleDeg: number, axis: Axis | PointLike = 'z', pivot?: PointLike): this
    {
        // No pivot means the shape's own centre, as it does on Solid and Polygon — so
        // `circle(20).move(100, 100, 10).rotateX(90)` turns the circle where it stands instead
        // of swinging it around the world origin. rotate() is the origin-based turn.
        const p = pivot ? Point.from(pivot) : this.center();
        // Holes need no handling: every step below is a kernel transform, which moves them
        // with the boundary — about the same pivot.
        this._shift(-p.x, -p.y, -p.z);

        if (typeof axis === 'string')
        {
            const a = rad(angleDeg);
            this.update(this.inner().rotateAxis(
                a,
                axis === 'x' ? 1 : 0,
                axis === 'y' ? 1 : 0,
                axis === 'z' ? 1 : 0,
            ));
        }
        else
        {
            const axVec = Point.from(axis).toVector().normalize();
            const half = rad(angleDeg) / 2;
            const s = Math.sin(half);
            this.rotateQuaternion(Math.cos(half), axVec.x * s, axVec.y * s, axVec.z * s);
        }

        this._shift(p.x, p.y, p.z);
        return this;
    }

    /** Rotate Curve by a quaternion given as components `(w, x, y, z)`.
     *  The quaternion is normalized internally, so non-unit input is safe.
     */
    override rotateQuaternion(wOrObj: number | {w: number, x: number, y: number, z: number}, x?: number, y?: number, z?: number): this
    {
        // One rigid rotation of the whole region: the kernel turns the holes with the boundary.
        if (typeof wOrObj === 'number')
        {
            return this.update(this.inner().rotateQuaternion(wOrObj, x!, y!, z!));
        }
        else
        {
            return this.update(this.inner().rotateQuaternion(wOrObj.w, wOrObj.x, wOrObj.y, wOrObj.z));
        }
    }
    

    /** Move and turn this Curve so points on it go to other points.
     *
     *  The first point lands on the first target, the second on the line to the second. With two
     *  points world Z stays as upright as it can; a third fixes the turn around that line.
     *
     *  @param sourcePoints - 2 or 3 reference points on the shape (current space)
     *  @param targetPoints - 2 or 3 corresponding destination points
     *  @param withScale    - also scale uniformly, so the second point lands too
     */
    alignByPoints(sourcePoints: AlignPoints, targetPoints: AlignPoints, withScale = false): this
    {
        alignShapeByPoints(this, sourcePoints, targetPoints, withScale);
        return this;
    }

    /** Scale Curve with a uniform factor or per-axis [sx, sy, sz] around an origin (default: center of this Curve) */
    override scale(factor: number | PointLike, origin?: PointLike): this
    {
        const o = origin ? Point.from(origin) : this.center();
        return this._scaleAbout(factor, o);
    }

    /** Scale about an already-resolved origin. Holes scale with the boundary about that SAME
     *  origin — otherwise a hole keeps its old size, or, scaled about its own centre, drifts
     *  out of the region it belongs to. The exact paths get that from the kernel; the
     *  resampling fallback rebuilds the boundary and has to scale the holes itself. */
    private _scaleAbout(factor: number | PointLike, o: Point): this
    {
        const [sx, sy, sz] = (typeof factor === 'number') ? [factor, factor, factor] : [Point.from(factor).x, Point.from(factor).y, Point.from(factor).z];
        const uniform = Math.abs(sx - sy) < 1e-9 && Math.abs(sy - sz) < 1e-9;
        if (uniform)
        {
            // A uniform scale IS a similarity, which hypercurve applies natively.
            this._shift(-o.x, -o.y, -o.z);
            this.update(this.inner().scale(sx));
            this._shift(o.x, o.y, o.z);
            return this;
        }

        // A per-axis scale is not a similarity, but the map it induces within the curve's
        // plane is a plain 2D affine — and hypercurve accepts one of those on a region. So
        // a closed curve scales exactly: a scaled circle becomes a real ellipse rather than
        // resampled line work. Open curves have no region to lift to (transform_affine is
        // CurveRegion2-only), so they keep the resampling fallback.
        if (this.isClosed())
        {
            try
            {
                return this.update(Curve.fromCsgrs(
                    this.inner().scaleNonUniform(sx, sy, sz, o.toPoint3Js())));
            }
            catch (e)
            {
                console.warn(`Curve::scale(): exact non-uniform scale unavailable ("${e}"); resampling.`);
            }
        }
        const holes = this.holes().map(h => h._scaleAbout(factor, o));
        this._shift(-o.x, -o.y, -o.z);
        const pts = this.tessellate().map(p => [p.x * sx, p.y * sy, p.z * sz] as [number, number, number]);
        this.update(Curve.Polyline(pts));
        this._shift(o.x, o.y, o.z);
        return this._setHoles(holes);
    }

    /** Reverse the direction of this curve (swap start/end).
     *  Returns self for chaining.
     */
    reverse(): this
    {
        return this.update(this.inner().reverse());
    }

    /** Mirror Curve across a plane defined by a direction (Axis or normal vector) and an optional position.
     *  If no position is given, the bbox center of the curve is used.
     *  Works by reflecting each NURBS control point across the plane: P' = P - 2·(dot(P−Q, n))·n
     */
    override mirror(dir: Axis | PointLike, pos?: PointLike): this
    {
        const planeNormal = isPointLike(dir)
                                ? Point.from(dir).toVector()
                                : Vector.from(dir); // converts axis to Vector
        const n = planeNormal.normalize();
        const planePos = pos
                            ? Point.from(pos)
                            : this.bbox()?.center() ?? new Point([0, 0, 0]);

        // A reflection is an isometry of the curve's plane, so only the plane moves — the
        // geometry in it is untouched and a mirrored circle stays a circle. This used to
        // reflect the tessellated boundary and rebuild a ~500-segment polyline.
        // The kernel mirrors the holes across the same plane.
        return this.update(this.inner().mirror(n.toVector3Js(), planePos.toPoint3Js()));
    }

    mirrorX(pos?: number): this
    {
        const planePos = (typeof pos === 'number') ? new Point(pos, 0, 0) : this.bbox()?.center() ?? new Point([0, 0, 0]);
        return this.mirror('x', planePos);
    }

    mirrorY(pos?: number): this
    {
        const planePos = (typeof pos === 'number') ? new Point(0, pos, 0) : this.bbox()?.center() ?? new Point([0, 0, 0]);
        return this.mirror('y', planePos);
    }
    
    mirrorZ(pos?: number): this
    {       
        const planePos = (typeof pos === 'number') ? new Point(0, 0, pos) : this.bbox()?.center() ?? new Point([0, 0, 0]);
        return this.mirror('z', planePos);
    }

    /** Project this Curve onto a plane, flattening all control points onto it.
     *  @param plane - a named base plane ('xy', 'yz', 'xz', 'front', 'back', 'left', 'right')
     *               or an object { normal: PointLike, origin?: PointLike } for an arbitrary plane.
     *               If no origin is given for a custom plane, the world origin [0,0,0] is used.
     */
    projectOnto(plane: BasePlane | { normal: PointLike; origin?: PointLike }): this
    {
        let normal: Vector;
        let origin: Point;

        if (isBasePlane(plane))
        {
            const def = BASE_PLANE_NAME_TO_PLANE[plane];
            normal = Vector.from(def.normal as [number, number, number]);
            origin = new Point(0, 0, 0);
        }
        else
        {
            normal = Vector.from(plane.normal);
            origin = plane.origin ? Point.from(plane.origin) : new Point(0, 0, 0);
        }

        const n = normal.normalize();

        // Project a single point onto the plane: P' = P - dot(P - Q, N) * N
        const projectPoint = (p: Point): Point =>
        {
            const dot = (p.x - origin.x) * n.x + (p.y - origin.y) * n.y + (p.z - origin.z) * n.z;
            return new Point(p.x - dot * n.x, p.y - dot * n.y, p.z - dot * n.z);
        };

        // When the curve's own plane is parallel to the target, the projection is a rigid
        // translation along the normal — the in-plane geometry is untouched, so a circle
        // stays a circle. (This includes projecting an XY curve onto XY, which used to
        // resample the whole thing to achieve nothing.)
        const own = this.normal();
        if (own && Math.abs(Math.abs(own.normalize().dot(n)) - 1) < 1e-9)
        {
            const start = this.start();
            const signed = (start.x - origin.x) * n.x + (start.y - origin.y) * n.y + (start.z - origin.z) * n.z;
            // holes are coplanar with the boundary, so the same translation carries them
            return this._shift(-signed * n.x, -signed * n.y, -signed * n.z);
        }

        // An oblique projection compresses one in-plane direction, so it is not a
        // similarity. hypercurve's only general affine is on CurveRegion2, which needs a
        // closed curve; anything else resamples.
        const pts = this.tessellate().map(p => projectPoint(p));
        const holes = this.holes().map(h => h.projectOnto(plane));  // resampled the same way
        this.update(Curve.Polyline(pts.map(p => [p.x, p.y, p.z] as [number, number, number])));
        return this._setHoles(holes);
    }

    /** Flatten this Curve onto a coordinate plane: project it onto the plane through the
     *  origin perpendicular to `axis` and drop the doubles that creates — segments that
     *  collapse onto each other (the two vertical edges of a wall outline) or onto nothing
     *  (an edge running along the axis). Mirrors Solid.flatten() / ShapeCollection.flatten().
     *
     *  @param axis  Axis to collapse along ('x' | 'y' | 'z', default 'z' — onto the XY plane).
     */
    flatten(axis: Axis = 'z'): this
    {
        const normal: [number, number, number] = (axis === 'x') ? [1, 0, 0]
                                               : (axis === 'y') ? [0, 1, 0]
                                               :                  [0, 0, 1];
        this.projectOnto({ normal, origin: [0, 0, 0] });

        // Fresh, plain, non-scene-bound pieces: Curve.Compound() consumes them and the
        // dropped ones must never be shapes that live in the scene.
        const segs = this._atomicSegments();
        if (segs.length > 1)
        {
            // Projecting stacks segments that were apart along the axis (the two horizontal
            // edges of a wall outline) and collapses those running along it to nothing.
            const seen = new Set<string>();
            const kept = segs
                .filter(s => s.length() > Curve.ZERO_LENGTH_TOLERANCE)
                .filter(s =>
                {
                    const key = s._flatKey();
                    if (seen.has(key)) { return false; }
                    seen.add(key);
                    return true;
                });

            if (kept.length > 0 && kept.length < segs.length)
            {
                this.update((kept.length === 1) ? kept[0] : Curve.Compound(kept));
            }
        }
        // flat now: named as a flattened Solid is (purlin → purlinFlat)
        this._nameFlat(this);
        return this;
    }

    /** Order- and direction-independent key for this Curve's geometry, used by flatten()
     *  and ShapeCollection.flatten() to filter out curves that flattened onto each other. */
    _flatKey(tolerance: number = 1e-5): string
    {
        return this.tessellate()
            .map(p => [p.x, p.y, p.z]
                        .map(c => (Math.round(c / tolerance) * tolerance + 0).toFixed(6))
                        .join(','))
            .sort()
            .join('|');
    }

    /** Build an in-plane { normal, x, y } frame from a plane normal, aligning x to
     *  the closest global axis not parallel to the normal (right-handed y = n × x). */
    private _frameFromNormal(normal: Vector, tolerance: number = 1e-6): { normal: Vector, x: Vector, y: Vector }
    {
        const n = normal.copy().normalize();
        const candidates: Vector[] = [ Vector.from(1,0,0), Vector.from(0,1,0), Vector.from(0,0,1) ];
        const xDir = candidates
            .filter(c => Math.abs(c.dot(n)) < 1 - tolerance)
            .sort((a, b) => Math.abs(a.dot(n)) - Math.abs(b.dot(n)))[0];

        const x = xDir.copy().subtract(n.copy().scale(xDir.dot(n))).normalize();
        const y = n.copy().cross(x).normalize();
        return { normal: n, x, y };
    }

    /** For a straight line lying on an axis-aligned coordinate plane (one coordinate
     *  constant along its whole length), return that plane's frame. Straight lines are
     *  planar-ambiguous, so this gives offset() a well-defined plane. When several
     *  coordinates are constant (an axis-aligned line), the normal is chosen Z→Y→X.
     *  Returns null for a fully diagonal line (no constant coordinate). */
    private _straightLineCoordPlane(tolerance: number = 1e-6): { normal: Vector, x: Vector, y: Vector } | null
    {
        const s = this.start().toArray();
        const e = this.end().toArray();

        // A straight line's endpoints share a coordinate ⇒ the whole (collinear) line does.
        const xConst = Math.abs((s[0] ?? 0) - (e[0] ?? 0)) <= tolerance;
        const yConst = Math.abs((s[1] ?? 0) - (e[1] ?? 0)) <= tolerance;
        const zConst = Math.abs((s[2] ?? 0) - (e[2] ?? 0)) <= tolerance;

        // Prefer a Z normal (XY plane), then Y (XZ), then X (YZ) when ambiguous.
        let normal: Vector | null = null;
        if (zConst)      normal = Vector.from(0, 0, 1);
        else if (yConst) normal = Vector.from(0, 1, 0);
        else if (xConst) normal = Vector.from(1, 0, 0);

        return normal ? this._frameFromNormal(normal, tolerance) : null;
    }

    /** Merge runs of adjacent, same-direction line segments into single segments.
     *
     *  Collinearity is decided exactly by hypercurve, which compares the segments' supports
     *  rather than measuring an angle against a tolerance. It also keeps what a tolerance test
     *  gets wrong: arcs are preserved (this used to refuse any curve containing one), the
     *  closed seam is considered like any other joint, and a collinear *reversal* is left
     *  alone — a spike doubling back on itself is authored topology, not a redundant vertex.
     *
     *  `colinearTol` is accepted and ignored; there is no tolerance to spend.
     */
    mergeColinearLines(colinearTol: number = 1e-3): this
    {
        void colinearTol;
        try { return this.update(Curve.fromCsgrs(this.inner().mergeCollinear())); }
        catch (e)
        {
            console.warn(`Curve::mergeColinearLines(): ${e}. Leaving the curve unchanged.`);
            return this;
        }
    }

    /** Close this curve by adding a segment from end back to start.
     *  If already closed, returns self unchanged. */
    close(): this
    {
        if (this.isClosed()) return this;
        // Append a closing segment to the exact geometry. Rebuilding from controlPoints()
        // (as this used to) turned a closed arc into a two-chord degenerate ring.
        try
        {
            return this.update(Curve.fromCsgrs(this.inner().closePath()));
        }
        catch (e)
        {
            console.warn(`Curve::close(): native close failed ("${e}"); leaving curve open.`);
            return this;
        }
    }

    /** The corner points of this Curve, indexed exactly as the kernel indexes them:
     *  corner `vi` is the junction of segment `vi-1` and segment `vi`, i.e. the start of
     *  segment `vi`. Closed curves have a corner at every index; on open curves index 0 is
     *  the free start point and is not a corner.
     *
     *  Deliberately does NOT collapse coincident points the way vertices() does — that
     *  would shift the indices out of step with the kernel. */
    private _cornerPoints(): Array<Point>
    {
        return this.segments().toArray().map(seg => new Point(seg.start()));
    }

    /** Resolve a corner selection to kernel corner indices.
     *
     *  Accepts an index (negative counts from the end, as in segment()), a point (the
     *  nearest corner wins), a Vertex, a selector string, a ShapeCollection, or an array
     *  mixing those. Returns undefined for "every corner", which is what the kernel wants
     *  when `at` is omitted. */
    private _resolveCornerIndices(at?: CurveCornerSelection): Uint32Array|undefined
    {
        if (at === undefined || at === null) { return undefined; }
        if (at instanceof Uint32Array) { return at; } // already kernel indices

        const corners = this._cornerPoints();
        if (corners.length === 0) { return new Uint32Array(); }

        // A flat array of numbers is a PointLike ([x,y] / [x,y,z]), never a list of
        // indices — isPointLike([0,2]) is true, so there is no way to tell them apart.
        // Several corners by index therefore go through a Uint32Array (handled above).
        // An empty array means "no corners", which isPointLike would otherwise swallow.
        const items: Array<any> =
            (at instanceof ShapeCollection) ? at.toArray()
            : (Array.isArray(at) && at.length === 0) ? []
            : (Array.isArray(at) && !isPointLike(at)) ? at
            : [at];

        const indices = new Set<number>();

        for (const item of items)
        {
            // selector string: resolve to shapes, then treat those as points
            if (typeof item === 'string')
            {
                const selected = this.select(item);
                const shapes = (selected instanceof ShapeCollection) ? selected.toArray() : [selected];
                shapes.filter(Boolean).forEach(s =>
                {
                    const i = this._nearestCornerIndex(corners, new Point((s as any).center?.() ?? s));
                    if (i !== undefined) { indices.add(i); }
                });
                continue;
            }

            // plain index, negative counts from the end
            if (typeof item === 'number' && Number.isInteger(item))
            {
                const i = item < 0 ? corners.length + item : item;
                if (i >= 0 && i < corners.length) { indices.add(i); }
                else { console.warn(`Curve: corner index ${item} is out of bounds, skipped`); }
                continue;
            }

            const i = this._nearestCornerIndex(corners, new Point(item));
            if (i !== undefined) { indices.add(i); }
        }

        return new Uint32Array([...indices].sort((a, b) => a - b));
    }

    /** Index of the corner nearest `p`. */
    private _nearestCornerIndex(corners: Array<Point>, p: Point): number|undefined
    {
        let best: number|undefined = undefined;
        let bestDist = Infinity;
        corners.forEach((c, i) =>
        {
            const d = c.distance(p);
            if (d < bestDist) { bestDist = d; best = i; }
        });
        return best;
    }

    /** Fillet (round) the sharp corners of a Curve with arcs of `radius`.
     *  Works on both closed curves (every corner) and open curves (interior corners
     *  only — the two free endpoints are not corners). Corners where the radius does
     *  not fit are left sharp.
     *
     *  @param at  Optional corner filter: only these corners are filleted. Accepts a
     *             corner index (negative counts from the end), a point (the nearest
     *             corner wins), a Vertex, a selector string, a ShapeCollection, or an
     *             array mixing those. Omit to fillet every corner.
     *
     *             NOTE: a flat array of numbers is always read as a point — `[0, 2]` is
     *             the point (0,2), not corners 0 and 2, because the two are
     *             indistinguishable. Pass several indices as a Uint32Array.
     *
     *  @example curve.fillet(5)                          // every corner
     *  @example curve.fillet(5, 0)                       // just the first corner
     *  @example curve.fillet(5, -1)                      // just the last corner
     *  @example curve.fillet(5, new Uint32Array([0, 2])) // corners 0 and 2
     *  @example curve.fillet(5, [10, 10, 0])             // the corner nearest that point
     *  @example curve.fillet(5, 'vertex<<->[0,0,0]')     // the corner nearest the origin
     */
    fillet(radius: number, at?: CurveCornerSelection): this|null
    {
        try { return this.update(Curve.fromCsgrs(this.inner().fillet(radius, this._resolveCornerIndices(at)))); }
        catch (e) { console.warn('Curve.fillet():', e); return this; }
    }

    /** A smooth curve through this curve's vertices: its corners become bends, in space as
     *  well as in a plane. The new curve passes through every vertex and only looks at each
     *  vertex's neighbours, so a straight run between two corners gets a slight curve too.
     *  Use {@link fillet} to round corners and keep the straight parts straight. */
    smooth(): this
    {
        try { return this.update(Curve.fromCsgrs(this.inner().smooth())); }
        catch (e) { console.warn('Curve.smooth():', e); return this; }
    }

    /** Chamfer (bevel) the sharp corners of a Curve, cutting back `setback` along
     *  each edge. Works on both closed and open curves (interior corners only).
     *
     *  @param at  Optional corner filter — see fillet(). Omit to chamfer every corner. */
    chamfer(setback: number, at?: CurveCornerSelection): this
    {
        try { return this.update(Curve.fromCsgrs(this.inner().chamfer(setback, this._resolveCornerIndices(at)))); }
        catch (e) { console.warn('Curve.chamfer():', e); return this; }
    }

    /** Fillet only the corners nearest the given curve parameters. */
    filletAtParams(radius: number, at: Array<number>): this|null
    {
        if (!Array.isArray(at) || at.length === 0) { return this.fillet(radius); }
        // Map each param to the point on the curve there, then let fillet() snap those
        // points to their nearest corners.
        const pts = at.map(t => new Point(this.inner().pointAt(t)));
        return this.fillet(radius, pts);
    }

    /** Extend the curve by `length` at its start / end / both, along the endpoint
     *  tangent(s). Rebuilds as a polyline through the extended vertices. */
    extend(length: number, side: 'start'|'end'|'both' = 'end'): this
    {
        // Append a straight span along the endpoint tangent, keeping the exact geometry.
        // This used to rebuild the whole curve as a polyline through controlPoints(), which
        // collapsed any arc to a chord just to add a straight tail.
        try
        {
            const extended = Curve.fromCsgrs(this.inner().extend(length, side));
            // An extension runs along the endpoint tangent, so on a straight end segment the
            // old endpoint stops being a corner: merge it away rather than leave an extra
            // segment. (Arc-bearing curves are left alone by mergeColinearLines.)
            return this.update(extended.mergeColinearLines());
        }
        catch (e)
        {
            console.warn(`Curve::extend(): native extend failed ("${e}"); curve unchanged.`);
            return this;
        }
    }

    /** Arrange copies of this Curve on a 3-D grid.
     *  Counts are floored and clamped to at least 1, so `grid(4, 3, 0)` is a flat 4x3 grid
     *  in XY rather than an empty collection.
     *  @param spacing Distance between copy origins, uniform or per axis.
     *  @returns ShapeCollection<Curve> of all copies - this Curve itself is the copy at
     *      cell [0,0,0] (like row()), so the scene never gets a duplicate on top of it.
     */
    grid(cx:number=2, cy:number=2, cz:number=1, spacing:number|PointLike=2):ShapeCollection<Curve>
    {
        const [nx, ny, nz] = gridCounts([cx, cy, cz], 'Curve::grid()');

        const spacingVector = (typeof spacing === 'number')
            ? new Vector(spacing, spacing, spacing)
            : Vector.from(spacing)
        const name = this.name() as string | undefined;
        const curves = new ShapeCollection<Curve>()

        for(let x=0; x<nx; x++)
        {
            for(let y=0; y<ny; y++)
            {
                for(let z=0; z<nz; z++)
                {
                    const curve = (x === 0 && y === 0 && z === 0) ? this : this.copy()
                    if(curve)
                    {
                        curve.move(
                            x * spacingVector.x,
                            y * spacingVector.y,
                            z * spacingVector.z,
                        )
                        curves.add(curve)
                    }
                }
            }
        }

        ShapeCollection._nameGrid(curves, name, nx, ny, nz);
        return curves
    }

    /** Create a row of copies of this Curve with specific spacing between them
     *
     *  Spacing is measured from the bounding boxes of the curves, so they are placed adjacent plus the specified spacing.
     *
     *  @param count     - number of copies in the row (including the original)
     *  @param spacing   - distance between bounding boxes of copies (default: 10)
     *  @param direction - direction of the row (default: 'x')
    */
    row(count:number, spacing:number=10, direction:PointLike|Axis='x'):ShapeCollection<Curve>
    {
        const dirVec = Vector.from(direction).normalize(); // auto converts Axis
        const bbox = this.bbox();
        const offsetSize = bbox
            ? new Vector(bbox.width(), bbox.depth(), bbox.height())
                .scale(dirVec)
                .length()
            : 0;

        const curves = new ShapeCollection<Curve>();

        new Array(count).fill(0).forEach((_, i) =>
        {
            const curve = (i === 0) ? this : this.copy();
            if(curve)
            {
                curve.move(dirVec.copy().scale(i * (offsetSize + spacing)));
                curves.add(curve);
            }
        });

        ShapeCollection._nameRow(curves, this.name() as string | undefined);
        return curves;
    }

    /** Fill a span with a row of copies of this Curve, like studs in a wall or joists in a floor.
     *
     *  This Curve is the first member. The span runs from its back face along `direction`: over a
     *  length, or up to the near face of another shape. By default the members sit every `spacing`
     *  from the start with a closing member flush at the end, so sheet edges land on them.
     *
     *  NOTE: `spacing` is centre to centre here, while in row() it is the gap between copies.
     *
     *  @param until      - the span: a length from the back of this Curve to the far side of the
     *                      last member, or a shape (or collection) to fill up to
     *  @param spacing    - centre-to-centre distance of the members; with 'even' the largest one
     *  @param direction  - direction of the row: an axis ('x', '-y', ...) or a vector (default: 'x')
     *  @param distribute - 'grid' (default): every `spacing` from the start, what is left in the
     *                      last bay; 'even': the span split in equal bays of at most `spacing`.
     *                      The number of bays rounds up, so a bay is `spacing` or a bit less:
     *                      a 3000 span of 38 studs at 600 gives 5 bays of 592.4.
     *  @param close      - end with a member flush with the end of the span (default: true). Use
     *                      false when `until` carries that end already, like a wall under joists.
     *  @returns ShapeCollection<Curve> of all members, this Curve the first
     *
     *  @example
     *    stud = box(38, 140, 2400)
     *    studs = stud.rowFill(3000, 600)                        // studs 600 c/c, one at 3000
     *    joist = box(3000, 50, 200)
     *    wallB = box(3000, 140, 300).move(0, 4000, 0)
     *    joists = joist.rowFill(wallB, 400, 'y', 'even', false) // equal bays up to wallB
     */
    rowFill(until:number|Shape|ShapeCollection<any>, spacing:number, direction:PointLike|AxisDirection='x', distribute:RowFillDistribute='grid', close:boolean=true):ShapeCollection<Curve>
    {
        const bbox = this.bbox();
        if(!bbox){ throw new Error('Curve.rowFill(): this Curve has no size'); }
        const dirVec = Vector.from(direction).normalize();
        const target = (typeof until === 'number') ? until : until?.bbox?.();
        const offsets = rowFillOffsets(bbox, target as any, spacing, dirVec.toArray(), distribute, close, 'Curve.rowFill()');

        const curves = new ShapeCollection<Curve>();
        offsets.forEach((offset, i) =>
        {
            const member = (i === 0) ? this : this.copy();
            member.move(dirVec.copy().scale(offset));
            curves.add(member);
        });

        ShapeCollection._nameRow(curves, this.name() as string | undefined);
        return curves;
    }

    /** Extend this curve to another curve or shape collection.
     *  Fires a probe ray from each end along its tangent direction, finds where it meets
     *  `other`, and extends the nearer end by that amount.
     *
     *  A REAL crossing always wins over a closest-approach guess, whichever end it is on:
     *  the whole ray is searched for true intersections first, and only when nothing crosses
     *  does it fall back to the nearest approach (which is what makes `extendTo()` work for
     *  converging-but-not-meeting curves). Without that order a curve that genuinely crosses
     *  a target 300 away could lose to the *other* end drifting within 4 of it, and the wrong
     *  end would move.
     */
    extendTo(other: Curve | ShapeCollection<Curve>): this
    {
        const targets: Curve[] = ShapeCollection.isShapeCollection(other)
            ? (other as ShapeCollection<Curve>).curves().toArray()
            : [other as Curve];

        if (targets.length === 0) return this;

        const startPt = new Point(this.start());
        const endPt   = new Point(this.end());
        const tangentEnd   = this.tangentAt(endPt)?.normalize();
        // the 'start' side probes backwards, against the curve's own direction
        const tangentStart = this.tangentAt(startPt)?.normalize()?.scale(-1);

        type Reach = { dist: number, side: 'start'|'end', target: Curve };

        const nearestReach = (exactOnly: boolean): Reach|null =>
        {
            let best: Reach|null = null;

            targets.forEach(target =>
            {
                ([['end', endPt, tangentEnd], ['start', startPt, tangentStart]] as const)
                    .forEach(([side, from, dir]) =>
                    {
                        if(!dir){ return; }
                        const d = this._rayReachDist(from, dir, target, exactOnly);
                        if (d !== null && d > 1e-6 && (best === null || d < best.dist))
                        {
                            best = { dist: d, side, target };
                        }
                    });
            });

            return best;
        };

        const crossing = nearestReach(true);
        const best = crossing ?? nearestReach(false);

        if (!best)
        {
            console.error('Curve::extendTo(): No valid extension found to target curves. Returning original curve.');
            return this;
        }

        // A real crossing is LANDED ON, not measured out to. hypercurve rebuilds the end segment
        // with the crossing itself as its endpoint, so the extended curve genuinely touches the
        // target. `extend(distance)` cannot: it places the tip at `anchor + direction x length`,
        // which misses by a float residue — and since the booleans here are exact, a residue is
        // a gap. A curve extended to a wall and then cut against it left a hair-thin bridge
        // instead of separating, and no amount of extra accuracy in the measurement fixed it.
        //
        // The distance search above still decides WHICH end moves and to WHICH target; only the
        // extension itself moves into the exact kernel. The sampled fallback (nothing crosses,
        // just converging) has no crossing to land on and keeps the measured extend().
        if (crossing)
        {
            const landed = this._landOnExactly(best.target, best.side);
            if (landed) { return landed; }
        }
        return this.extend(best.dist, best.side);
    }

    /** Extend one end so it ends EXACTLY on `target`, via hypercurve's
     *  `extend_endpoint_to_point`. Null when the exact route declines — an arc end (no straight
     *  continuation to intersect), a spline, non-coplanar operands, or nothing crossing ahead —
     *  and the caller falls back to extending by the measured distance. */
    private _landOnExactly(target: Curve, side: 'start'|'end'): this|null
    {
        try
        {
            return this.update(Curve.fromCsgrs(this.inner().extendToCurve(target.inner(), side)));
        }
        catch (e)
        {
            return null;
        }
    }

    /** Distance along the ray (origin + unit dir) at which it reaches `target`.
     *  Returns null when the ray does not reach it forwards.
     *
     *  Answered EXACTLY where it can be: hypercurve's native `intersect()` gives the true
     *  crossing point, and the nearest one ahead of `origin` is the answer. Only when nothing
     *  actually crosses does this fall back to the sampled closest approach — and callers that
     *  want to know the difference pass `exactOnly`.
     *
     *  This used to go straight to `closestPoints()`, whose accuracy is set by its 30 seed
     *  samples and its 15-iteration alternating-closest-point refinement. The probe is
     *  deliberately far longer than the gap being measured, so those seeds land ~1/30th of the
     *  PROBE apart and the refinement converges slowly wherever the crossing angle is shallow:
     *  the error grew with the length of the probe rather than shrinking with the length of the
     *  extension, leaving a beam extended to a wall line several mm short of it.
     */
    private _rayReachDist(origin: Point, dir: Vector, target: Curve, exactOnly: boolean = false): number | null
    {
        // Probe long enough to reach well past the target
        const probeLen = this.length() * 10 + target.length() * 2 + 1000;
        const probe = Curve.Line(
            origin,
            new Point(
                origin.x + dir.x * probeLen,
                origin.y + dir.y * probeLen,
                origin.z + dir.z * probeLen,
            ),
        );

        // Project onto the ray: t = (pt - origin) · dir
        const along = (pt: Point): number => (pt.x - origin.x) * dir.x
                                          + (pt.y - origin.y) * dir.y
                                          + (pt.z - origin.z) * dir.z;

        // 1. Exact: a true crossing, nearest one ahead of the origin
        const hits = probe._intersectPoints(target);
        if (hits && hits.length)
        {
            const forward = hits.map(along).filter(t => t > 1e-6);
            if (forward.length) { return Math.min(...forward); }
        }
        if (exactOnly) { return null; }

        // 2. Nothing crosses: the closest approach is the best answer available
        const pair = probe.closestPoints(target);
        if (!pair) return null;
        const t = along(pair[0]);
        return t > 0 ? t : null;
    }

    /** Offset a Curve a given amount (+grows / −shrinks).
     *
     *  `cornerType` decides how a convex corner is reconnected, and is honoured now — it used
     *  to be accepted and dropped, so every corner behaved as `'smooth'`:
     *  - `'sharp'` (default): the corner stays a point, mitred wherever a miter exists.
     *  - `'round'`: an arc of radius `|distance|` centred on the original corner.
     *  - `'smooth'`: mitred, but a corner sharper than ~29° — whose miter would run out past
     *    four times the offset distance — is arced instead. The historical behaviour.
     *
     *  `planeNormal` picks the side for a single straight line, as in the brep kernel: it offsets
     *  along `planeNormal × direction`, so `line([0,0,0],[100,0,50]).offset(-10, null, [0,-1,0])`
     *  goes down, below the line. Without it a line offsets to a fixed side (see below).
     */
    @sceneUpdate
    offset(distance: number, cornerType:'sharp'|'round'|'smooth'|null='sharp', planeNormal?: PointLike): Curve|null
    {
        if(!this.isPlanar()){ throw new Error(`Curve::offset(): Cannot offset a non-planar curve!`);}
        cornerType = cornerType ?? 'sharp';

        // NOTE: there used to be a fast path here that rebuilt a circle at radius + distance,
        // because the native offset returned a tessellated ring. The native offset now
        // preserves arcs, so an offset circle comes back as an exact circle on its own.

        // Single straight open line: offsetting is a perpendicular translate within the line's
        // plane, but the native offset picks its side from the curve's internal winding — which
        // flips non-deterministically. Choose the side deterministically instead: the in-plane
        // perpendicular (normal × direction), oriented so its leading component is positive —
        // i.e. toward +X; if the line is parallel to X, toward +Y; otherwise +Z. So a positive
        // `distance` always offsets a line the same way, independent of its start→end direction.
        if(!this.isClosed() && this.isStraight())
        {
            const t = this.direction().normalize();
            if(planeNormal)
            {
                const d = Vector.from(planeNormal).cross(t);
                if(d.length() > 1e-6)
                {
                    const off = d.normalize().scale(distance);
                    return this.translate(off.x, off.y, off.z);
                }
            }
            const n = this.normal();
            if(n && n.length() > 1e-6)
            {
                const d = n.copy().cross(t); // perpendicular to the line, in its plane
                if(d.length() > 1e-6)
                {
                    d.normalize();
                    const EPS = 1e-9;
                    const lead = Math.abs(d.x) > EPS ? d.x : (Math.abs(d.y) > EPS ? d.y : d.z);
                    if(lead < 0) { d.scale(-1); }
                    const off = d.scale(distance);
                    return this.translate(off.x, off.y, off.z);
                }
            }
            // else: fall through to the native offset below.
        }

        try
        {
            // meshup convention: +distance always grows, −distance always shrinks,
            // regardless of winding. hypercurve offsets a fixed side, so pick the sign.
            const sign = this._offsetGrowSign();
            const off = this.inner().offset(distance * sign, undefined, cornerType);
            return this.update(Curve.fromCsgrs(off));
        }
        catch (e)
        {
            console.warn(`Curve::offset(): offset failed: "${e}". Returning null.`);
            return null;
        }
    }

    /** Sign such that a positive `distance` grows a closed curve and negative shrinks it,
     *  independent of winding.
     *
     *  meshup's convention is grow/shrink; hypercurve offsets a fixed side ("left of travel
     *  direction"), so which side that is depends on the curve's winding. For a closed
     *  curve the winding IS the sign of the enclosed signed area, so one kernel call
     *  answers it — this used to run two extra probe offsets and compare the results,
     *  making every `offset()` cost three offsets.
     *
     *  Open curves have no winding to read, so they keep the bbox probe.
     */
    private _offsetGrowSign(): number
    {
        try
        {
            if(this.isClosed())
            {
                // Traversing a positively-wound (CCW) boundary keeps the interior on the
                // left, so a left offset moves inward — negate to make +distance grow.
                const signedArea = this.inner().area();
                return (signedArea > 0) ? -1 : 1;
            }
            const size = (c: Curve): number => {
                const b = c.bbox();
                return b ? (b.width() + b.depth() + b.height()) : 0;
            };
            const s0 = size(this);
            // Sharp for the probe regardless of what the caller asked: this only compares
            // bbox sizes to read a direction, and mitred corners keep the probe closest to
            // the original outline.
            const s1 = size(Curve.fromCsgrs(this.inner().offset(1e-3, undefined, 'sharp')));
            return (s1 >= s0) ? 1 : -1;
        }
        catch { return 1; }
    }

    /** Keep the part of this Curve between two positions along its length, given as fractions
     *  of the length in [0, 1] (`trim(0.25, 0.75)` keeps the middle half). Mutates in place
     *  and returns `this`; the result is always an open Curve. */
    trim(t0: number, t1: number): this;
    /** Trim this Curve with an axis-aligned plane — the same as cutoff(). */
    trim(at: Axis, coord?: number, smallest?: boolean): Curve | ShapeCollection<Curve> | null;
    /** Trim this Curve with another Curve — the same as cutoffBy(). */
    trim(other: Curve, keepSmallest?: boolean): Curve | ShapeCollection<Curve> | null;
    /** Trim this Curve, like Solid.trim(), Polygon.trim() and brep's Shape.trim(), and more:
     *  - `trim(other, keepSmallest?)`: cut by another Curve and keep a piece — see cutoffBy().
     *  - `trim(at, coord?, smallest?)`: cut by the plane `{ <at> = coord }` — see cutoff().
     *  - `trim(t0, t1)`: keep the part between two positions along the length (fractions in
     *    [0, 1]). Mutates in place and returns `this`. */
    trim(otherOrAtOrT0: Curve | Axis | number, keepOrCoordOrT1?: boolean | number, smallest?: boolean): Curve | ShapeCollection<Curve> | null
    {
        if (otherOrAtOrT0 instanceof Curve)
        {
            return this.cutoffBy(otherOrAtOrT0, keepOrCoordOrT1 as boolean | undefined);
        }
        if (isAxis(otherOrAtOrT0))
        {
            return this.cutoff(otherOrAtOrT0, keepOrCoordOrT1 as number | undefined, smallest);
        }

        const [t0, t1] = [otherOrAtOrT0, keepOrCoordOrT1];
        if (!Curve._isFraction(t0) || !Curve._isFraction(t1))
        {
            throw new Error(`Curve::trim(): Invalid arguments '${t0}', '${t1}'. Use another Curve, an axis ('x', 'y' or 'z') and a coordinate, or two positions between 0 and 1.`);
        }
        if (Math.abs(t1 - t0) < TOLERANCE)
        {
            console.warn(`Curve::trim(): positions ${t0} and ${t1} leave nothing to keep — nothing trimmed. Returning original Curve.`);
            return this;
        }
        return this.update(this._trimByParam(Math.min(t0, t1), Math.max(t0, t1)));
    }

    private static _isFraction(t: unknown): t is number
    {
        return typeof t === 'number' && t >= 0 && t <= 1;
    }

    /** Pure trim() between two positions (fractions of the length): new, unattached Curves,
     *  this Curve untouched. An array, empty when the native trim fails. */
    private _trimmed(t0: number, t1: number): Array<Curve>
    {
        try
        {
            return [this._trimByParam(t0, t1)];
        }
        catch (e)
        {
            console.error('Curve::_trimmed(): Error:', e);
            return [];
        }
    }

    /** Sub-curve between arc-length parameters `t0` and `t1` (both in [0,1]),
     *  sampled to a polyline. */
    private _trimByParam(t0: number, t1: number): Curve
    {
        // Native segment-preserving trim: interior line/arc segments are kept
        // whole, only the two boundary segments are split. No tessellation.
        try
        {
            return Curve.fromCsgrs(this.inner().trim(t0, t1));
        }
        catch (e)
        {
            // Degenerate sub-range (e.g. zero-length window) — return a copy. `_copy()`, not
            // `copy()`: this is a pure sub-curve accessor, so it must not touch the scene —
            // the success path above returns a fresh, unattached curve too.
            return this._copy();
        }
    }

    /** Split the curve at parameter t, returning [left, right]. 
     *  Parameter t must be within the curve's knot domain.
     */
    split(t: number): [Curve, Curve] | null
    {
        try
        {
            return [this._trimByParam(0, t), this._trimByParam(t, 1)];
        }
        catch (e)
        {
            console.error('Curve::split(): Error:', e);
            return null;
        }
    }


    
    //// INTERACTION WITH OTHER CURVES ////

    /** The points where this curve crosses another — the raw hit finder.
     *
     *  INTERNAL: the public way to these points is `intersection(other).vertices()`, which
     *  answers with scene-managed Vertices for every kind of pair (two open curves meet in
     *  points; a curve crossing a closed one gives the piece inside, whose end vertices ARE
     *  the crossings). `intersect()` is the brep-aligned replacing op, not this.
     *
     *  Empty array if the curves genuinely do not cross, null if neither operand order could
     *  answer (see below) — a distinction the callers here rely on.
    */
    _intersectPoints(other:Curve):Array<Point>|null
    {
        /*  hypercurve's native intersect projects `other` into THIS curve's plane via an exact
            similarity and returns the 3D hit points. That plane is ill-defined for a straight
            line, and the failure is not always a quiet one: an axis-aligned line comes back
            empty one way round and THROWS ("open polyline failed (EmptyCurveString)") the
            other, for the very same pair that the swapped order solves exactly.

            So each order is attempted on its own. A single try/catch around both — what this
            used to be — let a throw on the first order swallow the swap that would have found
            the crossing, and `Curve.Line([0,0,0],[-3200,0,0]).intersect(verticalLine)` reported
            no intersection at all instead of the hit at x = -300. */
        const attempt = (a: Curve, b: Curve): Array<Point>|null =>
        {
            try
            {
                // NOT rounded. These points used to be snapped to POINT_TOLERANCE (1e-5) on the
                // way out, on the theory that a tidy number is a safer one to carry forward.
                // The opposite was true: hypercurve computes the crossing exactly, and the snap
                // threw away up to 5e-6 of it — enough to leave `intersection()` reporting a
                // bolt position that is not on either curve, and enough (until extendTo() stopped
                // measuring reaches through these points) to leave an extended curve short of the
                // shape it was extended to. A crossing that lands on 49.999999999999996 says so.
                const hits = a.inner().intersect(b.inner());
                return hits ? hits.map(p => Point.from(p)) : [];
            }
            catch (e)
            {
                return null; // this order cannot answer; the other one still might
            }
        };

        const hits = attempt(this, other);
        if (hits && hits.length) { return hits; }

        const swapped = attempt(other, this);
        if (swapped && swapped.length) { return swapped; }

        // An order that answered "no hits" without failing is a real answer
        if (hits || swapped) { return []; }

        console.error('Curve::intersect(): could not compute intersections for this curve pair.');
        return null;
    }

    /** Connect endpoints to endpoints of another Curve by creating Line
     *      and if possible create a single continuous (closed) curve.
     *      Curves that already meet at an end are only joined there: no Line is added.
     * 
     *  Setting the distance controls behaviour:
     *  - maxGap = undefined: connect both endpoints unrelated to distance
     *  - maxGap < distance(other) - can't connect
     *  - maxGap >= distance(other) - connect closest endpoints
     */
    @sceneUpdate
    connect(other:Curve, maxGap?: number):this
    {
        if(!(other instanceof Curve)){ throw new Error(`Curve::connect(): Expected a Curve. Got: ${other}`); }

        const curStart = new Point(this.start());
        const curEnd   = new Point(this.end());
        const otherStart = new Point(other.start());
        const otherEnd   = new Point(other.end());

        // Two complementary ways to pair the endpoints of both curves into a single
        // continuous loop. Pick the one with the smallest total gap: that is the
        // non-crossing pairing (crossing connectors always have a larger total length).
        const pairingA = [[curStart, otherStart], [curEnd, otherEnd]] as const;   // start↔start, end↔end
        const pairingB = [[curStart, otherEnd], [curEnd, otherStart]] as const;   // start↔end,   end↔start
        const totalGap = (pairing: typeof pairingA) => pairing.reduce((sum, [a, b]) => sum + a.distance(b), 0);
        const bestPairing = totalGap(pairingA) <= totalGap(pairingB) ? pairingA : pairingB;

        // Curves that already meet at an end are only joined, as on brep: bridging their other
        // ends too would close what nobody asked to close (an L stays open; close() closes it)
        const meet = bestPairing.some(([a, b]) => a.distance(b) <= Curve.ZERO_LENGTH_TOLERANCE);

        // Otherwise a connector line for each pair within maxGap (undefined = always connect).
        const addedLines: Array<Curve> = meet
            ? []
            : bestPairing
                .filter(([a, b]) => maxGap === undefined || a.distance(b) <= maxGap)
                .map(([a, b]) => Curve.Line(a, b));

        // Combine both curves' spans with the added connector lines into a new CompoundCurve
        const combinedCurves = new ShapeCollection<Curve>(
                    ...this.spans().toArray().concat(
                            other.spans().toArray()).concat(addedLines)).combine();
        // The combined collection should always be a Curve or CompoundCurve
        // But just to make sure:
        if(combinedCurves.count() > 1)
        {
            console.warn(`Curve::connect(): Unexpected result: more than one combined curve. Check connectivity and maxGap.`, combinedCurves);
        }

        this._curve = combinedCurves.first()?.inner();
        
        return this;
    }

    //// BOOLEAN OPERATIONS ////
    /*
        NOTES:
            - If boolean operation succeeds:
                    - Result is single Curve: current Curve is replaced by the result
                    - Result are multiple Curves: a new ShapeCollection<Curve> is returned, current Curve is unchanged (also give warning)
            - If it fails: return original curve with warning
            - the operant (other) is not modified/removed in either case
    */

    /** Perform a boolean operation against another Curve
     *  Dispatches to the correct WASM method based on curve types.
     *  @returns ShapeCollection<Curve> of result Curves (each with holes attached), or null on error.
     */
    /** Perform a boolean operation against another Curve via hypercurve's exact
     *  NATIVE region engine (arcs/lines preserved, no tessellation). Both curves are
     *  closed regions; the other is mapped into this curve's plane by an exact
     *  similarity. Returns result Curves (each with holes attached), or null.
     *
     *  `allowEmpty` separates the two things an empty region list can mean: by default an
     *  empty result is reported as a failure (null), which is what the single-cutter ops
     *  have always done; with `allowEmpty` it comes back as an EMPTY collection instead, so
     *  a caller folding several cutters can tell "the cutter swallowed this piece" (empty)
     *  from "the boolean broke" (null). */
    private _booleanOp(other: Curve, operation: 'union'|'difference'|'intersection', allowEmpty: boolean = false): ShapeCollection<Curve> | null
    {
        try
        {
            const regions = this.inner().boolean(other.inner(), operation) as Array<any>;
            if (!regions || regions.length === 0) { return allowEmpty ? new ShapeCollection<Curve>() : null; }
            const curves = regions.map(rg =>
            {
                // Preserve this Curve's concrete class (e.g. a scene-bound SmartCurve
                // subclass) rather than minting a plain Curve via fromCsgrs — otherwise a
                // boolean that splits into several regions yields untracked plain Curves
                // that never appear in the scene. `_copy()` clones as the same class
                // without auto-registering (the caller/editor places the results); we
                // then swap in the region's geometry. Mirrors replicate()/array().
                const exterior = this._copy();
                const holes = (rg.holes() as Array<Curve3DJs>).map(h => Curve._withoutSeamVertices(h));
                exterior.update(holes.reduce((ext, h) => ext.withHole(h),
                                             Curve._withoutSeamVertices(rg.exterior as Curve3DJs)));
                return exterior;
            });

            // Along an edge the two shapes share, the boolean hands back a sliver that folds back
            // on itself — real length, real bbox, no area. It is not a piece of the answer, and a
            // caller taking the first result (or offsetting it) gets nothing usable from it.
            const kept = curves.filter(c => !Curve._isDegenerateRegion(c));
            if (kept.length === 0)
            {
                if (curves.length)
                {
                    console.warn(`Curve::${operation}(): the two shapes meet only along an edge — `
                               + `what they share encloses no area. Returning ${allowEmpty ? 'nothing' : 'null'}.`);
                }
                return allowEmpty ? new ShapeCollection<Curve>() : null;
            }
            return new ShapeCollection<Curve>(...kept);
        }
        catch (e)
        {
            console.warn(`Curve::${operation}(): hypercurve boolean failed:`, e);
            return null;
        }
    }

    /** Drop the vertices a boolean leaves in the middle of a straight run.
     *
     *  Where the cut travels along an edge the two shapes share, the region engine splits that
     *  edge at the point the other boundary ended on and hands the result back as two collinear
     *  segments — a corner that is not one. A cut quad came back with five vertices and five
     *  edges, which is what a script counting corners sees. hypercurve CERTIFIES collinearity
     *  rather than measuring it against a tolerance, and leaves arcs and genuine reversals
     *  alone, so this removes only vertices that carry no shape. */
    private static _withoutSeamVertices(region: Curve3DJs): Curve3DJs
    {
        try { return region.mergeCollinear(); }
        catch (e) { return region; }    // not mergeable (a spline path): keep it as it came
    }

    /** Whether a region a boolean produced encloses nothing.
     *
     *  Two shapes that share an edge — a post whose top IS the roof line the diagonal sits on —
     *  make the region engine emit a sliver along that edge: a path that runs out and back, with
     *  a length of hundreds and an area of 1e-4. It is float noise wearing the shape of a region,
     *  and it survives into `cutoffBy()`/`difference()` results as an extra piece.
     *
     *  Measured as the region's own isoperimetric ratio — area over the square of a quarter of
     *  its perimeter — which is 1 for a square, ~0.79 for a circle, ~1e-5 for a hair-thin but
     *  REAL sliver, and ~1e-9 for that noise. Being a ratio it is scale-free: the same test holds
     *  whether the model is in millimetres or metres, which no absolute area threshold can do. */
    private static _isDegenerateRegion(region: Curve): boolean
    {
        try
        {
            const perimeter = region.inner().length();
            if (!(perimeter > 0)) { return true; }
            // The exterior's own area, not area(): a region is degenerate on its own outline,
            // whatever holes were hung on it.
            return Math.abs(region.inner().area()) / ((perimeter / 4) ** 2) < Curve.DEGENERATE_REGION_RATIO;
        }
        catch (e)
        {
            return false;   // cannot tell: keep the region, as this has always done
        }
    }

    /** Boolean union of this (closed) Curve with another (closed) Curve.
     *  Both curves must be closed and coplanar.
     *  Returns the exterior outlines of the resulting regions,
     *  or null on error.
     */
    @sceneReplaceOrKeep
    union(other: Curve): Curve|ShapeCollection<Curve>|null
    {
        const bool = this._booleanOp(other, 'union')?.checkSingle() || null;
        if(bool instanceof Curve){ return this.update(bool);}
        else if (bool instanceof ShapeCollection)
        {
            console.warn('Curve::union(): Result are multiple curves. Returning a ShapeCollection<Curve>');
            return bool;
        }
        else { console.warn('Curve::union(): Boolean operation failed. Returning null.'); return null; }
    }

    /** Boolean subtraction: this Curve minus one or more cutters.
     *
     *  Cutters can be single Curves, ShapeCollections of Curves, or any mix of the two, so
     *  `band.difference(layer('rafters').shapes())` works like it does on Solid and Polygon.
     *  All curves must be closed and coplanar. Two kinds of cutter are skipped with a warning
     *  rather than wrecking the result: members of a collection that are not Curves, and a
     *  cutter that IS this very Curve — a layer collection routinely contains the very shape
     *  you are cutting, and subtracting a region from itself leaves nothing.
     *
     *  Cutters are applied in order, each one to every piece produced so far, so a cutter that
     *  splits the region in two is still followed correctly by the next cutter. A cutter whose
     *  boolean fails is skipped (warning) and its piece kept, so one bad cutter in a collection
     *  no longer costs you the whole result.
     *
     *  Returns the exterior outlines of the resulting regions: this Curve when a single region
     *  is left (geometry replaced in place), a ShapeCollection<Curve> when the cut split it into
     *  several (this Curve unchanged), or null when the cutters removed everything — or, for a
     *  single cutter, when the boolean failed outright.
     */
    @sceneReplaceOrKeep
    difference(...others: Array<Curve|ShapeCollection<Curve>>): Curve|ShapeCollection<Curve>|null
    {
        const cutters = this._collectCutters(others, 'difference');
        return cutters.length ? this._differenceCutters(cutters) : this;
    }

    /** Flatten difference()/subtract() arguments into usable cutter Curves: unwrap
     *  ShapeCollections, drop anything that is not a Curve, and drop this Curve itself. */
    private _collectCutters(others: Array<Curve|ShapeCollection<Curve>>, label: string): Array<Curve>
    {
        const flat = others.flatMap(o =>
            ShapeCollection.isShapeCollection(o) ? (o as ShapeCollection<any>).toArray() : [o]) as Array<any>;

        const cutters = flat.filter(c => (c instanceof Curve) && c !== this) as Array<Curve>;
        const selfHits = flat.filter(c => c === this).length;
        const invalid = flat.length - cutters.length - selfHits;

        if(selfHits)
        {
            console.warn(`Curve::${label}(): skipped ${selfHits} cutter(s) that are this very Curve — a Curve cannot be subtracted from itself. `
                + `Tip: a layer collection contains the shape you are cutting too; build the cut shape on another layer or filter the cutters.`);
        }
        if(invalid){ console.warn(`Curve::${label}(): skipped ${invalid} cutter(s) that are not a Curve.`); }
        if(!cutters.length){ console.warn(`Curve::${label}(): no valid cutters. Returning the original Curve.`); }

        return cutters;
    }

    /** Apply every cutter, in order, to every piece produced so far. Pieces are the region
     *  copies made by _booleanOp(); this Curve is only updated at the very end, so the
     *  "single result replaces this / multiple results leave this alone" contract holds. */
    private _differenceCutters(cutters: Array<Curve>): Curve|ShapeCollection<Curve>|null
    {
        let pieces: Array<Curve> = [this];
        let applied = false;    // at least one boolean produced a result
        let failed = false;     // at least one boolean failed outright

        cutters.forEach(cutter =>
        {
            pieces = pieces.reduce((acc: Array<Curve>, piece) =>
            {
                const regions = piece._booleanOp(cutter, 'difference', true);
                if(regions === null){ failed = true; return acc.concat(piece); }  // keep the piece
                applied = true;
                return acc.concat(regions.toArray());   // empty when the cutter swallowed the piece
            }, []);
        });

        if(pieces.length === 0)
        {
            console.warn('Curve::difference(): the cutters removed the entire region. Returning null.');
            return null;
        }
        if(pieces.length === 1)
        {
            // Nothing succeeded and something broke: the historic single-cutter failure result.
            if(!applied && failed){ console.warn('Curve::difference(): Boolean operation failed. Returning null.'); return null; }
            return (pieces[0] === this) ? this : this.update(pieces[0]);
        }
        console.warn(`Curve::difference(): Result are ${pieces.length} curves. Returning a ShapeCollection<Curve>`);
        return new ShapeCollection<Curve>(...pieces);
    }

    /** Pure boolean difference geometry — no scene bookkeeping. Mutates in place and returns
     *  `this` for a single result, returns a new ShapeCollection when it splits into several
     *  pieces, or null on failure. Used internally (cutoffBy) so scene management doesn't fire
     *  mid-operation. */
    private _difference(other: Curve): Curve|ShapeCollection<Curve>|null
    {
        const bool = this._booleanOp(other, 'difference')?.checkSingle() || null;
        if(bool instanceof Curve){ return this.update(bool);}
        else if (bool instanceof ShapeCollection)
        {
            console.warn('Curve::difference(): Result are multiple curves. Returning a ShapeCollection<Curve>');
            return bool;
        }
        else { console.warn('Curve::difference(): Boolean operation failed. Returning null.'); return null; }
    }

    // Alias for difference (scene management runs via the decorated difference()).
    subtract(...others: Array<Curve|ShapeCollection<Curve>>): Curve|ShapeCollection<Curve>|null
    {
        return this.difference(...others);
    }

    /** Cut this Curve by another and keep the BIGGEST part of it — the same contract brep's
     *  Shape.cutoffBy() has (split, then keep the largest piece). Set keepSmallest=true for the
     *  smallest instead. Whatever kind of pair it is, the result is a part of THIS Curve.
     *
     *  - Open this Curve (e.g. a line): split at the intersection point(s) with other
     *    and keep the biggest/smallest segment.
     *  - Closed this Curve + open other (e.g. a line crossing it): split the closed
     *    curve along the cutter into two regions and keep the biggest/smallest by area.
     *  - Closed this Curve + closed other: split into the part inside the cutter and the part
     *    outside it, and keep the biggest/smallest by area.
     */
    @sceneReplaceOrKeep
    cutoffBy(other: Curve, keepSmallest?: boolean): Curve|ShapeCollection<Curve>|null
    {
        return this._cutoffBy(other, keepSmallest);
    }

    /** Cut off this Curve with the axis-aligned plane `{ <at> = coord }` and keep one piece —
     *  the Curve twin of Solid.cutoff() and Polygon.cutoff(). Keeps the biggest piece by default
     *  (by length for an open Curve, by area for a closed one); `smallest=true` keeps the
     *  smallest.
     *
     *  The plane meets the Curve's own plane in a line, and the Curve is cut by that line the
     *  way cutoffBy() cuts it, with the same result: this Curve updated in place, or a
     *  ShapeCollection when the kept part of an open Curve is several pieces. Returns the Curve
     *  unchanged (with a warning) when the plane does not split it.
     *
     *  @param at        World axis of the cutting plane's normal ('x' | 'y' | 'z').
     *  @param coord     Position of the plane along `at` (default 0).
     *  @param smallest  Keep the smallest piece instead of the biggest.
     */
    @sceneReplaceOrKeep
    cutoff(at: Axis, coord: number = 0, smallest: boolean = false): Curve|ShapeCollection<Curve>|null
    {
        if(!isAxis(at)){ throw new Error(`Curve::cutoff(): Invalid axis '${at}'. Use 'x', 'y', or 'z'.`); }

        const bb = this.bbox();
        if(!bb || coord <= bb.min()[at] || coord >= bb.max()[at])
        {
            console.warn(`Curve::cutoff(): plane '${at}=${coord}' does not split this Curve — nothing cut off. Returning original Curve.`);
            return this;
        }

        const cutter = this._axisPlaneCutter(at, coord);
        if(!cutter)
        {
            console.warn(`Curve::cutoff(): this Curve is not planar, so a plane '${at}=${coord}' does not cut it along a line — nothing cut off. Returning original Curve.`);
            return this;
        }
        return this._cutoffBy(cutter, smallest);
    }

    /** The line where the plane `{ <at> = coord }` meets this Curve's plane, long enough to
     *  cross the whole Curve. A straight Curve lies in many planes: it is taken in the one that
     *  also holds the axis, so the line runs straight across it. Null for a non-planar Curve.
     *  The caller has checked that the plane passes through the Curve's bbox, which also rules
     *  out a Curve plane parallel to the cutting plane. */
    private _axisPlaneCutter(at: Axis, coord: number): Curve|null
    {
        const axis = Vector.from(at);
        let normal: Vector|null = null;
        if(this.isStraight())
        {
            const dir = this.direction().normalize();
            normal = dir.copy().cross(axis);
            if(normal.length() < TOLERANCE) // the Curve runs along the axis: any plane holding it
            {
                normal = dir.copy().cross(Math.abs(dir.x) < 0.9 ? Vector.from(1, 0, 0) : Vector.from(0, 1, 0));
            }
            normal.normalize();
        }
        else
        {
            normal = this.getOnPlane()?.normal ?? null;
        }
        if(!normal){ return null; }

        const lineDir = normal.copy().cross(axis);
        if(lineDir.length() < TOLERANCE){ return null; }
        lineDir.normalize();

        // A point of the Curve's plane on the cutting plane: from a point of the Curve, walk
        // along the in-plane direction that climbs the axis fastest. Setting the coordinate on
        // the Curve's center instead would leave the Curve's plane whenever that is tilted.
        const climb = axis.copy().subtract(normal.copy().scale(normal.dot(axis)));
        const origin = Vector.from(this.start());
        const base = origin.add(climb.scale((coord - origin[at]) / climb[at]));

        const size = this.bbox()!.size();
        const far = (Math.hypot(size.x, size.y, size.z) || 1) * 4;
        return Curve.Line(
            base.copy().subtract(lineDir.copy().scale(far)),
            base.copy().add(lineDir.copy().scale(far)));
    }

    /** Pure cutoffBy() geometry — no scene bookkeeping, so cutoff() can cut through it. */
    private _cutoffBy(other: Curve, keepSmallest?: boolean): Curve|ShapeCollection<Curve>|null
    {
        // Region boolean only makes sense for closed curves; an open curve is
        // instead split at its intersection points (like a brep Edge/Wire cutoffBy).
        if(!this.isClosed())
        {
            return this._cutoffOpen(other, keepSmallest);
        }
        if(!other.isClosed())
        {
            return this._cutoffClosedByLine(other, keepSmallest);
        }
        return this._cutoffClosedByRegion(other, keepSmallest);
    }

    /** Split this closed Curve into the part INSIDE a closed cutter and the part OUTSIDE it,
     *  and keep whichever is bigger by area (or smaller, with keepSmallest).
     *
     *  This used to hand back the intersection outright — the part inside the cutter — and the
     *  difference for keepSmallest, without ever comparing the two. Which piece you got had
     *  nothing to do with size, so a post cut by the diagonal crossing its top corner came back
     *  as the small overlap, and keepSmallest gave the big remainder: exactly inverted whenever
     *  the cutter overlapped less than half the shape, which is the normal case. */
    private _cutoffClosedByRegion(other: Curve, keepSmallest?: boolean): Curve|ShapeCollection<Curve>|null
    {
        // allowEmpty: an empty side is a real answer here ("the cutter misses / swallows this"),
        // not the failure it is for a single-cutter difference().
        const split = (cutter: Curve) => ({
            inside: this._booleanOp(cutter, 'intersection', true),
            outside: this._booleanOp(cutter, 'difference', true),
        });

        let { inside, outside } = split(other);

        if(inside === null || outside === null)
        {
            console.warn('Curve::cutoffBy(): the region boolean failed — no cut performed. Returning original Curve.');
            return this;
        }
        if(inside.length === 0 || outside.length === 0)
        {
            // The cutter misses this Curve, or covers all of it: there is nothing to choose
            // between, and the whole Curve is both the biggest and the smallest part of itself.
            console.warn('Curve::cutoffBy(): the cutter does not divide this Curve — no cut performed. Returning original Curve.');
            return this;
        }

        const nudged = this._reCutAcrossAnUnrepresentableGap(other, inside, outside);
        if(nudged){ ({ inside, outside } = nudged); }

        // Every PIECE the cut produced, both sides together — the cutter can split the outside
        // into several, and it is the biggest single piece that is wanted, not the bigger side.
        // (Keeping a side would hand back the whole outside as a collection, whose first member
        // is whichever piece the boolean happened to emit first.) brep's Shape.cutoffBy() splits
        // and sorts its pieces the same way, as do the two branches beside this one.
        const pieces = [...inside.toArray(), ...outside.toArray()]
                            .sort((a, b) => (b.area() ?? 0) - (a.area() ?? 0));

        const winner = keepSmallest ? pieces[pieces.length - 1] : pieces[0];

        // _booleanOp() already built these as copies of this Curve, so the winner can be taken
        // in place.
        return this.update(winner);
    }

    /** Re-cut with the cutter grown by a few ULP of this Curve's own size, and take that result
     *  only when it is demonstrably the same cut with the rounding taken out.
     *
     *  Two shapes that are meant to share an edge usually miss it by a rounding — a curve
     *  extended, offset or projected onto another carries the last-bit residue of the frame it
     *  was computed in, and lands a ULP to one side or the other. Every boolean here is exact, so
     *  which side decides everything:
     *
     *  - residue OUTSIDE the shape: the cutter reaches across, the cut separates, all is well;
     *  - residue INSIDE it: the two halves stay joined by a bridge 1e-13 wide and the "cut"
     *    comes back as one pinched region;
     *  - residue crossing the edge: the halves separate, but one keeps a zero-width tab along it,
     *    so a cut quad reports five corners and five edges.
     *
     *  The width never matters to an exact boolean, only the sign — which is why making the
     *  extension a million times more accurate did not fix this, and why a few ULP of growth does.
     *  At that width two boundaries are not merely close, they are indistinguishable in f64, so
     *  nothing real can be closed by it.
     *
     *  The nudged result is accepted on evidence, not on faith: it must find MORE pieces than the
     *  exact cut (it separated what was joined), or the SAME pieces enclosing the same area with
     *  FEWER corners (it removed a phantom tab). Anything else — a cutter that genuinely bites a
     *  corner, or genuinely falls short — is left exactly as the exact boolean answered it. */
    private _reCutAcrossAnUnrepresentableGap(
        other: Curve,
        inside: ShapeCollection<Curve>,
        outside: ShapeCollection<Curve>)
        : { inside: ShapeCollection<Curve>, outside: ShapeCollection<Curve> }|null
    {
        const hair = (this.bbox()?.maxSize() ?? 0) * Curve.UNREPRESENTABLE_GAP_RATIO;
        if(!(hair > 0)){ return null; }

        const grown = other._copy().tmp().offset(hair);
        if(!grown){ return null; }

        const nudgedInside = this._booleanOp(grown, 'intersection', true);
        const nudgedOutside = this._booleanOp(grown, 'difference', true);
        if(!nudgedInside?.length || !nudgedOutside?.length){ return null; }

        const pieces = (...sets: Array<ShapeCollection<Curve>>): Array<Curve> =>
                            sets.flatMap(set => set.toArray());
        const areaOf = (ps: Array<Curve>) => ps.reduce((sum, p) => sum + (p.area() ?? 0), 0);
        const cornersOf = (ps: Array<Curve>) => ps.reduce((sum, p) => sum + p.vertices().length, 0);

        const exact = pieces(inside, outside);
        const nudged = pieces(nudgedInside, nudgedOutside);
        const takeIt = (nudged.length > exact.length)
                        || (nudged.length === exact.length
                            && cornersOf(nudged) < cornersOf(exact)
                            && Math.abs(areaOf(nudged) - areaOf(exact)) <= areaOf(exact) * 1e-9);

        return takeIt ? { inside: nudgedInside, outside: nudgedOutside } : null;
    }

    /** Split this closed Curve along an open cutter Curve into the two regions either
     *  side of the cutter chord, and keep the biggest (default) or smallest by area.
     *  Mutates and returns this; returns this unchanged when the cutter doesn't cross it. */
    private _cutoffClosedByLine(other: Curve, keepSmallest?: boolean): Curve|null
    {
        const hits = this._intersectPoints(other);
        if(!hits || hits.length < 2)
        {
            console.warn('Curve::cutoffBy(): the cutter does not cross the closed curve (need 2 intersections) — no cut performed. Returning original Curve.');
            return this;
        }

        const [d0, d1] = this.inner().knotsDomain();
        const eps = (d1 - d0) * 1e-6;

        // Params where the cutter crosses the boundary, de-duplicated and ordered.
        const params: Array<number> = [];
        for(const pt of hits)
        {
            const t = this.paramClosestToPoint(pt);
            if(t === null) continue;
            if(params.every(p => Math.abs(p - t) > eps)) params.push(t);
        }
        params.sort((a, b) => a - b);

        if(params.length < 2)
        {
            console.warn('Curve::cutoffBy(): the cutter only grazes the closed curve — no cut performed. Returning original Curve.');
            return this;
        }
        if(params.length > 2)
        {
            console.warn(`Curve::cutoffBy(): cutter crosses the closed curve ${params.length} times; using the first and last crossing.`);
        }

        const tA = params[0];
        const tB = params[params.length - 1];

        /*  A boundary arc, or NOTHING when the window between the two params is empty.
            The empty window is real: a crossing that lands on the seam — the vertex a closed
            Curve starts and ends at — puts tA at d0 or tB at d1, and one of the second
            region's two arcs then spans nothing. _trimmed() answers a degenerate window with a
            copy of the WHOLE curve (its catch-all for a range the native trim rejects), so
            asking for it folded the entire boundary into that region: it came back bigger
            than the region it was cut from and won "the biggest part", leaving the Curve
            uncut. Hit by every post whose top corner IS the end of the roof line cutting it. */
        const arc = (t0: number, t1: number): Array<Curve> =>
                        ((t1 - t0) <= eps) ? [] : this._trimmed(t0, t1);

        // The two boundary arcs between the crossings; each closed by the chord (close()).
        const region1 = this._closedRegionFromArc(arc(tA, tB));
        const region2 = this._closedRegionFromArc([...arc(tB, d1), ...arc(d0, tA)]);

        if(!region1 || !region2)
        {
            console.warn('Curve::cutoffBy(): could not build the split regions — no cut performed. Returning original Curve.');
            return this;
        }

        const a1 = region1.area() ?? 0;
        const a2 = region2.area() ?? 0;
        const bigger = (a1 >= a2) ? region1 : region2;
        const smaller = (a1 >= a2) ? region2 : region1;

        return this.update(keepSmallest ? smaller : bigger);
    }

    /** Combine boundary arc curves (in order) into a single closed region Curve by
     *  concatenating their spans and closing end→start with the cutter chord. */
    private _closedRegionFromArc(arcCurves: Array<Curve>): Curve|null
    {
        if(arcCurves.length === 0) return null;
        // Join the exact spans and close. Building this from controlPoints() replaced each
        // boundary arc with its chord, so cutting a circle in half produced a zero-area
        // "region" — and the caller decides which side to keep by comparing those areas.
        try
        {
            return Curve.Compound(arcCurves).close();
        }
        catch (e)
        {
            console.warn(`Curve::_closedRegionFromArc(): join failed ("${e}").`);
            return null;
        }
    }

    /** Split this (open) Curve at its intersection point(s) with other and keep
     *  the biggest (default) or smallest resulting segment. Mutates and returns this.
     *  Returns this unchanged (with a warning) when the curves don't intersect. */
    private _cutoffOpen(other: Curve, keepSmallest?: boolean): Curve|ShapeCollection<Curve>|null
    {
        // The exact route first: hypercurve splits at the crossing POINTS themselves
        // (trim_between_points), so a piece ends precisely on the cutter. The sampled route
        // below maps each crossing to an arc-length parameter and trims there instead, which is
        // as accurate as the parameter mapping — and leaves the piece a float residue off the
        // cutter, which an exact boolean downstream reads as a gap.
        const exact = this._splitAtExactly(other);
        if(exact)
        {
            if(exact.length < 2)
            {
                console.warn('Curve::cutoffBy(): the curves do not cross away from the Curve\'s ends — no cut performed. Returning original Curve.');
                return this;
            }
            const ordered = exact.sort((a, b) => b.length() - a.length());
            return this.update(keepSmallest ? ordered[ordered.length - 1] : ordered[0]);
        }

        const hits = this._intersectPoints(other);
        if(!hits || hits.length === 0)
        {
            console.warn('Curve::cutoffBy(): the curves do not intersect — no cut performed. Returning original Curve.');
            return this;
        }

        const [d0, d1] = this.inner().knotsDomain();
        const eps = (d1 - d0) * 1e-6;

        // Map intersection points to curve parameters strictly inside the domain
        const params = hits
            .map(pt => this.paramClosestToPoint(pt))
            .filter((t): t is number => t !== null && t > d0 + eps && t < d1 - eps)
            .sort((a, b) => a - b);

        if(params.length === 0)
        {
            console.warn('Curve::cutoffBy(): intersection only touches the Curve endpoints — no cut performed. Returning original Curve.');
            return this;
        }

        // Build the segments between consecutive split parameters
        const breaks = [d0, ...params, d1];
        const segments: Array<{ curves: Array<Curve>, length: number }> = [];
        for(let i = 0; i < breaks.length - 1; i++)
        {
            const curves = this._trimmed(breaks[i], breaks[i + 1]);
            if(curves.length === 0) continue;
            segments.push({ curves, length: curves.reduce((sum, c) => sum + c.length(), 0) });
        }

        if(segments.length === 0)
        {
            console.warn('Curve::cutoffBy(): split produced no segments — no cut performed. Returning original Curve.');
            return this;
        }

        segments.sort((a, b) => b.length - a.length);
        const winner = keepSmallest ? segments[segments.length - 1] : segments[0];

        return (winner.curves.length === 1)
            ? this.update(winner.curves[0])
            : new ShapeCollection<Curve>(...winner.curves);
    }

    /** The pieces this Curve falls into when `cutter` crosses it, cut EXACTLY at the crossings
     *  — hypercurve's trim_between_points, between this Curve's own endpoints and the exact
     *  intersection points.
     *
     *  Null when the exact route declines (a spline on either side, non-coplanar operands, a
     *  closed curve), and the caller falls back to the sampled parameter route. */
    private _splitAtExactly(cutter: Curve): Array<Curve>|null
    {
        try
        {
            const pieces = this.inner().splitAtCurve(cutter.inner());
            return pieces?.length ? pieces.map(p => Curve.fromCsgrs(p)) : null;
        }
        catch (e)
        {
            return null;
        }
    }

    /** Pure intersection geometry - never touches the scene. Used internally (by the public
     *  intersection(s), by Polygon's boundary booleans and by ShapeCollection). */
    _intersections(other: Curve|Solid): ShapeCollection<CurveIntersection>|null
    {
        return (other instanceof Solid)
                    ? this._intersectionMesh(other)
                    : this._intersectionCurve(other);
    }

    /** The geometry this Curve shares with another Curve or a Solid: the Curve piece(s) where
     *  they overlap along a length, the Vertices where they only cross. See _intersectionCurve()
     *  for what each kind of pair answers.
     *
     *  NON-REPLACING: this Curve is left exactly as it is; the results are NEW shapes that are
     *  added to the active layer, so they are visible without an explicit addToScene(). Mark
     *  this Curve tmp() to keep the results out of the scene. Use intersect() to replace this
     *  Curve by the intersection instead. */
    @sceneAdd
    intersections(other: Curve|Solid): ShapeCollection<CurveIntersection>|null
    {
        return this._intersections(other);
    }

    /** The single shared shape between this Curve and another Curve or Solid — the singular of
     *  intersections(), with the same non-replacing, added-to-the-active-layer contract.
     *
     *  `line.intersection(rect)` is the piece of line inside the rect, and its `vertices()` are
     *  the two crossings — which is how you ask for intersection POINTS. Two open curves have
     *  nothing but crossings, so they answer with those Vertices directly. */
    @sceneAdd
    intersection(other: Curve|Solid): CurveIntersection|ShapeCollection<CurveIntersection>|null
    {
        return this._intersections(other)?.checkSingle() || null;
    }

    /** Replace this Curve by its intersection with another Curve or Solid, the way union() and
     *  difference() replace it by their result — the mesh-kernel spelling of brep's intersect().
     *
     *  A single Curve piece updates this Curve in place; anything else (the Vertices where two
     *  open curves cross, or several pieces) is a new shape that takes this Curve's place in the
     *  scene. Nothing shared leaves this Curve alone and returns null. Use intersections() /
     *  intersection() to keep this Curve and get the result as a new shape. */
    @sceneReplaceOrKeep
    intersect(other: Curve|Solid): CurveIntersection|ShapeCollection<CurveIntersection>|null
    {
        const result = this._intersections(other)?.checkSingle() || null;

        if(result instanceof Curve){ return this.update(result); }
        if(result === null){ console.warn('Curve::intersect(): the shapes share nothing. Returning null.'); }
        return result;
    }

    /** Intersection of this Curve with another Curve, dispatched on what the two curves ARE:
     *
     *  - closed + closed: a region boolean — the overlapping region outline(s), exactly, via
     *    hypercurve's native engine.
     *  - open + closed: the part(s) of the OPEN curve that lie inside the closed one, which is
     *    the same answer a brep Edge ∩ Face gives. Symmetric, so `line.intersection(rect)` and
     *    `rect.intersection(line)` both give the piece of line inside the rect. A curve that
     *    only touches the region answers with the touch Vertices — there is no piece inside.
     *  - open + open: two open curves share no length, only the Vertices where they cross.
     *
     *  So the result holds Curves wherever the shapes overlap along a length and Vertices
     *  wherever they merely cross, which is what a brep Edge ∩ Wire answers with too.
     *
     *  NOTE: For intersection with a Solid, use `intersection(mesh)` instead.
     *
     *  This used to run the region boolean unconditionally: the guard meant to stop that was
     *  `if(!this.isClosed)` — the METHOD, always truthy, so it never fired — and hypercurve
     *  then refused the open curve ("'this' is not a closed region"), making every
     *  open-vs-closed intersection() come back null.
     */
    private _intersectionCurve(other: Curve): ShapeCollection<CurveIntersection> | null
    {
        if(!(other instanceof Curve)){ throw new Error('Curve::intersection(): Please supply a Curve or a Solid!'); }

        const thisClosed = this.isClosed();
        const otherClosed = other.isClosed();

        if(thisClosed && otherClosed){ return this._booleanOp(other, 'intersection'); }

        if(thisClosed !== otherClosed)
        {
            const [open, region] = thisClosed ? [other, this] : [this, other];
            return Curve._intersectionInsideRegion(open, region) ?? Curve._crossingVertices(open, region);
        }

        return Curve._crossingVertices(this, other);
    }

    /** The Vertices where two curves cross, for the pairs that share no length: two open curves,
     *  or a curve that only touches a closed one. Null when they do not meet at all. */
    private static _crossingVertices(a: Curve, b: Curve): ShapeCollection<Vertex>|null
    {
        const hits = [b, ...b.holes()].flatMap(boundary => a._intersectPoints(boundary) ?? []);
        return hits.length ? new ShapeCollection<Vertex>(...hits.map(p => new Vertex(p))) : null;
    }

    /** The part(s) of an OPEN curve that lie inside a CLOSED (region) curve: the open curve is
     *  split at every crossing of the region boundary and the pieces whose midpoint falls
     *  inside the region are kept. The 2D mirror of _intersectionMesh(), which does exactly
     *  this against a solid.
     *
     *  Returns null when nothing of the curve is inside — including the case of a curve that
     *  merely grazes the boundary. A curve that lies entirely within the region comes back as
     *  a single copy of itself. */
    private static _intersectionInsideRegion(open: Curve, region: Curve): ShapeCollection<Curve>|null
    {
        // The outline AND every hole in it: a hole boundary is a place where the curve leaves the
        // region just as much as the outline is, and it is a separate Curve, so a split against
        // the region knows nothing about it.
        const pieces = Curve._cutAtBoundaries(open, [region, ...region.holes()]);

        const inside = pieces.filter(piece =>
        {
            const middle = piece.pointAtPerc(0.5);
            return middle ? region.containsPoint(middle) : false;
        });

        if(!inside.length){ return null; }

        // Keep the open curve's concrete class (e.g. a scene-bound subclass): the pieces come
        // back as plain Curves whichever route cut them.
        return new ShapeCollection<Curve>(...inside.map(piece =>
        {
            const kept = open._copy();
            kept.update(piece.inner());
            return kept;
        }));
    }

    /** Cut an open Curve at every crossing with the given boundaries.
     *
     *  EXACTLY where hypercurve can: `splitAtCurve` trims at the crossing POINTS themselves, so
     *  a piece ends precisely on the boundary. The sampled route below instead maps each crossing
     *  onto the nearest arc-length PARAMETER and trims there, which leaves the piece's end a
     *  float residue off the boundary it was cut at — small, but this is the geometry a script
     *  reads back as `intersection(rect).vertices()` and places bolts on.
     *
     *  The sampled route is still there for the pairs the exact one declines: a spline on either
     *  side (no line/arc segments to trim between), or a boundary on another plane. */
    private static _cutAtBoundaries(open: Curve, boundaries: Array<Curve>): Array<Curve>
    {
        let exact: Array<Curve>|null = [open];
        for(const boundary of boundaries)
        {
            const cut: Array<Curve> = [];
            for(const piece of exact)
            {
                const split = piece._splitAtExactly(boundary);
                if(!split){ exact = null; break; }
                cut.push(...split);
            }
            if(!exact){ break; }
            exact = cut;
        }
        if(exact){ return exact; }

        const [d0, d1] = open.inner().knotsDomain();
        const eps = (d1 - d0) * 1e-6;

        // Crossings as parameters strictly inside the domain: a crossing AT an endpoint splits
        // nothing off. De-duplicated, because a crossing on a boundary corner is reported twice.
        const params: Array<number> = [];
        for(const pt of boundaries.flatMap(boundary => open._intersectPoints(boundary) ?? []))
        {
            const t = open.paramClosestToPoint(pt);
            if(t === null || t <= d0 + eps || t >= d1 - eps){ continue; }
            if(params.every(p => Math.abs(p - t) > eps)){ params.push(t); }
        }
        params.sort((a, b) => a - b);

        const breaks = [d0, ...params, d1];
        const sampled: Array<Curve> = [];
        for(let i = 0; i < breaks.length - 1; i++)
        {
            sampled.push(...open._trimmed(breaks[i], breaks[i + 1]));
        }
        return sampled.length ? sampled : [open];
    }

    /** Whether a point lies inside this closed Curve — inside its outline and outside any of
     *  its holes. False for an open or non-planar Curve (a point cannot be 'inside' those),
     *  and for a point off the Curve's plane.
     *
     *  Decided by a crossing count against the curve's tessellation in its own plane, so a
     *  point sitting ON the boundary (within the chord tolerance) is not answered reliably.
     *  It is meant for points that are clearly in or out, such as the segment midpoints of an
     *  intersection. */
    containsPoint(point: PointLike, tolerance: number = 1e-4): boolean
    {
        if(!this.isClosed())
        {
            console.warn('Curve::containsPoint(): the Curve is not closed, so it encloses nothing. Returning false.');
            return false;
        }
        const plane = this.getOnPlane();
        if(!plane)
        {
            console.warn('Curve::containsPoint(): the Curve is not planar, so it encloses nothing. Returning false.');
            return false;
        }

        const ring = this.tessellate();
        if(ring.length < 3){ return false; }

        const origin = ring[0].toVector();
        const local = (p: Point): [number, number] =>
        {
            const rel = p.toVector().subtract(origin);
            return [rel.dot(plane.x), rel.dot(plane.y)];
        };

        const p = new Point(point);
        const outOfPlane = Math.abs(p.toVector().subtract(origin).dot(plane.normal));
        if(outOfPlane > Math.max(tolerance, 1e-4)){ return false; }

        if(!Curve._pointInRing2D(local(p), ring.map(local))){ return false; }

        return !this.holes().some(hole => hole.containsPoint(point, tolerance));
    }

    /** Even-odd crossing test of a 2D point against a closed 2D ring. */
    private static _pointInRing2D([x, y]: [number, number], ring: Array<[number, number]>): boolean
    {
        let inside = false;
        for(let i = 0, j = ring.length - 1; i < ring.length; j = i++)
        {
            const [xi, yi] = ring[i];
            const [xj, yj] = ring[j];
            if(((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / (yj - yi) + xi)){ inside = !inside; }
        }
        return inside;
    }

    /** Intersect this Curve with a Solid and return the trimmed sub-curve(s) as ShapeCollection<Curve>.
     *  If the curve doesn't intersect the mesh, returns null
     *
     *  With an even number of intersections the curve alternates
     *  between outside and inside the mesh. The "inside" segments are returned.
     *  With two intersection points, a single trimmed curve is returned.
     *
     *  @param mesh - The Solid to intersect with
     *  @param tolerance - Tessellation tolerance for finding intersections (default: 1e-4)
     *  @returns Array of Curve segments that lie inside the mesh
     */
    private _intersectionMesh(mesh: Solid, tolerance?: number): ShapeCollection<Curve>|null
    {
        if(!mesh || !(mesh instanceof Solid))
        {
            throw new Error('Curve::intersection(): Please supply a valid Solid instance!');
        }

        // Find intersection points
        const hitPoints = this._intersectionPointsMesh(mesh, tolerance);
        if(hitPoints.length < 2)
        {
            // 0 hits = curve is either entirely inside or entirely outside
            // 1 hit = tangent touch, no enclosed segment
            return null;
        }

        // Map each intersection point to a curve parameter
        const params: Array<number> = [];
        for(const pt of hitPoints)
        {
            const p = this.paramClosestToPoint(pt);
            if(p !== null) params.push(p);
        }
        params.sort((a, b) => a - b);

        if(params.length < 2) return null;

        // Determine which segments are inside: 
        //    test the midpoint of each consecutive pair
        const results: Array<Curve> = [];
        const meshInner = (mesh as any)._mesh;

        for(let i = 0; i < params.length - 1; i++)
        {
            const t0 = params[i];
            const t1 = params[i + 1];
            const tMid = (t0 + t1) / 2;
            const midPoint = this.pointAtParam(tMid);

            // Check if the midpoint is inside the mesh
            if(meshInner?.containsVertex(midPoint.toPoint3Js()))
            {
                const trimmed = this._trimmed(t0, t1);
                results.push(...trimmed);
            }
        }

        return (results.length > 0) ? new ShapeCollection<Curve>(results) : null;
    }

    /** Find intersection points between this Curve and a Solid.
     *  The curve is tessellated into a polyline and each segment is tested
     *  against every triangle of the mesh surface.
     * 
     *  @param mesh - A Solid instance to test against
     *  @param tolerance - Tessellation tolerance for the curve (default: 1e-4)
     *  @returns Array of intersection Points, in order along the curve. Empty array if none found.
     */
    private _intersectionPointsMesh(mesh: Solid, tolerance?: number): Array<Point>
    {
        if(!mesh || !(mesh instanceof Solid))
        {
            throw new Error('Curve::intersectMesh(): Please supply a valid Solid instance!');
        }

        try
        {
            const meshInner = (mesh as any)._mesh;
            if(!meshInner){ throw new Error('Solid has no inner WASM object'); }

            // Tessellate here and hand the mesh a plain polyline.
            const pts = mesh.inner()?.intersectPolyline(this.inner().tessellate(tolerance ?? 1e-4));

            return (pts || []).map((p: any) => Point.from(p));
        }
        catch (e)
        {
            console.error('Curve::intersectMesh(): Error:', e);
            return [];
        }
    }

    //// SURFACES/SOLIDS OPERATIONS ////

    /** Extrude this curve along a direction to create a Solid.
     *  If the curve is closed and planar, creates a solid extrusion.
     *  If the curve is open or non-planar, creates a swept surface.
     *  @param length - The extrusion length (default: 1) 
     *  @param direction - The extrusion direction vector (default planar normal or [0,0,1])
     *  @returns A new Solid representing the extruded geometry
     */
    @sceneReplace
    extrude(length: number, direction?: PointLike): Solid | Polygon | null
    {
        if (!this._curve) { return null; }

        // Default to the curve's own planar normal so a closed planar curve extrudes
        // perpendicular to its own plane rather than always along world Z.
        const resolvedDirection = direction ?? (this.isPlanar() ? this.normal() : null) ?? [0, 0, 1];

        const d = Vector.from(resolvedDirection as any).normalize().scale(length);

        // A straight, open curve sweeps into a single flat quad. Return a planar Polygon
        // (which itself has .extrude() to build a solid) rather than a Solid.
        if (!this.isClosed() && this.isStraight())
        {
            const s = this.start();
            const e = this.end();
            return new Polygon([
                [s.x,       s.y,       s.z],
                [e.x,       e.y,       e.z],
                [e.x + d.x, e.y + d.y, e.z + d.z],
                [s.x + d.x, s.y + d.y, s.z + d.z],
            ]);
        }

        // A closed, planar curve encloses a face: extrude it as a solid prism via
        // Polygon.extrude(), which guarantees consistent outward-facing winding. The
        // hand-rolled NURBS-wall + cap construction below builds the side walls (from the
        // extruded surface tessellation) and the end caps independently, so their orientations
        // can disagree — producing an inverted/mixed solid that measures a positive volume but
        // fails as a boolean cutter (mesh.difference(it) keeps the cutter instead of removing
        // it). Delegating keeps a single, correct orientation path.
        if (this.isClosed() && this.isPlanar())
        {
            const face = this._toPolygon();
            if (face) { return face.extrude(length, resolvedDirection as any); }
        }

        // Open (or non-planar) curve: sweep its tessellated profile along `d`, a quad per
        // segment — hypercurve has no surfaces, so the mesh is built directly. A closed planar
        // curve never gets here (Polygon.extrude() above), so there are no caps to add.
        const profile = this.tessellate();
        const shifted = (p: Point) => new Point(p.x + d.x, p.y + d.y, p.z + d.z);
        const walls = profile.slice(0, -1).map( (a, i) =>
            [a, profile[i + 1], shifted(profile[i + 1]), shifted(a)]);

        if (walls.length === 0) { return null; }
        return Solid.from(meshFromFaces(walls));
    }

    /** Loft a ruled surface/solid through this curve and one or more other curves.
     *  Builds a ruled mesh by stitching the tessellated profiles.
     *
     *  - **Open profiles** → a lofted surface. Two straight open curves give a single flat
     *    `Polygon` (quad); any other open loft returns a triangulated surface `Solid`.
     *  - **Closed profiles** → a `Solid`. With `solid = true` (default) end caps are added at
     *    the first and last profile for a watertight solid; with `solid = false` only the
     *    open tube wall is returned.
     *
     *  @param others  A single Curve or an array of Curves to loft through (in order after this).
     *  @param solid   When all profiles are closed, cap the ends into a watertight solid (default true).
     *  @returns A new Solid or Polygon, or null on invalid input.
     */
    @sceneReplace
    loft(others: Curve | Curve[], solid: boolean = true): Solid | Polygon | null
    {
        if (!this._curve) { return null; }

        const otherList = Array.isArray(others) ? others : [others];
        const profiles: Curve[] = [this, ...otherList];

        if (profiles.some(p => !(p instanceof Curve) || !p.inner()))
        {
            console.warn('Curve::loft(): all inputs must be initialized Curves.');
            return null;
        }
        if (profiles.length < 2)
        {
            console.warn('Curve::loft(): need at least two profile curves to loft.');
            return null;
        }

        const allClosed = profiles.every(p => p.isClosed());
        const allStraightOpen = profiles.every(p => !p.isClosed() && p.isStraight());

        // Two straight open curves in one plane loft into a single flat quad — return a planar
        // Polygon (which itself has .extrude()) rather than a tessellated Solid, matching
        // extrude(). Skew lines span a twisted quad: that goes through the ruled loft below,
        // which splits it into flat triangles.
        const quad = allStraightOpen && profiles.length === 2
            ? [profiles[0].start(), profiles[0].end(), profiles[1].end(), profiles[1].start()].map( v => v.toPoint())
            : null;
        if (quad && Curve._loftFaces(quad).length === 1)
        {
            return new Polygon(quad.map( p => [p.x, p.y, p.z]));
        }

        // Ruled loft: sample every profile at matching positions and stitch corresponding points
        // between consecutive profiles into quads. hypercurve has no surfaces, so we build the
        // mesh directly.
        // A closed profile wound against the first one would stitch every wall across to the
        // other side of the loft: turn it to match
        const winding = allClosed ? _newellNormal(this.tessellate()) : null;
        const aligned = winding
            ? profiles.map( p => (_newellNormal(p.tessellate()).dot(winding) < 0) ? p._copy().reverse() : p)
            : profiles;
        const rings = this._loftRings(aligned);
        const centers = profiles.map( p => p.center()); // center() tessellates: once per profile
        const steps = rings[0].length - 1;
        const faces: Array<Array<Point>> = [];
        for (let k = 0; k < rings.length - 1; k++)
        {
            const A = rings[k];
            const B = rings[k + 1];
            // walls face outward when the rings wind counter-clockwise looking along the loft;
            // lofting the other way round turns them inside out
            const inward = allClosed
                && _newellNormal(A).dot(Vector.from(centers[k + 1]).subtracted(centers[k])) < 0;
            for (let i = 0; i < steps; i++)
            {
                Curve._loftFaces([A[i], A[i + 1], B[i + 1], B[i]]).forEach( face =>
                    faces.push(inward ? [...face].reverse() : face));
            }
        }

        // Cap the two end profiles into a watertight solid when all profiles are closed.
        if (allClosed && solid)
        {
            // Outward cap normals point away from the neighbouring profile.
            const firstOut = Vector.from(centers[0]).subtracted(centers[1]).normalize();
            const lastOut  = Vector.from(centers[centers.length - 1]).subtracted(centers[centers.length - 2]).normalize();

            // NOTE: cap from the ring, not from the profile's own tessellation — a cap sampled any
            // other way than the wall it closes leaves gaps along the seam
            const firstCap = this._makeCap(firstOut, rings[0]);
            const lastCap  = this._makeCap(lastOut, rings[rings.length - 1]);
            if (firstCap) { faces.push(firstCap); }
            if (lastCap)  { faces.push(lastCap); }
        }

        // flat-shaded: every face gets its own plane normal
        if (faces.length === 0) { return null; }
        return Solid.from(meshFromFaces(faces));
    }

    /** Ring sample points for a ruled loft, one array per profile, all of the same length.
     *
     *  Profiles that share a structure — the same number of segments — are matched segment by
     *  segment, so lofting a rectangle onto a rectangle yields four quads instead of a finely
     *  resampled tube. A segment that is straight in every profile needs no subdivision at all;
     *  a curved one is subdivided by how far it turns. Profiles whose segments do not line up
     *  fall back to uniform arc-length sampling.
     */
    private _loftRings(profiles: Curve[]): Point[][]
    {
        const perTurn = loftSegmentsPerTurn();
        const segments = profiles.map( p => p._atomicSegments() );

        // Every profile is sampled at the same arc-length positions: evenly spaced, plus the
        // corners of all profiles. Even spacing alone misses the corners and cuts them off (a
        // rectangle lofted onto a circle came out with chamfered corners)
        const uniform = (): Point[][] =>
        {
            const corners = segments.flatMap( segs =>
            {
                const lengths = segs.map( seg => seg.length()); // measured once: length() tessellates a spline
                const total = lengths.reduce( (sum, length) => sum + length, 0);
                return lengths.reduce( (acc, length) => [...acc, acc[acc.length - 1] + length / total], [0]);
            });
            const params = [...Array.from({ length: perTurn + 1 }, (_, i) => i / perTurn), ...corners]
                .sort( (a, b) => a - b)
                .reduce( (kept, t) => (t - kept[kept.length - 1] > LOFT_PARAM_TOLERANCE) ? [...kept, t] : kept, [0]);
            params[params.length - 1] = 1; // end exactly on the end: a closed ring shuts on its start
            return profiles.map( p => p.inner().pointsAt(new Float64Array(params)).map( pt => new Point(pt)));
        };

        const count = segments[0].length;
        if(count === 0 || segments.some( s => s.length !== count )){ return uniform(); }

        const steps = Array.from({ length: count }, (_, j) =>
        {
            if(segments.every( s => s[j].degree() === 1 )){ return 1; }
            // the profile that turns the most through this segment sets its resolution
            const turn = Math.max(...segments.map( s => Curve._turnOf(s[j]) ));
            return Math.max(2, Math.ceil(perTurn * turn / 360));
        });

        return segments.map( (segs, i) =>
        {
            // one pointsAt() per segment: on a spline or an ellipse each separate pointAt()
            // rebuilds the arc-length table from a full tessellation. The last segment also
            // samples its end, where an open ring stops
            const ring = segs.flatMap( (seg, j) =>
            {
                const ts = Float64Array.from({ length: steps[j] + (j === segs.length - 1 ? 1 : 0) }, (_, k) => k / steps[j]);
                return seg.inner().pointsAt(ts).map( pt => new Point(pt));
            });
            // a closed ring shuts exactly on its start, so the seam leaves no gap
            if(profiles[i].isClosed()){ ring[ring.length - 1] = ring[0]; }
            return ring;
        });
    }

    /** Faces for one wall quad [a, b, c, d] of a loft: the quad itself when it is flat, else two
     *  triangles split along its shorter diagonal. Profiles turned against each other (a square
     *  lofted onto a rotated one) give twisted quads, and triangulating a face that is not flat
     *  invents points on neither profile and leaves holes in the wall. */
    private static _loftFaces(quad: Point[]): Point[][]
    {
        const [a, b, c, d] = quad;
        // distance between the two diagonals' lines: zero for a flat quad
        const across = Vector.from(c).subtracted(a).cross(Vector.from(d).subtracted(b));
        const twist = (across.length() < TOLERANCE)
            ? 0 // parallel diagonals: a degenerate quad, nothing to split
            : Math.abs(across.dot(Vector.from(b).subtracted(a))) / across.length();
        if(twist <= TOLERANCE){ return [quad]; }

        return (a.distance(c) <= b.distance(d))
            ? [[a, b, c], [a, c, d]]
            : [[a, b, d], [b, c, d]];
    }

    /** How far a segment turns from end to end, in degrees. Summed over sub-steps so that a
     *  segment turning more than half a turn does not fold back onto a smaller angle. */
    private static _turnOf(segment: Curve): number
    {
        const STEPS = 4;
        const tangents = segment.inner().tangentsAt(Float64Array.from({ length: STEPS + 1 }, (_, k) => k / STEPS))
            .map( t => Vector.from(t));
        return tangents.slice(1).reduce( (total, to, k) => total + tangents[k].angle(to), 0);
    }

    /** Build a single cap face over the ring of a closed profile, wound so its normal faces
     *  `outward`. Cap exactly the points the surrounding wall was built from. */
    private _makeCap(outward: Vector, ring: Point[]): Array<Point> | null
    {
        const capPts = _openRing(ring);
        if (capPts.length < 3) { return null; }

        // wound by the ring itself: that is what the walls were stitched from, and it can be a
        // reversed copy of the profile
        return _facingOutward(capPts, outward);
    }




    /** Revolve this curve around an axis into a Solid — the lathe operation.
     *
     *  - **Closed profile** → a solid. A full turn closes on itself; a partial one is shut
     *    with a flat cap at either end, so the result is watertight either way.
     *  - **Open profile** → a swept surface. It still comes out a closed solid when the
     *    profile begins and ends on the axis: a half circle revolves into a sphere.
     *
     *  Interior holes (left behind by a boolean difference) are revolved along with the
     *  boundary, so a profile with a hole in it gives a solid with a matching cavity.
     *
     *  The axis can be given as two points (`axisStart` → `axisEnd`), as a single direction
     *  through the world origin (`revolve(90, 'z')`), or left out altogether — then it is
     *  detected from the curve: the world axis (Z first, then Y, then X) that lies in the
     *  profile's own plane and that the profile does not straddle. A profile that straddles
     *  its axis sweeps through itself; that is warned about, never silently corrected.
     *
     *  @param angle      Sweep in degrees, negative to sweep the other way. Default 360, clamped to ±360.
     *  @param axisStart  Axis base point — or the axis direction, when `axisEnd` is left out.
     *  @param axisEnd    A second point on the axis.
     *  @param segments   Facets around the sweep (default: the quality profile's count for a full turn).
     *  @returns A new Solid, or null on invalid input.
     */
    @sceneReplace
    revolve(angle: number = 360, axisStart?: PointLike|Axis, axisEnd?: PointLike|Axis, segments?: number): Solid | null
    {
        if (!this._curve) { return null; }

        if (!Number.isFinite(angle) || Math.abs(angle) < REVOLVE_ZERO_ANGLE)
        {
            console.warn('Curve::revolve(): angle must be a non-zero number of degrees. Returning null.');
            return null;
        }

        const sweep = Math.sign(angle) * Math.min(Math.abs(angle), 360);
        if (sweep !== angle)
        {
            console.warn(`Curve::revolve(): ${angle}° clamped to ${sweep}° — a revolve never turns further than a full circle.`);
        }

        const axis = this._revolveAxis(axisStart, axisEnd);
        if (!axis) { return null; }

        const steps = Math.max(2, Math.ceil(segments ?? revolveSegmentsPerTurn() * Math.abs(sweep) / 360));
        const full  = Math.abs(sweep) > 360 - REVOLVE_ZERO_ANGLE;

        // Sample the profile the way a loft samples its own: a straight segment stays one
        // face however fine the sweep is, a curved one subdivides by how far it turns.
        const boundary = this._loftRings([this])[0];
        const reach = _farthestFromAxis(boundary, axis.origin, axis.direction);
        if (!reach)
        {
            console.warn('Curve::revolve(): the whole profile sits on the axis, so the sweep has no radius. Returning null.');
            return null;
        }

        // Where the surface travels at that outermost point — the direction the profile is
        // locally pushed in, and with it the direction the caps of a partial sweep look.
        const tangent = axis.direction.copy().cross(reach).normalize().scale(Math.sign(sweep));

        // Which way round a wall quad has to run for its normal to face out of the solid. A
        // wall is a local extrusion of the profile along `tangent`, and an extrusion faces
        // outward exactly when the profile's winding agrees with the direction it is pushed
        // (see Polygon.extrude). A straight profile encloses nothing, so there is no winding
        // to read — its surface stays open whatever happens, and is simply faced away from
        // the axis.
        const winding = _newellNormal(boundary);
        const spine   = boundary[boundary.length - 1].toVector().subtract(boundary[0].toVector());
        const flip    = (winding.length() > reach.length() ** 2 * REVOLVE_FLAT_RING_TOLERANCE)
            ? winding.dot(tangent) < 0
            : spine.cross(tangent).dot(reach) < 0;

        // Hole rings are wound against the boundary, so their walls face into the cavity they
        // cut rather than out of it.
        const rings = [boundary, ...this.holes().map( hole =>
        {
            const ring = this._loftRings([hole])[0];
            return (_newellNormal(ring).dot(winding) > 0) ? [...ring].reverse() : ring;
        })];

        const step = sweep / steps;
        const onAxisTolerance = reach.length() * REVOLVE_RELATIVE_TOLERANCE;

        // One turned copy of every ring per sweep step. A full turn reuses the first copy as
        // its last, so the seam closes on exactly the same points instead of on rounding. The
        // caps below are cut from these very copies too, for the same reason.
        const turned = rings.map( ring =>
        {
            const copies = Array.from({ length: steps + 1 },
                (_unused, j) => ring.map( p => _rotateAroundAxis(p, axis.origin, axis.direction, j * step)));
            if (full) { copies[steps] = copies[0]; }
            return copies;
        });

        const faces: Array<Array<Point>> = [];

        rings.forEach( (ring, r) =>
        {
            const copies = turned[r];
            const onAxis = ring.map( p => _radialVector(p, axis.origin, axis.direction).length() < onAxisTolerance );

            ring.slice(0, -1).forEach( (from, i) =>
            {
                // An edge of no length, or one lying along the axis, sweeps into nothing.
                if (from.distance(ring[i + 1]) < Curve.ZERO_LENGTH_TOLERANCE) { return; }
                if (onAxis[i] && onAxis[i + 1]) { return; }

                Array.from({ length: steps }).forEach( (_unused, j) =>
                {
                    // The quad collapses to a triangle at an end of the edge that is on the
                    // axis: that end does not move, so two of the quad's corners coincide.
                    const quad = [copies[j][i], copies[j][i + 1], copies[j + 1][i + 1], copies[j + 1][i]];
                    const face = onAxis[i]     ? [quad[0], quad[1], quad[2]]
                               : onAxis[i + 1] ? [quad[0], quad[1], quad[3]]
                               : quad;
                    faces.push(flip ? [...face].reverse() : face);
                });
            });
        });

        // A partial sweep of a closed profile leaves that profile standing open at both ends.
        if (!full && this.isClosed())
        {
            faces.push(...this._revolveCap(turned.map( copies => copies[0]), tangent.copy().reverse()));
            faces.push(...this._revolveCap(turned.map( copies => copies[steps]),
                _rotateVector(tangent, axis.direction, sweep)));
        }

        if (faces.length === 0) { return null; }
        return Solid.fromPolygons(faces);
    }

    /** Sweep this curve along a path, as brep's `sweep()`: the profile is carried rigidly,
     *  so it keeps its place relative to the path's start and does not have to stand
     *  perpendicular to it.
     *
     *  - **Closed profile** → a solid (with `solid`), its interior holes swept along as
     *    cavities. A closed path gets no end caps.
     *  - **Open profile** → walls only.
     *
     *  @param path        The Curve to sweep along.
     *  @param solid       Cap the ends (default true).
     *  @param autoRotate  First turn the profile so it faces along the path's start (default
     *                     true). Changes nothing when `up` is given, as on brep.
     *  @param alignToPath Align a copy of the profile to the path's start first, e.g. 'center'.
     *  @param up          A fixed direction every frame is built from. Give the axis of a helix
     *                     path to keep a thread profile in its axial plane; left out, the frame
     *                     follows the path turning as little as possible.
     *  @param segments    Facets per full turn of the path (default: the quality profile's), as
     *                     the one of revolve(). A long thread is much lighter with 24. The brep
     *                     kernel sweeps along the exact path and has no use for it.
     *  @returns A new Solid, or null on invalid input. */
    @sceneReplace
    sweep(path: Curve, solid: boolean = true, autoRotate: boolean = true, alignToPath?: string|PointLike, up?: PointLike, segments?: number): Solid | null
    {
        if (!(path instanceof Curve))
        {
            throw new Error('Curve.sweep(): Invalid path. Please supply a Curve instance.');
        }
        if (!this._curve) { return null; }
        const profile = alignToPath ? this.copy().align(path.start(), alignToPath) : this;
        const points = (c: Curve) => c.tessellate().map(p => p.toArray());
        // how far the middle of a chord is off its arc, as a part of the radius: what tessellate() takes
        const route = (segments && segments >= 3)
            ? Curve.Polyline(path.tessellate(1 - Math.cos(Math.PI / segments)))
            : path;
        const mesh = getCsgrs().sweepProfileOnCurve([points(profile), ...profile.holes().map(points)], profile.isClosed(),
                        route.inner(), Float64Array.from(up ? Vector.from(up).toArray() : []), solid, autoRotate);
        return Solid.from(mesh);
    }

    /** Resolve the axis a revolve turns around, from whatever the caller gave:
     *
     *  - both points → the line running from `axisStart` to `axisEnd`;
     *  - `axisStart` alone → read as a direction through the world origin, so `revolve(90, 'z')`
     *    and `revolve(90, [0,0,1])` both mean "around the world Z axis";
     *  - neither → detected from the curve itself, see {@link _autoRevolveAxis}.
     */
    private _revolveAxis(axisStart?: PointLike|Axis, axisEnd?: PointLike|Axis): { origin: Vector, direction: Vector } | null
    {
        if (axisStart === undefined && axisEnd === undefined) { return this._autoRevolveAxis(); }

        const origin = (axisStart !== undefined && axisEnd !== undefined)
            ? Vector.from(axisStart as PointLike)
            : Vector.from(0, 0, 0);
        const direction = Vector.from((axisEnd ?? axisStart) as PointLike).subtract(origin);

        if (direction.length() < Curve.ZERO_LENGTH_TOLERANCE)
        {
            console.warn('Curve::revolve(): axisStart and axisEnd are the same point, so the axis has no direction. Returning null.');
            return null;
        }
        return { origin, direction: direction.normalize() };
    }

    /** Work out an axis to revolve around when the caller names none.
     *
     *  A lathe axis has to lie IN the profile's plane: an axis anywhere else drags the profile
     *  out of its own plane and through itself. So the curve's plane decides, and within it:
     *
     *  1. the world origin is projected onto that plane. This is what lets a profile drawn on
     *     an offset plane (y = 10, say) still turn about a centre line of its own rather than
     *     about a line its plane never meets;
     *  2. of the world axes Z, Y then X, the first that lies in the plane is taken — Z first,
     *     because a lathe stands upright far more often than it lies down;
     *  3. an axis the profile straddles is passed over: sweeping across the axis folds the
     *     result through itself. Only when every candidate straddles (a circle centred on the
     *     origin, say) is one taken anyway, with a warning.
     *
     *  A non-planar curve has no plane to respect and simply takes the first world axis it
     *  does not straddle. A plane holding no world axis at all — a tilted one — gets the
     *  in-plane direction closest to Z.
     */
    private _autoRevolveAxis(): { origin: Vector, direction: Vector } | null
    {
        const plane  = this.getOnPlane();
        const origin = plane
            ? plane.normal.copy().scale(this.start().toVector().dot(plane.normal))
            : Vector.from(0, 0, 0);

        const worldAxes = (['z', 'y', 'x'] as Array<Axis>).map( a => Vector.from(a));
        const inPlane = plane
            ? worldAxes.filter( d => Math.abs(d.dot(plane.normal)) < REVOLVE_RELATIVE_TOLERANCE)
            : worldAxes;
        const candidates = (inPlane.length > 0) ? inPlane : [_inPlaneClosestToZ(plane!)];

        const clear = candidates.find( d => !this._straddlesAxis(origin, d));
        if (clear) { return { origin, direction: clear }; }

        console.warn('Curve::revolve(): the profile straddles every axis in its plane, so the sweep runs back through itself. '
                    + 'Pass an explicit axis (or move the profile off it) to fix that.');
        return { origin, direction: candidates[0] };
    }

    /** Whether this curve has points on both sides of the line (`origin`, `direction`). A
     *  profile that does cannot be revolved cleanly: half of it sweeps into the other half. */
    private _straddlesAxis(origin: Vector, direction: Vector): boolean
    {
        const radials = this.tessellate().map( p => _radialVector(p, origin, direction));
        const widest  = radials.reduce( (best, r) => (r.length() > best.length()) ? r : best, radials[0]);
        if (!widest || widest.length() < Curve.ZERO_LENGTH_TOLERANCE) { return false; } // the profile IS the axis

        const across = widest.copy().normalize();
        return radials.some( r => r.dot(across) < -widest.length() * REVOLVE_RELATIVE_TOLERANCE);
    }

    /** The flat face that shuts one end of a partial revolve: the profile as it stands at that
     *  end, wound so it looks along `outward`. Holes have to be cut out of it, which needs the
     *  face triangulated; a cap without holes stays a single n-gon, as everywhere else here. */
    private _revolveCap(rings: Array<Array<Point>>, outward: Vector): Array<Array<Point>>
    {
        const [boundary, ...holes] = rings.map(_openRing);
        if (!boundary || boundary.length < 3) { return []; }
        if (holes.length === 0) { return [_facingOutward(boundary, outward)]; }

        const face = new Polygon(boundary);
        holes.filter( hole => hole.length >= 3).forEach( hole => face.addHole(hole));
        return face.triangulate().map( triangle =>
            _facingOutward(triangle.vertices().toArray().map( v => Point.from(v)), outward));
    }


    //// TRANSFORMATION TO OTHER TYPES ////

    /** Convert this curve to a Polygon via tessellation (including hole rings if present). */
    @sceneReplace
    toPolygon(tolerance?: number): Polygon | undefined
    {
        return this._toPolygon(tolerance);
    }

    /** Pure tessellation to a Polygon — never touches the scene. Used internally (extrude,
     *  toFace, toMesh) so the decorated public toPolygon() can't corrupt the scene when
     *  called during another op. */
    private _toPolygon(tolerance?: number): Polygon | undefined
    {
        this.close(); // ensure the curve is closed before tessellation
        const points = this.tessellate(tolerance);

        if (points.length < 3)
        {
            console.warn(`Curve::toPolygon(): Not enough points (${points.length}) to create a polygon. A minimum of 3 non-collinear points is required.`);
            return undefined;
        }

        const poly = new Polygon(points);

        if (this.hasHoles())
        {
            this.holes().forEach(hole =>
            {
                const holePoints = hole.tessellate(tolerance);
                if (holePoints.length >= 3)
                {
                    poly.addHole(holePoints);
                }
            });
        }
        return poly;
    }

    /** Alias for toPolygon() */
    @sceneReplace
    toFace(tolerance?: number): Polygon | undefined
    {
        return this._toPolygon(tolerance);
    }

    @sceneReplace
    toMesh(tolerance?: number): Solid | undefined
    {
        const poly = this._toPolygon(tolerance);
        if (!poly)
        {
            return undefined;
        }

        // Build mesh from one polygon (preserves holes on PolygonJs level)
        const m = Solid.from(this._csgrs.MeshJs.fromPolygons([poly.inner()], {}));

        // When converting to Solid, the orientation is important for the resulting normal of new polygons/faces.
        // Once case is ackward: If Curve normal (based on orientation) is pointing away from default camera position ([0,1,0])
        // It is not immediately visible. Correct this.
        return ((this.isPlanar() && this.normalOrientation()!.dot(Vector.from(0, 1, 0)) < 0))
                ? m.inverse()
                : m;
    }

     //// STYLING ////
    /** Forwards to Style instance */

    /** Set color (both stroke and fill) of (closed) Curve */
    color(color: number|string, g?: number, b?: number): this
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

    /** Set opacity of (closed) Curve */
    opacity(opacity: number): this
    {
        this.style.opacity = opacity;
        return this;
    }

    /** Alias for `opacity()`. */
    alpha(a: number): this { return this.opacity(a); }

    /**
     * Colour this Curve with a gradient along its length.
     *
     * ```js
     * curve.colorGradient('red', 'blue')                        // two colours, end to end
     * curve.colorGradient('red', 'white', 'blue')               // evenly spaced
     * curve.colorGradient([[0,'red'], [0.5,'orange'], [1,'blue']])
     * curve.colorGradient([0,'red'], [0.5,'orange'], [1,'blue']) // the same, as varargs
     * ```
     *
     * Positions run 0 to 1 along the curve's ARC LENGTH, so a stop at 0.5 is halfway along the
     * drawn line whatever the tessellation does.
     *
     * A stop is `[position, colour]` — a two-element array whose second element is not a
     * number. That matters because `[255,0,0]` is a colour, so `colorGradient([255,0,0],
     * [0,0,255])` is two colours while `colorGradient([0,'red'], [1,'blue'])` is two stops.
     *
     * Rendered as per-vertex colour, so it stays ONE curve with one material rather than being
     * chopped into segments. Calling {@link color} afterwards clears the gradient.
     */
    colorGradient(...args: Array<any>): this
    {
        this.style.gradient = Style.normaliseStops(Style.parseGradientArgs(args));
        return this;
    }

    /** Set stroke dash pattern. Defaults to [2, 2] when called with no arguments. */
    //// PROJECTION ////

    /** Isometric projection of this Curve.
     *
     *  A Curve is line work already, so there is nothing to remove hidden lines
     *  *from* — but it is geometry in the drawing, and it projects onto the same
     *  screen plane as everything else. Projecting one on its own gives the
     *  flattened, screen-oriented result you would get from a collection
     *  containing only it.
     *
     *  To have a solid hide part of this curve, put both in a
     *  {@link ShapeCollection} and project that: the collection is what knows
     *  about the occluders. See `ShapeCollection.isometry`.
     *
     *  @param cam Direction from the origin toward the viewer. Default `[-1,-1,1]`.
     *  @param options Projection settings, like `{ hiddenLines: true }` or `{ method: 'raycast' }` — see {@link ProjectionOptions}.
     */
    isometry(cam?: PointLike, options?: ProjectionOptions): ShapeCollection<any>;
    @sceneLayer('iso')
    isometry(cam: PointLike = ISOMETRY_CAM_DEFAULT, ...args: any[]): ShapeCollection<any>
    {
        // Undecorated `_iso`: this method already carries @sceneLayer, and
        // running both would add the projection to the scene twice.
        return new ShapeCollection<any>(this._copy())._iso(cam, resolveProjectionArgs(args, 'Curve.isometry(cam, options)'));
    }

    /** Shorthand alias for {@link isometry}.
     *
     *  @param cam      Direction from the origin toward the viewer. Default `[-1,-1,1]`.
     *  @param options  Projection settings — see {@link ProjectionOptions}: `{ dims: false,
     *    labels: false }` leaves the dimension lines, labels and callouts out of the drawing.
     */
    iso(cam?: PointLike, options?: ProjectionOptions): ShapeCollection<any>;
    iso(cam: PointLike = ISOMETRY_CAM_DEFAULT, ...args: any[]): ShapeCollection<any>
    {
        return (this.isometry as any)(cam, ...args);
    }

    dashed(dash: number[] = [2, 2]): this
    {
        this.style.strokeDash = dash;
        return this;
    }

    /** Draw this Curve as an unbroken line — the counterpart of {@link dashed}.
     *
     *  An empty dash pattern is what "no dashes" means throughout the pipeline (SVG omits
     *  `stroke-dasharray`, glTF gets the all-ones 0xFFFF pattern), and setting it here marks
     *  it EXPLICIT, so it wins in the style cascade: a curve on a `layer('diagram').dashed()`
     *  can opt back out without the layer having to change. The name follows the DXF/CAD
     *  linetype it exports as — CONTINUOUS. */
    continuous(): this
    {
        this.style.strokeDash = [];
        return this;
    }

    //// LAYOUT & ALIGNMENT ////

    /** Rotate the curve to lay flat on the XY plane, then drop it so its lowest point sits at Z = 0.
     *  Uses a shortest-arc rotation to align the thinnest OBB axis with world +Z, leaving the
     *  in-plane orientation untouched (avoids instability for symmetric curves with equal eigenvalues).
     */
    layflat(): this
    {
        let thinAxis = this.obbox().axes()[2].copy();
        if (thinAxis.dot(Vector.from(0, 0, 1)) < 0) thinAxis.reverse();

        const dot = thinAxis.dot(Vector.from(0, 0, 1));
        let q: { x: number; y: number; z: number; w: number };
        if (dot >= 1 - 1e-10)
        {
            q = { x: 0, y: 0, z: 0, w: 1 };
        }
        else if (dot <= -1 + 1e-10)
        {
            q = { x: 1, y: 0, z: 0, w: 0 };
        }
        else
        {
            const cr = thinAxis.copy().cross(Vector.from(0, 0, 1));
            const qw = 1 + dot;
            const len = Math.hypot(cr.x, cr.y, cr.z, qw) || 1;
            q = { x: cr.x / len, y: cr.y / len, z: cr.z / len, w: qw / len };
        }

        this.rotateQuaternion(q);
        const bb = this.bbox();
        return bb ? this.translate(0, 0, -bb.minZ()) : this;
    }

    /** Rotate this Curve so that direction `from` ends up pointing along `to`, using the
     *  shortest arc between the two.
     *  @param pivot  point the rotation turns around (default: this Curve's center)
     */
    rotateVecToVec(from: PointLike, to: PointLike, pivot?: PointLike): this
    {
        const f = Vector.from(from as any);
        const t = Vector.from(to as any);
        const { axis, angle } = shortestArcAxisAngle(f, t);
        if (angle === 0) { return this; }
        return this.rotateAround(angle, axis, pivot ?? this.center());
    }

    /** Rotate this Curve so its oriented bounding box lines up with the world axes:
     *  the OBB's thinnest axis onto +Z first, then its longest axis onto +X.
     *  For a planar Curve the thinnest axis is the plane normal, so this lays it flat
     *  on the XY plane (without moving it there — use layflat() for that).
     *  Position of the center is kept.
     */
    rotateToAxesOBbox(): this
    {
        const center = this.center();
        // axes()[2] = least variance (plane normal for a planar curve), axes()[0] = greatest
        this.rotateVecToVec(this.obbox().axes()[2], [0, 0, 1], center);
        // NOTE: the OBB is recomputed — its axes turned with the curve in the step above
        this.rotateVecToVec(this.obbox().axes()[0], [1, 0, 0], center);
        return this;
    }

    /** Rotate this Curve to align it with the world axes as much as possible.
     *
     *  First `rotateToAxesOBbox()` brings the curve flat onto the XY plane, then it is
     *  turned around Z so its dominant segment direction lands on the X or Y axis.
     *  The second step only ever turns around Z (by at most a quarter turn), so it can
     *  never undo the flat alignment of the first.
     *
     *  @param o  'vertical' (default) puts the dominant segment direction on the Y axis,
     *            'horizontal' puts it on the X axis
     */
    rotateToOrtho(o: OrientationXY = 'vertical'): this
    {
        this.rotateToAxesOBbox();

        const edges = this.edges().toArray().map(e =>
        {
            const d = e.direction();
            return { x: d.x, y: d.y, z: d.z, length: e.length() };
        });

        const angle = primaryOrthoXYAngle(edges, o);
        return (angle === 0) ? this : this.rotateZ(angle, this.center());
    }

    /** Rotate this Curve to align as much as possible to the world axes.
     *  Alias for rotateToOrtho() */
    autoRotate(o: OrientationXY = 'vertical'): this
    {
        return this.rotateToOrtho(o);
    }

    //// OUTPUTS ////

    toString()
    {
        return `<Curve (${this.isCompound() ? 'Compound' : 'Single'}): length="${this.length().toFixed(3)}", planar="${this.isPlanar()}", closed="${this.isClosed()}" ${this.nodeString()}>`;
    }

    /** Return raw tessellated points as a flat Float32Array (xyz per point, no axis remapping).
     *  Used by GLTFBuilder to assemble GLTF geometry. */
    toBuffer(): Float32Array
    {
        const points = this.tessellate();
        const buf = new Float32Array(points.length * 3);
        points.forEach((p, i) => { buf[i * 3] = p.x; buf[i * 3 + 1] = p.y; buf[i * 3 + 2] = p.z; });
        return buf;
    }

    /**
     * Return just the SVG element for this curve (`<path>` or `<circle>`),
     * without the outer `<svg>` wrapper. Used by SceneNode to compose hierarchies.
     * Assumes the curve is already 2D (on the XY plane). Use `is2D()` to check first.
     *
     * `styleOpts` is passed straight to {@link Style.toSvgAttrs} — see there for why
     * non-scaling-stroke is opt-in and what omitDefaults is for.
     */
    toSVGElem(cssClass?: string, styleOpts?: { nonScalingStroke?: boolean; omitDefaults?: boolean }): string
    {
        const fmt = (n: number) => +n.toFixed(6);
        // SVG's y axis points down, so every model point is mirrored on the way out. That
        // flip reverses handedness, which is why the arc writers below decide their sweep
        // flag from the projected points rather than from the span's own `ccw`.
        const to2D = (p: SpanPoint): [number, number] => [p[0], -p[1]];
        const classAttr = cssClass ? ` class="${cssClass}"` : '';

        // Half a turn at most per span: an SVG `A` whose endpoints coincide is dropped by
        // renderers, so a full ellipse has to leave as two arcs rather than one.
        const spans = this.exportSpans({ maxSweep: Math.PI });

        // A whole circle is better said as <circle> than as a path of two arcs. Decided
        // from the spans, not from subtype(): that calls any closed arcs-only contour a
        // "Circle", so a two-arc lens would take this path and be drawn as a circle.
        const circle = Curve._asCircle(spans, this.isClosed());
        if (circle)
        {
            const [cx, cy] = to2D(circle.center);
            return `<circle cx="${fmt(cx)}" cy="${fmt(cy)}" r="${fmt(circle.radius)}"${classAttr} `
                + `${this.style.toSvgAttrs(true, styleOpts)}/>`;
        }

        // Holes are intentionally NOT included here — `toSVGElem()` has never emitted them and
        // callers rely on its exact output. Use `toPathData()` for the complete geometry.
        const d = this._outlinePathData(true, fmt);
        return `<path d="${d}"${classAttr} ${this.style.toSvgAttrs(this.isClosed(), styleOpts)}/>`;
    }

    /** Walk the native spans and emit SVG path-data for this curve's OUTLINE (no holes).
     *  Shared by `toSVGElem()` and `toPathData()`; `flipY` decides the Y convention.
     *
     *  SVG's y axis points down, so `flipY` mirrors every model point on the way out. That
     *  flip reverses handedness, which is why the arc writers below decide their sweep flag
     *  from the projected points rather than from the span's own `ccw` — and why they stay
     *  correct when a caller asks for the unflipped form. */
    private _outlinePathData(
        flipY: boolean,
        fmt: (n: number) => number,
    ): string
    {
        const to2D = flipY
            ? (p: SpanPoint): [number, number] => [p[0], -p[1]]
            : (p: SpanPoint): [number, number] => [p[0], p[1]];

        // Half a turn at most per span: an SVG `A` whose endpoints coincide is dropped by
        // renderers, so a full ellipse has to leave as two arcs rather than one.
        const spans = this.exportSpans({ maxSweep: Math.PI });

        const pathParts: string[] = [];
        const L = (p: SpanPoint) => { const [x, y] = to2D(p); pathParts.push(`L${fmt(x)} ${fmt(y)}`); };

        /** `A rx ry rot large-arc sweep x y`, with both flags read off the projection. */
        const arcTo = (rx: number, ry: number, rotDeg: number, from: SpanPoint, mid: SpanPoint,
                       to: SpanPoint, largeArc: boolean): void =>
        {
            const [ax, ay] = to2D(from);
            const [mx, my] = to2D(mid);
            const [bx, by] = to2D(to);
            // Orientation of the projected start->mid->end turn. Robust to a curve plane
            // whose normal points at -Z, which no in-plane flag can tell you about.
            const cross = (mx - ax) * (by - my) - (my - ay) * (bx - mx);
            const sweepFlag = cross > 0 ? 1 : 0;
            pathParts.push(`A${fmt(rx)} ${fmt(ry)} ${fmt(rotDeg)} ${largeArc ? 1 : 0} ${sweepFlag} `
                + `${fmt(bx)} ${fmt(by)}`);
        };

        /** Last resort for a span no path command can express.
         *
         *  Only reachable for geometry the kernel itself flagged as undescribable (a
         *  parabolic or hyperbolic conic, a spline whose knot vector does not match its
         *  control net). A chord is crude, but it is visible and finite — the point is
         *  that a span never contributes *nothing*, which is exactly how a cubic Bézier
         *  used to disappear from an exported path without a word. */
        const chordTo = (span: SpanParams): void =>
        {
            console.warn(`Curve::toPathData(): span of kind '${span.kind}' cannot be written `
                + `as a path command; approximating it with a straight chord.`);
            L(span.end);
        };

        spans.forEach((span, si) =>
        {
            if (si === 0)
            {
                const [sx, sy] = to2D(span.start);
                pathParts.push(`M${fmt(sx)} ${fmt(sy)}`);
            }

            switch (span.kind)
            {
                case 'line':
                    L(span.end);
                    break;

                case 'arc':
                {
                    // Exact centre and radius from the kernel — not a circumcircle fitted
                    // to three tessellation samples, which carried the chord error of a
                    // polyline the curve never needed to build.
                    const full = Math.abs(Math.abs(span.sweep) - Math.PI * 2) < 1e-9;
                    if (full)
                    {
                        // No single A command can close a full turn: its endpoints would
                        // coincide and the arc would be dropped. Split at the midpoint.
                        arcTo(span.radius, span.radius, 0, span.start, span.start, span.mid, true);
                        arcTo(span.radius, span.radius, 0, span.mid, span.mid, span.end, true);
                    }
                    else
                    {
                        arcTo(span.radius, span.radius, 0, span.start, span.mid, span.end,
                            Math.abs(span.sweep) > Math.PI);
                    }
                    break;
                }

                case 'conic':
                {
                    const e = span.ellipse;
                    if (!e) { chordTo(span); break; }
                    const rx = Math.hypot(e.majorAxis[0], e.majorAxis[1], e.majorAxis[2]);
                    const ry = rx * e.ratio;
                    // Measured after the y-flip: the flip mirrors the axis direction too,
                    // so a tilted ellipse would otherwise come out reflected.
                    const [mjx, mjy] = to2D(e.majorAxis);
                    const rot = Math.atan2(mjy, mjx) * 180 / Math.PI;

                    let sweep = e.ccw ? e.endParam - e.startParam : e.startParam - e.endParam;
                    sweep = ((sweep % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
                    // maxSweep above caps merged spans at half a turn, so no span can reach
                    // here with coincident endpoints. The tolerance keeps the two halves of
                    // a split ellipse from disagreeing about a flag that, at exactly half a
                    // turn, describes the same arc either way.
                    arcTo(rx, ry, rot, span.start, span.mid, span.end, sweep > Math.PI + 1e-9);
                    break;
                }

                case 'quadratic':
                {
                    const [c1] = [to2D(span.control)];
                    const [ex, ey] = to2D(span.end);
                    pathParts.push(`Q${fmt(c1[0])} ${fmt(c1[1])} ${fmt(ex)} ${fmt(ey)}`);
                    break;
                }

                case 'cubic':
                {
                    // Straight from the span's own control points. This used to route
                    // through the B-spline decomposition, which had no knot vector to work
                    // with and silently emitted nothing at all.
                    const c1 = to2D(span.control1);
                    const c2 = to2D(span.control2);
                    const [ex, ey] = to2D(span.end);
                    pathParts.push(`C${fmt(c1[0])} ${fmt(c1[1])} ${fmt(c2[0])} ${fmt(c2[1])} `
                        + `${fmt(ex)} ${fmt(ey)}`);
                    break;
                }

                case 'spline':
                {
                    // hypercurve decomposed the span into Beziers exactly, on the way out.
                    // This used to run Boehm knot insertion here in f64, and then read exactly
                    // four control points out of each segment — so above degree three the
                    // written cubic ENDED at the fourth control point rather than the last one,
                    // and a quartic spline left as a broken chain that did not meet itself.
                    if (span.beziers.length === 0) { chordTo(span); break; }
                    span.beziers.forEach(net =>
                    {
                        // One `Q`/`C` per Bezier. SVG has no command above cubic, so a higher
                        // degree is written through its first three or four control points —
                        // an approximation, and better than the nothing it used to write.
                        const [, ...rest] = net.map(to2D);
                        const [c1, c2, end] = rest.length >= 3
                            ? [rest[0], rest[1], rest[rest.length - 1]]
                            : [rest[0], null, rest[rest.length - 1]];
                        pathParts.push(c2
                            ? `C${fmt(c1[0])} ${fmt(c1[1])} ${fmt(c2[0])} ${fmt(c2[1])} ${fmt(end[0])} ${fmt(end[1])}`
                            : `Q${fmt(c1[0])} ${fmt(c1[1])} ${fmt(end[0])} ${fmt(end[1])}`);
                    });
                    break;
                }

                default:
                    chordTo(span);
                    break;
            }
        });

        if (this.isClosed()) pathParts.push('Z');

        return pathParts.join(' ');
    }

    /** The circle these spans describe, or null if they describe anything else.
     *
     *  Every span must be an arc on one common centre and radius, and together they must
     *  close a full turn. A two-arc lens fails on the centres; a semicircular cap fails on
     *  the total sweep. */
    private static _asCircle(spans: Array<SpanParams>, closed: boolean)
        : { center: SpanPoint, radius: number } | null
    {
        if (!closed || spans.length === 0) { return null; }
        const first = spans[0];
        if (first.kind !== 'arc') { return null; }

        let total = 0;
        for (const s of spans)
        {
            if (s.kind !== 'arc') { return null; }
            if (Math.abs(s.radius - first.radius) > first.radius * 1e-9) { return null; }
            const d = Math.hypot(s.center[0] - first.center[0], s.center[1] - first.center[1],
                s.center[2] - first.center[2]);
            if (d > first.radius * 1e-9) { return null; }
            total += s.sweep;
        }
        return Math.abs(Math.abs(total) - Math.PI * 2) < 1e-9
            ? { center: first.center, radius: first.radius }
            : null;
    }

    /** This curve as SVG **path-data** — just the `d`, no element, no style attributes.
     *
     *  Differs from `toSVGElem()` in three ways that matter to a host renderer:
     *   - a `Circle` comes back as real path-data (two 180° arc spans), where `toSVGElem()`
     *     returns `<circle cx cy r/>` with no `d` at all;
     *   - interior holes are included as additional `M…Z` subpaths;
     *   - the Y convention is selectable. `flipY: true` (default) matches `toSVGElem()` and
     *     SVG's y-down screen space for a y-up curve. Pass `flipY: false` when the curve is
     *     ALREADY in y-down coordinates — that is also the form `Importer.fromSVG` reads back,
     *     so `Curve.fromData(c.toData())` round-trips without a mirror (which would tessellate
     *     arcs).
     *
     *  Lines and circular arcs are exact; splines are emitted as `Q`/`C` Béziers.
     */
    toPathData(opts: { flipY?: boolean; holes?: boolean } = {}): string
    {
        const flipY = opts.flipY ?? true;
        const withHoles = opts.holes ?? true;

        const fmt = (n: number) => +n.toFixed(6);
        const to2D = flipY
            ? (p: { x: number; y: number; z: number }): [number, number] => [p.x, -p.y]
            : (p: { x: number; y: number; z: number }): [number, number] => [p.x, p.y];

        const parts = [this._outlinePathData(flipY, fmt)];
        if (withHoles)
        {
            this.holes().forEach(h => parts.push(h._outlinePathData(flipY, fmt)));
        }
        return parts.filter(p => p.length > 0).join(' ');
    }

    //// LIFETIME ////

    /** Release the underlying kernel curve (and any holes) immediately.
     *
     *  wasm-bindgen registers a `FinalizationRegistry` for every kernel object, so this is not
     *  required for correctness — but GC finalisation is non-deterministic and applies no
     *  back-pressure on WASM linear memory. A host that keeps curves alive across a long
     *  session (a CAD document rather than a one-shot script) should free them explicitly on
     *  delete. Mirrors `Solid.dispose()`.
     *
     *  After `dispose()` the curve is unusable: `inner()` will throw. */
    dispose(): void
    {
        // the holes are owned by the kernel curve and go with it
        if (this._curve)
        {
            (this._curve as unknown as { free?: () => void }).free?.();
            this._curve = undefined;
        }
    }

    //// SERIALISATION ////

    /** This curve as an exact, JSON-safe `CurveData`.
     *
     *  Each variant maps onto a native constructor, so `Curve.fromData(c.toData())` rebuilds
     *  the geometry rather than a tessellation of it. Curves that no constructor can express —
     *  compounds (boolean/offset/trim results), splines, ellipses — fall back to `Path`
     *  (SVG path-data, y-down), which keeps lines and circular arcs exact.
     *
     *  **Known losses, via the `Path` fallback only:** Béziers are flattened to line segments
     *  and elliptical arcs are skipped, because that is what `importSvgCurves` does on the way
     *  back in. A spline therefore survives as a polyline. Build splines and ellipses from
     *  their own parameters (`Interpolated` / `Ellipse` / `EllipticalArc`) if you need them to
     *  round-trip exactly. */
    toData(): CurveData
    {
        const P = (p: { x: number; y: number; z: number }): PointData => [p.x, p.y, p.z];
        const holes = this.hasHoles()
            ? { holes: this.holes().map(h => h.toData()) }
            : {};

        const cps = this.controlPoints();

        // A curved curve out of one plane has no data form of its own yet: its tessellation.
        if (!this.inner().isPlanar() && this.subtype() === 'Spline')
        {
            return { type: 'Polyline', points: this.tessellate().map(P), closed: this.isClosed(), ...holes };
        }

        switch (this.subtype())
        {
            case 'Line':
            {
                if (cps.length === 2) return { type: 'Line', start: P(cps[0]), end: P(cps[1]), ...holes };
                break;
            }

            case 'Rect':
            case 'Polyline':
            {
                // A `Rect` is a closed 4-segment polyline in hypercurve — there is no separate
                // rect primitive, so a polyline rebuilds it exactly.
                if (!this.inner().hasArcs())
                {
                    return { type: 'Polyline', points: cps.map(P), closed: this.isClosed(), ...holes };
                }
                break;
            }

            case 'Arc':
            {
                // controlPoints() gives span START points plus the final end — for an arc that
                // is [start, end], with the bulge missing. Sample the parametric midpoint to
                // recover a true three-point arc.
                const [d0, d1] = Array.from(this.knotsDomain() ?? [0, 1]);
                const mid = this.pointAtParam((d0 + d1) / 2);
                return { type: 'Arc', start: P(cps[0]), mid: P(mid), end: P(cps[cps.length - 1]), ...holes };
            }

            case 'Circle':
            {
                const bb = this.bbox();
                if (bb)
                {
                    const c = this.center();
                    const n = this.normal();
                    return {
                        type: 'Circle',
                        radius: (bb.max().x - bb.min().x) / 2,
                        center: [c.x, c.y, c.z],
                        normal: n ? [n.x, n.y, n.z] : [0, 0, 1],
                        ...holes,
                    };
                }
                break;
            }
        }

        return { type: 'Path', d: this.toPathData({ flipY: false, holes: false }), ...holes };
    }

    /** Rebuild a curve written by `toData()`. Inverse of every variant it can emit, plus
     *  `Interpolated` / `Ellipse` / `EllipticalArc`, which `toData()` never produces but a
     *  caller that knows its own construction parameters can supply. */
    static fromData(data: CurveData): Curve
    {
        const curve = Curve._fromDataOutline(data);
        (data.holes ?? []).forEach(h => curve.addHole(Curve.fromData(h)));
        return curve;
    }

    private static _fromDataOutline(data: CurveData): Curve
    {
        switch (data.type)
        {
            case 'Line':
                return Curve.Line(data.start, data.end);

            case 'Polyline':
            {
                // Curve.Polyline INFERS closure from last ≈ first (there is no flag), so a
                // closed ring has to be handed back its repeated first point.
                const pts = data.points.slice();
                const first = pts[0];
                const last = pts[pts.length - 1];
                const isRepeated = first && last
                    && Math.abs(first[0] - last[0]) < Curve.ZERO_LENGTH_TOLERANCE
                    && Math.abs(first[1] - last[1]) < Curve.ZERO_LENGTH_TOLERANCE
                    && Math.abs(first[2] - last[2]) < Curve.ZERO_LENGTH_TOLERANCE;
                if (data.closed && !isRepeated) pts.push(first);
                return Curve.Polyline(pts);
            }

            case 'Arc':
                return Curve.Arc(data.start, data.mid, data.end, 'threepoint');

            case 'Circle':
                return Curve.Circle(data.radius, data.center, data.normal);

            case 'Ellipse':
                return Curve.Ellipse(data.radiusX, data.radiusY, data.center, data.rotation, data.normal);

            case 'EllipticalArc':
                return Curve.EllipticalArc(data.radiusX, data.radiusY, data.startAngle, data.endAngle,
                    data.center, data.rotation, data.normal);

            case 'Interpolated':
                return Curve.Interpolated(data.points);

            case 'Path':
            {
                // importSvgCurves keeps coordinates as-is (verified: a rect and a boolean result
                // both come back with an identical bbox), so no mirror is needed — which matters,
                // because mirroring would tessellate every arc away.
                //
                // The arc sweep-flag used to arrive inverted with respect to the SVG spec, and a
                // regex flipped every one of them back here before handing the string over. That
                // was hypercurve reading the flag as `clockwise` where the spec means
                // "positive-angle direction"; it is fixed at the source now.
                const svg = `<svg xmlns="http://www.w3.org/2000/svg"><path d="${data.d}"/></svg>`;
                const curves = Importer.fromSVG(svg);
                if (curves.length === 0)
                {
                    throw new Error(`Curve.fromData(): SVG path-data produced no curves: "${data.d}"`);
                }
                return curves.length === 1 ? curves.first() : Curve.Compound(curves.toArray());
            }
        }
    }

    /** Export this curve as a self-contained GLTF JSON string (LINE_STRIP). */
    async toGLTF(up: Axis = 'z'): Promise<string>
    {
        return new GLTFBuilder(up).add(this).applyExtensions().toGLTF();
    }

    /** Export this curve as a GLB binary (Uint8Array, LINE_STRIP). */
    async toGLB(up: Axis = 'z'): Promise<Uint8Array>
    {
        return new GLTFBuilder(up).add(this).applyExtensions().toGLB();
    }

    /** Export this curve as a self-contained SVG string.
     *  Assumes the curve is already 2D (on the XY plane).
     *  Preserves arc geometry: degree-2 rational NURBS → SVG `A`, quadratic → `Q`, cubic → `C`, line → `L`.
     */
    toSVG(): string
    {
        const element = this.toSVGElem();
        const fmt = (n: number) => +n.toFixed(6);

        const bb = this.bbox();
        let vbX: number, vbY: number, vbW: number, vbH: number;
        if (bb)
        {
            const svgW = bb.max().x - bb.min().x;
            const svgH = bb.max().y - bb.min().y;
            const pad = Math.max(svgW, svgH) * 0.05 || 1;
            vbX = fmt(bb.min().x - pad);
            vbY = fmt(-bb.max().y - pad);
            vbW = fmt(svgW + 2 * pad);
            vbH = fmt(svgH + 2 * pad);
        }
        else
        {
            vbX = 0; vbY = 0; vbW = 1; vbH = 1;
        }

        return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vbX} ${vbY} ${vbW} ${vbH}">${element}</svg>`;
    }

    /** Collect the individual native spans (arcs/lines) of this curve for SVG export.
     *  Native geometry already stores each arc/line as a separate open segment, so a
     *  circle comes back as two open arcs — no closed-span splitting needed. */
}


/**
 * Where the ray `a + t·da` meets the ray `b + s·db`, as `t`. Null when they are parallel.
 *
 * Two coplanar 3D rays are a 2x2 solve once a coordinate plane is chosen, so this picks the
 * projection with the largest determinant — the other two are the same equation seen edge-on
 * and can be arbitrarily ill-conditioned.
 */
function _solveRayMeet(a: Point, da: Vector, b: Vector, db: Vector): number | null
{
    const [dx, dy, dz] = [b.x - a.x, b.y - a.y, b.z - a.z];
    const planes: Array<[number, number, number, number, number, number]> = [
        [da.x, da.y, -db.x, -db.y, dx, dy],
        [da.x, da.z, -db.x, -db.z, dx, dz],
        [da.y, da.z, -db.y, -db.z, dy, dz],
    ];
    let best: [number, number] | null = null; // [|det|, t]
    for (const [ax, ay, bx, by, rx, ry] of planes)
    {
        const det = ax * by - bx * ay;
        if (best === null || Math.abs(det) > best[0])
        {
            best = [Math.abs(det), (rx * by - bx * ry) / det];
        }
    }
    return best && best[0] > 1e-12 && Number.isFinite(best[1]) ? best[1] : null;
}

/** Rodrigues' rotation: turn `v` by `angleDeg` around the unit direction `dir`. Done here
 *  rather than through Vector.rotate() so a revolve reads in degrees throughout, and so the
 *  point version below can turn around an axis that misses the world origin. */
function _rotateVector(v: Vector, dir: Vector, angleDeg: number): Vector
{
    const turn = rad(angleDeg);
    const cos = Math.cos(turn);
    const sin = Math.sin(turn);
    const along = v.x * dir.x + v.y * dir.y + v.z * dir.z;
    return Vector.from(
        v.x * cos + (dir.y * v.z - dir.z * v.y) * sin + dir.x * along * (1 - cos),
        v.y * cos + (dir.z * v.x - dir.x * v.z) * sin + dir.y * along * (1 - cos),
        v.z * cos + (dir.x * v.y - dir.y * v.x) * sin + dir.z * along * (1 - cos),
    );
}

/** Turn `p` by `angleDeg` around the axis through `origin` running along the unit `dir`. */
function _rotateAroundAxis(p: Point, origin: Vector, dir: Vector, angleDeg: number): Point
{
    const turned = _rotateVector(p.toVector().subtract(origin), dir, angleDeg);
    return new Point(turned.x + origin.x, turned.y + origin.y, turned.z + origin.z);
}

/** The part of `p` that stands off the axis (`origin`, unit `dir`) — its radius vector. */
function _radialVector(p: Point, origin: Vector, dir: Vector): Vector
{
    const offset = p.toVector().subtract(origin);
    return offset.subtract(dir.copy().scale(offset.dot(dir)));
}

/** The radius vector of whichever point stands furthest off the axis, or null when they all
 *  sit on it (nothing to revolve). */
function _farthestFromAxis(points: Array<Point>, origin: Vector, dir: Vector): Vector | null
{
    const widest = points.reduce( (best: Vector|null, p) =>
    {
        const radius = _radialVector(p, origin, dir);
        return (!best || radius.length() > best.length()) ? radius : best;
    }, null);
    return (widest && widest.length() > Curve.ZERO_LENGTH_TOLERANCE) ? widest : null;
}

/** Newell's normal of a ring of points: perpendicular to the ring's best-fit plane, and as
 *  long as twice the area the ring encloses — so its length also says how much of a ring this
 *  really is. A polyline that doubles back on itself, a straight profile above all, comes out
 *  at zero. A closing duplicate point contributes nothing and can be left in. */
function _newellNormal(ring: Array<Point>): Vector
{
    const sum = ring.reduce( (acc, p, i) =>
    {
        const next = ring[(i + 1) % ring.length];
        return [
            acc[0] + (p.y - next.y) * (p.z + next.z),
            acc[1] + (p.z - next.z) * (p.x + next.x),
            acc[2] + (p.x - next.x) * (p.y + next.y),
        ];
    }, [0, 0, 0]);
    return Vector.from(sum[0] / 2, sum[1] / 2, sum[2] / 2);
}

/** Drop a ring's closing duplicate point, if it carries one. */
function _openRing(ring: Array<Point>): Array<Point>
{
    return (ring.length > 1 && ring[0].distance(ring[ring.length - 1]) < 1e-6)
        ? ring.slice(0, -1)
        : ring;
}

/** Wind `ring` so the face it spans looks along `outward`. */
function _facingOutward(ring: Array<Point>, outward: Vector): Array<Point>
{
    return (_newellNormal(ring).dot(outward) < 0) ? [...ring].reverse() : ring;
}

/** The direction in `plane` that comes closest to world Z — the fallback revolve axis for a
 *  tilted plane, which holds no world axis at all. */
function _inPlaneClosestToZ(plane: { normal: Vector, x: Vector, y: Vector }): Vector
{
    const up = Vector.from(0, 0, 1);
    const inPlane = up.copy().subtract(plane.normal.copy().scale(up.dot(plane.normal)));
    return (inPlane.length() > REVOLVE_RELATIVE_TOLERANCE) ? inPlane.normalize() : plane.x.copy();
}


