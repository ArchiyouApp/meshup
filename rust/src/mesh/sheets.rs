//! Sheets of zero thickness: two faces in the same plane that look in opposite directions and
//! overlap. Nothing lies between them, so the part they share is no surface.
//!
//! A boolean leaves one where a cutter's side lies in a plane of the solid that is not along the
//! axes: rounding puts the two planes some 1e-13 apart, and what is between them stays. The mesh is
//! closed and has the right volume, so nothing notices, until its faces are merged: the sheet's
//! edge then has more than two faces, the mesh counts as open, and the next boolean falls back to
//! BSP, which may lose most of the solid.
//!
//! Taking the shared part away is adding up the directed edges of both sides: they run in opposite
//! directions, so where the two overlap they cancel. What is left bounds the parts that only one
//! side has. No edge appears that was not there, so a closed mesh stays closed. Anything that does
//! not come out exactly that way is left as it was.

use super::reconstruct::{GroupKey, connected_components};
use crate::float_types::Real;
use crate::polygon::Polygon;
use crate::vertex::Vertex;
use nalgebra::{Point3, Vector3};
use std::collections::{BTreeSet, HashMap};

type Tri = [usize; 3];
type Edge = (usize, usize);
pub(super) type Groups = HashMap<GroupKey, (Vector3<Real>, Vec<Tri>)>;

/// Remove the sheets from triangles grouped by plane. `positions` are the welded corners.
pub(super) fn remove_sheets(groups: &mut Groups, positions: &[Point3<Real>], eps: Real) {
    let mut by_plane: HashMap<(i64, i64, i64, i64), Vec<GroupKey>> = HashMap::new();
    groups.keys().for_each(|k| by_plane.entry((k.0, k.1, k.2, k.3)).or_default().push(*k));

    let mut pairs: BTreeSet<(GroupKey, GroupKey)> = BTreeSet::new();
    for (key, (normal, tris)) in groups.iter() {
        if normal.norm() < 0.5 {
            continue; // no plane: triangles without an area
        }
        let offset = normal.dot(&positions[tris[0][0]].coords);
        for x in cells(-normal.x, eps) {
            for y in cells(-normal.y, eps) {
                for z in cells(-normal.z, eps) {
                    for o in cells(-offset, eps) {
                        by_plane.get(&(x, y, z, o)).into_iter().flatten().for_each(|other| {
                            pairs.insert(if key < other { (*key, *other) } else { (*other, *key) });
                        });
                    }
                }
            }
        }
    }

    let mut corners: BTreeSet<usize> = BTreeSet::new();
    for (ka, kb) in pairs {
        let normal = groups[&ka].0;
        if let Some((a, b, touched)) = without_sheets(&groups[&ka].1, &groups[&kb].1, &normal, positions, eps) {
            groups.get_mut(&ka).unwrap().1 = a;
            groups.get_mut(&kb).unwrap().1 = b;
            corners.extend(touched);
        }
    }
    if corners.is_empty() {
        return;
    }
    // a face beside a sheet may run past a corner that only the other side of the sheet had
    let corners: Vec<usize> = corners.into_iter().collect();
    groups.values_mut().for_each(|(_, tris)| *tris = split_at(tris, &corners, positions, eps));
    groups.retain(|_, (_, tris)| !tris.is_empty());
}

/// The cells of the grid a value may be in: its own, and the next one when it is near the border.
fn cells(value: Real, eps: Real) -> Vec<i64> {
    let v = value / eps;
    let near = v.round();
    match v - near {
        d if d > 0.4 => vec![near as i64, near as i64 + 1],
        d if d < -0.4 => vec![near as i64, near as i64 - 1],
        _ => vec![near as i64],
    }
}

/// Both sides of one plane without what they share, and the corners that were involved. `None` when
/// they share nothing.
fn without_sheets(
    a: &[Tri],
    b: &[Tri],
    normal: &Vector3<Real>,
    positions: &[Point3<Real>],
    eps: Real,
) -> Option<(Vec<Tri>, Vec<Tri>, BTreeSet<usize>)> {
    let flat = Flat::new(normal, positions);
    let faces = |tris: &[Tri]| -> Vec<Vec<Tri>> {
        connected_components(tris).into_iter().map(|c| c.into_iter().map(|i| tris[i]).collect()).collect()
    };
    let (fa, fb) = (faces(a), faces(b));
    let boxes = |fs: &[Vec<Tri>]| fs.iter().map(|f| flat.bounds(f)).collect::<Vec<_>>();
    let (ba, bb) = (boxes(&fa), boxes(&fb));
    let meets: Vec<(usize, usize)> = (0..fa.len())
        .flat_map(|i| (0..fb.len()).map(move |j| (i, j)))
        .filter(|&(i, j)| apart(&ba[i], &bb[j]) < -eps && fa[i].iter().any(|s| fb[j].iter().any(|t| flat.overlap(s, t, eps))))
        .collect();
    if meets.is_empty() {
        return None;
    }

    // faces that hang together by what they share go together
    let mut sets: Vec<(BTreeSet<usize>, BTreeSet<usize>)> = Vec::new();
    for (i, j) in meets {
        let (joined, mut rest): (Vec<_>, Vec<_>) = sets.into_iter().partition(|(sa, sb)| sa.contains(&i) || sb.contains(&j));
        let mut set = (BTreeSet::from([i]), BTreeSet::from([j]));
        joined.into_iter().for_each(|(sa, sb)| {
            set.0.extend(sa);
            set.1.extend(sb);
        });
        rest.push(set);
        sets = rest;
    }

    let (mut done_a, mut done_b) = (BTreeSet::new(), BTreeSet::new());
    let (mut new_a, mut new_b, mut corners) = (Vec::new(), Vec::new(), BTreeSet::new());
    for (sa, sb) in sets {
        let gather = |s: &BTreeSet<usize>, fs: &[Vec<Tri>]| s.iter().flat_map(|&i| fs[i].clone()).collect::<Vec<Tri>>();
        let (ta, tb) = (gather(&sa, &fa), gather(&sb, &fb));
        let own: BTreeSet<usize> = ta.iter().chain(&tb).flatten().copied().collect();
        if let Some((ra, rb)) = difference(&ta, &tb, &own, &flat, eps) {
            new_a.extend(ra);
            new_b.extend(rb);
            corners.extend(own);
            done_a.extend(sa);
            done_b.extend(sb);
        }
    }
    if corners.is_empty() {
        return None;
    }
    let keep = |fs: Vec<Vec<Tri>>, done: &BTreeSet<usize>, more: Vec<Tri>| {
        fs.into_iter().enumerate().filter(|(i, _)| !done.contains(i)).flat_map(|(_, f)| f).chain(more).collect::<Vec<Tri>>()
    };
    Some((keep(fa, &done_a, new_a), keep(fb, &done_b, new_b), corners))
}

/// `a` without `b`, and `b` without `a`, for triangles in one plane that look in opposite directions.
fn difference(a: &[Tri], b: &[Tri], corners: &BTreeSet<usize>, flat: &Flat, eps: Real) -> Option<(Vec<Tri>, Vec<Tri>)> {
    let corners: Vec<usize> = corners.iter().copied().collect();
    let (a, b) = (split_at(a, &corners, flat.positions, eps), split_at(b, &corners, flat.positions, eps));
    let (outline_a, outline_b) = (outline(&a)?, outline(&b)?);

    // An edge of one side that the other side has in the opposite direction bounds what they
    // share. Any other bounds its own side, unless it lies inside the other: there it is where
    // the shared part ends, and what goes on is the other side.
    let sort = |own: &BTreeSet<Edge>, other: &BTreeSet<Edge>, other_tris: &[Tri]| -> (Vec<Edge>, Vec<Edge>) {
        own.iter().filter(|&&(p, q)| !other.contains(&(q, p))).partition(|&&(p, q)| {
            other.contains(&(p, q)) || !other_tris.iter().any(|t| flat.holds(t, flat.middle(p, q), eps))
        })
    };
    let (mut edges_a, inside_b) = sort(&outline_a, &outline_b, &b);
    let (mut edges_b, inside_a) = sort(&outline_b, &outline_a, &a);
    edges_a.extend(inside_a);
    edges_b.extend(inside_b);

    // Edges that cross without a corner there: not something edges alone can solve
    let all: Vec<Edge> = edges_a.iter().chain(&edges_b).copied().collect();
    let crossing = (0..all.len()).any(|i| (i + 1..all.len()).any(|j| flat.cross(all[i], all[j], eps)));
    if crossing {
        return None;
    }
    Some((fill(edges_a, 1.0, &corners, flat, eps)?, fill(edges_b, -1.0, &corners, flat, eps)?))
}

/// The directed edges around triangles. `None` when one is there more than once.
fn outline(tris: &[Tri]) -> Option<BTreeSet<Edge>> {
    let edges: Vec<Edge> = tris.iter().flat_map(|t| [(t[0], t[1]), (t[1], t[2]), (t[2], t[0])]).collect();
    let once: BTreeSet<Edge> = edges.iter().copied().collect();
    (once.len() == edges.len()).then(|| once.iter().filter(|&&(p, q)| !once.contains(&(q, p))).copied().collect())
}

/// Triangles within edges that have the face on their left, seen from the side it looks to: `side`
/// is 1 for that of the plane's normal and -1 for the other. `None` when the triangles that come out
/// do not have exactly these edges around them.
fn fill(edges: Vec<Edge>, side: Real, corners: &[usize], flat: &Flat, eps: Real) -> Option<Vec<Tri>> {
    if edges.is_empty() {
        return Some(Vec::new());
    }
    let loops = loops(&edges, side, flat)?;
    let areas: Vec<Real> = loops.iter().map(|l| flat.area(l) * side).collect();
    let outers: Vec<usize> = (0..loops.len()).filter(|&i| areas[i] > 0.0).collect();
    let mut holes: HashMap<usize, Vec<usize>> = HashMap::new();
    for h in (0..loops.len()).filter(|&i| areas[i] <= 0.0) {
        let at = flat.middle(loops[h][0], loops[h][1]);
        let around = outers.iter().filter(|&&o| flat.around(&loops[o], at)).min_by(|&&x, &&y| areas[x].total_cmp(&areas[y]))?;
        holes.entry(*around).or_default().push(h);
    }

    let index: HashMap<[u64; 3], usize> = edges.iter().map(|&(p, _)| (bits(&flat.positions[p]), p)).collect();
    let normal = flat.normal * side;
    let ring = |l: &[usize]| l.iter().map(|&i| Vertex::new(flat.positions[i], normal)).collect::<Vec<_>>();
    let mut tris: Vec<Tri> = Vec::new();
    for o in outers {
        let inner = holes.get(&o).into_iter().flatten().map(|&h| ring(&loops[h])).collect();
        let face: Polygon<()> = Polygon::new_with_holes(ring(&loops[o]), inner, None);
        for t in face.triangulate() {
            let at = |k: usize| index.get(&bits(&t[k].position)).copied();
            let tri = [at(0)?, at(1)?, at(2)?];
            let turned = flat.area(&tri) * side < 0.0;
            tris.push(if turned { [tri[0], tri[2], tri[1]] } else { tri });
        }
    }
    let tris = split_at(&tris, corners, flat.positions, eps);
    (outline(&tris)? == edges.into_iter().collect()).then_some(tris)
}

fn bits(p: &Point3<Real>) -> [u64; 3] {
    // + 0.0: a zero has two spellings
    [p.x, p.y, p.z].map(|v| ((v + 0.0) as f64).to_bits())
}

/// The loops of directed edges. Where several leave a corner, the one that keeps to the same part
/// of the face: the sharpest turn to the left.
fn loops(edges: &[Edge], side: Real, flat: &Flat) -> Option<Vec<Vec<usize>>> {
    let mut next: HashMap<usize, Vec<usize>> = HashMap::new();
    edges.iter().for_each(|&(p, q)| next.entry(p).or_default().push(q));
    let mut all = Vec::new();
    for &(start, second) in edges {
        let Some(at) = next.get(&start).and_then(|out| out.iter().position(|&q| q == second)) else {
            continue; // already in a loop
        };
        next.get_mut(&start)?.swap_remove(at);
        let mut walk = vec![start, second];
        while walk[walk.len() - 1] != start {
            let (before, here) = (walk[walk.len() - 2], walk[walk.len() - 1]);
            let out = next.get(&here)?;
            let turn = |q: usize| flat.turn(before, here, q) * side;
            let i = (0..out.len()).max_by(|&i, &j| turn(out[i]).total_cmp(&turn(out[j])))?;
            walk.push(next.get_mut(&here)?.swap_remove(i));
        }
        walk.pop();
        if walk.len() < 3 {
            return None;
        }
        all.push(walk);
    }
    Some(all)
}

/// Triangles with a corner added wherever one of `corners` lies on their edges.
fn split_at(tris: &[Tri], corners: &[usize], positions: &[Point3<Real>], eps: Real) -> Vec<Tri> {
    let on_edge = |p: usize, q: usize, c: usize| {
        let (a, along, to) = (positions[p], positions[q] - positions[p], positions[c] - positions[p]);
        let length = along.norm();
        let at = to.dot(&along) / length;
        at > eps && at < length - eps && (positions[c] - (a + along * (at / length))).norm() < eps
    };
    let mut todo = tris.to_vec();
    let mut done = Vec::with_capacity(tris.len());
    while let Some(t) = todo.pop() {
        let low = |k: usize| t.iter().map(|&i| positions[i][k]).fold(Real::MAX, Real::min) - eps;
        let high = |k: usize| t.iter().map(|&i| positions[i][k]).fold(Real::MIN, Real::max) + eps;
        let (low, high) = ([low(0), low(1), low(2)], [high(0), high(1), high(2)]);
        let split = corners
            .iter()
            .filter(|&&c| !t.contains(&c) && (0..3).all(|k| positions[c][k] >= low[k] && positions[c][k] <= high[k]))
            .find_map(|&c| (0..3).find(|&k| on_edge(t[k], t[(k + 1) % 3], c)).map(|k| (c, k)));
        match split {
            Some((c, k)) => todo.extend([[t[k], c, t[(k + 2) % 3]], [c, t[(k + 1) % 3], t[(k + 2) % 3]]]),
            None => done.push(t),
        }
    }
    done
}

/// How far two rectangles are apart: below zero is how much they overlap.
fn apart(a: &[Real; 4], b: &[Real; 4]) -> Real {
    (a[0] - b[2]).max(b[0] - a[2]).max(a[1] - b[3]).max(b[1] - a[3])
}

/// The plane as a drawing: corners in 2D, seen against its normal.
struct Flat<'a> {
    normal: Vector3<Real>,
    x: Vector3<Real>,
    y: Vector3<Real>,
    positions: &'a [Point3<Real>],
}

impl<'a> Flat<'a> {
    fn new(normal: &Vector3<Real>, positions: &'a [Point3<Real>]) -> Self {
        let off = if normal.x.abs() < 0.7 { Vector3::x() } else { Vector3::y() };
        let x = off.cross(normal).normalize();
        Flat { normal: *normal, x, y: normal.cross(&x), positions }
    }

    fn at(&self, i: usize) -> [Real; 2] {
        let p = &self.positions[i].coords;
        [p.dot(&self.x), p.dot(&self.y)]
    }

    fn middle(&self, i: usize, j: usize) -> [Real; 2] {
        let (a, b) = (self.at(i), self.at(j));
        [(a[0] + b[0]) / 2.0, (a[1] + b[1]) / 2.0]
    }

    fn bounds(&self, tris: &[Tri]) -> [Real; 4] {
        tris.iter().flatten().map(|&i| self.at(i)).fold([Real::MAX, Real::MAX, Real::MIN, Real::MIN], |b, p| {
            [b[0].min(p[0]), b[1].min(p[1]), b[2].max(p[0]), b[3].max(p[1])]
        })
    }

    fn area(&self, ring: &[usize]) -> Real {
        let o = self.at(ring[0]);
        (1..ring.len() - 1).map(|i| cross2(o, self.at(ring[i]), self.at(ring[i + 1]))).sum::<Real>() / 2.0
    }

    /// The turn at `here`, from -π to π, to the left above zero.
    fn turn(&self, before: usize, here: usize, after: usize) -> Real {
        let (a, b, c) = (self.at(before), self.at(here), self.at(after));
        let (d, e) = ([b[0] - a[0], b[1] - a[1]], [c[0] - b[0], c[1] - b[1]]);
        (d[0] * e[1] - d[1] * e[0]).atan2(d[0] * e[0] + d[1] * e[1])
    }

    /// The point is in the triangle, or on its edge.
    fn holds(&self, t: &Tri, p: [Real; 2], eps: Real) -> bool {
        let c = t.map(|i| self.at(i));
        let side = if cross2(c[0], c[1], c[2]) < 0.0 { -1.0 } else { 1.0 };
        (0..3).all(|k| side * distance(c[k], c[(k + 1) % 3], p) > -eps)
    }

    /// The point is within the ring (by the crossings of a line from it).
    fn around(&self, ring: &[usize], p: [Real; 2]) -> bool {
        (0..ring.len())
            .filter(|&i| {
                let (a, b) = (self.at(ring[i]), self.at(ring[(i + 1) % ring.len()]));
                (a[1] > p[1]) != (b[1] > p[1]) && p[0] < a[0] + (p[1] - a[1]) / (b[1] - a[1]) * (b[0] - a[0])
            })
            .count()
            % 2
            == 1
    }

    /// Two triangles share more than an edge or a corner: no edge of either keeps them apart.
    fn overlap(&self, s: &Tri, t: &Tri, eps: Real) -> bool {
        let (s, t) = (s.map(|i| self.at(i)), t.map(|i| self.at(i)));
        let splits = |a: &[[Real; 2]; 3], b: &[[Real; 2]; 3]| {
            let side = if cross2(a[0], a[1], a[2]) < 0.0 { -1.0 } else { 1.0 };
            (0..3).any(|k| b.iter().all(|&p| side * distance(a[k], a[(k + 1) % 3], p) < eps))
        };
        !splits(&s, &t) && !splits(&t, &s)
    }

    /// Two edges cross somewhere between their ends.
    fn cross(&self, e: Edge, f: Edge, eps: Real) -> bool {
        let (a, b, c, d) = (self.at(e.0), self.at(e.1), self.at(f.0), self.at(f.1));
        let parts = |p, q, r, s| {
            let (u, v) = (distance(p, q, r), distance(p, q, s));
            (u > eps && v < -eps) || (u < -eps && v > eps)
        };
        parts(a, b, c, d) && parts(c, d, a, b)
    }
}

fn cross2(a: [Real; 2], b: [Real; 2], c: [Real; 2]) -> Real {
    (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
}

/// How far a point is to the left of the line from `a` to `b`.
fn distance(a: [Real; 2], b: [Real; 2], p: [Real; 2]) -> Real {
    cross2(a, b, p) / ((b[0] - a[0]).powi(2) + (b[1] - a[1]).powi(2)).sqrt().max(Real::EPSILON)
}

#[cfg(test)]
mod tests {
    use crate::csg::CSG;
    use crate::mesh::Mesh;
    use crate::polygon::Polygon;
    use crate::vertex::Vertex;
    use nalgebra::{Point3, Vector3};

    /// A flat ring carried along `v`; `v` points to the side from which the ring runs counterclockwise.
    fn prism(ring: &[Vector3<f64>], v: Vector3<f64>) -> Mesh<()> {
        let face = |points: Vec<Vector3<f64>>| {
            let n = (points[1] - points[0]).cross(&(points[2] - points[1])).normalize();
            Polygon::new(points.into_iter().map(|p| Vertex::new(Point3::from(p), n)).collect(), None)
        };
        let sides = (0..ring.len()).map(|i| {
            let (p, q) = (ring[i], ring[(i + 1) % ring.len()]);
            face(vec![p, q, q + v, p + v])
        });
        let ends = [ring.iter().rev().copied().collect(), ring.iter().map(|p| p + v).collect()].map(face);
        let mesh = Mesh::from_polygons(&sides.chain(ends).collect::<Vec<_>>(), None);
        assert!(mesh.is_manifold() && volume(&mesh) > 0.0);
        mesh
    }

    fn volume(m: &Mesh<()>) -> f64 {
        m.polygons
            .iter()
            .flat_map(|p| p.triangulate())
            .map(|t| t[0].position.coords.dot(&t[1].position.coords.cross(&t[2].position.coords)) / 6.0)
            .sum()
    }

    /// A box around `at` with half sizes along `x`, `y` and their cross product.
    fn block(at: Vector3<f64>, x: Vector3<f64>, y: Vector3<f64>, half: [f64; 3]) -> Mesh<()> {
        let z = x.cross(&y);
        let (dx, dy, dz) = (x * half[0], y * half[1], z * half[2]);
        prism(&[at - dx - dy - dz, at + dx - dy - dz, at + dx + dy - dz, at - dx + dy - dz], dz * 2.0)
    }

    /// The same solid cut in the same plane from both ends of a beam: its end first, then a slot of
    /// half the width whose side is that end. In any order, at any angle.
    #[test]
    fn a_slot_flush_with_a_slanted_end() {
        let y = Vector3::y();
        let orders = [[0, 1, 2, 3], [0, 2, 1, 3], [2, 3, 0, 1], [2, 0, 3, 1], [1, 3, 0, 2]];
        (20..=70).for_each(|deg| {
            let (s, c) = (deg as f64).to_radians().sin_cos();
            let across = |d: f64| Vector3::new(d * s, 0.0, c);
            // cut off all beyond the plane at 60 from (1000, 0), square to `across`
            let end = |d: f64| block(Vector3::x() * d * 1000.0 + across(d) * 5060.0, across(d), y, [5000.0; 3]);
            let slot = |d: f64| block(Vector3::x() * d * 1000.0 - y * 150.0, across(d), y, [60.0, 150.0, 800.0]);
            let cutters = [end(-1.0), end(1.0), slot(-1.0), slot(1.0)];
            let reach = 1000.0 + (60.0 + 60.0 * c) / s;
            orders.iter().for_each(|order| {
                let beam = block(Vector3::zeros(), Vector3::x(), y, [reach, 30.0, 60.0]);
                let done = order.iter().fold(beam, |b, &i| {
                    let next = b.difference(&cutters[i]).reconstruct_ngons();
                    assert!(next.is_manifold(), "open at {deg} degrees, order {order:?}, cut {i}");
                    next
                });
                assert!((volume(&done) - 14_400_000.0).abs() < 1.0, "{} at {deg} degrees, order {order:?}", volume(&done));
                assert_eq!(done.polygons.len(), 10, "at {deg} degrees, order {order:?}");
            });
        });
    }

    /// A pocket down to exactly the far side of a turned plate is a hole: the skin of nothing that
    /// rounding leaves over it goes, and the face around it gets a hole.
    #[test]
    fn a_pocket_down_to_the_far_side() {
        (1..90).for_each(|deg| {
            let (s, c) = (deg as f64).to_radians().sin_cos();
            let (x, z) = (Vector3::new(c, 0.0, -s), Vector3::new(s, 0.0, c));
            let plate = block(z * 700.3, x, Vector3::y(), [500.0, 400.0, 20.0]);
            // from 100 above the plate to its underside, at two places
            let pocket = |at: f64| block(x * at + z * (700.3 + 40.0), x, Vector3::y(), [100.0, 50.0, 60.0]);
            let done = [-250.0, 250.0].iter().fold(plate, |p, &at| p.difference(&pocket(at)).reconstruct_ngons());
            assert!(done.is_manifold(), "open at {deg} degrees");
            assert!((volume(&done) - (1000.0 * 800.0 - 2.0 * 200.0 * 100.0) * 40.0).abs() < 1.0, "volume at {deg} degrees");
            let under = done.polygons.iter().filter(|p| p.plane.normal().dot(&z) < -0.9);
            let area: f64 = under.flat_map(|p| p.triangulate())
                .map(|t| (t[1].position - t[0].position).cross(&(t[2].position - t[0].position)).norm() / 2.0)
                .sum();
            let over = done.polygons.iter().filter(|p| p.plane.normal().dot(&z) > 0.9 && (p.plane.offset() - 680.3).abs() < 1.0).count();
            assert!((area - 760_000.0).abs() < 1.0 && over == 0, "a skin is left at {deg} degrees: {area}, {over}");
        });
    }

    /// Faces of a stair look in opposite directions in one plane without lying against each other.
    #[test]
    fn faces_that_only_touch_stay() {
        let (x, y) = (Vector3::x(), Vector3::y());
        let half = [50.0; 3];
        let two = block(Vector3::zeros(), x, y, half).union(&block(Vector3::new(100.0, 0.0, 100.0), x, y, half));
        let done = two.reconstruct_ngons();
        assert!((volume(&done) - 2e6).abs() < 1.0);
        assert_eq!(done.polygons.len(), 12);
    }
}
