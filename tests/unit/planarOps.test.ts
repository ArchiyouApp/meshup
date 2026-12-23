/** Planar shape operations added for the legacy-cadscript API surface:
 *   - Polygon planar booleans (intersection/union) via the boundary curves
 *   - Polygon.toCurve() / loft() / layflat()
 *   - Vertex.extrude() — the first link of vertex → line → face → solid
 */
import { beforeAll, describe, it, expect } from 'vitest';
import { initAsync, ShapeCollection } from '../../src/index';
import { Polygon } from '../../src/Polygon';
import { Solid } from '../../src/Solid';
import { Curve } from '../../src/Curve';
import { Vertex } from '../../src/Vertex';

beforeAll(async () =>
{
    await initAsync();
});

/** Unit square on XY at the origin */
const SQUARE: Array<[number, number, number]> = [
    [0, 0, 0],
    [10, 0, 0],
    [10, 10, 0],
    [0, 10, 0],
];

describe('Polygon.toCurve()', () =>
{
    it('returns the boundary as a closed, planar Curve', () =>
    {
        const c = new Polygon(SQUARE).toCurve();
        expect(c).toBeInstanceOf(Curve);
        expect(c.isClosed()).toBe(true);
        expect(c.isPlanar()).toBe(true);
    });

    it('does not leave a zero-length segment when vertices() repeats the first point', () =>
    {
        // a Polygon coming out of a Solid face repeats its first vertex to close the loop
        const face = Solid.Cube(10).polygons().first() as Polygon;
        expect(() => face.toCurve()).not.toThrow();
        expect(face.toCurve().isClosed()).toBe(true);
    });
});

describe('Polygon planar booleans', () =>
{
    it('intersection() keeps only the overlapping area', () =>
    {
        const a = new Polygon(SQUARE);                          // 10 x 10 = 100
        const b = new Polygon(SQUARE).translate(5, 0, 0);       // shifted 5 in x

        // non-replacing: the overlap comes back as a NEW Polygon, `a` is untouched
        const overlap = a.intersection(b) as Polygon;
        expect(overlap).not.toBe(a);
        expect(overlap.area()).toBeCloseTo(50, 1);              // 5 x 10 overlap
        expect(overlap.bbox().minX()).toBeCloseTo(5, 1);
        expect(overlap.bbox().maxX()).toBeCloseTo(10, 1);
        expect(a.area()).toBeCloseTo(100, 1);                   // receiver unchanged
    });

    it('intersection() with a closed Curve works the same as with a Polygon', () =>
    {
        const a = new Polygon(SQUARE);
        const knife = new Polygon(SQUARE).translate(5, 0, 0).toCurve();

        expect(a.intersection(knife).area()).toBeCloseTo(50, 1);
    });

    it('intersection() in several places gives a ShapeCollection of Polygons', () =>
    {
        // a U, 30 wide, its two legs 10 wide and 20 high above y = 10
        const u = new Polygon([[0, 0, 0], [30, 0, 0], [30, 30, 0], [20, 30, 0], [20, 10, 0], [10, 10, 0], [10, 30, 0], [0, 30, 0]]);
        u.style.merge({ fill: { color: '#ff0000' } } as any);
        const bar = new Polygon([[-5, 15, 0], [35, 15, 0], [35, 20, 0], [-5, 20, 0]]);

        const shared = u.intersection(bar) as ShapeCollection<Polygon>;
        expect(shared).toBeInstanceOf(ShapeCollection);
        expect(shared.toArray().map(p => Math.round(p.area()))).toEqual([50, 50]);
        expect(shared.toArray().every(p => p instanceof Polygon && p !== u)).toBe(true);
        expect(shared.toArray().map(p => p.style.explicitData())).toEqual([u.style.explicitData(), u.style.explicitData()]);
        expect(u.area()).toBeCloseTo(700, 1); // receiver unchanged
    });

    it('union() merges two overlapping polygons into one region', () =>
    {
        const a = new Polygon(SQUARE);
        const b = new Polygon(SQUARE).translate(5, 0, 0);

        a.union(b);
        expect(a.area()).toBeCloseTo(150, 1);                   // 15 x 10
        expect(a.bbox().width()).toBeCloseTo(15, 1);
    });

    it('difference() still behaves as before (no regression from the shared code path)', () =>
    {
        const a = new Polygon(SQUARE);
        const b = new Polygon(SQUARE).translate(5, 0, 0);

        a.difference(b);
        expect(a.area()).toBeCloseTo(50, 1);                    // the non-overlapping half
        expect(a.bbox().minX()).toBeCloseTo(0, 1);
        expect(a.bbox().maxX()).toBeCloseTo(5, 1);
    });

    it('intersection() leaves the polygon unchanged when the shapes do not overlap', () =>
    {
        const a = new Polygon(SQUARE);
        const b = new Polygon(SQUARE).translate(100, 0, 0);

        // no overlap: the result is an unchanged copy, and `a` itself is untouched
        expect(a.intersection(b).area()).toBeCloseTo(100, 1);
        expect(a.area()).toBeCloseTo(100, 1);
    });

    it('intersection() works on a plane other than XY', () =>
    {
        // same test as above, rotated into the XZ plane
        const a = new Polygon(SQUARE).rotateX(90);
        const b = new Polygon(SQUARE).rotateX(90).translate(5, 0, 0);

        expect(a.intersection(b).area()).toBeCloseTo(50, 1);
    });
});

describe('Polygon.loft()', () =>
{
    it('lofts to another Polygon into a closed solid Solid', () =>
    {
        const bottom = new Polygon(SQUARE);
        const top = new Polygon(SQUARE).translate(0, 0, 10);

        const solid = bottom.loft(top);
        expect(solid).toBeInstanceOf(Solid);
        // a 10x10x10 box-ish loft — capped, so it has a real volume
        expect((solid as Solid).volume()).toBeGreaterThan(900);
        expect((solid as Solid).bbox().height()).toBeCloseTo(10, 1);
    });

    it('lofts to a closed Curve profile', () =>
    {
        const bottom = new Polygon(SQUARE);
        const top = new Polygon(SQUARE).translate(0, 0, 10).toCurve();

        const solid = bottom.loft(top);
        expect(solid).toBeInstanceOf(Solid);
        expect((solid as Solid).volume()).toBeGreaterThan(900);
    });

    it('returns null (with a warning) for a non-profile argument', () =>
    {
        const bottom = new Polygon(SQUARE);
        expect(bottom.loft(Solid.Cube(1) as any)).toBeNull();
    });
});

describe('Polygon.layflat()', () =>
{
    it('rotates a tilted polygon onto the XY plane at z = 0', () =>
    {
        const p = new Polygon(SQUARE).rotateX(37).translate(0, 0, 25);

        p.layflat();

        expect(Math.abs(p.normal().normalize().z)).toBeCloseTo(1, 5);
        expect(p.bbox().minZ()).toBeCloseTo(0, 5);
        expect(p.bbox().height()).toBeCloseTo(0, 5);
        expect(p.area()).toBeCloseTo(100, 1); // area is preserved
    });

    it('only drops an already-flat polygon onto z = 0', () =>
    {
        const p = new Polygon(SQUARE).translate(0, 0, 12);

        p.layflat();

        expect(p.bbox().minZ()).toBeCloseTo(0, 5);
        expect(p.area()).toBeCloseTo(100, 1);
    });

    it('turns an upside-down polygon over', () =>
    {
        const p = new Polygon(SQUARE).rotateX(180);

        p.layflat();

        expect(Math.abs(p.normal().normalize().z)).toBeCloseTo(1, 5);
        expect(p.bbox().minZ()).toBeCloseTo(0, 5);
    });
});

describe('Vertex.extrude()', () =>
{
    it('sweeps a vertex into a straight line Curve', () =>
    {
        const line = new Vertex([1, 2, 3]).extrude(10, [0, 1, 0]);

        expect(line).toBeInstanceOf(Curve);
        expect(line.length()).toBeCloseTo(10, 5);
        expect(line.start().x).toBeCloseTo(1, 5);
        expect(line.end().y).toBeCloseTo(12, 5);
    });

    it('defaults to +Z when the vertex has no normal', () =>
    {
        const line = new Vertex([0, 0, 0]).extrude(5);

        expect(line.end().z).toBeCloseTo(5, 5);
    });

    it('uses the vertex normal when it has one', () =>
    {
        const line = new Vertex([0, 0, 0], [1, 0, 0]).extrude(4);

        expect(line.end().x).toBeCloseTo(4, 5);
    });

    it('completes the vertex → line → face → solid chain', () =>
    {
        const solid = new Vertex([0, 0, 0])
            .extrude(10, [1, 0, 0])   // → Curve (line along x)
            .extrude(10, [0, 1, 0])!  // → Polygon (flat quad on XY)
            .extrude(10, [0, 0, 1]);  // → Solid (solid box)

        expect(solid).toBeInstanceOf(Solid);
        expect((solid as Solid).volume()).toBeCloseTo(1000, 0);
    });
});
