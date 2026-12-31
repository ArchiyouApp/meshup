import { describe, it, expect, beforeAll } from 'vitest';
import { initAsync, Solid, Curve } from '../../src/index';

/**
 *  Cuts whose side lies in a slanted plane of the solid itself. Rounding puts the two planes a hair
 *  apart, and the boolean left a sheet of no thickness between them. The next cut then lost most of
 *  the solid, without an error. The kernel's own tests go over all angles (rust/src/mesh/sheets.rs);
 *  these are the two cases as a script makes them.
 */
describe('cuts flush with a slanted face', () =>
{
    beforeAll(async () => { await initAsync(); });

    const prism = (points: number[][], v: number[]): Solid =>
    {
        const length = Math.hypot(...v);
        return (Curve.Polyline(points as any).close() as any).extrude(length, v.map(c => c / length)) as Solid;
    };

    it.each([30, 35, 42, 55])('keeps a beam with both ends cut at %i degrees and a slot in each', (deg) =>
    {
        const [s, c] = [Math.sin(deg * Math.PI / 180), Math.cos(deg * Math.PI / 180)];
        const out = (d: number) => [d * s, 0, c], along = (d: number) => [d * c, 0, -s];
        const end = (d: number) =>
        {
            const n = out(d), v = along(d), at = [d * (1000 + 60 * s), 0, 60 * c];
            const q = (i: number, j: number) => [at[0] + v[0] * i, j, at[2] + v[2] * i];
            return prism([q(-5000, -5000), q(5000, -5000), q(5000, 5000), q(-5000, 5000)], n.map(x => x * 5000));
        };
        // half of the width, up to exactly the end
        const slot = (d: number) =>
        {
            const n = out(d), v = along(d);
            const q = (a: number, y: number) => [d * 1000 + n[0] * a - v[0] * 800, y, n[2] * a - v[2] * 800];
            return prism([q(-60, 0), q(60, 0), q(60, -300), q(-60, -300)], v.map(x => x * 1600));
        };
        const reach = 1000 + (60 + 60 * c) / s;
        const beam = Solid.BoxBetween([-reach, -30, -60], [reach, 30, 60]);
        [end(-1), end(1), slot(-1), slot(1)].forEach(cutter => beam.subtract(cutter));

        expect(beam.volume()).toBeCloseTo(2000 * 120 * 60, 0);
        expect(beam.polygons().length).toBe(10);
    });

    it('leaves no skin over a pocket down to the far side of a turned plate', () =>
    {
        const plate = Solid.Box(1000, 800, 40), pocket = Solid.Box(200, 100, 100).move(0, 0, 30);
        [plate, pocket].forEach(s => s.rotateY(17));
        plate.subtract(pocket);
        expect(plate.volume()).toBeCloseTo((1000 * 800 - 200 * 100) * 40, 0);
        const area = plate.polygons().toArray().reduce((sum: number, p: any) => sum + p.area(), 0);
        expect(area).toBeLessThan(2 * (1000 * 800 - 200 * 100) + 2 * 1800 * 40 + 2 * 300 * 40 + 1);
    });
});
