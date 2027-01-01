/**
 *  flatRegions.ts
 *
 *  Booleans of flat regions with holes: what Polygon.difference(), intersection(), union() and
 *  split() run on, and offset() where rings run into each other (flatOffset.ts).
 *
 *  The kernel's 2D boolean (SketchJs) decides what is left, but works on a grid: it moves every
 *  corner by about 1e-9 of the size of the shapes. That is too much for a corner that has to stay in
 *  the plane or on the edge it was on. So its answer is only used to know which corners there are:
 *  each is put back where it came from, a corner of either region or the crossing of two edges.
 */

import { Point } from './Point';
import { Vector } from './Vector';
import { SketchJs } from './wasm/meshup';

/** An outline and the holes in it, as open rings (the first corner is not repeated) in one plane */
export interface FlatRegion
{
    outline: Array<Point>;
    holes: Array<Array<Point>>;
}

export type FlatRegionOperation = 'difference' | 'intersection' | 'union';

export type XY = { x: number, y: number };
export type Ring = Array<XY>;
export type Edge = { from: XY, to: XY };

/** A FlatRegion in the two directions of its own plane */
export interface Region2D
{
    outline: Ring;
    holes: Array<Ring>;
}

/** How far the kernel's grid can move a corner, relative to the size of both regions. Measured: 1.3e-9 */
export const GRID = 1e-8;

export const cross = (a: XY, b: XY): number => a.x * b.y - a.y * b.x;
export const minus = (a: XY, b: XY): XY => ({ x: a.x - b.x, y: a.y - b.y });
export const gap = (a: XY, b: XY): number => Math.hypot(a.x - b.x, a.y - b.y);
export const areaOf = (ring: Ring): number => ring.reduce((sum, p, i) => sum + cross(p, ring[(i + 1) % ring.length]), 0) / 2;
export const edgesOf = (ring: Ring): Array<Edge> =>
    ring.map((from, i) => ({ from, to: ring[(i + 1) % ring.length] })).filter(e => gap(e.from, e.to) > 0);
const lengthOf = (ring: Ring): number => ring.reduce((sum, p, i) => sum + gap(p, ring[(i + 1) % ring.length]), 0);

/** Distance of a point to an edge, its ends included */
export function edgeGap(p: XY, { from, to }: Edge): number
{
    const along = minus(to, from), length2 = along.x ** 2 + along.y ** 2;
    const t = length2 ? Math.max(0, Math.min(1, ((p.x - from.x) * along.x + (p.y - from.y) * along.y) / length2)) : 0;
    return gap(p, { x: from.x + along.x * t, y: from.y + along.y * t });
}

/** Where a corner that is on these edges belongs: on the crossing of the two that differ most in
 *  direction, or straight on the edge when there is only one */
function placeOnEdges(p: XY, edges: Array<Edge>): XY
{
    const lines = edges.map(e =>
    {
        const along = minus(e.to, e.from), length = Math.hypot(along.x, along.y);
        return { from: e.from, d: { x: along.x / length, y: along.y / length } };
    });
    if (!lines.length) { return p; }
    const first = lines[0];
    const second = lines.reduce((best, l) => Math.abs(cross(first.d, l.d)) > Math.abs(cross(first.d, best.d)) ? l : best, first);
    const sine = cross(first.d, second.d);
    const t = (Math.abs(sine) > 1e-6)
        ? cross(minus(second.from, first.from), second.d) / sine
        : (p.x - first.from.x) * first.d.x + (p.y - first.from.y) * first.d.y;
    return { x: first.from.x + first.d.x * t, y: first.from.y + first.d.y * t };
}

/** A region as the kernel reads it: its rings have to be closed */
function toSketch(outline: Ring, holes: Array<Ring>): SketchJs
{
    const closed = (ring: Ring): Ring => [...ring, ring[0]];
    return SketchJs.fromGeo(JSON.stringify({ Polygon: { exterior: closed(outline), interiors: holes.map(closed) } }), null);
}

/** The two directions of a plane, right-handed with its normal: from points in it to 2D, and back */
export function planeFrame(origin: Point, normal: Vector): { flat: (p: Point) => XY, lift: (p: XY) => Point }
{
    // copy(): cross() and normalize() change the vector itself
    const n = normal.copy().normalize();
    const [least] = [{ size: Math.abs(n.x), axis: new Vector(1, 0, 0) }, { size: Math.abs(n.y), axis: new Vector(0, 1, 0) }, { size: Math.abs(n.z), axis: new Vector(0, 0, 1) }]
        .sort((s, t) => s.size - t.size);
    const u = least.axis.cross(n).normalize(), v = n.copy().cross(u).normalize();
    // read once: each read of a Vector goes to the kernel
    const [ux, uy, uz, vx, vy, vz, ox, oy, oz] = [u.x, u.y, u.z, v.x, v.y, v.z, origin.x, origin.y, origin.z];
    return {
        flat: p =>
        {
            const [x, y, z] = [p.x - ox, p.y - oy, p.z - oz];
            return { x: x * ux + y * uy + z * uz, y: x * vx + y * vy + z * vz };
        },
        lift: ({ x, y }) => new Point(ox + ux * x + vx * y, oy + uy * x + vy * y, oz + uz * x + vz * y),
    };
}

/**
 * Combine two flat regions in one plane. The answer is every separate region that is left, with its
 * holes; empty when there is none. The outlines run counter-clockwise seen against the normal.
 *
 * @param a       The region that is changed: its corners come back exactly
 * @param b       The other region. It is taken as lying in the plane of a
 * @param normal  The normal of that plane
 */
export function combineFlatRegions(a: FlatRegion, b: FlatRegion, operation: FlatRegionOperation, normal: Vector): Array<FlatRegion>
{
    const { flat, lift } = planeFrame(a.outline[0], normal);
    const known = new Map<XY, Point>();
    const own = (ring: Array<Point>): Ring => ring.map(point =>
    {
        const at = flat(point);
        known.set(at, point);
        return at;
    });
    const points = (ring: Ring): Array<Point> => ring.map(at => known.get(at) ?? lift(at));

    return combineRegions2D(
        { outline: own(a.outline), holes: a.holes.map(own) },
        { outline: b.outline.map(flat), holes: b.holes.map(hole => hole.map(flat)) },
        operation
    ).map(({ outline, holes }) => ({ outline: points(outline), holes: holes.map(points) }));
}

/** combineFlatRegions() in 2D. A corner of a that stays is the same object in the answer */
export function combineRegions2D(a: Region2D, b: Region2D, operation: FlatRegionOperation): Array<Region2D>
{
    const cornersOfA = [a.outline, ...a.holes].flat();
    const cornersOfB = [b.outline, ...b.holes].flat();
    const edges = [a.outline, ...a.holes, b.outline, ...b.holes].flatMap(edgesOf);
    const size = [...cornersOfA, ...cornersOfB].reduce((most, p) => Math.max(most, Math.abs(p.x), Math.abs(p.y)), 0);
    const near = size * GRID;

    const [one, other] = [toSketch(a.outline, a.holes), toSketch(b.outline, b.holes)];
    const result = one[operation](other);
    const left = JSON.parse(result.toMultiPolygon()) as Array<{ exterior: Ring, interiors: Array<Ring> }>;
    [one, other, result].forEach(sketch => sketch.free());

    // every corner back in its place. What is thinner than the grid is no region, and no hole
    const nearest = (corners: Ring, p: XY): XY | null =>
        corners.reduce<XY | null>((best, c) => gap(c, p) < (best ? gap(best, p) : near) ? c : best, null);
    // where both regions have a corner, that of a is kept, as it was
    const place = (p: XY): XY =>
        nearest(cornersOfA, p) ?? nearest(cornersOfB, p) ?? placeOnEdges(p, edges.filter(e => edgeGap(p, e) <= near));
    const ringOf = (raw: Ring, turn: 1 | -1): Ring | null =>
    {
        const placed = raw.map(place).filter((p, i, all) => gap(p, all[(i || all.length) - 1]) > 0);
        const area = areaOf(placed);
        if (placed.length < 3 || Math.abs(area) <= near * lengthOf(placed)) { return null; }
        return (Math.sign(area) === turn) ? placed : placed.reverse();
    };

    return left.flatMap(region =>
    {
        const outline = ringOf(region.exterior, 1);
        return outline
            ? [{ outline, holes: region.interiors.map(hole => ringOf(hole, -1)).filter((hole): hole is Ring => hole !== null) }]
            : [];
    });
}
