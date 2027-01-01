/**
 *  Holes in flat polygons: cut by difference(), kept by every other boolean, by a copy, and by
 *  extrude(). The booleans run on the kernel's 2D grid (flatRegions.ts), so the corners are also held
 *  against where they have to be, and the areas of random regions against each other.
 */

import { describe, it, expect, beforeAll, vi, afterEach } from 'vitest';
import { init, Curve, Point, Polygon, Vector } from '../../src/index';
import { combineFlatRegions } from '../../src/flatRegions';
import type { FlatRegion } from '../../src/flatRegions';

beforeAll(async () => { await init(); });
afterEach(() => { vi.restoreAllMocks(); });

const rect = (w: number, h: number, x = 0, y = 0): Polygon => Curve.Rect(w, h, [x, y, 0]).toPolygon()!;
const face = (): Polygon => rect(400, 300);
const FACE = 400 * 300;

describe('a cut inside a polygon', () =>
{
    it('leaves a hole, without a warning', () =>
    {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const pl = face();
        expect(pl.subtract(rect(200, 100))).toBe(pl);
        expect(pl.holeCount()).toBe(1);
        expect(pl.area()).toBeCloseTo(FACE - 20000, 6);
        expect(pl.normal().z).toBeCloseTo(1, 9);
        expect(warn).not.toHaveBeenCalled();
    });

    it('goes with the cuts before and after it', () =>
    {
        expect(face().subtract(rect(50, 50, -100), rect(50, 50, 100)).area()).toBeCloseTo(FACE - 5000, 6);
        expect(face().subtract(rect(200, 100, 200)).subtract(rect(50, 50, -100)).area()).toBeCloseTo(FACE - 12500, 6);
        expect(face().subtract(rect(50, 50, -100)).subtract(rect(200, 100, 200)).area()).toBeCloseTo(FACE - 12500, 6);
    });

    it('joins a hole it overlaps, and is no hole any more when a bite runs into it', () =>
    {
        const joined = face().subtract(rect(100, 100)).subtract(rect(100, 100, 50));
        expect([joined.holeCount(), joined.area()]).toEqual([1, FACE - 15000]);
        const open = face().subtract(rect(100, 100)).subtract(rect(200, 50, 100));
        expect([open.holeCount(), open.area()]).toEqual([0, FACE - 17500]);
    });

    it('of a cutter with a hole itself leaves what is in that hole', () =>
    {
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        // a frame of 380 x 280 with 300 x 200 left inside: the inside is the largest piece
        const frame = rect(380, 280).subtract(rect(300, 200));
        expect(face().subtract(frame).area()).toBeCloseTo(300 * 200, 6);
    });

    it('says so when it misses, or leaves nothing', () =>
    {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        expect(face().subtract(rect(50, 50, 1000)).area()).toBe(FACE);
        expect(face().subtract(rect(500, 500)).area()).toBe(FACE);
        expect(warn.mock.calls.map(c => String(c[0]))).toEqual([expect.stringContaining('misses'), expect.stringContaining('nothing is left')]);
    });
});

describe('a hole', () =>
{
    const holed = (): Polygon => face().subtract(rect(100, 100));

    it('stays in an intersection and in a union', () =>
    {
        expect((holed().intersection(rect(200, 200)) as Polygon).area()).toBeCloseTo(30000, 6);
        expect(holed().union(rect(100, 100, 200)).area()).toBeCloseTo(FACE - 10000 + 5000, 6);
        expect(holed().union(rect(100, 100)).hasHoles()).toBe(false);
    });

    it('comes from a union that closes a ring', () =>
    {
        const u = face().subtract(rect(200, 200, 0, 100)); // open at the top
        expect(u.holeCount()).toBe(0);
        expect(u.union(rect(400, 20, 0, 140)).holeCount()).toBe(1);
    });

    it('is copied and moved along', () =>
    {
        const moved = (holed().copy() as Polygon).move(10, 20, 30);
        expect(moved.area()).toBeCloseTo(FACE - 10000, 6);
        expect(moved.holes()[0].bbox()!.center().z).toBeCloseTo(30, 9);
    });

    it.each([[10, undefined], [-10, undefined], [10, [0, 0, -1]], [10, [1, 0, 1]]] as Array<[number, [number, number, number] | undefined]>)(
        'goes through an extrusion of %d along %j', (length, direction) =>
        {
            const solid = holed().extrude(length, direction);
            const height = direction?.[0] ? 10 / Math.SQRT2 : 10;
            expect(solid.volume()).toBeCloseTo((FACE - 10000) * height, 4);
            // the right way out: a block cut by it loses just this much
            const block = Curve.Rect(1000, 1000, [0, 0, -50]).toPolygon()!.extrude(100);
            expect(block.volume()! - block.subtract(solid).volume()!).toBeCloseTo((FACE - 10000) * height, 3);
        });

    it('goes through an extrusion whichever way round it was given', () =>
    {
        const ring: Array<[number, number, number]> = [[-10, -10, 0], [10, -10, 0], [10, 10, 0], [-10, 10, 0]];
        [ring, [...ring].reverse()].forEach(hole =>
            expect(face().addHole(hole).extrude(10).volume()).toBeCloseTo((FACE - 400) * 10, 4));
    });
});

describe('booleans of flat regions', () =>
{
    // the same numbers every run
    const random = (seed: number) => () => { seed = (seed * 48271) % 2147483647; return seed / 2147483647; };
    const areaOf = (ring: Array<Point>, n: Vector): number => ring.reduce((sum, p, i) =>
    {
        const q = ring[(i + 1) % ring.length], o = ring[0];
        return sum + new Vector(p.x - o.x, p.y - o.y, p.z - o.z).cross(new Vector(q.x - o.x, q.y - o.y, q.z - o.z)).dot(n) / 2;
    }, 0);
    const total = (regions: Array<FlatRegion>, n: Vector): number =>
        regions.reduce((sum, r) => sum + [r.outline, ...r.holes].reduce((s, ring) => s + areaOf(ring, n), 0), 0);

    const cases = () => Array.from({ length: 120 }, (_, i) =>
    {
        const next = random(i * 7919 + 1), size = [1, 400, 80000][i % 3];
        const n = new Vector(next() - 0.5, next() - 0.5, next() - 0.5).normalize();
        const u = n.copy().cross(new Vector(0.3, 0.5, 0.8)).normalize(), v = n.copy().cross(u);
        const at = [next() * size, next() * size, next() * size];
        const point = (x: number, y: number): Point => new Point(...[0, 1, 2].map(k =>
            at[k] + [u.x, u.y, u.z][k] * x + [v.x, v.y, v.z][k] * y) as [number, number, number]);
        const star = (corners: number, radius: number, cx: number, cy: number): Array<[number, number]> => Array.from({ length: corners }, (_c, k) =>
        {
            const a = 2 * Math.PI * k / corners, r = radius * (0.5 + next() / 2);
            return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
        });
        const region = (cx: number, cy: number): FlatRegion => ({
            outline: star(5 + Math.floor(next() * 30), size, cx, cy).map(([x, y]) => point(x, y)),
            holes: [star(3 + Math.floor(next() * 12), size * 0.3, cx, cy).reverse().map(([x, y]) => point(x, y))],
        });
        return { size, n, a: region(0, 0), b: region(size * next(), size * next()) };
    });

    it('add up: what is left, what is shared and what is united', () =>
    {
        cases().forEach(({ size, n, a, b }) =>
        {
            const [A, B] = [total([a], n), total([b], n)];
            const run = (p: FlatRegion, q: FlatRegion, op: 'difference' | 'intersection' | 'union') => total(combineFlatRegions(p, q, op, n), n);
            const shared = run(a, b, 'intersection'), near = size * size * 1e-7;
            expect(Math.abs(run(a, b, 'difference') + shared - A)).toBeLessThan(near);
            expect(Math.abs(run(b, a, 'difference') + shared - B)).toBeLessThan(near);
            expect(Math.abs(run(a, b, 'union') + shared - A - B)).toBeLessThan(near);
        });
    });

    it('keep every corner where it was, and put a crossing on both its edges', () =>
    {
        const segments = (r: FlatRegion) => [r.outline, ...r.holes].flatMap(ring => ring.map((p, i) => [p, ring[(i + 1) % ring.length]]));
        const off = (p: Point, [q, r]: Array<Point>): number =>
        {
            const d = new Vector(r.x - q.x, r.y - q.y, r.z - q.z), w = new Vector(p.x - q.x, p.y - q.y, p.z - q.z);
            const t = Math.max(0, Math.min(1, w.dot(d) / d.dot(d)));
            return Math.hypot(w.x - d.x * t, w.y - d.y * t, w.z - d.z * t);
        };
        cases().forEach(({ size, n, a, b }) =>
        {
            const own = new Set([a.outline, ...a.holes].flat());
            const [ofA, ofB] = [segments(a), segments(b)];
            combineFlatRegions(a, b, 'difference', n).flatMap(r => [r.outline, ...r.holes].flat()).filter(p => !own.has(p)).forEach(p =>
                expect(Math.min(...ofB.map(s => off(p, s)))).toBeLessThan(size * 1e-12));
            combineFlatRegions(a, b, 'union', n).flatMap(r => [r.outline, ...r.holes].flat()).filter(p => !own.has(p)).forEach(p =>
                expect(Math.min(...ofB.map(s => off(p, s)), ...ofA.map(s => off(p, s)))).toBeLessThan(size * 1e-12));
        });
    });

    it('of a cutter along the edge leaves no sheet of the thickness of the rounding', () =>
    {
        // the side of the cutter is 1e-13 beside that of the plate, on a slope
        const n = new Vector(0, 0, 1), turn = (x: number, y: number, by = 0): Point => new Point(x * 0.8 - y * 0.6 + by, x * 0.6 + y * 0.8, 0);
        const box = (x0: number, y0: number, x1: number, y1: number, by = 0): FlatRegion =>
            ({ outline: [turn(x0, y0, by), turn(x1, y0, by), turn(x1, y1, by), turn(x0, y1, by)], holes: [] });
        [1e-13, -1e-13].forEach(by =>
        {
            const left = combineFlatRegions(box(0, 0, 100, 50), box(60, 0, 100, 50, by), 'difference', n);
            expect(left.map(r => [r.outline.length, r.holes.length])).toEqual([[4, 0]]);
            expect(combineFlatRegions(box(0, 0, 100, 50), box(0, 0, 100, 50, by), 'difference', n)).toEqual([]);
        });
    });
});
