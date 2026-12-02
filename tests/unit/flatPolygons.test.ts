import { beforeAll, describe, it, expect } from 'vitest';
import { initAsync, getCsgrs } from '../../src/index';
import { Curve } from '../../src/Curve';
import { Solid } from '../../src/Solid';

beforeAll(async () =>
{
    await initAsync();
});

/*  MeshJs.fromFlatPolygons() builds a whole mesh in one call from flat arrays, where building
    a PolygonJs per face cost ~10 WASM round trips each. Solid.fromPolygons(), loft(),
    revolve() and the open-curve extrude() all go through it. */
describe('MeshJs.fromFlatPolygons()', () =>
{
    const unitCube = (): Array<Array<[number, number, number]>> => [
        [[0, 0, 0], [0, 1, 0], [1, 1, 0], [1, 0, 0]],   // bottom, facing -z
        [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]],   // top, facing +z
        [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]],   // front, facing -y
        [[0, 1, 0], [0, 1, 1], [1, 1, 1], [1, 1, 0]],   // back, facing +y
        [[0, 0, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0]],   // left, facing -x
        [[1, 0, 0], [1, 1, 0], [1, 1, 1], [1, 0, 1]],   // right, facing +x
    ];

    it('builds the same solid as one PolygonJs per face', () =>
    {
        const cube = Solid.fromPolygons(unitCube());
        expect(cube.volume()).toBeCloseTo(1, 9);
        expect(cube.inner().polygons().length).toEqual(6);
    });

    it('gives every face the flat normal of its own plane', () =>
    {
        const normals = Array.from(Solid.fromPolygons(unitCube()).inner().normals() as Float64Array);
        // no zero normals: every vertex normal is a unit vector
        for (let i = 0; i < normals.length; i += 3)
        {
            expect(Math.hypot(normals[i], normals[i + 1], normals[i + 2])).toBeCloseTo(1, 9);
        }
    });

    it('rejects coordinates that the face sizes do not account for', () =>
    {
        const { MeshJs } = getCsgrs();
        expect(() => MeshJs.fromFlatPolygons(new Float64Array([0, 0, 0, 1, 0, 0]), new Uint32Array([3]), {}))
            .toThrow();
    });

    it('skips a face of fewer than three vertices', () =>
    {
        const { MeshJs } = getCsgrs();
        const coords = new Float64Array([0, 0, 0, 1, 0, 0, 0, 1, 0, /* a 2-vertex face: */ 5, 5, 5, 6, 6, 6]);
        const mesh = MeshJs.fromFlatPolygons(coords, new Uint32Array([3, 2]), {});
        expect(mesh.polygons().length).toEqual(1);
    });
});

describe('Curve.extrude() of an open curve', () =>
{
    it('gives its walls real normals', () =>
    {
        // these walls used to be built without setNewNormal(), so they carried zero normals
        // and rendered unlit
        const wall = Curve.Arc([0, 0, 0], [10, 10, 0], [20, 0, 0]).extrude(10) as Solid;
        const normals = Array.from(wall.inner().normals() as Float64Array);
        expect(normals.length).toBeGreaterThan(0);
        for (let i = 0; i < normals.length; i += 3)
        {
            expect(Math.hypot(normals[i], normals[i + 1], normals[i + 2])).toBeCloseTo(1, 6);
        }
    });
});
