/**
 * tests/unit/alignEveryWay.test.ts
 *
 * Turning and moving a shape whichever way round: alignByPoints() on every kind of shape,
 * rotate() about a free axis (it broke at a quarter turn around y), and the normals that go out
 * with a moved solid (a move along a normal turned it around, so that face was drawn dark).
 * And a projection comes in the same pieces, whatever was made before it.
 */
import { beforeAll, describe, it, expect } from 'vitest';
import { initAsync, Curve, ShapeCollection, Solid } from '../../src/index';

beforeAll(async () => { await initAsync(); });

type Vec = [number, number, number];

const cross = (a: Vec, b: Vec): Vec => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const size = (a: Vec): number => Math.hypot(...a);
const unit = (a: Vec): Vec => a.map(v => v / size(a)) as Vec;
const AXES: Vec[] = [[1, 0, 0], [0, 1, 0], [0, 0, 1], [-1, 0, 0], [0, -1, 0], [0, 0, -1]];

/** The 24 ways round along the axes, and some in between */
const FRAMES: [Vec, Vec, Vec][] = [
    ...AXES.flatMap(x => AXES.filter(y => size(cross(x, y)) > 0.5).map(y => [x, y, cross(x, y)] as [Vec, Vec, Vec])),
    ...([[1, 2, 3], [-3, 1, 0.5], [0.2, -4, 1], [0, 1, 1]] as Vec[]).map(a =>
    {
        const x = unit(a), z = unit(cross(x, [0.3, -0.2, 0.9]));
        return [x, cross(z, x), z] as [Vec, Vec, Vec];
    }),
];
const to = ([x, y, z]: [Vec, Vec, Vec]) => (q: Vec): Vec => [0, 1, 2].map(i => x[i]! * q[0] + y[i]! * q[1] + z[i]! * q[2] + [5, -6, 7][i]!) as Vec;

/** How far the worst of `points` is from a corner of the shape */
const misses = (shape: any, points: Vec[]): number =>
{
    const corners = shape.vertices().toArray().map((v: any) => [v.x, v.y, v.z] as Vec);
    return Math.max(...points.map(p => Math.min(...corners.map((c: Vec) => size([c[0] - p[0], c[1] - p[1], c[2] - p[2]])))));
};

const CORNERS: Vec[] = [[0, 0, 0], [100, 0, 0], [0, 70, 0], [0, 0, 30], [100, 70, 30]];
const block = (): Solid => Solid.BoxBetween([0, 0, 0], [100, 70, 30]);
const halves = (): ShapeCollection<any> => new ShapeCollection<any>(Solid.BoxBetween([0, 0, 0], [50, 70, 30]), Solid.BoxBetween([50, 0, 0], [100, 70, 30]));

describe('alignByPoints(), every way round', () =>
{
    it.each([
        ['along x, then y', [[0, 0, 0], [100, 0, 0], [0, 70, 0]]],
        ['along y, then back', [[100, 0, 0], [100, 70, 0], [0, 0, 0]]],
        ['skew', [[100, 70, 30], [0, 0, 0], [100, 0, 0]]],
    ] as [string, Vec[]][])('solids and collections by three points, %s', (_name, from) =>
    {
        FRAMES.forEach(frame => [block, halves].forEach(make =>
            expect(misses((make() as any).alignByPoints(from, from.map(to(frame))), CORNERS.map(to(frame)))).toBeLessThan(1e-6)));
    });

    it('two points: both on their place, and up stays up', () =>
    {
        const from: Vec[] = [[0, 0, 0], [100, 0, 0]];
        FRAMES.forEach(frame => [block, halves].forEach(make =>
        {
            const made = (make() as any).alignByPoints(from, from.map(to(frame)));
            expect(misses(made, from.map(to(frame)))).toBeLessThan(1e-6);
            if (Math.abs(frame[0][2]) < 1e-9) { expect(made.bbox().height()).toBeCloseTo(30, 6); }
        }));
    });

    it('curves and polygons too, by two points and by three', () =>
    {
        const from: Vec[] = [[0, 0, 0], [100, 0, 0], [0, 70, 0]];
        FRAMES.forEach(frame => [2, 3].forEach(count =>
        {
            const source = from.slice(0, count), target = source.map(to(frame));
            const curve = Curve.Polyline([100, 0, 0], [0, 0, 0], [0, 70, 0]);
            const face = block().polygons().toArray().find(p => p.normal().z < -0.9)!;
            expect(misses((curve as any).alignByPoints(source, target), target)).toBeLessThan(1e-6);
            expect(misses((face as any).alignByPoints(source, target), target)).toBeLessThan(1e-6);
        }));
    });

    it('with scale the second point lands too', () =>
    {
        expect(misses((halves() as any).alignByPoints([[0, 0, 0], [100, 0, 0]], [[10, 0, 0], [10, 200, 0]], true),
            [[10, 0, 0], [10, 200, 0], [-130, 0, 0], [10, 0, 60]])).toBeLessThan(1e-6);
    });

    it('refuses points that give no direction', () =>
    {
        expect(() => block().alignByPoints([[0, 0, 0], [0, 0, 0]], [[0, 0, 0], [1, 0, 0]])).toThrow(/give no direction/);
    });
});

describe('rotate() about a free axis', () =>
{
    it('is the turn asked for, at a quarter around y too', () =>
    {
        const axes: Vec[] = [[0, 1, 0], [0, -1, 0], unit([1, 1, 1]), unit([1, 1, 0]), unit([-1, 2, 0.5])];
        axes.forEach(u => [30, 90, 120, 180, 270].forEach(angle =>
        {
            const a = angle * Math.PI / 180;
            const turned = (p: Vec): Vec =>
            {
                const along = u[0] * p[0] + u[1] * p[1] + u[2] * p[2], c = cross(u, p);
                return [0, 1, 2].map(i => p[i]! * Math.cos(a) + c[i]! * Math.sin(a) + u[i]! * along * (1 - Math.cos(a))) as Vec;
            };
            expect(misses(block().rotate(angle, u), CORNERS.map(turned)), `${angle} about ${u}`).toBeLessThan(1e-6);
        }));
    });
});

describe('the normals of a moved solid', () =>
{
    /** Triangles whose normal looks into the solid */
    const inward = (solid: Solid): number =>
    {
        const { positions: P, normals: N, indices: I } = solid.toBuffer();
        const at = (A: Float64Array, i: number): Vec => [A[3 * i]!, A[3 * i + 1]!, A[3 * i + 2]!];
        return Array.from({ length: I.length / 3 }, (_, t) => [I[3 * t]!, I[3 * t + 1]!, I[3 * t + 2]!]).filter(tri =>
        {
            const [a, b, c] = tri.map(i => at(P, i)) as [Vec, Vec, Vec];
            const out = cross([b[0] - a[0], b[1] - a[1], b[2] - a[2]], [c[0] - a[0], c[1] - a[1], c[2] - a[2]]);
            return tri.some(i => { const n = at(N, i); return n[0] * out[0] + n[1] * out[1] + n[2] * out[2] < 0; });
        }).length;
    };
    const drilled = (): Solid => block().subtract(Solid.Cylinder(7, 100).translate(50, 35, -30)) as Solid;

    it.each([[0, 0, 130], [0, 0, -130], [60, 0, 0], [0, -60, 0], [20, -30, 40]] as Vec[])('look out after a move by %s, %s, %s', (x, y, z) =>
    {
        [Solid.Cylinder(6, 130), drilled(), block()].forEach(solid => expect(inward(solid.translate(x, y, z))).toBe(0));
    });

    it('look out after a turn, a mirror and a move after those', () =>
    {
        expect(inward(drilled().rotate(40, [1, 1, 0]).translate(0, 0, 90))).toBe(0);
        expect(inward(drilled().rotateX(90).translate(0, 90, 0).rotateY(30))).toBe(0);
        expect(inward(drilled().scale(2).translate(0, 0, -90))).toBe(0);
    });
});

describe('the pieces of a projection', () =>
{
    it('are the same, whatever was made before', () =>
    {
        const kept: Solid[] = [];
        const pieces = Array.from({ length: 25 }, (_, i) =>
        {
            kept.push(Solid.Cylinder(3 + i % 7, 5)); // shifts what comes next in memory
            const both = new ShapeCollection<any>(Solid.BoxBetween([-200, -400, -5], [200, -200, 5]), Solid.BoxBetween([-200, -400, 5], [-195, -200, 10]));
            return both.isometry([1, 1, 1]).length;
        });
        expect(new Set(pieces).size).toBe(1);
    });
});
