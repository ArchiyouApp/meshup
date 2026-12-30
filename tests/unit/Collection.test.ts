import { beforeAll, describe, it, expect, vi } from 'vitest';
import { initAsync } from '../../src/index';
import { Solid } from '../../src/Solid';
import { Curve } from '../../src/Curve';
import { ShapeCollection as Collection } from '../../src/ShapeCollection';
import { SceneNode } from '../../src/SceneNode';
import { Point } from '../../src/Point';
import { Vertex } from '../../src/Vertex';

let cube1: Solid;
let cube2: Solid;
let line: Curve;

beforeAll(async () =>
{
    await initAsync();
    cube1 = Solid.Cube(10);
    cube2 = Solid.Cube(5);
    line = Curve.Line([0, 0, 0], [10, 0, 0]);
});

describe('Collection construction', () =>
{
    it('creates an empty collection', () =>
    {
        const c = new Collection();
        expect(c.count()).toBe(0);
        expect(c.length).toBe(0);
    });

    it('constructs with initial Solid shapes', () =>
    {
        const c = new Collection(cube1, cube2);
        expect(c.count()).toBe(2);
    });

    it('constructs with an array of shapes', () =>
    {
        const c = new Collection([cube1, cube2]);
        expect(c.count()).toBe(2);
    });

    it('constructs from another Collection', () =>
    {
        const src = new Collection(cube1);
        const c = new Collection(src);
        expect(c.count()).toBe(1);
    });
});

describe('Collection.add()', () =>
{
    it('adds a single Solid', () =>
    {
        const c = new Collection();
        c.add(cube1);
        expect(c.count()).toBe(1);
    });

    it('adds a single Curve', () =>
    {
        const c = new Collection();
        c.add(line);
        expect(c.count()).toBe(1);
    });

    it('adds another Collection', () =>
    {
        const c = new Collection(cube1);
        c.add(new Collection(cube2));
        expect(c.count()).toBe(2);
    });

    it('adds an array of more shapes than fit in one call', () =>
    {
        const many = Array.from({ length: 300_000 }, () => line);
        expect(new Collection(many).count()).toBe(300_000);
        expect(new Collection().add(new Collection(many)).count()).toBe(300_000);
    });

    it('keeps the indices right, however the list changed before', () =>
    {
        const [a, b, c, d] = Array.from({ length: 4 }, (_, i) => Curve.Line([0, 0, 0], [i + 1, 0, 0]));
        const same = (col: any, shapes: any[]) =>
        {
            expect(col.toArray()).toHaveLength(shapes.length);
            shapes.forEach((shape, i) => { expect(col.get(i)).toBe(shape); expect(col[i]).toBe(shape); });
            expect(col[shapes.length]).toBeUndefined();
        };
        const col = new Collection(a);
        col.add(b);
        same(col, [a, b]);
        col.add([c, d]);
        same(col, [a, b, c, d]);
        col.pop();
        same(col, [a, b, c]);
        col.add(d);
        same(col, [a, b, c, d]);
        col.remove(b);
        same(col, [a, c, d]);
        col.add(b);
        same(col, [a, c, d, b]);
    });

    it('takes the shapes out of collections and arrays, however deep they are', () =>
    {
        const [a, b, c, d] = Array.from({ length: 4 }, (_, i) => Curve.Line([0, 0, 0], [i + 1, 0, 0]));
        const col = new Collection([new Collection(a), [b, [new Collection([c])]], d]);
        expect(col.toArray()).toEqual([a, b, c, d]);
        expect(col.toSVG()!.match(/<path|<line|<polyline/g)).toHaveLength(4);
        // a name makes it a group, in an array too
        const posts = new Collection(a, b);
        posts._name = 'posts';
        expect(new Collection([posts, c]).getGroup('posts')!.toArray()).toEqual([a, b]);
    });

    it('takes the annotations of a collection along, each once', () =>
    {
        const [one, two] = [{ type: 'label' }, { type: 'dimensionLine' }], part = new Collection(line).addAnnotations(one);
        expect(new Collection(part).getAnnotations()).toEqual([one]);
        expect(new Collection([part, new Collection(line).addAnnotations([one, two])]).getAnnotations()).toEqual([one, two]);
        expect(part.annotations).toEqual([one]);
    });

    it('says so when there is something in an array that is no shape', () =>
    {
        const said = vi.spyOn(console, 'error').mockImplementation(() => {});
        expect(new Collection([line, null, 'line'] as any).count()).toBe(1);
        expect(said).toHaveBeenCalledTimes(2);
        said.mockRestore();
    });

    it('adds multiple shapes passed as separate arguments', () =>
    {
        const c = new Collection();
        c.add(cube1, cube2);
        expect(c.count()).toBe(2);
    });
});

describe('Collection accessors', () =>
{
    it('shapes() returns underlying array', () =>
    {
        const c = new Collection(cube1, cube2);
        expect(Array.isArray(c.shapes())).toBe(true);
        expect(c.shapes().length).toBe(2);
    });

    it('first() returns the first shape', () =>
    {
        const c = new Collection(cube1, cube2);
        expect(c.first()).toBe(cube1);
    });

    it('last() returns the last shape', () =>
    {
        const c = new Collection(cube1, cube2);
        expect(c.last()).toBe(cube2);
    });

    it('first() throws on empty collection', () =>
    {
        expect(() => new Collection().first()).toThrow();
    });

    it('get(i) returns shape at index', () =>
    {
        const c = new Collection(cube1, cube2);
        expect(c.get(0)).toBe(cube1);
        expect(c.get(1)).toBe(cube2);
    });

    it('meshes() filters to Solid instances only', () =>
    {
        const c = new Collection(cube1, line);
        const meshes = c.solids();
        expect(meshes.toArray().every(s => s instanceof Solid)).toBe(true);
        expect(meshes.length).toBe(1);
    });

    it('curves() filters to Curve instances only', () =>
    {
        const c = new Collection(cube1, line);
        const curves = c.curves();
        expect(curves.toArray().every(s => s instanceof Curve)).toBe(true);
        expect(curves.length).toBe(1);
    });
});

describe('Collection.union() — no argument, merge by type', () =>
{
    it('unions overlapping closed curves into a single outline', () =>
    {
        // Mirrors the user scenario: a rect with two circles overlapping it
        const r  = Curve.Rect(100, 60);
        const ct = Curve.Circle(30).moveY(30);
        const cb = Curve.Circle(30).moveY(-30);
        const result = new Collection(r, ct, cb).union();
        expect(result).toBeInstanceOf(Curve);
    });

    it('unions all meshes into a single Solid', () =>
    {
        const result = new Collection(cube1.copy(), cube2.copy().moveX(3)).union();
        expect(result).toBeInstanceOf(Solid);
    });

    it('returns a mixed collection when both meshes and curves are present', () =>
    {
        const result = new Collection(cube1.copy(), Curve.Rect(20, 20), Curve.Circle(8)).union();
        expect(Collection.isShapeCollection(result)).toBe(true);
    });

    it('returns null for an empty collection', () =>
    {
        expect(new Collection().union()).toBeNull();
    });

    it('returns a new Mesh and leaves the shapes in the collection as they were', () =>
    {
        const a = Solid.Cube(10);
        const b = Solid.Cube(10).moveX(5);
        const result = new Collection(a, b).union();
        expect(result).not.toBe(a);
        expect(result).not.toBe(b);
        expect(a.volume()).toBeCloseTo(1000);
        expect((result as Solid).volume()).toBeCloseTo(1500);
    });

    it('leaves the first Curve as it was', () =>
    {
        const r = Curve.Rect(100, 60);
        const c = Curve.Circle(30).moveY(30);
        const result = new Collection(r, c).union();
        expect(result).not.toBe(r);
        expect(r.area()).toBeCloseTo(6000);
        expect((result as Curve).area()).toBeGreaterThan(6000);
    });

    it('with an argument returns a new Mesh too', () =>
    {
        const a = Solid.Cube(10);
        const result = new Collection(a).union(Solid.Cube(10).moveX(5));
        expect(result).not.toBe(a);
        expect(a.volume()).toBeCloseTo(1000);
        expect((result as Solid).volume()).toBeCloseTo(1500);
    });

    it('takes the place of the shapes in the scene, on their layer', () =>
    {
        const root = new SceneNode('root');
        const a = Solid.Cube(10);
        const b = Solid.Cube(10).moveX(5);
        const walls = root.addLayer('walls', new Collection<Solid>(a, b));
        const marker = Solid.Cube(1).moveX(100);
        const other = root.addLayer('other', marker);
        root.setActiveLayer(other);

        const result = walls.shapes().union();

        expect(walls.shapes().toArray()).toEqual([result]);
        expect(other.shapes().toArray()).toEqual([marker]);
    });

    it('the pieces of a split, unioned, land on the layer the group was on', () =>
    {
        // subtract() splits the bar in two and groups the pieces under a sub-layer of 'bxs';
        // union() detaches that group layer, so the result must go to 'bxs' itself.
        const root = new SceneNode('root');
        const bar = Solid.Box(40, 10, 10);
        const bxs = root.addLayer('bxs', bar);
        const pieces = bar.subtract(Solid.Box(4, 40, 40)) as any as Collection<Solid>;
        expect(Collection.isShapeCollection(pieces)).toBe(true);

        const result = pieces.union();

        expect(bxs.shapes().toArray()).toEqual([result]);
    });

    it('mergeAll() also returns a new Mesh in place of the shapes', () =>
    {
        const root = new SceneNode('root');
        const a = Solid.Cube(10);
        const b = Solid.Cube(10).moveX(5);
        const layer = root.addLayer('walls', new Collection<Solid>(a, b));

        const result = layer.shapes().mergeAll();

        expect(result).not.toBe(a);
        expect(a.volume()).toBeCloseTo(1000);
        expect(layer.shapes().toArray()).toEqual([result]);
    });
});

describe('Collection.moveTo()', () =>
{
    it('accepts a Point instance as target', () =>
    {
        const c = new Collection(cube1.copy());
        c.moveTo(new Point(10, 20, 30));
        const center = c.bbox()!.center();

        expect(center.x).toBeCloseTo(10);
        expect(center.y).toBeCloseTo(20);
        expect(center.z).toBeCloseTo(30);
    });
});

describe('ShapeCollection<Solid>', () =>
{
    it('creates a typed mesh collection', () =>
    {
        const mc = new Collection<Solid>(cube1, cube2);
        expect(mc.count()).toBe(2);
    });
});

describe('ShapeCollection<Curve>', () =>
{
    it('creates a typed curve collection', () =>
    {
        const cc = new Collection<Curve>(line);
        expect(cc.count()).toBe(1);
    });
});

describe('Collection.intersections() / intersection()', () =>
{
    it('aggregates intersections of each shape with another Curve', () =>
    {
        const col = new Collection<Curve>(Curve.Rect(20, 20, [0, 0, 0]));
        const other = Curve.Rect(20, 20, [10, 10, 0]);
        const hits = col.intersections(other);
        expect(hits).toBeInstanceOf(Collection);
        expect(hits.length).toBeGreaterThan(0);
    });

    it('intersection() returns a single intersection as the Curve itself', () =>
    {
        const col = new Collection<Curve>(Curve.Rect(20, 20, [0, 0, 0]));
        const first = col.intersection(Curve.Rect(20, 20, [10, 10, 0]));
        expect(first).toBeInstanceOf(Curve);
    });

    it('returns an empty collection / null when there is no intersection', () =>
    {
        const col = new Collection<Curve>(Curve.Rect(20, 20, [0, 0, 0]));
        const far = Curve.Rect(5, 5, [100, 100, 0]);
        expect(col.intersections(far).length).toBe(0);
        expect(col.intersection(far)).toBeNull();
    });

    it('accepts another ShapeCollection as the other operand', () =>
    {
        const col = new Collection<Curve>(Curve.Rect(20, 20, [0, 0, 0]));
        const others = new Collection<Curve>(
            Curve.Rect(20, 20, [10, 10, 0]),
            Curve.Rect(20, 20, [-10, -10, 0]),
        );
        expect(col.intersections(others).length).toBeGreaterThanOrEqual(2);
    });

    it('intersects Meshes: returns the boolean-intersection volume Solid', () =>
    {
        const a = Solid.Cube(40);
        const b = Solid.Cube(40).move(15, 10, 5);
        const col = new Collection<Solid>(a);
        const hits = col.intersections(b);
        expect(hits.length).toBe(1);
        expect(hits.first()).toBeInstanceOf(Solid);
        expect((hits.first() as Solid).inner().triangleCount()).toBeGreaterThan(0);
        // source mesh must be left intact (Solid.intersection mutates in place)
        expect(a.inner().triangleCount()).toBeGreaterThan(0);
    });

    it('intersection() returns several intersections as a ShapeCollection', () =>
    {
        const col = new Collection<Solid>(Solid.Cube(20), Solid.Cube(20).move(100, 0, 0));
        const shared = col.intersection(Solid.Box(200, 4, 4).move(50, 0, 0)) as Collection<Solid>;
        expect(shared).toBeInstanceOf(Collection);
        expect(shared.length).toBe(2);
        expect(shared.volume()).toBeCloseTo(2 * 20 * 4 * 4, 4);
    });

    it('intersection() returns a single Solid volume; empty/null when meshes do not overlap', () =>
    {
        const a = Solid.Cube(20);
        const col = new Collection<Solid>(a);
        expect(col.intersection(Solid.Cube(20).move(5, 5, 5))).toBeInstanceOf(Solid);
        const far = Solid.Cube(10).move(1000, 0, 0);
        expect(col.intersections(far).length).toBe(0);
        expect(col.intersection(far)).toBeNull();
    });

    it('is non-replacing: sources stay put and the results land on the active layer', () =>
    {
        // Reproduces the two-layer script: sources on 'bxs', cutter on the active 'cut' layer.
        const root = new SceneNode('root');
        const a = Solid.Cube(40);
        const b = Solid.Cube(40).move(15, 10, 5);
        const bxsLayer = root.addLayer('bxs', new Collection<Solid>(a, b));

        const cutter = Solid.Cube(40).move(5, 5, 5);
        const cutLayer = root.addLayer('cut', cutter);
        root.setActiveLayer(cutLayer);

        const col = new Collection<Solid>(a, b);
        const hits = col.intersections(cutter);

        expect(hits.length).toBe(2);
        // The sources are untouched and still on their own layer...
        expect(bxsLayer.shapes().toArray()).toEqual([a, b]);
        // ...and the results are NEW shapes on the active layer, next to the cutter.
        expect(cutLayer.shapes().toArray()).toEqual([cutter, ...hits.toArray()]);
        hits.toArray().forEach(h => { expect(h).not.toBe(a); expect(h).not.toBe(b); });
    });
});

describe('Collection.subtract() scene layer behaviour', () =>
{
    it('a splitting subtract keeps the pieces on the source layer, not the active layer', () =>
    {
        // Source box on 'bxs'; a full-height slab cutter on the active 'cut' layer that slices
        // the box into two separate solids (exercising Solid.subtract's split → replace path).
        const root = new SceneNode('root');
        const a = Solid.Box(40, 10, 10);              // spans x -20..20
        const bxsLayer = root.addLayer('bxs', a);

        const cutter = Solid.Box(4, 40, 40);          // middle slab → splits a in two
        const cutLayer = root.addLayer('cut', cutter);
        root.setActiveLayer(cutLayer);

        const col = new Collection<Solid>(a);
        col.subtract(cutter);

        // Collection is updated IN PLACE: the split member is replaced by its two pieces.
        expect(col.toArray().length).toBe(2);
        expect(col.toArray().every(s => s instanceof Solid)).toBe(true);
        // Both pieces land on the source layer 'bxs', flat (not parked under a stray group).
        expect(bxsLayer.shapes().toArray()).toEqual(col.toArray());
        expect(bxsLayer.children().every(c => c.hasShape())).toBe(true);
        // The cut layer keeps only its cutter — no split pieces leaked onto it.
        expect(cutLayer.shapes().toArray()).toEqual([cutter]);
    });

    it('a non-splitting subtract mutates members in place and keeps them on their layer', () =>
    {
        const root = new SceneNode('root');
        const a = Solid.Box(40, 10, 10);
        const bxsLayer = root.addLayer('bxs', a);

        const cutter = Solid.Box(6, 6, 6);            // small bite → stays a single solid
        const cutLayer = root.addLayer('cut', cutter);
        root.setActiveLayer(cutLayer);

        const col = new Collection<Solid>(a);
        col.subtract(cutter);

        expect(col.toArray()).toEqual([a]);          // same member object, mutated in place
        expect(bxsLayer.shapes().toArray()).toEqual([a]);
        expect(cutLayer.shapes().toArray()).toEqual([cutter]);
    });
});

describe('ShapeCollection.grid()', () =>
{
    it('reads a zero count as a flat grid on that axis instead of returning nothing', () =>
    {
        // Regression: `.grid(nx, ny, 0, [100,100,0])` used to return an empty collection,
        // so nothing was added to the scene.
        const col = new Collection<Solid>(Solid.Cube(2));
        const grid = col.grid(4, 3, 0, [100, 100, 0]);
        expect(grid.count()).toBe(12);
    });

    it('adds every cell to the active layer, with the source shapes as cell [0,0,0]', () =>
    {
        const root = new SceneNode('root');
        const screw = Solid.Cube(2);
        const layer = root.addLayer('foundation', screw);
        root.setActiveLayer(layer);

        const grid = layer.shapes().grid(4, 3, 0, [100, 100, 0]);

        expect(grid.count()).toBe(12);
        expect(grid.toArray()).toContain(screw);
        // 12 shapes in the scene, not 13: no copy stacked on top of the original.
        expect(layer.shapes().count()).toBe(12);
        expect(grid.toArray().every(s => layer.shapes().toArray().includes(s))).toBe(true);
    });

    it('spaces cells by the given per-axis distance between origins', () =>
    {
        const col = new Collection<Solid>(Solid.Cube(2));
        const centers = col.grid(2, 2, 1, [100, 50, 0]).toArray()
            .map(m => (m as Solid).center().round(1e-9).toArray());

        expect(centers).toContainEqual([0, 0, 0]);
        expect(centers).toContainEqual([100, 0, 0]);
        expect(centers).toContainEqual([0, 50, 0]);
        expect(centers).toContainEqual([100, 50, 0]);
    });

    it('floors non-integer counts and throws on non-finite ones', () =>
    {
        const col = new Collection<Solid>(Solid.Cube(2));
        expect(col.copy().grid(2.9, 2, 1, 10).count()).toBe(4);
        expect(() => col.copy().grid(NaN, 2, 1, 10)).toThrow(/grid/);
    });
});

describe('Collection group transforms', () =>
{
    /*  scale() has always resolved its origin ONCE for the whole collection, so the group scales
        as one. rotate*() did not: with no origin it called each shape's own rotate(), which turns
        about the WORLD ORIGIN — so a group of shapes could not be turned about itself at all, and
        the two group transforms disagreed about what "no origin given" means. */
    const pair = () => new Collection<Solid>(
        Solid.Cube(10).moveTo(-50, 0, 0),
        Solid.Cube(10).moveTo(50, 0, 0));

    // `+ 0` folds -0 into 0: a rotation lands components on -0 as readily as on 0
    const at = (col: Collection<any>) => col.toArray().map(s => s.center().toArray().map((v: number) => Math.round(v) + 0));

    it('turns the whole group about the collection centre by default', () =>
    {
        // the pair sits on the X axis around [0,0,0]; a quarter turn stands it on the Y axis
        expect(at(pair().rotateZ(90))).toEqual([[0, -50, 0], [0, 50, 0]]);
    });

    it('turns about the collection centre even when that is not the world origin', () =>
    {
        const col = pair().move(100, 0, 0);          // centre now [100,0,0]
        expect(at(col.rotateZ(90))).toEqual([[100, -50, 0], [100, 50, 0]]);
    });

    it('honours an explicit origin, on rotate() and rotateAround() alike', () =>
    {
        expect(at(pair().move(100, 0, 0).rotateZ(90, [0, 0, 0]))).toEqual([[0, 50, 0], [0, 150, 0]]);
        expect(at(pair().move(100, 0, 0).rotateAround(90, 'z', [0, 0, 0]))).toEqual([[0, 50, 0], [0, 150, 0]]);
    });

    it('scales as a group about the same default, so the two agree', () =>
    {
        // about the collection centre [100,0,0]: the members move to ±100 of it, not of the origin
        expect(at(pair().move(100, 0, 0).scale(2))).toEqual([[0, 0, 0], [200, 0, 0]]);
    });

    it('turns curves and solids the same way', () =>
    {
        const curves = new Collection<Curve>(
            Curve.Rect(10, 10, [-50, 0, 0]), Curve.Rect(10, 10, [50, 0, 0])).move(100, 0, 0);

        expect(at(curves.rotateZ(90))).toEqual([[100, -50, 0], [100, 50, 0]]);
    });
});

describe('Collection.map()', () =>
{
    /*  map() used to always hand back a plain Array, so `verts.map(v => circle(15, v))` could
        not be styled, named or moved as a group the way filter() and sort() results can. It now
        answers with a ShapeCollection when EVERY result is a Shape, and stays an Array
        otherwise — a value map like `col.map(s => s.bbox().maxZ())` is unchanged. */
    const pair = () => new Collection<Solid>(Solid.Cube(10).moveTo(-50, 0, 0), Solid.Cube(10).moveTo(50, 0, 0));

    it('answers with a ShapeCollection when every result is a Shape', () =>
    {
        const mapped = pair().map(m => m.copy().moveZ(5));

        expect(Collection.isShapeCollection(mapped)).toBe(true);
        expect(mapped.length).toEqual(2);
    });

    it('lets collection methods chain off the result', () =>
    {
        const mapped = pair().map(m => m.copy()) as Collection<Solid>;

        expect(mapped.move(0, 0, 10).toArray().map(m => Math.round(m.center().z))).toEqual([10, 10]);
    });

    it('answers with a plain Array when the callback produces values', () =>
    {
        const maxZs = pair().map(m => m.bbox()!.maxZ());

        expect(Array.isArray(maxZs)).toBe(true);
        expect(maxZs.length).toEqual(2);
    });

    it('stays an Array when a single result is not a Shape, keeping the gap', () =>
    {
        const mixed = pair().map((m, i) => (i === 0 ? m.copy() : null));

        expect(Array.isArray(mixed)).toBe(true);
        expect(mixed.length).toEqual(2);
        expect(mixed[1]).toBeNull();
    });

    it('maps an empty collection to an empty Array', () =>
    {
        // The static type still reads ShapeCollection here — with nothing to map there is no
        // result to judge, so only the runtime value can tell you which one you got.
        const mapped: unknown = new Collection<Solid>().map(m => m.copy());

        expect(Array.isArray(mapped)).toBe(true);
        expect(mapped as Array<Solid>).toHaveLength(0);
    });

    it('flattens collections the callback returns into one collection', () =>
    {
        const mapped = pair().map(m => new Collection<Solid>(m.copy(), m.copy())) as unknown as Collection<Solid>;

        expect(Collection.isShapeCollection(mapped)).toBe(true);
        expect(mapped.length).toEqual(4);
    });
});

describe('Solid.vertices() as a collection', () =>
{
    /*  Solid.vertices() was an alias for positions(), so it answered with an Array of Points
        while Curve/Polygon answered with a ShapeCollection of Vertices. Collection.vertices()
        then fed those Points to add(), which drops non-Shapes — mesh vertices vanished. */
    it('answers with a ShapeCollection of Vertices', () =>
    {
        const verts = Solid.Cube(10).vertices();

        expect(Collection.isShapeCollection(verts)).toBe(true);
        expect(verts.length).toBeGreaterThan(0);
        expect(verts.first()).toBeInstanceOf(Vertex);
    });

    it('keeps positions() as the raw Point accessor', () =>
    {
        const cube = Solid.Cube(10);

        expect(Array.isArray(cube.positions())).toBe(true);
        expect(cube.positions()[0]).toBeInstanceOf(Point);
        expect(cube.positions().length).toEqual(cube.vertices().length);
    });

    it('reports a Solid\'s vertices through Collection.vertices()', () =>
    {
        const verts = new Collection<Solid>(Solid.Cube(10)).vertices();

        expect(verts.length).toEqual(Solid.Cube(10).positions().length);
    });
});

describe('Collection.getAnnotations()', () =>
{
    it('reads the annotations of a brep shape in the collection, which holds them as an array', () =>
    {
        /*  A brep document drawing mixes kernels: its dimensioned rect is a meshup Curve next to
            brep shapes. Those keep `annotations` as an array, not a method, and calling it threw
            "s.annotations is not a function" while the drawing was written */
        const dim = { type: 'dimensionline' };
        const brepFace = { isShapeClass: () => true, isShapeCollection: () => false, annotations: [dim] };
        const rect = Curve.Line([0, 0, 0], [10, 0, 0]);
        const col = new Collection<any>(rect).add(brepFace as any);

        expect(col.getAnnotations()).toEqual([dim]);
    });
});

describe('Collection.toScreen()', () =>
{
    it('places a 3D point where the projection drew it, also after a move', () =>
    {
        const box = Solid.Cube(10).translate(5, 5, 5); // 0..10 on every axis
        const iso = box.isometry([-1, -1, 1]).move(100, 20);

        // The top corner nearest the camera: a vertex of the drawing
        const corner = iso.toScreen([0, 0, 10])!;
        const hits = iso.toArray().flatMap((c: any) => c.tessellate())
                        .filter((p: any) => Math.hypot(p.x - corner.x, p.y - corner.y) < 1e-6);
        expect(hits.length).toBeGreaterThan(0);
        expect(corner.z).toBe(0);
    });

    it('is null for a collection that is not a projection', () =>
    {
        expect(new Collection(Solid.Cube(10)).toScreen([0, 0, 0])).toBeNull();
    });

    it('moves linked annotations along with the collection', () =>
    {
        const moves: Array<Array<number>> = [];
        const col = new Collection(Solid.Cube(10)).addAnnotations({ translate: (...d: number[]) => moves.push(d) });
        col.move(5, 6, 7);
        expect(moves).toEqual([[5, 6, 7]]);
    });
});

describe('Collection.exclude()', () =>
{
    it('leaves out every reference to the given shapes, and keeps itself as it is', () =>
    {
        const a = Solid.Cube(1), b = Solid.Cube(2), c = Solid.Cube(3);
        const col = new Collection(a, b, c, b);
        const rest = col.exclude(b);
        expect(rest.toArray()).toEqual([a, c]);
        expect(col.count()).toBe(4);
    });

    it('takes collections and arrays', () =>
    {
        const a = Solid.Cube(1), b = Solid.Cube(2), c = Solid.Cube(3), d = Solid.Cube(4);
        const col = new Collection(a, b, c, d);
        expect(col.exclude(new Collection(a, c)).toArray()).toEqual([b, d]);
        expect(col.exclude([a], d).toArray()).toEqual([b, c]);
        expect(col.exclude().toArray()).toEqual([a, b, c, d]);
    });
});
