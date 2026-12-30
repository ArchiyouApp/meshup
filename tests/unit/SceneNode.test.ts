import { beforeAll, describe, it, expect } from 'vitest';
import { initAsync } from '../../src/index';
import { SceneNode } from '../../src/SceneNode';
import { Solid } from '../../src/Solid';
import { Curve } from '../../src/Curve';

beforeAll(async () =>
{
    await initAsync();
});

// ─── Large flat scenes (traversal must not recurse per node) ────────────────────

describe('SceneNode large flat scene', () =>
{
    // Regression: _traverse() used to recurse once per node (and spread arrays each
    // step), so a flat scene of a few thousand shapes — e.g. a big GeoJSON $import —
    // overflowed the stack with "Maximum call stack size exceeded". This count is
    // well beyond the default call-stack depth, so the old recursive form would throw.
    it('traverses 20000 flat children without a stack overflow', () =>
    {
        const root = new SceneNode('big');
        for (let i = 0; i < 20000; i++) root.addChild(new SceneNode(`n${i}`));

        expect(() => root.descendants()).not.toThrow();
        expect(root.descendants()).toHaveLength(20000);
    });
});

// ─── Paths ────────────────────────────────────────────────────────────────────

describe('SceneNode.path()', () =>
{
    const names = (node: SceneNode) => node.children().map(c => decodeURIComponent(c.path()));

    it('numbers siblings of the same name, and follows what is added, removed and renamed', () =>
    {
        const root = SceneNode.root(), layer = new SceneNode('walls'), [a, b, c] = ['box', 'box', 'post'].map(n => new SceneNode(n));
        root.addChild(layer);
        [a, b, c].forEach(n => layer.addChild(n));
        expect(names(layer)).toEqual(['Scene/walls/box[0]', 'Scene/walls/box[1]', 'Scene/walls/post']);
        c.name = 'box';
        expect(names(layer)).toEqual(['Scene/walls/box[0]', 'Scene/walls/box[1]', 'Scene/walls/box[2]']);
        layer.removeChild(a);
        expect(names(layer)).toEqual(['Scene/walls/box[0]', 'Scene/walls/box[1]']);
        b.detach();
        expect(names(layer)).toEqual(['Scene/walls/box']);
        layer.addChild(a);
        layer.name = 'roof';
        expect(names(layer)).toEqual(['Scene/roof/box[0]', 'Scene/roof/box[1]']);
        // to another layer: both know
        const other = new SceneNode('floor');
        root.addChild(other);
        expect(names(other)).toEqual([]);
        other.addChild(a);
        expect(names(layer)).toEqual(['Scene/roof/box']);
        expect(names(other)).toEqual(['Scene/floor/box']);
        expect(a.path()).toBe('Scene/floor/box');
    });

    it('is quick for all shapes of a large flat layer', () =>
    {
        const root = SceneNode.root(), nodes = Array.from({ length: 20000 }, () => new SceneNode('line'));
        const start = performance.now();
        nodes.forEach(n => root.addChild(n));
        expect(nodes.map(n => n.path())[19999]).toBe(`Scene/${encodeURIComponent('line[19999]')}`);
        // some 50 ms; naming all siblings again for every node took a minute
        expect(performance.now() - start).toBeLessThan(5000);
    });
});

// ─── Construction ─────────────────────────────────────────────────────────────

describe('SceneNode construction', () =>
{
    it('creates a container with default name', () =>
    {
        const c = new SceneNode();
        expect(c.name).toBe('container');
    });

    it('accepts a custom name', () =>
    {
        const c = new SceneNode('walls');
        expect(c.name).toBe('walls');
    });

    it('SceneNode.root() creates an unnamed root', () =>
    {
        const r = SceneNode.root();
        expect(r.isRoot()).toBe(true);
        expect(r.name).toBe('root');
    });

    it('SceneNode.from() wraps a Solid', () =>
    {
        const m = Solid.Cube(5);
        const c = SceneNode.from(m);
        expect(c.shapes()).toHaveLength(1);
        expect(c.shapes().toArray()[0]).toBe(m);
    });

    it('SceneNode.from() wraps a Curve', () =>
    {
        const cv = Curve.Line([0,0,0], [1,0,0]);
        const c = SceneNode.from(cv, 'myLine');
        expect(c.name).toBe('myLine');
        expect(c.shapes()).toHaveLength(1);
    });
});

// ─── Shape management ─────────────────────────────────────────────────────────

describe('SceneNode shape management', () =>
{
    it('addShape / shapes()', () =>
    {
        const c = new SceneNode('c');
        const m = Solid.Cube(5);
        c.addShape(m);
        expect(c.shapes().toArray()).toContain(m);
    });

    it('addShape is idempotent', () =>
    {
        const c = new SceneNode('c');
        const m = Solid.Cube(5);
        c.addShape(m).addShape(m);
        expect(c.shapes()).toHaveLength(1);
    });

    // Shape.name() can only sync the node label when the shape already has a node, so a shape
    // named while detached (a copy of a template kept out of the scene, added later via a
    // collection) has to have its name picked up here — or it shows as 'Solid:Box'.
    it('a node adopting a named shape takes the shape name', () =>
    {
        const c = new SceneNode('c');
        const m = Solid.Cube(5).name('stud0');
        expect(m._node).toBeNull();     // named while detached

        c.addShape(m);

        expect(c.children()[0].name).toBe('stud0');
    });

    it('a node adopting an unnamed shape falls back to the type label', () =>
    {
        const c = new SceneNode('c');
        c.addShape(Solid.Cube(5));
        expect(c.children()[0].name).toBe('Solid:Box');
    });

    it('removeShape removes the shape', () =>
    {
        const c = new SceneNode('c');
        const m = Solid.Cube(5);
        c.setShape(m).removeShape(m);
        expect(c.shapes().toArray()).toHaveLength(0);
    });

    it('isLayer() is true when no shapes', () =>
    {
        const c = new SceneNode('layer');
        expect(c.isLayer()).toBe(true);
    });

    it('isLayer() is false when shapes are present', () =>
    {
        const c = new SceneNode('c');
        c.setShape(Solid.Cube(5));
        expect(c.isLayer()).toBe(false);
    });

    it('hasShape() mirrors isLayer()', () =>
    {
        const c = new SceneNode('c');
        expect(c.hasShape()).toBe(false);
        c.setShape(Solid.Cube(5));
        expect(c.hasShape()).toBe(true);
    });

    it('can filter Solid and Curve shapes from descendants', () =>
    {
        const parent = new SceneNode('p');
        const meshNode = new SceneNode('mn');
        const curveNode = new SceneNode('cn');
        meshNode.setShape(Solid.Cube(5));
        curveNode.setShape(Curve.Line([0,0,0], [1,0,0]));
        parent.addChild(meshNode).addChild(curveNode);
        expect(parent.shapes().filter(s => s instanceof Solid)).toHaveLength(1);
        expect(parent.shapes().filter(s => s instanceof Curve)).toHaveLength(1);
    });

    it('shapes collects from descendants', () =>
    {
        const parent = new SceneNode('parent');
        const child = new SceneNode('child');
        const m = Solid.Cube(5);
        child.addShape(m);
        parent.addChild(child);
        expect(parent.shapes().toArray()).toContain(m);
        expect(parent.shapes().toArray()).toContain(m); // recursion
        expect(parent.shape()).toBeNull(); // shape() should not recurse
    });
});

// ─── Hierarchy ────────────────────────────────────────────────────────────────

describe('SceneNode hierarchy', () =>
{
    it('addChild / children()', () =>
    {
        const parent = new SceneNode('parent');
        const child = new SceneNode('child');
        parent.addChild(child);
        expect(parent.children()).toContain(child);
    });

    it('addChild sets parent reference', () =>
    {
        const parent = new SceneNode('parent');
        const child = new SceneNode('child');
        parent.addChild(child);
        expect(child.parent()).toBe(parent);
    });

    it('addChild is idempotent', () =>
    {
        const parent = new SceneNode('parent');
        const child = new SceneNode('child');
        parent.addChild(child).addChild(child);
        expect(parent.children()).toHaveLength(1);
    });

    it('removeChild removes child and clears parent ref', () =>
    {
        const parent = new SceneNode('parent');
        const child = new SceneNode('child');
        parent.addChild(child).removeChild(child);
        expect(parent.children()).toHaveLength(0);
        expect(child.parent()).toBeNull();
    });

    it('detach() unlinks from parent', () =>
    {
        const parent = new SceneNode('parent');
        const child = new SceneNode('child');
        parent.addChild(child);
        child.detach();
        expect(parent.children()).toHaveLength(0);
        expect(child.parent()).toBeNull();
    });

    it('add() dispatches correctly for SceneNode vs Shape', () =>
    {
        const parent = new SceneNode('parent');
        const child = new SceneNode('child');
        const m = Solid.Cube(5);
        parent.add(child).add(m);
        expect(parent.children()).toContain(child);
        expect(parent.shapes().toArray()).toContain(m);
    });

    it('isRoot() is true for detached container', () =>
    {
        const c = new SceneNode('c');
        expect(c.isRoot()).toBe(true);
    });

    it('root() walks up to the topmost ancestor', () =>
    {
        const a = new SceneNode('a');
        const b = new SceneNode('b');
        const c = new SceneNode('c');
        a.addChild(b);
        b.addChild(c);
        expect(c.root()).toBe(a);
    });
});

// ─── Traversal ────────────────────────────────────────────────────────────────

describe('SceneNode traversal', () =>
{
    function buildTree()
    {
        const root = new SceneNode('root');
        const a = new SceneNode('a');
        const b = new SceneNode('b');
        const c = new SceneNode('c');
        root.addChild(a).addChild(b);
        a.addChild(c);
        return { root, a, b, c };
    }

    it('descendants() returns all descendants in BFS order', () =>
    {
        const { root, a, b, c } = buildTree();
        const descs = root.descendants();
        expect(descs).toContain(a);
        expect(descs).toContain(b);
        expect(descs).toContain(c);
        expect(descs).not.toContain(root);
    });

    it('ancestors() returns path from parent to root', () =>
    {
        const { root, a, c } = buildTree();
        const ancs = c.ancestors();
        expect(ancs[0]).toBe(a);
        expect(ancs[1]).toBe(root);
    });

    it('find() locates a named descendant', () =>
    {
        const { root, c } = buildTree();
        expect(root.find('c')).toBe(c);
    });

    it('find() returns undefined for missing name', () =>
    {
        const { root } = buildTree();
        expect(root.find('nope')).toBeUndefined();
    });

    it('findAll() returns all matching descendants', () =>
    {
        const root = new SceneNode('root');
        const a = new SceneNode('layer');
        const b = new SceneNode('layer');
        root.addChild(a).addChild(b);
        const found = root.findAll(c => c.name === 'layer');
        expect(found).toHaveLength(2);
    });
});

// ─── Style cascading ──────────────────────────────────────────────────────────

describe('SceneNode style cascading', () =>
{
    it('effectiveStyle() returns own style when no ancestors', () =>
    {
        const c = new SceneNode('c');
        c.style.opacity = 0.5;
        expect(c.effectiveStyle().opacity).toBe(0.5);
    });

    it('effectiveStyle() merges ancestor styles root-first', () =>
    {
        const parent = new SceneNode('parent');
        const child = new SceneNode('child');
        parent.addChild(child);
        parent.style.color = 'blue';
        child.style.opacity = 0.3;
        const eff = child.effectiveStyle();
        expect(eff.opacity).toBe(0.3);
        expect(eff.fillColor).toBe('#0000ff');
    });

    it('child style overrides parent style', () =>
    {
        const parent = new SceneNode('parent');
        const child = new SceneNode('child');
        parent.addChild(child);
        parent.style.color = 'red';
        child.style.color = 'green';
        expect(child.effectiveStyle().fillColor).toBe('#008000');
    });

    it('applyStyle() mutates shape styles', () =>
    {
        const c = new SceneNode('c');
        const m = Solid.Cube(5);
        c.setShape(m);
        c.color('blue');
        c.applyStyle();
        expect(m.style.fillColor).toBe('#0000ff');
    });

    it('visible() shortcut sets style.visible', () =>
    {
        const c = new SceneNode('c');
        c.visible(false);
        expect(c.style.visible).toBe(false);
    });

    it('opacity() shortcut sets style.opacity', () =>
    {
        const c = new SceneNode('c');
        c.opacity(0.4);
        expect(c.style.opacity).toBe(0.4);
    });
});

// ─── toGraph ──────────────────────────────────────────────────────────────────

describe('SceneNode.toGraph()', () =>
{
    it('returns correct structure for a single container with a shape', () =>
    {
        const c = new SceneNode('root');
        c.setShape(Solid.Cube(5));
        const g = c.toGraph();
        expect(g.name).toBe('root');
        expect(g.isLayer).toBe(false);
        expect(g.hasShape).toBe(true);
        expect(g.shapeType).toEqual('Solid');
        expect(g.children).toHaveLength(0);
    });

    it('isLayer is true when no direct shapes', () =>
    {
        const c = new SceneNode('layer');
        const g = c.toGraph();
        expect(g.isLayer).toBe(true);
    });

    it('children are reflected recursively', () =>
    {
        const parent = new SceneNode('parent');
        const child = new SceneNode('child');
        child.setShape(Solid.Cube(5));
        parent.addChild(child);
        const g = parent.toGraph();
        expect(g.children).toHaveLength(1);
        expect(g.children[0].name).toBe('child');
        expect(g.children[0].hasShape).toBe(true);
    });
});

// ─── SVG export ───────────────────────────────────────────────────────────────

describe('SceneNode.toSVG()', () =>
{
    it('returns a valid SVG string', () =>
    {
        const c = new SceneNode('scene');
        c.setShape(Curve.Line([0,0,0], [10,0,0]));
        const svg = c.toSVG();
        expect(svg).toContain('<svg');
        expect(svg).toContain('</svg>');
    });

    it('contains a <g> group with the container name', () =>
    {
        const c = new SceneNode('myGroup');
        c.setShape(Curve.Line([0,0,0], [10,0,0]));
        const svg = c.toSVG();
        expect(svg).toContain('id="myGroup"');
    });

    it('nested containers produce nested <g> groups', () =>
    {
        const parent = new SceneNode('outer');
        const child = new SceneNode('inner');
        parent.addChild(child);
        child.setShape(Curve.Circle(5));
        const svg = parent.toSVG();
        expect(svg).toContain('id="outer"');
        expect(svg).toContain('id="inner"');
    });

    it('invisible container gets display="none"', () =>
    {
        const c = new SceneNode('hidden');
        c.visible(false);
        c.setShape(Curve.Line([0,0,0], [10,0,0]));
        const svg = c.toSVG();
        expect(svg).toContain('display="none"');
    });

    it('produces a valid SVG with no curves (empty container)', () =>
    {
        const c = new SceneNode('empty');
        const svg = c.toSVG();
        expect(svg).toContain('<svg');
    });
});

// ─── GLTF export ──────────────────────────────────────────────────────────────

describe('SceneNode.toGLTF()', () =>
{
    it('returns a valid JSON string', async () =>
    {
        const c = new SceneNode('scene');
        c.setShape(Solid.Cube(5));
        const gltf = await c.toGLTF();
        const parsed = JSON.parse(gltf);
        expect(parsed).toBeTruthy();
        expect(parsed.asset).toBeDefined();
    });

    it('root node carries the container name', async () =>
    {
        const c = new SceneNode('myScene');
        c.setShape(Solid.Cube(5));
        const gltf = await c.toGLTF();
        const parsed = JSON.parse(gltf);
        const nodeNames: string[] = (parsed.nodes ?? []).map((n: any) => n.name as string);
        expect(nodeNames.some(n => n === 'myScene')).toBe(true);
    });

    it('nested containers produce nested node hierarchy', async () =>
    {
        const parent = new SceneNode('parent');
        const child = new SceneNode('child');
        parent.addChild(child);
        child.setShape(Solid.Cube(5));
        const gltf = await parent.toGLTF();
        const parsed = JSON.parse(gltf);
        const nodeNames: string[] = (parsed.nodes ?? []).map((n: any) => n.name as string);
        expect(nodeNames).toContain('parent');
        expect(nodeNames).toContain('child');
    });

    // NOTE: invisible containers are exported too,
    // but do get a flag defaultVisible false
    it('invisible container is included in GLTF with defaultVisible false', async () =>
    {
        const root = new SceneNode('root');
        const hidden = new SceneNode('hiddenChild');
        hidden.visible(false);
        hidden.setShape(Solid.Cube(5));
        root.addChild(hidden);
        const gltf = await root.toGLTF();
        const parsed = JSON.parse(gltf);
        const hiddenNode = (parsed.nodes ?? []).find((node: any) => node.name === 'hiddenChild');

        expect(hiddenNode).toBeDefined();
        expect(hiddenNode.extras?.defaultVisible).toBe(false);
    });

    it('toGLB() returns a Uint8Array', async () =>
    {
        const c = new SceneNode('scene');
        c.setShape(Solid.Cube(5));
        const glb = await c.toGLB();
        expect(glb).toBeInstanceOf(Uint8Array);
        expect(glb.length).toBeGreaterThan(0);
    });
});
