/**
 *  flatOffset.ts
 *
 *  Offset of a flat region with its holes: what Polygon.offset() runs on.
 *
 *  Every ring is moved over the distance, which is all there is to it as long as the moved rings stay
 *  clear of each other and of the rings they came from. Where they do not (a hole closes or runs
 *  into the outline, a neck falls apart, a short edge is used up) what lies within the distance is
 *  cut away edge by edge instead.
 */

import type { Point } from './Point';
import type { Vector } from './Vector';
import { GRID, areaOf, combineRegions2D, cross, edgeGap, edgesOf, gap, minus, planeFrame } from './flatRegions';
import type { Edge, FlatRegion, Region2D, Ring, XY } from './flatRegions';

export type FlatCornerType = 'sharp' | 'round' | 'smooth';

/** A miter longer than this many times the distance is an arc with 'smooth' */
const SMOOTH_MITER_LIMIT = 4;

const dot = (a: XY, b: XY): number => a.x * b.x + a.y * b.y;
const moved = (p: XY, along: XY, distance: number): XY => ({ x: p.x + along.x * distance, y: p.y + along.y * distance });

/** Away from the material of a region: the right-hand side of an edge, as an outline runs
 *  counter-clockwise and a hole clockwise */
const outward = ({ from, to }: Edge): XY =>
{
    const length = gap(from, to);
    return { x: (to.y - from.y) / length, y: (from.x - to.x) / length };
};

/** What a corner becomes when the edges before and after it (by their outward directions) move over a
 *  distance: one point where they still meet, more where the opening between them is rounded */
function movedCorner(p: XY, before: XY, after: XY, distance: number, cornerType: FlatCornerType, chordTolerance: number): Ring
{
    const cosine = Math.max(-1, Math.min(1, dot(before, after))), reach = Math.abs(distance);
    const ends = [moved(p, before, distance), moved(p, after, distance)];
    // the edges turned right back: there is no miter
    const miter = (1 + cosine > 1e-9) ? moved(p, { x: before.x + after.x, y: before.y + after.y }, distance / (1 + cosine)) : null;
    const opens = cross(before, after) * distance > 0 || !miter;
    if (!opens) { return [miter!]; }

    const stretch = miter ? gap(p, miter) / reach : Infinity;
    const rounded = (cornerType === 'round' && (stretch - 1) * reach > chordTolerance)
                 || (cornerType === 'smooth' && stretch > SMOOTH_MITER_LIMIT);
    if (!rounded) { return miter ? [miter] : ends; }

    const turn = Math.acos(cosine) * (distance > 0 ? 1 : -1);
    const step = 2 * Math.acos(Math.max(0, 1 - chordTolerance / reach));
    const count = Math.max(1, Math.ceil(Math.abs(turn) / step));
    return Array.from({ length: count + 1 }, (_, i) =>
    {
        const [c, s] = [Math.cos(turn * i / count), Math.sin(turn * i / count)];
        return moved(p, { x: before.x * c - before.y * s, y: before.x * s + before.y * c }, distance);
    });
}

/** Every corner of a ring with the outward directions of the edges before and after it */
function cornersOf(ring: Ring): Array<{ at: XY, before: XY, after: XY }>
{
    const edges = edgesOf(ring);
    return edges.map((edge, i) => ({ at: edge.from, before: outward(edges[(i || edges.length) - 1]), after: outward(edge) }));
}

/** Whether two edges come closer than a distance, or cross */
function closerThan(a: Edge, b: Edge, distance: number): boolean
{
    // far apart is the usual case
    if (Math.min(a.from.x, a.to.x) - Math.max(b.from.x, b.to.x) >= distance || Math.min(b.from.x, b.to.x) - Math.max(a.from.x, a.to.x) >= distance
     || Math.min(a.from.y, a.to.y) - Math.max(b.from.y, b.to.y) >= distance || Math.min(b.from.y, b.to.y) - Math.max(a.from.y, a.to.y) >= distance)
    {
        return false;
    }
    if (edgeGap(a.from, b) < distance || edgeGap(a.to, b) < distance || edgeGap(b.from, a) < distance || edgeGap(b.to, a) < distance)
    {
        return true;
    }
    const sides = (e: Edge, p: XY, q: XY): boolean => cross(minus(e.to, e.from), minus(p, e.from)) * cross(minus(e.to, e.from), minus(q, e.from)) < 0;
    return sides(a, b.from, b.to) && sides(b, a.from, a.to);
}

/** Take away what lies within a distance of these rings, on the side of the material */
function cutAlong(region: Region2D, rings: Array<Ring>, distance: number, cornerType: FlatCornerType, chordTolerance: number): Array<Region2D>
{
    const cuts = rings.flatMap(ring =>
    {
        const strips = edgesOf(ring).map(edge =>
        {
            const out = outward(edge);
            return [edge.from, edge.to, moved(edge.to, out, -distance), moved(edge.from, out, -distance)];
        });
        // the wedge that opens between two strips where the material goes round a corner
        const wedges = cornersOf(ring)
            .filter(({ before, after }) => cross(before, after) < 0 || dot(before, after) < -1 + 1e-9)
            .map(({ at, before, after }) =>
            {
                const tips = movedCorner(at, before, after, -distance, cornerType, chordTolerance);
                return [at, moved(at, before, -distance), ...(tips.length === 1 ? tips : tips.slice(1, -1)), moved(at, after, -distance)];
            });
        return [...strips, ...wedges];
    })
        .filter(cut => Math.abs(areaOf(cut)) > 0)
        .map((cut): Region2D => ({ outline: areaOf(cut) > 0 ? cut : cut.reverse(), holes: [] }));

    return cuts.reduce<Array<Region2D>>((left, cut) => left.flatMap(piece => combineRegions2D(piece, cut, 'difference')), [region]);
}

/** The offset of a region whose rings run into each other */
function offsetByCutting(region: Region2D, distance: number, cornerType: FlatCornerType, chordTolerance: number): Array<Region2D>
{
    if (distance < 0) { return cutAlong(region, [region.outline, ...region.holes], -distance, cornerType, chordTolerance); }

    // growing is shrinking what is around it: each hole, and the outside up to a wide frame
    const around = [...region.outline, ...cornersOf(region.outline).flatMap(c => movedCorner(c.at, c.before, c.after, distance, cornerType, chordTolerance))];
    const [x0, x1, y0, y1] = [
        Math.min(...around.map(p => p.x)), Math.max(...around.map(p => p.x)),
        Math.min(...around.map(p => p.y)), Math.max(...around.map(p => p.y)),
    ];
    const margin = 2 * distance + (x1 - x0) + (y1 - y0);
    const frame = [{ x: x0 - margin, y: y0 - margin }, { x: x1 + margin, y: y0 - margin }, { x: x1 + margin, y: y1 + margin }, { x: x0 - margin, y: y1 + margin }];
    const inside = [...region.outline].reverse();
    const [outside, ...pockets] = cutAlong({ outline: frame, holes: [inside] }, [inside], distance, cornerType, chordTolerance)
        .sort((a, b) => areaOf(b.outline) - areaOf(a.outline));
    const holes = region.holes.flatMap(hole =>
    {
        const open = [...hole].reverse();
        return cutAlong({ outline: open, holes: [] }, [open], distance, cornerType, chordTolerance);
    });
    return outside.holes.map(outline => ({
        outline: [...outline].reverse(),
        holes: [...pockets, ...holes].map(open => [...open.outline].reverse()),
    }));
}

/**
 * Offset a flat region: the outline moves outward and the holes get smaller with a positive distance,
 * the other way round with a negative one. The answer is every separate region that is left; empty
 * when there is none. The outlines run counter-clockwise seen against the normal.
 *
 * @param region          The outline and its holes
 * @param distance        How far; positive grows, negative shrinks
 * @param cornerType      What becomes of a corner that opens: a point, an arc, or an arc only where the point would be far off
 * @param chordTolerance  How far the facets of an arc may be from it
 * @param normal          The normal of the plane of the region
 */
export function offsetFlatRegion(region: FlatRegion, distance: number, cornerType: FlatCornerType, chordTolerance: number, normal: Vector): Array<FlatRegion>
{
    const { flat, lift } = planeFrame(region.outline[0], normal);
    const ringOf = (points: Array<Point>, turn: 1 | -1): Ring =>
    {
        const ring = edgesOf(points.map(flat)).map(e => e.from);
        return Math.sign(areaOf(ring)) === turn ? ring : ring.reverse();
    };
    const from: Region2D = { outline: ringOf(region.outline, 1), holes: region.holes.map(hole => ringOf(hole, -1)) };
    const rings = [from.outline, ...from.holes];
    const move = (ring: Ring, corners: FlatCornerType): Ring =>
        cornersOf(ring).flatMap(c => movedCorner(c.at, c.before, c.after, distance, corners, chordTolerance));

    // tried with sharp corners: these are the longest, so with other corners it is clear too
    const near = rings.flat().reduce((most, p) => Math.max(most, Math.abs(p.x), Math.abs(p.y)), Math.abs(distance)) * GRID;
    const edges = rings.flatMap(edgesOf);
    const movedEdges = rings.map(ring => edgesOf(move(ring, 'sharp')));
    const isClear = rings.every((ring, r) => movedEdges[r].length >= edgesOf(ring).length)
        && movedEdges.every((ring, r) => ring.every((edge, i) =>
            gap(edge.from, edge.to) > near
            && !edges.some(e => closerThan(edge, e, Math.abs(distance) - near))
            && !ring.some((e, j) => j > i + 1 && !(i === 0 && j === ring.length - 1) && closerThan(edge, e, near))
            && !movedEdges.some((other, o) => o > r && other.some(e => closerThan(edge, e, near)))));

    const left = isClear
        ? [{ outline: move(from.outline, cornerType), holes: from.holes.map(hole => move(hole, cornerType)) }]
        : offsetByCutting(from, distance, cornerType, chordTolerance);
    return left.map(({ outline, holes }) => ({ outline: outline.map(lift), holes: holes.map(hole => hole.map(lift)) }));
}
