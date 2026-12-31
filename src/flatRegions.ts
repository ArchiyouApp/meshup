/**
 *  flatRegions.ts
 *
 *  Booleans of flat regions with holes: what Polygon.difference(), intersection() and union() run on.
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

type XY = { x: number, y: number };
type Ring = Array<XY>;
type Edge = { from: XY, to: XY };

/** How far the kernel's grid can move a corner, relative to the size of both regions. Measured: 1.3e-9 */
const GRID = 1e-8;

const cross = (a: XY, b: XY): number => a.x * b.y - a.y * b.x;
const minus = (a: XY, b: XY): XY => ({ x: a.x - b.x, y: a.y - b.y });
const gap = (a: XY, b: XY): number => Math.hypot(a.x - b.x, a.y - b.y);
const areaOf = (ring: Ring): number => ring.reduce((sum, p, i) => sum + cross(p, ring[(i + 1) % ring.length]), 0) / 2;
const lengthOf = (ring: Ring): number => ring.reduce((sum, p, i) => sum + gap(p, ring[(i + 1) % ring.length]), 0);

/** Distance of a point to an edge, its ends included */
function edgeGap(p: XY, { from, to }: Edge): number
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
    // two directions in the plane, right-handed with its normal. copy(): cross() and normalize()
    // change the vector itself
    const n = normal.copy().normalize(), origin = a.outline[0];
    const [least] = [{ size: Math.abs(n.x), axis: new Vector(1, 0, 0) }, { size: Math.abs(n.y), axis: new Vector(0, 1, 0) }, { size: Math.abs(n.z), axis: new Vector(0, 0, 1) }]
        .sort((s, t) => s.size - t.size);
    const u = least.axis.cross(n).normalize(), v = n.copy().cross(u).normalize();

    const flat = (p: Point): XY =>
    {
        const [x, y, z] = [p.x - origin.x, p.y - origin.y, p.z - origin.z];
        return { x: x * u.x + y * u.y + z * u.z, y: x * v.x + y * v.y + z * v.z };
    };
    const lift = ({ x, y }: XY): Point =>
        new Point(origin.x + u.x * x + v.x * y, origin.y + u.y * x + v.y * y, origin.z + u.z * x + v.z * y);

    const ringsOfA = [a.outline, ...a.holes].map(ring => ring.map(flat));
    const ringsOfB = [b.outline, ...b.holes].map(ring => ring.map(flat));
    const rings = [...ringsOfA, ...ringsOfB];

    type Corner = { at: XY, point: Point };
    const cornersOfA: Array<Corner> = [a.outline, ...a.holes].flatMap((ring, r) => ring.map((point, i) => ({ at: ringsOfA[r][i], point })));
    const cornersOfB: Array<Corner> = ringsOfB.flat().map(at => ({ at, point: lift(at) }));
    const edges = rings.flatMap(ring => ring.map((from, i) => ({ from, to: ring[(i + 1) % ring.length] }))).filter(e => gap(e.from, e.to) > 0);
    const size = rings.flat().reduce((most, p) => Math.max(most, Math.abs(p.x), Math.abs(p.y)), 0);
    const near = size * GRID;

    const [one, other] = [toSketch(ringsOfA[0], ringsOfA.slice(1)), toSketch(ringsOfB[0], ringsOfB.slice(1))];
    const result = one[operation](other);
    const left = JSON.parse(result.toMultiPolygon()) as Array<{ exterior: Ring, interiors: Array<Ring> }>;
    [one, other, result].forEach(sketch => sketch.free());

    // every corner back in its place. What is thinner than the grid is no region, and no hole
    const nearest = (corners: Array<Corner>, p: XY): Corner | null =>
        corners.reduce<Corner | null>((best, c) => gap(c.at, p) < (best ? gap(best.at, p) : near) ? c : best, null);
    const place = (p: XY): Corner =>
    {
        // where both regions have a corner, that of a is kept, as it was
        const corner = nearest(cornersOfA, p) ?? nearest(cornersOfB, p);
        if (corner) { return corner; }
        const at = placeOnEdges(p, edges.filter(e => edgeGap(p, e) <= near));
        return { at, point: lift(at) };
    };
    const ringOf = (raw: Ring, turn: 1 | -1): Array<Point> | null =>
    {
        const placed = raw.map(place).filter((c, i, all) => c.point !== all[(i || all.length) - 1].point && gap(c.at, all[(i || all.length) - 1].at) > 0);
        const area = areaOf(placed.map(c => c.at));
        if (placed.length < 3 || Math.abs(area) <= near * lengthOf(placed.map(c => c.at))) { return null; }
        const points = placed.map(c => c.point);
        return (Math.sign(area) === turn) ? points : points.reverse();
    };

    return left.flatMap(region =>
    {
        const outline = ringOf(region.exterior, 1);
        return outline
            ? [{ outline, holes: region.interiors.map(hole => ringOf(hole, -1)).filter((hole): hole is Array<Point> => hole !== null) }]
            : [];
    });
}
