//! Sweeps along a path of points, and the helix as such a path.
//!
//! A sweep carries a profile **rigidly** from frame to frame along the path: the profile is
//! expressed in the first frame (all three coordinates kept) and placed again in every next
//! frame. It does not have to lie perpendicular to the path, which is what makes an axial
//! thread profile exact (brep's `BRepOffsetAPI_MakePipeShell` with `WithContact = false`).
//!
//! Two ways to build the frames:
//!
//! * **Parallel transport** (no `up`): the frame turns with the tangent by the smallest
//!   rotation. On a helix it slowly twists around the path.
//! * **Fixed `up`** (OCC's binormal mode): every frame is built from the tangent and one fixed
//!   direction. With `up` along a helix axis the profile stays in its axial plane.

use crate::csg::CSG;
use crate::float_types::{Real, tolerance};
use crate::hcurve::{self, TessQuality};
use crate::mesh::Mesh;
use crate::polygon::Polygon;
use crate::sketch::Sketch;
use crate::spacecurve::SpaceCurve;
use crate::vertex::Vertex;
use nalgebra::{Isometry3, Matrix3, Point3, Rotation3, Translation3, UnitQuaternion, Vector3};
use std::fmt::Debug;

/// Points along a helix: the tessellation of [`SpaceCurve::helix`], which has the geometry.
///
/// `per_turn` points per turn (at least 8), evenly spaced in angle; first and last included.
pub fn helix_points(
    radius: Real,
    height: Real,
    angle: Real,
    pivot: Point3<Real>,
    direction: Vector3<Real>,
    lefthand: bool,
    cone_semi_angle: Option<Real>,
    per_turn: usize,
) -> Vec<Point3<Real>>
{
    let quality = TessQuality { segments_per_turn: per_turn as f64, ..hcurve::quality() };
    match SpaceCurve::helix(radius, height, angle, pivot, direction, lefthand, cone_semi_angle)
    {
        Ok(helix) => helix.tessellate(&quality),
        // No turn and no height: only the start point.
        Err(_) => vec![pivot + ax2_x_direction(&direction) * radius],
    }
}

/// The X direction OCC's `gp_Ax2(P, V)` picks for a main direction `V`: perpendicular to it,
/// with one coordinate zero, so that +Z gives +X.
pub fn ax2_x_direction(v: &Vector3<Real>) -> Vector3<Real>
{
    let (a, b, c) = (v.x, v.y, v.z);
    let (aa, ba, ca) = (a.abs(), b.abs(), c.abs());
    let d = if ba <= aa && ba <= ca
    {
        if aa > ca { Vector3::new(-c, 0.0, a) } else { Vector3::new(c, 0.0, -a) }
    }
    else if aa <= ba && aa <= ca
    {
        if ba > ca { Vector3::new(0.0, -c, b) } else { Vector3::new(0.0, c, -b) }
    }
    else if aa > ba { Vector3::new(-b, a, 0.0) } else { Vector3::new(b, -a, 0.0) };
    d.normalize()
}

/// Whether a path ends where it starts: a closed path gets no caps.
pub fn path_is_closed(path: &[Point3<Real>]) -> bool
{
    path.len() > 2 && (path[0] - path[path.len() - 1]).norm() < tolerance()
}

/// One frame per path point; the frame's +Z is the tangent there.
pub fn sweep_frames(path: &[Point3<Real>], up: Option<Vector3<Real>>) -> Vec<Isometry3<Real>>
{
    match up.filter(|u| u.norm() > tolerance())
    {
        Some(up) => binormal_frames(path, &up.normalize()),
        None => transported_frames(path),
    }
}

/// Parallel transport, as `Sketch::sweep` has always done: the outgoing segment is the tangent
/// (the incoming one at the end of an open path) and the frame turns by the smallest rotation.
fn transported_frames(path: &[Point3<Real>]) -> Vec<Isometry3<Real>>
{
    let n = path.len();
    if n < 2
    {
        return Vec::new();
    }
    let closed = path_is_closed(path);
    let first = (path[1] - path[0]).normalize();
    let first = if first.norm_squared() < tolerance() * tolerance() { Vector3::z() } else { first };
    let start = Rotation3::rotation_between(&Vector3::z(), &first).unwrap_or_else(Rotation3::identity);
    let mut frames = vec![frame(&path[0], start)];
    (1..n).fold((first, start), |(dir_prev, orientation), i| {
        let dir = if i == n - 1 && !closed
        {
            (path[i] - path[i - 1]).normalize()
        }
        else
        {
            (path[(i + 1) % n] - path[i]).normalize()
        };
        let dir = if dir.norm_squared() < tolerance() * tolerance() { dir_prev } else { dir };
        let turn = Rotation3::rotation_between(&dir_prev, &dir).unwrap_or_else(Rotation3::identity);
        let orientation = turn * orientation;
        frames.push(frame(&path[i], orientation));
        (dir, orientation)
    });
    frames
}

/// Frames from the tangent and one fixed `up` (unit): x = up × t, y = t × x.
///
/// Tangents inside the path are central differences, which on a helix are exact. At the ends
/// of an open path the neighbouring tangent is mirrored by the helix's own half-turn symmetry,
/// about `up × chord`: exact on a helix about `up`, and a close estimate on other paths.
/// Where `up` runs along the tangent the previous frame's x is kept.
fn binormal_frames(path: &[Point3<Real>], up: &Vector3<Real>) -> Vec<Isometry3<Real>>
{
    let n = path.len();
    if n < 2
    {
        return Vec::new();
    }
    let closed = path_is_closed(path);
    let chord = |i: usize, j: usize| (path[j] - path[i]).normalize();
    let tangents: Vec<Vector3<Real>> = (0..n)
        .map(|i| {
            if closed
            {
                let prev = if i == 0 { n - 2 } else { i - 1 };
                let next = if i == n - 1 { 1 } else { i + 1 };
                chord(prev, next)
            }
            else if n == 2
            {
                chord(0, 1)
            }
            else if i == 0
            {
                mirror_tangent(&chord(0, 2), &chord(0, 1), up)
            }
            else if i == n - 1
            {
                mirror_tangent(&chord(n - 3, n - 1), &chord(n - 2, n - 1), up)
            }
            else
            {
                chord(i - 1, i + 1)
            }
        })
        .collect();
    let start_x = ax2_x_direction(&tangents[0]);
    tangents
        .iter()
        .zip(path)
        .scan(start_x, |x_prev, (t, p)| {
            let x = up.cross(t);
            let x = if x.norm() > tolerance() { x.normalize() } else { *x_prev };
            *x_prev = x;
            let y = t.cross(&x);
            Some(frame(p, Rotation3::from_matrix_unchecked(Matrix3::from_columns(&[x, y, *t]))))
        })
        .collect()
}

/// The tangent at one end of a chord from the tangent at the other end: a half turn about
/// `up × chord`, the symmetry axis of a helix about `up` halfway along that chord.
fn mirror_tangent(neighbour: &Vector3<Real>, chord: &Vector3<Real>, up: &Vector3<Real>) -> Vector3<Real>
{
    let axis = up.cross(chord);
    if axis.norm() < tolerance()
    {
        return *chord;
    }
    let axis = axis.normalize();
    (neighbour - axis * (2.0 * neighbour.dot(&axis))).normalize()
}

fn frame(origin: &Point3<Real>, rotation: Rotation3<Real>) -> Isometry3<Real>
{
    Isometry3::from_parts(Translation3::from(origin.coords), UnitQuaternion::from_rotation_matrix(&rotation))
}

/// Walls (and caps) of a sweep from rings and cap triangles in the first frame's coordinates.
///
/// Each ring is closed (first point repeated last) unless `open_rings`; the exterior runs
/// counter-clockwise about the frame's +Z, holes the other way. Caps are triangles
/// counter-clockwise about +Z; the start cap is laid reversed. A closed path gets no caps.
pub fn sweep_rings<S: Clone + Debug + Send + Sync>(
    rings: &[Vec<Point3<Real>>],
    caps: &[[Point3<Real>; 3]],
    frames: &[Isometry3<Real>],
    closed_path: bool,
    metadata: Option<S>,
) -> Mesh<S>
{
    let n = frames.len();
    if n < 2
    {
        return Mesh::new();
    }
    let tri = |a: Point3<Real>, b: Point3<Real>, c: Point3<Real>| {
        Polygon::new(
            vec![Vertex::new(a, Vector3::zeros()), Vertex::new(b, Vector3::zeros()), Vertex::new(c, Vector3::zeros())],
            metadata.clone(),
        )
    };
    let steps = if closed_path { n } else { n - 1 };
    let walls = rings.iter().filter(|r| r.len() >= 2).flat_map(|ring| {
        let slices: Vec<Vec<Point3<Real>>> =
            frames.iter().map(|f| ring.iter().map(|p| f * p).collect()).collect();
        (0..steps).flat_map(move |i| {
            let (a, b) = (&slices[i], &slices[(i + 1) % n]);
            (0..ring.len() - 1)
                .flat_map(|k| [[a[k], a[k + 1], b[k + 1]], [a[k], b[k + 1], b[k]]])
                .collect::<Vec<_>>()
        })
    });
    let ends = if closed_path { Vec::new() } else { caps.to_vec() };
    let place = |f: &Isometry3<Real>, t: &[Point3<Real>; 3]| [f * t[0], f * t[1], f * t[2]];
    let start = ends.iter().map(|t| {
        let [a, b, c] = place(&frames[0], t);
        [c, b, a]
    });
    let end = ends.iter().map(|t| place(&frames[n - 1], t));
    let polygons: Vec<Polygon<S>> =
        walls.chain(start).chain(end).map(|[a, b, c]| tri(a, b, c)).collect();
    // Every vertex gets its face's normal (flat shading): with zero normals a viewer shades
    // the solid as if it had no surface.
    let mut mesh = Mesh::from_polygons(&polygons, metadata);
    mesh.renormalize();
    mesh
}

/// Sweep a profile in world space rigidly along `path`, as brep's `sweep()` does.
///
/// * `rings`: the exterior first, then the holes; a repeated first point at the end is
///   dropped. A closed profile is planar.
/// * `closed_profile = false` sweeps the exterior as an open line: walls only, no holes.
/// * `solid`: cap both ends (an open path only).
/// * `auto_rotate`: without `up`, first turn the profile about its centre so its normal lies
///   along the tangent at the path's start (brep's `WithCorrection`). With `up` it changes
///   nothing, also on brep.
pub fn sweep_profile<S: Clone + Debug + Send + Sync>(
    rings: &[Vec<Point3<Real>>],
    closed_profile: bool,
    path: &[Point3<Real>],
    up: Option<Vector3<Real>>,
    solid: bool,
    auto_rotate: bool,
    metadata: Option<S>,
) -> Mesh<S>
{
    sweep_profile_frames(rings, closed_profile, &sweep_frames(path, up), path_is_closed(path), up.is_some(), solid, auto_rotate, metadata)
}

/// [`sweep_profile`] along a curve instead of points: the frames are the curve's own
/// ([`SpaceCurve::frames`]), from its exact tangents, one per point of its tessellation.
pub fn sweep_profile_on_curve<S: Clone + Debug + Send + Sync>(
    rings: &[Vec<Point3<Real>>],
    closed_profile: bool,
    path: &SpaceCurve,
    quality: &TessQuality,
    up: Option<Vector3<Real>>,
    solid: bool,
    auto_rotate: bool,
    metadata: Option<S>,
) -> Mesh<S>
{
    sweep_profile_frames(rings, closed_profile, &path.frames(quality, up), path.closed(), up.is_some(), solid, auto_rotate, metadata)
}

/// The sweep of [`sweep_profile`] over frames that are already there. `fixed_up` says they
/// were built from one direction, which leaves `auto_rotate` without effect.
#[allow(clippy::too_many_arguments)]
fn sweep_profile_frames<S: Clone + Debug + Send + Sync>(
    rings: &[Vec<Point3<Real>>],
    closed_profile: bool,
    frames: &[Isometry3<Real>],
    closed_path: bool,
    fixed_up: bool,
    solid: bool,
    auto_rotate: bool,
    metadata: Option<S>,
) -> Mesh<S>
{
    let rings: Vec<Vec<Point3<Real>>> = rings
        .iter()
        .map(|r| match (r.first(), r.last())
        {
            (Some(a), Some(b)) if r.len() > 2 && (a - b).norm() < tolerance() => r[..r.len() - 1].to_vec(),
            _ => r.clone(),
        })
        .collect();
    let Some(exterior) = rings.first().filter(|r| r.len() >= 2)
    else
    {
        return Mesh::new();
    };
    if frames.len() < 2
    {
        return Mesh::new();
    }
    let tangent = frames[0].rotation * Vector3::z();
    let to_local = |p: &Point3<Real>| frames[0].inverse_transform_point(p);
    if !closed_profile || exterior.len() < 3
    {
        let line: Vec<Point3<Real>> = exterior.iter().map(to_local).collect();
        return sweep_rings(&[line], &[], frames, closed_path, metadata);
    }

    let centre = Point3::from(exterior.iter().map(|p| p.coords).sum::<Vector3<Real>>() / exterior.len() as Real);
    let normal = newell_normal(exterior);
    let along = if normal.dot(&tangent) < 0.0 { -normal } else { normal };
    let turn = if auto_rotate && !fixed_up
    {
        Rotation3::rotation_between(&along, &tangent).unwrap_or_else(Rotation3::identity)
    }
    else
    {
        Rotation3::identity()
    };
    let n = turn * along;
    // A basis in the profile's plane, counter-clockwise about n (along the start tangent).
    let u = ax2_x_direction(&n);
    let v = n.cross(&u);
    let flat = |ring: &Vec<Point3<Real>>| -> Vec<[Real; 2]> {
        ring.iter()
            .map(|p| {
                let d = turn * (p - centre);
                [d.dot(&u), d.dot(&v)]
            })
            .collect()
    };
    let orient = |mut ring: Vec<[Real; 2]>, ccw: bool| {
        if (signed_area(&ring) > 0.0) != ccw
        {
            ring.reverse();
        }
        ring.push(ring[0]);
        ring
    };
    let outer = orient(flat(exterior), true);
    let holes: Vec<Vec<[Real; 2]>> =
        rings[1..].iter().filter(|r| r.len() >= 3).map(|r| orient(flat(r), false)).collect();
    let lift = |q: [Real; 2]| to_local(&(centre + u * q[0] + v * q[1]));
    let local_rings: Vec<Vec<Point3<Real>>> =
        std::iter::once(&outer).chain(&holes).map(|r| r.iter().map(|q| lift(*q)).collect()).collect();
    let caps: Vec<[Point3<Real>; 3]> = if solid
    {
        let hole_refs: Vec<&[[Real; 2]]> = holes.iter().map(|h| &h[..]).collect();
        Sketch::<()>::triangulate_with_holes(&outer, &hole_refs)
            .iter()
            .map(|t| {
                let [a, b, c] = t.map(|p| [p.x, p.y]);
                let ccw = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]) >= 0.0;
                let [a, b, c] = if ccw { [a, b, c] } else { [a, c, b] };
                [lift(a), lift(b), lift(c)]
            })
            .collect()
    }
    else
    {
        Vec::new()
    };
    sweep_rings(&local_rings, &caps, frames, closed_path, metadata)
}

fn newell_normal(ring: &[Point3<Real>]) -> Vector3<Real>
{
    let n: Vector3<Real> = (0..ring.len())
        .map(|i| {
            let (a, b) = (ring[i], ring[(i + 1) % ring.len()]);
            Vector3::new((a.y - b.y) * (a.z + b.z), (a.z - b.z) * (a.x + b.x), (a.x - b.x) * (a.y + b.y))
        })
        .sum();
    if n.norm() > tolerance() { n.normalize() } else { Vector3::z() }
}

fn signed_area(ring: &[[Real; 2]]) -> Real
{
    0.5 * (0..ring.len())
        .map(|i| {
            let (a, b) = (ring[i], ring[(i + 1) % ring.len()]);
            a[0] * b[1] - b[0] * a[1]
        })
        .sum::<Real>()
}

#[cfg(test)]
mod tests
{
    use super::*;

    const PI: Real = std::f64::consts::PI as Real;

    fn close(a: &Point3<Real>, b: &Point3<Real>, tol: Real) -> bool
    {
        (a - b).norm() < tol
    }

    /// Signed volume from the triangles: positive when the faces point outward.
    fn volume<S: Clone + Debug + Send + Sync>(mesh: &Mesh<S>) -> Real
    {
        mesh.polygons
            .iter()
            .flat_map(|p| (1..p.vertices.len() - 1).map(move |i| (p.vertices[0].position, p.vertices[i].position, p.vertices[i + 1].position)))
            .map(|(a, b, c)| a.coords.dot(&b.coords.cross(&c.coords)) / 6.0)
            .sum()
    }

    fn tooth() -> Vec<Point3<Real>>
    {
        vec![Point3::new(4.1, 0.0, -0.7), Point3::new(5.0, 0.0, 0.0), Point3::new(4.1, 0.0, 0.7)]
    }

    #[test]
    fn ax2_picks_occ_x_direction()
    {
        assert!((ax2_x_direction(&Vector3::z()) - Vector3::x()).norm() < 1e-12);
        let x = ax2_x_direction(&Vector3::new(1.0, 2.0, 3.0).normalize());
        assert!(x.dot(&Vector3::new(1.0, 2.0, 3.0)).abs() < 1e-12);
        // A is the smallest coordinate and B <= C: D = (0, C, -B)
        assert!((x - Vector3::new(0.0, 3.0, -2.0).normalize()).norm() < 1e-12);
    }

    #[test]
    fn helix_start_end_length()
    {
        let pts = helix_points(5.0, 15.0, 3600.0, Point3::origin(), Vector3::z(), false, None, 64);
        assert!(close(&pts[0], &Point3::new(5.0, 0.0, 0.0), 1e-12));
        assert!(close(&pts[pts.len() - 1], &Point3::new(5.0, 0.0, 15.0), 1e-9));
        assert_eq!(pts.len(), 641);
        let length: Real = pts.windows(2).map(|w| (w[1] - w[0]).norm()).sum();
        let exact = 10.0 * ((2.0 * PI * 5.0).powi(2) + 1.5f64.powi(2)).sqrt();
        assert!((length - exact).abs() / exact < 1e-3);
        // right hand: a quarter turn goes to +Y
        assert!(pts[16].y > 4.99);
    }

    #[test]
    fn helix_left_hand_and_direction()
    {
        let left = helix_points(5.0, 15.0, 360.0, Point3::origin(), Vector3::z(), true, None, 16);
        assert!(left[4].y < -4.99);
        let along_x = helix_points(2.0, 4.0, 360.0, Point3::new(1.0, 1.0, 1.0), Vector3::x(), false, None, 16);
        let x = ax2_x_direction(&Vector3::x());
        assert!(close(&along_x[0], &(Point3::new(1.0, 1.0, 1.0) + x * 2.0), 1e-12));
        assert!(close(&along_x[along_x.len() - 1], &(Point3::new(5.0, 1.0, 1.0) + x * 2.0), 1e-9));
    }

    #[test]
    fn helix_on_a_cone_rises_cos_alpha()
    {
        let pts = helix_points(5.0, 15.0, 3600.0, Point3::origin(), Vector3::z(), false, Some(80.0), 16);
        let end = pts[pts.len() - 1];
        let a = 80.0f64.to_radians();
        assert!((end.z - 15.0 * a.cos()).abs() < 1e-9);
        assert!((end.x - (5.0 + 15.0 * a.sin())).abs() < 1e-9);
    }

    #[test]
    fn straight_sweep_equals_extrude()
    {
        let square = vec![
            Point3::new(0.0, 0.0, 0.0),
            Point3::new(2.0, 0.0, 0.0),
            Point3::new(2.0, 3.0, 0.0),
            Point3::new(0.0, 3.0, 0.0),
        ];
        let path = [Point3::new(1.0, 1.0, 0.0), Point3::new(1.0, 1.0, 5.0)];
        let mut closed = square.clone();
        closed.push(square[0]);
        let mesh: Mesh<()> = sweep_profile(&[closed], true, &path, None, true, true, None);
        assert_eq!(mesh.polygons.len(), 4 * 2 + 2 * 2);
        let vol = volume(&mesh);
        assert!((vol - 30.0).abs() < 1e-9, "volume {vol}");
        let bb = mesh.bounding_box();
        assert!(close(&bb.mins, &Point3::new(0.0, 0.0, 0.0), 1e-9));
        assert!(close(&bb.maxs, &Point3::new(2.0, 3.0, 5.0), 1e-9));
    }

    #[test]
    fn thread_with_up_has_no_drift()
    {
        let path = helix_points(5.0, 15.0, 3600.0, Point3::origin(), Vector3::z(), false, None, 32);
        let frames = sweep_frames(&path, Some(Vector3::z()));
        let profile = tooth();
        let carried: Vec<Vec<Point3<Real>>> = frames
            .iter()
            .map(|f| profile.iter().map(|p| f * frames[0].inverse_transform_point(p)).collect())
            .collect();
        // every ring stays in its axial plane: its tangential coordinate is 0
        carried.iter().zip(&path).for_each(|(ring, p)| {
            let radial = Vector3::new(p.x, p.y, 0.0).normalize();
            let tangential = Vector3::z().cross(&radial);
            ring.iter().for_each(|q| assert!(q.coords.dot(&tangential).abs() < 1e-9));
        });
        // the last ring is the first, 15 higher
        carried[carried.len() - 1].iter().zip(&profile).for_each(|(q, p)| {
            assert!(close(q, &(p + Vector3::new(0.0, 0.0, 15.0)), 1e-9));
        });
        let mesh: Mesh<()> = sweep_profile(&[profile], true, &path, Some(Vector3::z()), true, false, None);
        let vol = volume(&mesh);
        // Pappus with the axial profile, less the chordal loss of 32 points a turn
        let exact = 0.63 * 2.0 * PI * 4.4 * 10.0;
        assert!(vol > 0.98 * exact && vol < exact, "volume {vol}, exact {exact}");
        assert!(mesh.is_manifold());
        // flat normals, pointing outward (along the triangle's own winding)
        mesh.polygons.iter().for_each(|p| {
            let [a, b, c] = [p.vertices[0].position, p.vertices[1].position, p.vertices[2].position];
            let face = (b - a).cross(&(c - a));
            p.vertices.iter().for_each(|v| {
                assert!((v.normal.norm() - 1.0).abs() < 1e-9);
                assert!(v.normal.dot(&face) > 0.0);
            });
        });
    }

    #[test]
    fn thread_on_the_curve_itself()
    {
        // The same thread on the helix as a curve: frames from its exact tangents.
        let helix = SpaceCurve::helix(5.0, 15.0, 3600.0, Point3::origin(), Vector3::z(), false, None).unwrap();
        let quality = TessQuality { segments_per_turn: 32.0, ..TessQuality::default() };
        let on_curve: Mesh<()> =
            sweep_profile_on_curve(&[tooth()], true, &helix, &quality, Some(Vector3::z()), true, false, None);
        let path = helix_points(5.0, 15.0, 3600.0, Point3::origin(), Vector3::z(), false, None, 32);
        let on_points: Mesh<()> = sweep_profile(&[tooth()], true, &path, Some(Vector3::z()), true, false, None);
        assert_eq!(on_curve.polygons.len(), on_points.polygons.len());
        assert!((volume(&on_curve) - volume(&on_points)).abs() < 1e-6);
        assert!(on_curve.is_manifold());
        // Without `up` the frames turn as little as possible: the profile drifts round the path.
        let drifting: Mesh<()> = sweep_profile_on_curve(&[tooth()], true, &helix, &quality, None, true, false, None);
        assert!((volume(&drifting) - volume(&on_curve)).abs() > 1.0);
    }

    #[test]
    fn thread_without_up_drifts()
    {
        let path = helix_points(5.0, 15.0, 3600.0, Point3::origin(), Vector3::z(), false, None, 32);
        let frames = sweep_frames(&path, None);
        let last = &frames[frames.len() - 1];
        let p = tooth()[0];
        let q = last * frames[0].inverse_transform_point(&p);
        assert!((q - (p + Vector3::new(0.0, 0.0, 15.0))).norm() > 0.1);
    }

    #[test]
    fn sketch_sweep_unchanged_on_a_straight_path()
    {
        let sketch: Sketch<()> = Sketch::square(2.0, None);
        let mesh = sketch.sweep(&[Point3::origin(), Point3::new(0.0, 0.0, 4.0)]);
        let vol = volume(&mesh);
        assert!((vol - 16.0).abs() < 1e-9, "volume {vol}");
    }
}
