/**
 * Projections draw the outline of the face where two cuboids touch: merged into one solid, the
 * seam between them would be lost. The outline came from the bboxes of the two, which only have
 * the faces of a cuboid that lies along the axes. Boards side by side in a sloped seat got the
 * outline of their bboxes instead: lines well outside the boards.
 */

import { beforeAll, describe, it, expect } from 'vitest';
import { Solid, ShapeCollection, initAsync } from '../../src/index';

beforeAll(async () =>
{
    await initAsync();
});

/** Boards side by side, sloped by `angle` around the x axis */
const boards = (angle: number): Array<Solid> =>
    [0, 1, 2].map(i => Solid.Box(100, 500, 25).move(i * 100, 0, 0).rotateX(angle, [0, 0, 0]) as Solid);

type P2 = [number, number];

const pointsOf = (drawing: ShapeCollection<any>): Array<P2> =>
    drawing.toArray().flatMap((curve: any) => curve.vertices().toArray().map((p: any) => [p.x, p.y] as P2));

/** How far the points of a drawing lie outside the convex outline of another drawing */
const outside = (points: Array<P2>, outline: Array<P2>): number =>
{
    // for every direction, how much further the points reach than the outline does. The drawings
    // are both centred on their own middle, which is the same when nothing sticks out
    const reach = (all: Array<P2>, a: number) => Math.max(...all.map(([x, y]) => x * Math.cos(a) + y * Math.sin(a)));
    return Math.max(...Array.from({ length: 72 }, (_, i) => i * Math.PI / 36).map(a => reach(points, a) - reach(outline, a)));
};

describe('Contact outlines in a projection', () =>
{
    [0, -5, 30].forEach(angle =>
    {
        it(`stay within the boards, sloped by ${angle} degrees`, () =>
        {
            // the boards together are one board of 300 wide: nothing is drawn outside of that
            const one = Solid.Box(300, 500, 25).move(100, 0, 0).rotateX(angle, [0, 0, 0]) as Solid;
            const drawing = new ShapeCollection(...boards(angle)).isometry([-1, -1, 1]);
            expect(outside(pointsOf(drawing), pointsOf(one.isometry([-1, -1, 1])))).toBeLessThan(1.5);
        });

        it(`draw the seams between the boards, sloped by ${angle} degrees`, () =>
        {
            // by drawn length: in how many pieces the kernel chains the same edges differs per run
            const drawn = (drawing: ShapeCollection<any>): number =>
                drawing.toArray().reduce((sum: number, line: any) => sum + line.length(), 0);
            const all = new ShapeCollection(...boards(angle));
            const seamless = all._merged().isometry([-1, -1, 1]);
            expect(drawn(all.isometry([-1, -1, 1]))).toBeGreaterThan(drawn(seamless) + 500);
        });
    });
});
