/** flatten() across Solid / Curve / ShapeCollection.
 *  Flattening collapses geometry onto a coordinate plane (default 'z' → the XY plane) and
 *  filters out the doubles that creates — the brep kernel's Solid.flatten() equivalent. */
import { beforeAll, describe, it, expect } from 'vitest';
import { initAsync } from '../../src/index';
import { Solid } from '../../src/Solid';
import { Curve } from '../../src/Curve';
import { ShapeCollection } from '../../src/ShapeCollection';
import { Vertex } from '../../src/Vertex';

beforeAll(async () =>
{
    await initAsync();
});

describe('Solid.flatten()', () =>
{
    it('defaults to axis z and keeps a single face for a box', () =>
    {
        const flat = Solid.Box(100, 50, 20).moveZ(30).flatten();

        expect(flat.polygons().length).toEqual(1);
        expect(flat.polygons().toArray()[0].vertices().length).toEqual(4);
        expect(flat.bbox().min().z).toBeCloseTo(0);
        expect(flat.bbox().max().z).toBeCloseTo(0);
        expect(flat.bbox().width()).toBeCloseTo(100);
        expect(flat.bbox().depth()).toBeCloseTo(50);
    });

    it("collapses along the given axis, not always z", () =>
    {
        const flat = Solid.Box(100, 50, 20).flatten('x');

        expect(flat.polygons().length).toEqual(1);
        expect(flat.bbox().min().x).toBeCloseTo(0);
        expect(flat.bbox().max().x).toBeCloseTo(0);
        // the YZ face survives with its real size
        expect(flat.bbox().depth()).toBeCloseTo(50);
        expect(flat.bbox().height()).toBeCloseTo(20);
    });
});

describe('Curve.flatten()', () =>
{
    it('projects onto the XY plane and drops doubled/collapsed segments', () =>
    {
        // A vertical rectangle in the XZ plane: flattened along z its two horizontal edges
        // land on the same line and its two vertical edges collapse to nothing.
        const rect = Curve.Polyline([[0,0,0],[100,0,0],[100,0,40],[0,0,40],[0,0,0]]);
        const flat = rect.flatten();

        expect(flat.segments().length).toEqual(1);
        expect(flat.length()).toBeCloseTo(100);
        expect(flat.bbox().min().z).toBeCloseTo(0);
        expect(flat.bbox().max().z).toBeCloseTo(0);
    });

    it('leaves a curve already in the plane intact', () =>
    {
        const rect = Curve.Rect(100, 50);
        const segsBefore = rect.segments().length;
        const flat = rect.flatten();

        expect(flat.segments().length).toEqual(segsBefore);
        expect(flat.length()).toBeCloseTo(2 * (100 + 50));
    });
});

describe('Vertex.flatten()', () =>
{
    it('collapses a point onto the plane', () =>
    {
        const v = new Vertex([100, 50, 282]).flatten();

        expect(v.z).toBeCloseTo(0);
        expect(v.x).toBeCloseTo(100);
        expect(v.y).toBeCloseTo(50);
    });

    it('collapses along the axis it is given', () =>
    {
        expect(new Vertex([100, 50, 282]).flatten('y').y).toBeCloseTo(0);
        expect(new Vertex([100, 50, 282]).flatten('y').z).toBeCloseTo(282);
    });
});

describe('ShapeCollection.flatten()', () =>
{
    it('flattens a stray Vertex with the rest, instead of leaving it behind', () =>
    {
        /*  A point is the one shape flattening cannot lose anything from, but it had no
            flatten() to call and was kept AT ITS OLD HEIGHT. One stray point — a
            select('V||...') result left in a layer — then held the flattened collection's
            bbox open in z, and everything that reads that bbox followed it: an autoDim level
            quoted as a fraction landed at the wrong place, and bbox().back().dim() measured a
            282-tall side of a drawing with no height, which a plan view can only draw as a
            number with no line under it. */
        const col = new ShapeCollection<any>(Solid.Box(100, 50, 20), new Vertex([0, 0, 282])).flatten();

        expect(col.bbox().max().z).toBeCloseTo(0);
        expect(col.bbox().min().z).toBeCloseTo(0);
    });

    it('flattens every shape and removes shapes that become identical', () =>
    {
        const a = Solid.Box(100, 50, 20);
        const b = Solid.Box(100, 50, 20).moveZ(200); // same footprint, different height
        const c = Solid.Box(60, 60, 20).moveX(500);

        const col = new ShapeCollection<Solid>(a, b, c).flatten();

        expect(col.length).toEqual(2);
        expect(col.toArray().every(m => m.bbox().max().z === 0)).toEqual(true);
    });

    it('takes the members of a brep shape that flattens to a collection', () =>
    {
        /*  On the brep kernel a merged section is a Shell, and Shell.flatten() answers with a
            brep ShapeCollection of Faces — which has neither _flatKey() nor id(), so keying it
            threw "s.id is not a function" and broke a document pipeline that ran
            collection(section, openings).flatten(). Brep shapes key on _flatKey() / _id. */
        const face = (key: string, id: string) => ({ isShapeClass: () => true, isShapeCollection: () => false, _flatKey: () => key, _id: id });
        const faces = [face('A', 'f1'), face('A', 'f2'), face('B', 'f3')];
        const brepCollection = { isShapeClass: () => true, isShapeCollection: () => true, toArray: () => faces };
        const shell = { isShapeClass: () => true, isShapeCollection: () => false, _id: 's1', flatten: () => brepCollection };

        const col = new ShapeCollection<any>(Solid.Box(100, 50, 20)).add(shell as any).flatten();

        expect(col.length).toEqual(3); // the mesh box, and faces A and B once each
        expect(col.toArray().slice(1)).toEqual([faces[0], faces[2]]);
    });
});

describe('flatten() names', () =>
{
    it('names a flattened shape after its source, with Flat after it, once', () =>
    {
        const flat = Solid.Box(100, 50, 20).name('purlin').flatten('y');
        expect(flat.name()).toEqual('purlinFlat');
        expect(flat._nameInherited).toEqual(true); // a variable it is assigned to still names it
        expect(flat.flatten('y').name()).toEqual('purlinFlat');
        expect(Solid.Box(10, 10, 10).flatten().name()).toBeUndefined();
        expect(Curve.Line([0, 0, 0], [10, 0, 10]).name('rafterLine').flatten('y').name()).toEqual('rafterLineFlat');
    });

    it('keeps the names of the shapes of a flattened collection', () =>
    {
        const col = new ShapeCollection(Solid.Box(100, 50, 20).name('purlin'), Solid.Box(30, 30, 30).moveX(200).name('rafter'));
        expect(col.flatten('y').toArray().map(s => s.name())).toEqual(['purlinFlat', 'rafterFlat']);
    });
});
