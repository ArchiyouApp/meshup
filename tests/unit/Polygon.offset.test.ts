/**
 *  Offsets and splits of flat polygons with holes: the holes go along, close, meet or run into the
 *  outline. Offsets of random regions are held against the distance of points to the region.
 */

import { describe, it, expect, beforeAll, vi, afterEach } from 'vitest';
import { init, Curve, Point, Polygon, Vector } from '../../src/index';
import { offsetFlatRegion } from '../../src/flatOffset';
import type { FlatRegion } from '../../src/flatRegions';

beforeAll(async () => { await init(); });
afterEach(() => { vi.restoreAllMocks(); });

const rect = (w: number, h: number, x = 0, y = 0): Polygon => Curve.Rect(w, h, [x, y, 0]).toPolygon()!;
/** 400 x 300 with a hole of 200 x 100 in the middle */
const holed = (): Polygon => rect(400, 300).subtract(rect(200, 100));

describe('Polygon.offset() with holes', () =>
{
    it.each([
        [10, 420 * 320 - 180 * 80, 1],
        [-10, 380 * 280 - 220 * 120, 1],
        [49.5, 499 * 399 - 101, 1],
        [50, 500 * 400, 0],       // the hole just closes
        [70, 540 * 440, 0],
    ])('by %d', (distance, area, holes) =>
    {
        const pl = holed();
        expect(pl.offset(distance)).toBe(pl);
        expect(pl.area()).toBeCloseTo(area, 6);
        expect(pl.holeCount()).toBe(holes);
        expect(pl.normal().z).toBeCloseTo(1, 9);
    });

    it('goes the same way on a slope', () =>
    {
        const pl = holed().rotate(30, 'x').rotate(20, 'y');
        const n = pl.normal();
        expect(pl.offset(-10)!.area()).toBeCloseTo(80000, 6);
        expect(pl.normal().dot(n.inner())).toBeCloseTo(1, 9);
    });

    it('joins holes that meet, and opens one that reaches the edge', () =>
    {
        const two = rect(400, 300).subtract(rect(50, 50, -40), rect(50, 50, 40)).offset(-20)!;
        expect([two.holeCount(), two.area()]).toEqual([1, 360 * 260 - 170 * 90]);
        const open = rect(400, 300).subtract(rect(100, 100, 130)).offset(-15)!;
        expect([open.holeCount(), open.area()]).toEqual([0, 370 * 270 - 130 * 120]);
    });

    it('makes a hole of a slot whose mouth closes', () =>
    {
        // 300 x 300 with a room of 200 x 200, open to the top over a width of 20
        const pl = rect(300, 300).subtract(rect(200, 200), rect(20, 100, 0, 120)).offset(20)!;
        expect([pl.holeCount(), pl.area()]).toEqual([1, 340 * 340 - 160 * 160]);
    });

    it('keeps the largest piece, and the polygon when nothing is left', () =>
    {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        // two rooms of 100 and 120 wide with a neck of 20 between them
        const pl = rect(100, 100, -100).union(rect(100, 20)).union(rect(120, 100, 110));
        expect(pl.offset(-15)!.area()).toBeCloseTo(90 * 70, 6);
        const gone = holed();
        expect(gone.offset(-60)).toBeNull();
        expect(gone.area()).toBe(100000);
        expect(warn.mock.calls.map(c => String(c[0]))).toEqual([expect.stringContaining('2 pieces'), expect.stringContaining('nothing is left')]);
    });

    it('gives nothing past the middle, where the outline would turn inside out', () =>
    {
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        expect([-149, -150, -151, -250].map(d => rect(400, 300).offset(d)?.area() ?? null)).toEqual([102 * 2, null, null, null]);
    });

    it('rounds corners that open with an arc, those of a hole when it gets bigger', () =>
    {
        const lost = (4 - Math.PI) * 100; // four corners with a radius of 10
        expect(rect(400, 300).offset(10, 'round')!.area()).toBeCloseTo(420 * 320 - lost, 0);
        expect(holed().offset(-10, 'round')!.area()).toBeCloseTo(80000 + lost, 0);
        expect(rect(400, 300).offset(10, 'smooth')!.area()).toBeCloseTo(420 * 320, 6);
    });

    it('is what lies within the distance, for random regions', () =>
    {
        // the same numbers every run
        const seeded = { at: 11 };
        const next = (): number => { seeded.at = (seeded.at * 48271) % 2147483647; return seeded.at / 2147483647; };
        const star = (corners: number, x: number, y: number, radius: number): Array<Point> => Array.from({ length: corners }, (_, i) =>
        {
            const a = 2 * Math.PI * (i + next() * 0.6) / corners, r = radius * (0.35 + 0.65 * next());
            return new Point(x + r * Math.cos(a), y + r * Math.sin(a), 0);
        });
        type XY = { x: number, y: number };
        const ringsOf = ({ outline, holes }: FlatRegion): Array<Array<XY>> => [outline, ...holes].map(ring => ring.map(p => ({ x: p.x, y: p.y })));
        const around = (p: XY, ring: Array<XY>): boolean => ring.reduce((within, a, i) =>
        {
            const b = ring[(i + 1) % ring.length];
            return ((a.y > p.y) !== (b.y > p.y)) && p.x < (b.x - a.x) * (p.y - a.y) / (b.y - a.y) + a.x ? !within : within;
        }, false);
        const isIn = (p: XY, rings: Array<Array<XY>>): boolean => around(p, rings[0]) && !rings.slice(1).some(hole => around(p, hole));
        const distance = (p: XY, rings: Array<Array<XY>>): number => Math.min(...rings.flatMap(ring => ring.map((a, i) =>
        {
            const b = ring[(i + 1) % ring.length], dx = b.x - a.x, dy = b.y - a.y;
            const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy)));
            return Math.hypot(p.x - a.x - dx * t, p.y - a.y - dy * t);
        })));

        const wrong = Array.from({ length: 80 }, (_, k) =>
        {
            const region: FlatRegion = { outline: star(5 + Math.floor(next() * 9), 0, 0, 100), holes: [] };
            const outline = ringsOf(region);
            const hole = star(3 + Math.floor(next() * 6), next() * 10 - 5, 0, 20);
            if (hole.every(p => isIn(p, outline) && distance(p, outline) > 1)) { region.holes.push(hole); }
            const by = (next() - 0.5) * (k % 2 ? 60 : 12);
            const rings = ringsOf(region);
            const [round, sharp] = (['round', 'sharp'] as const).map(corners => offsetFlatRegion(region, by, corners, 0.001, new Vector(0, 0, 1)).map(ringsOf));
            return Array.from({ length: 150 }, () => ({ x: (next() - 0.5) * 280, y: (next() - 0.5) * 280 })).filter(p =>
            {
                const off = distance(p, rings);
                if (Math.abs(off - Math.abs(by)) < 0.01) { return false; }
                const want = by > 0 ? isIn(p, rings) || off < by : isIn(p, rings) && off > -by;
                const [inRound, inSharp] = [round, sharp].map(left => left.some(r => isIn(p, r)));
                // a sharp corner reaches further than the distance, never less far
                return inRound !== want || (by > 0 ? want && !inSharp : inSharp && !want);
            }).length;
        });
        expect(wrong.reduce((sum, n) => sum + n, 0)).toBe(0);
    });
});

describe('a cut through a polygon with holes', () =>
{
    const areas = (pieces: { toArray(): Array<Polygon> } | null) => pieces!.toArray().map(p => [Math.round(p.area() * 1e6) / 1e6, p.holeCount()]).sort((a, b) => b[0] - a[0]);

    it('split() opens a hole it runs through, and leaves one beside it', () =>
    {
        expect(areas(holed().split(Curve.Line([-50, -500, 0], [-50, 500, 0])))).toEqual([[60000, 0], [40000, 0]]);
        expect(areas(holed().split(Curve.Line([150, -500, 0], [150, 500, 0])))).toEqual([[85000, 1], [15000, 0]]);
        expect(areas(holed().split(Curve.Line([0, -500, 0], [0, 500, 0]), 10))).toEqual([[49000, 0], [49000, 0]]);
        expect(areas(rect(400, 300).subtract(rect(50, 50, -100), rect(50, 50, 100)).split(rect(20, 500)))).toEqual([[54500, 1], [54500, 1]]);
    });

    it('split() along an arc keeps all of the area', () =>
    {
        const pieces = holed().split(Curve.Arc([-300, 0, 0], [0, 80, 0], [300, 0, 0], 'threepoint'))!;
        expect(pieces.count()).toBeGreaterThan(1);
        expect(pieces.toArray().reduce((sum, p) => sum + (p as Polygon).area(), 0)).toBeCloseTo(100000, 4);
    });

    it('cutoff() and cutoffBy() keep the hole, or what is left of it', () =>
    {
        const kept = holed().cutoff('x', 150);
        expect([kept.area(), kept.holeCount()]).toEqual([85000, 1]);
        const through = holed().cutoff('x', -50);
        expect([through.area(), through.holeCount()]).toEqual([60000, 0]);
        expect(holed().cutoff('x', -50, true).area()).toBeCloseTo(40000, 6);
        expect(holed().cutoffBy(Curve.Line([-50, -500, 0], [-50, 500, 0])).area()).toBeCloseTo(60000, 6);
    });
});
