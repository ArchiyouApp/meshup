//! `Curve3DJs` — a **planar** 3D curve backed by the [`crate::hcurve`] hypercurve
//! engine (replacing `curvo`). A curve is a 3D plane/frame plus a 2D hypercurve
//! expressed in that frame's local XY coordinates. 3D points are projected into
//! local XY for exact planar operations, and results are lifted back to 3D.
//!
//! This is being built **alongside** the curvo-backed `NurbsCurve3DJs` while the
//! TypeScript `Curve` layer is migrated method-by-method.

use crate::float_types::Real;
use crate::hcurve;
use crate::spacecurve::{Seg, SpaceCurve};
use crate::wasm::point_js::Point3Js;
use crate::wasm::vector_js::Vector3Js;
use hypercurve::{
    BooleanOp, Contour2, Curve2, CurveFamily2, CurveGeometry2,
    CurvePath2, CurveString2, LineSeg2, Point2, Segment2, Similarity2,
};
use nalgebra::{Isometry3, Point3, Translation3, UnitQuaternion, Vector3};
use wasm_bindgen::prelude::*;

/// The tessellation profile for one call: the global one ([`hcurve::quality`], set from
/// TypeScript by `setQuality()`) unless the caller passed an explicit chord tolerance, which
/// is read as a *relative* sagitta and turned into the equivalent angular density.
fn tess_quality(tol: Option<f64>) -> hcurve::TessQuality
{
    match tol
    {
        Some(t) => hcurve::TessQuality::from_chord_tolerance(t),
        None => hcurve::quality(),
    }
}

/// Chord error for a **metric** polyline — one built to answer where something *is* or how
/// long it is, rather than to be looked at.
///
/// Three routes use it: **parameter inversion** on a [`Geom::Path`] (`pointAt`,
/// `paramAtLength`, `paramClosestToPoint`, and everything layered on them — `tangentAt`,
/// `Curve.distance`, `Curve.closestPoints`, `Curve.perpendicularPointTo`); the **intersection**
/// fallback, for a crossing that cannot be solved on exact geometry; and the **length** and
/// **area** of a span with no closed form.
///
/// Deliberately far finer than the display profile. That one sizes a polyline meant to be
/// *looked at*, where a chord under a pixel is indistinguishable from the curve and extra
/// vertices cost triangles in every downstream mesh. A metric polyline is the opposite trade:
/// it is transient, nothing downstream carries its vertex count, and its chord sagitta is a
/// floor under how wrong the answer can be. Tying it to the display dial would mean a
/// `split()` landing 0.1 units off on a circle of radius 100 because someone had asked for a
/// draft *preview*.
///
/// Line and arc geometry mostly sidesteps this: it inverts, measures and intersects in
/// closed form, and never builds a table.
const METRIC_CHORD: f64 = 1.0e-6;

/// A profile for a metric query. Note it does **not** inherit the *display* profile's per-span
/// ceiling — that ceiling exists to keep drawn geometry light, which is not this polyline's
/// problem, and a script asking for a draft preview has not asked for a `pointAt` that lands
/// in the wrong place.
///
/// It keeps a ceiling of its own, at the 512 the tolerance-only sampler used before there was
/// a profile. The tolerance route lands at 500 samples per span at [`METRIC_CHORD`] and is
/// unaffected; the cap only bites on a wide *arc* span inside an otherwise exact path, where
/// the turn-based count would ask for ~2200. Letting that through would have made `pointAt`
/// and `intersect` several times slower than they used to be on exactly the mixed paths that
/// are already the slow case, to move an answer that is a micron out.
fn metric_quality() -> hcurve::TessQuality
{
    hcurve::TessQuality {
        min_segments: 2,
        max_segments: 512,
        ..hcurve::TessQuality::from_chord_tolerance(METRIC_CHORD)
    }
}

/// A metric profile unless the caller named a tolerance of their own.
fn metric_quality_or(tol: Option<f64>) -> hcurve::TessQuality
{
    match tol
    {
        Some(t) => hcurve::TessQuality::from_chord_tolerance(t),
        None => metric_quality(),
    }
}

/// Error bound handed to hypercurve's *certified* Bezier parallel when offsetting an exact
/// path. Deliberately NOT the display profile's tolerance: this one is hypercurve's own,
/// read as an absolute bound on the parallel curve, and it decides whether the offset is
/// accepted at all — not how many points something is drawn with. Tying it to the display
/// dial would have quietly loosened every spline offset by the same factor a user coarsened
/// their preview by.
const PARALLEL_VERIFICATION_TOL: f64 = 1.0e-4;

/// How far a point may be off a plane and still count as lying in it, in model units. The same
/// bound as the one two ends meet within (see [`path_is_looped`]).
const SAME_PLANE_TOL: Real = 1.0e-7;

/// An orthonormal planar frame in 3D: `world = origin + x·u + y·v`.
#[derive(Clone, Debug)]
struct Frame
{
    origin: Point3<Real>,
    x: Vector3<Real>,
    y: Vector3<Real>,
    /// Plane normal — retained for future `getOnPlane`/`normal` bindings.
    #[allow(dead_code)]
    n: Vector3<Real>,
}

impl Frame
{
    /// Build a frame from a centre and a plane normal (x = any perpendicular).
    fn from_center_normal(origin: Point3<Real>, normal: Vector3<Real>) -> Self
    {
        let n = normalize_or(normal, Vector3::z());
        let x = perpendicular_to(n);
        let y = n.cross(&x).normalize();
        Self { origin, x, y, n }
    }

    /// Fit a frame to a set of (near-)coplanar points via Newell's method.
    fn from_points(pts: &[Point3<Real>]) -> Result<Self, String>
    {
        if pts.len() < 2
        {
            return Err("Curve3DJs: need at least 2 points".into());
        }
        // Newell's method for a robust average normal (well-conditioned for rings and
        // any polyline enclosing area).
        let mut n = Vector3::zeros();
        for i in 0..pts.len()
        {
            let a = pts[i];
            let b = pts[(i + 1) % pts.len()];
            n.x += (a.y - b.y) * (a.z + b.z);
            n.y += (a.z - b.z) * (a.x + b.x);
            n.z += (a.x - b.x) * (a.y + b.y);
        }
        // Newell's sum grows with the SQUARE of the coordinates, so an ABSOLUTE floor asks
        // "is this normal trustworthy?" and gets a different answer for the same shape
        // drawn in millimetres versus metres. For a loop enclosing no real area the sum is
        // pure cancellation noise of order eps * extent^2 — above a few thousand units that
        // noise clears 1e-9, so a garbage normal was trusted and the curve was rebuilt on a
        // plane unrelated to its points. That is what put lines nowhere near the XY plane
        // into isometric drawings of building-scale models.
        //
        // Scale the floor the same way the sum scales, so the decision is about the shape
        // rather than about its units. A loop with genuine area clears this easily; a
        // degenerate one falls through to the robust path below, as it always should have.
        let extent = pts
            .iter()
            .map(|p| (p - pts[0]).norm())
            .fold(0.0f64, |m, d| m.max(d));
        let newell_floor = (extent * extent * 1e-9).max(1e-9);
        let n = if n.norm() > newell_floor
        {
            n.normalize()
        }
        else
        {
            // Newell is unreliable for an (almost) straight *open* polyline — it returns a
            // tiny, noisy normal so the plane may not contain the far endpoint, which then
            // gets flattened. Recover the true plane from the vertex of maximum
            // perpendicular deviation off the overall span: for a coplanar set every such
            // cross product is parallel to the plane normal, and the largest is the most
            // reliable. Every point (both endpoints) then round-trips exactly.
            let origin = pts[0];
            let span = pts[pts.len() - 1] - origin;
            let best = pts
                .iter()
                .map(|p| span.cross(&(p - origin)))
                .max_by(|a, b| a.norm().partial_cmp(&b.norm()).unwrap_or(std::cmp::Ordering::Equal));
            // Same relative reasoning as the Newell floor above: this cross product scales
            // as span x offset, i.e. with the SQUARE of the extent, so for a collinear set
            // it is cancellation noise of order eps * extent^2. An absolute 1e-9 sits right
            // on that noise at a few thousand units — which is why a handful of edges per
            // drawing (5 of 424 on a building-scale frame) picked up a normal made of pure
            // noise while the rest were fine.
            let cross_floor = (extent * extent * 1e-9).max(1e-9);
            match best
            {
                Some(cross) if cross.norm() > cross_floor => cross.normalize(),
                // Truly collinear: any perpendicular plane contains the line. Prefer a
                // cardinal plane the points actually lie in (curves are usually drawn in
                // XY / XZ / YZ), else any perpendicular to the span.
                _ =>
                {
                    // "Constant" must also be judged relative to the geometry: a coordinate
                    // held genuinely fixed still wobbles by ~eps * extent through the
                    // projection arithmetic, which clears an absolute 1e-9 well before the
                    // model is large enough to notice.
                    let constant_tol = (extent * 1e-9).max(1e-9);
                    let constant = |sel: fn(&Point3<Real>) -> Real| -> bool {
                        let v0 = sel(&pts[0]);
                        pts.iter().all(|p| (sel(p) - v0).abs() < constant_tol)
                    };
                    if constant(|p| p.z) { Vector3::z() }
                    else if constant(|p| p.y) { Vector3::y() }
                    else if constant(|p| p.x) { Vector3::x() }
                    else { perpendicular_to((pts[1] - pts[0]).normalize()) }
                }
            }
        };
        let origin = pts[0];
        // x along the first edge, projected into the plane; fall back if degenerate.
        let raw_x = pts[1] - pts[0];
        let x = {
            let projected = raw_x - n * raw_x.dot(&n);
            normalize_or(projected, perpendicular_to(n))
        };
        let y = n.cross(&x).normalize();
        Ok(Self { origin, x, y, n }.canonical())
    }

    /// The canonical frame of the plane a curve is about to be built on, and the local
    /// coordinates of the point it was centred on. Callers that used to place their geometry at
    /// the frame's own origin (a circle at local `(0, 0)`) place it at these coordinates instead.
    fn plane_at(point: Point3<Real>, normal: Vector3<Real>) -> (Self, [f64; 2])
    {
        let frame = Self::from_center_normal(point, normal).canonical();
        let local = frame.to_local(&point);
        (frame, local)
    }

    /// Snap a frame that sits on a WORLD-AXIS plane onto the canonical frame of that plane.
    ///
    /// Every curve otherwise derives a frame from its own points — origin at its first vertex,
    /// x along its first edge — so two curves drawn on the same plane carry *different* frames,
    /// and mapping one into the other (`similarity_from`) is an f64 rotation and translation.
    /// hypercurve's exactness is exactness WITHIN a frame; everything that crosses that bridge
    /// picks up a rounding of about one ULP of the coordinates. Small, but not nothing: it is
    /// what left a curve extended onto another one landing 1e-13 to the wrong side of it, and an
    /// exact boolean reads any wrong-side residue as a gap — the cut then leaves the two halves
    /// joined by a bridge that thin instead of separating them.
    ///
    /// When the plane's normal IS a world axis — plan, elevation and section work, which is
    /// most of it — this makes the bridge the identity: the axes are exact unit vectors, the
    /// origin is the plane's foot from the world origin, and `to_local`/`to_world` become
    /// coordinate selection plus an exact offset. Two coplanar curves then carry the same frame
    /// bit for bit and map into each other exactly, with no residue to land on the wrong side of.
    ///
    /// A tilted plane is left exactly as it was: its normal cannot be snapped to an axis without
    /// inventing geometry, and two curves fitted to it would disagree in the last bits anyway.
    /// The sign of the normal is preserved — flipping it would flip the frame's handedness, and
    /// with it the winding of every closed curve built in it.
    fn canonical(self) -> Self
    {
        const AXIS_TOL: Real = 1.0e-9;

        let axes = [Vector3::x(), Vector3::y(), Vector3::z()];
        let Some(axis) = axes.into_iter().find(|a| (self.n - a * self.n.dot(a)).norm() <= AXIS_TOL)
        else
        {
            return self;
        };

        let n = axis * if self.n.dot(&axis) < 0.0 { -1.0 } else { 1.0 };
        let x = perpendicular_to(n);    // deterministic in n, and an exact unit axis for this n
        let y = n.cross(&x);            // already unit: the cross of two orthogonal unit axes
        // The plane's foot from the world origin. For n = ±Z that is (0, 0, z), so a point's
        // local coordinates are two of its own world coordinates, exactly.
        let origin = Point3::origin() + n * n.dot(&(self.origin - Point3::origin()));
        Self { origin, x, y, n }
    }

    fn to_local(&self, p: &Point3<Real>) -> [f64; 2]
    {
        let d = p - self.origin;
        [d.dot(&self.x) as f64, d.dot(&self.y) as f64]
    }

    fn to_world(&self, xy: [f64; 2]) -> Point3<Real>
    {
        self.origin + self.x * (xy[0] as Real) + self.y * (xy[1] as Real)
    }

    /// The exact planar similarity mapping `source`'s local XY into this frame's
    /// local XY. Valid only when the two frames are coplanar (same plane) — a
    /// differing normal yields a non-similarity 2×2 which `Similarity2` rejects,
    /// so non-coplanar curves return `None` (and the boolean falls back).
    fn similarity_from(&self, source: &Frame) -> Option<Similarity2>
    {
        let d0 = source.origin - self.origin;
        // Parallel is not the same plane: the linear part below is a perfect similarity for a
        // plane that lies above this one, and the curve on it would be read as if it lay here.
        if d0.dot(&self.x.cross(&self.y)).abs() > SAME_PLANE_TOL
        {
            return None;
        }
        let a = source.x.dot(&self.x);
        let b = source.y.dot(&self.x);
        let xoff = d0.dot(&self.x);
        let d = source.x.dot(&self.y);
        let e = source.y.dot(&self.y);
        let yoff = d0.dot(&self.y);
        Similarity2::try_from_f64_affine(
            a as f64, b as f64, d as f64, e as f64, xoff as f64, yoff as f64, 1.0e-6,
        )
        .ok()
    }
}

fn normalize_or(v: Vector3<Real>, fallback: Vector3<Real>) -> Vector3<Real>
{
    if v.norm() > 1e-12
    {
        v.normalize()
    }
    else
    {
        fallback
    }
}

/// A unit vector perpendicular to `n`.
fn perpendicular_to(n: Vector3<Real>) -> Vector3<Real>
{
    let a = if n.x.abs() < 0.9 { Vector3::x() } else { Vector3::y() };
    let p = a - n * a.dot(&n);
    normalize_or(p, Vector3::x())
}

/// The 2D geometry of a planar curve, in the frame's local coordinates.
#[derive(Clone)]
enum Geom
{
    Open(CurveString2),
    Closed(Contour2),
    /// An exact mixed-family path (e.g. an ellipse of rational conic spans, or a NURBS)
    /// that `CurveString2`/`Contour2` cannot hold. Every operation reads the exact spans;
    /// nothing is lowered to lines behind the caller's back.
    Path(PathGeom),
}

/// An exact [`CurvePath2`] and whether its ends meet.
///
/// This used to carry `lines: OnceCell<Vec<Segment2>>`, a fine line approximation built by
/// tessellating the path — and *every* segment-oriented operation (`controlPoints`, `spans`,
/// `segmentCount`, `degree`, `hasArcs`, `subtype`, `trim`) silently read it instead of the
/// exact geometry. That is why an ellipse reported 200 degree-1 segments and `hasArcs()`
/// false. The cache is gone; each operation now answers from `path.curves()`.
#[derive(Clone)]
struct PathGeom
{
    path: CurvePath2,
    closed: bool,
}

impl PathGeom
{
    const fn new(path: CurvePath2, closed: bool) -> Self
    {
        Self { path, closed }
    }
}

/// Whether a path's ends meet within tolerance, i.e. it forms a ring.
///
/// Deliberately NOT exact `Point2` equality. These endpoints are f64-derived — an offset, a
/// connector line — so a loop closes to within an ulp or two rather than exactly. The
/// polyline constructor applies the same tolerance rule, which is why joining curves used
/// to yield a closed ring; an exact comparison silently produced an open one.
fn path_is_looped(path: &CurvePath2) -> bool
{
    let (s, e) = (path.start(), path.end());
    match (
        s.x().to_f64_lossy(),
        s.y().to_f64_lossy(),
        e.x().to_f64_lossy(),
        e.y().to_f64_lossy(),
    )
    {
        (Some(sx), Some(sy), Some(ex), Some(ey)) => (sx - ex).hypot(sy - ey) < 1.0e-7,
        _ => s == e,
    }
}

/// Degree of a single exact span, by curve family.
fn family_degree(family: CurveFamily2) -> usize
{
    match family
    {
        CurveFamily2::Line => 1,
        CurveFamily2::CircularArc | CurveFamily2::QuadraticBezier | CurveFamily2::RationalQuadraticBezier => 2,
        CurveFamily2::CubicBezier => 3,
        // Arbitrary-degree families: reported by the carrier itself where available.
        _ => 3,
    }
}

/// A planar 3D curve: a frame plus its local 2D hypercurve geometry.
#[wasm_bindgen]
pub struct Curve3DJs
{
    frame: Frame,
    geom: Geom,
    /// The curve itself when it does *not* lie in a plane: a helix, a polyline or a spline
    /// through points in space. `frame`/`geom` then hold its tessellation projected on the
    /// best-fit plane, which is what the plane-only operations (booleans, offset,
    /// intersections) work on; everything else asks the space curve. `None` for a planar
    /// curve.
    space: Option<SpaceCurve>,
    /// Interior holes of a closed region curve. Each hole is a full curve in its own
    /// frame; they are owned here so that every rigid or similarity transform moves the
    /// whole region at once instead of the TypeScript layer re-applying it per hole.
    /// Operations that rebuild the boundary (offset, fillet, trim, ...) return a curve
    /// without holes — only transforms of the *same* region carry them.
    holes: Vec<Curve3DJs>,
}

impl Curve3DJs
{
    /// Deep copies of this curve's holes.
    fn cloned_holes(&self) -> Vec<Curve3DJs>
    {
        self.holes.iter().map(|h| h.clone_js()).collect()
    }

    /// `self` with copies of `source`'s holes attached (replacing any it had).
    fn with_holes_of(mut self, source: &Curve3DJs) -> Self
    {
        self.holes = source.cloned_holes();
        self
    }

    /// Local-XY tessellation of the geometry.
    fn local_points(&self, q: &hcurve::TessQuality) -> Result<Vec<[f64; 2]>, String>
    {
        match &self.geom
        {
            Geom::Open(cs) => hcurve::tessellate_open(cs, q),
            Geom::Closed(ct) => hcurve::tessellate_closed(ct, q),
            Geom::Path(pg) => hcurve::tessellate_path(&pg.path, q),
        }
    }

    /// Build a closed curve from a frame and a local contour.
    fn from_closed(frame: Frame, ct: Contour2) -> Self
    {
        Self { frame, geom: Geom::Closed(ct), space: None, holes: Vec::new() }
    }

    /// Build a closed curve from a boolean result, normalising it first.
    ///
    /// hypercurve's region boolean can return a contour carrying a segment that stands for a
    /// single point — an intersection landing on an existing vertex comes back with its two
    /// endpoints a few last bits apart. Stored verbatim, that duplicate travels into every
    /// consumer while meshup's own accessors hide it: `Curve.segments()` filters edges under
    /// 1e-7 and `Curve.vertices()` collapses points within 1e-6, so the curve reports four
    /// clean vertices and offsets to seven.
    ///
    /// Normalising here, at the one place boolean output crosses into `Curve3DJs`, keeps the
    /// duplicate out of the representation entirely rather than asking each consumer to
    /// tolerate it. [`hcurve::normalize_contour`] returns `None` when there is nothing to fix
    /// or when the repair cannot be made exact, and the original is kept in both cases.
    fn from_closed_normalized(frame: Frame, ct: Contour2) -> Self
    {
        let ct = hcurve::normalize_contour(&ct).unwrap_or(ct);
        Self::from_closed(frame, ct)
    }

    /// Build an open curve from a frame and a local curve string.
    fn from_open(frame: Frame, cs: CurveString2) -> Self
    {
        Self { frame, geom: Geom::Open(cs), space: None, holes: Vec::new() }
    }

    /// Build a curve from a frame and an exact mixed-family path (e.g. an ellipse).
    fn from_path(frame: Frame, path: CurvePath2, closed: bool) -> Self
    {
        Self { frame, geom: Geom::Path(PathGeom::new(path, closed)), space: None, holes: Vec::new() }
    }

    /// The native line/arc segment list, when the geometry *is* line/arc.
    ///
    /// `None` for an exact [`Geom::Path`] whose spans are conics/Beziers/splines — those
    /// have no `Segment2` equivalent and must be handled from `path.curves()` instead of
    /// being silently lowered to chords.
    fn native_segments(&self) -> Option<&[hypercurve::Segment2]>
    {
        match &self.geom
        {
            Geom::Open(cs) => Some(cs.segments()),
            Geom::Closed(ct) => Some(ct.segments()),
            Geom::Path(_) => None,
        }
    }

    /// The exact spans of this curve, whatever the representation: one entry per native
    /// line/arc segment, or one per [`CurvePath2`] span. This is the exact answer that the
    /// old cached line approximation was standing in for.
    fn exact_spans(&self) -> Result<Vec<Curve2>, String>
    {
        match &self.geom
        {
            Geom::Open(cs) => hcurve::path_from_segments(cs.segments()).map(|p| p.curves().to_vec()),
            Geom::Closed(ct) => hcurve::path_from_segments(ct.segments()).map(|p| p.curves().to_vec()),
            Geom::Path(pg) => Ok(pg.path.curves().to_vec()),
        }
    }

    /// A local 2D point lifted into world space.
    fn w3(&self, xy: [f64; 2]) -> [f64; 3]
    {
        let p = self.frame.to_world(xy);
        [p.x as f64, p.y as f64, p.z as f64]
    }

    /// A `Point2` lifted straight into world space.
    fn w3p(&self, p: &Point2) -> [f64; 3]
    {
        self.w3(seg_local(p))
    }

    /// Describe one exact span for a format writer. See [`Self::span_params`].
    fn span_params_of(&self, curve: &Curve2) -> SpanParamsJs
    {
        self.span_params_raw(curve).validated()
    }

    /// A spline span's exact Bezier decomposition, lifted into world coordinates.
    fn beziers_of(&self, curve: &Curve2) -> Vec<Vec<[f64; 3]>>
    {
        hcurve::spline_bezier_spans(curve.geometry())
            .unwrap_or_default()
            .iter()
            .map(|net| net.iter().map(|p| self.w3p(p)).collect())
            .collect()
    }

    fn span_params_raw(&self, curve: &Curve2) -> SpanParamsJs
    {
        let (start, end) = (self.w3p(curve.start()), self.w3p(curve.end()));
        let pts = |ps: &[Point2]| -> Vec<[f64; 3]> { ps.iter().map(|p| self.w3p(p)).collect() };
        let reals = |rs: &[hypercurve::Real]| -> Vec<f64> {
            rs.iter().map(|r| r.to_f64_lossy().unwrap_or(0.0)).collect()
        };
        let unsupported = |reason: &str| SpanParamsJs::Unsupported {
            reason: reason.to_string(),
            start,
            end,
        };

        match curve.geometry()
        {
            CurveGeometry2::Line(_) => SpanParamsJs::Line { start, end },

            CurveGeometry2::CircularArc(arc) => match hcurve::arc_params(arc)
            {
                Some(a) => SpanParamsJs::Arc {
                    start: self.w3(a.start),
                    mid: self.w3(a.mid),
                    end: self.w3(a.end),
                    center: self.w3(a.center),
                    radius: a.radius,
                    ccw: a.ccw,
                    sweep: a.sweep,
                    bulge: a.bulge,
                },
                None => unsupported("arc parameters are not finite"),
            },

            CurveGeometry2::QuadraticBezier(q) =>
            {
                let [_, c, _] = q.control_points();
                SpanParamsJs::Quadratic { start, control: self.w3p(c), end }
            }

            CurveGeometry2::CubicBezier(c) =>
            {
                let [_, c1, c2, _] = c.control_points();
                SpanParamsJs::Cubic {
                    start,
                    control1: self.w3p(c1),
                    control2: self.w3p(c2),
                    end,
                }
            }

            CurveGeometry2::RationalQuadraticBezier(conic) =>
            {
                let [_, ctrl, _] = conic.control_points();
                let [w0, w1, w2] = conic.weights();
                // Normalised so the reported weight is the shape invariant (< 1 ellipse,
                // 1 parabola, > 1 hyperbola) rather than an artefact of how the net was
                // scaled when it was built.
                let weight = match (
                    w0.to_f64_lossy(),
                    w1.to_f64_lossy(),
                    w2.to_f64_lossy(),
                )
                {
                    (Some(a), Some(b), Some(c)) if a > 0.0 && c > 0.0 => b / (a * c).sqrt(),
                    _ => f64::NAN,
                };
                let mid = hcurve::conic_mid(conic)
                    .map_or([f64::NAN; 3], |m| self.w3(m));
                let ellipse = hcurve::conic_ellipse_params(conic).map(|e| EllipseParamsJs {
                    center: self.w3(e.center),
                    // A direction, so it is lifted through the frame's axes without the
                    // origin — `w3` would translate it into a position.
                    major_axis: {
                        let v = self.frame.x * (e.major[0] as Real)
                            + self.frame.y * (e.major[1] as Real);
                        [v.x as f64, v.y as f64, v.z as f64]
                    },
                    ratio: e.ratio,
                    start_param: e.start_param,
                    end_param: e.end_param,
                    ccw: e.ccw,
                });
                SpanParamsJs::Conic { start, mid, end, control: self.w3p(ctrl), weight, ellipse }
            }

            CurveGeometry2::Nurbs(n) => SpanParamsJs::Spline {
                degree: n.degree(),
                control_points: pts(n.control_points()),
                knots: reals(n.knots()),
                weights: reals(n.weights()),
                rational: n.weights().iter().any(|w| {
                    w.to_f64_lossy().is_none_or(|v| (v - 1.0).abs() > 1.0e-12)
                }),
                beziers: self.beziers_of(curve),
                start,
                end,
            },

            CurveGeometry2::PolynomialBSpline(s) => SpanParamsJs::Spline {
                degree: s.degree(),
                control_points: pts(s.control_points()),
                knots: reals(s.knots()),
                weights: vec![1.0; s.control_points().len()],
                rational: false,
                beziers: self.beziers_of(curve),
                start,
                end,
            },

            // A Bezier is a spline whose knot vector is entirely at its ends; spelling
            // that out lets one `spline` case in the caller cover both.
            CurveGeometry2::RationalBezier(b) =>
            {
                let d = b.degree();
                let mut knots = vec![0.0; d + 1];
                knots.extend(std::iter::repeat_n(1.0, d + 1));
                SpanParamsJs::Spline {
                    degree: d,
                    control_points: pts(b.control_points()),
                    knots,
                    weights: reals(b.weights()),
                    rational: b.weights().iter().any(|w| {
                        w.to_f64_lossy().is_none_or(|v| (v - 1.0).abs() > 1.0e-12)
                    }),
                    beziers: self.beziers_of(curve),
                    start,
                    end,
                }
            }
        }
    }

    /// This curve's boundary as an exact closed path, or `None` if it is not closed.
    fn closed_path(&self) -> Option<CurvePath2>
    {
        if !self.closed()
        {
            return None;
        }
        match &self.geom
        {
            Geom::Path(pg) => Some(pg.path.clone()),
            _ => hcurve::path_from_segments(self.native_segments()?).ok(),
        }
    }

    /// This curve's boundary as an exact closed path in `target`'s frame.
    fn closed_path_in_frame(&self, target: &Frame) -> Option<CurvePath2>
    {
        let path = self.closed_path()?;
        let sim = target.similarity_from(&self.frame)?;
        path.transform_similarity(&sim, &hcurve::policy()).ok().map(hcurve::done)
    }

    /// This curve's exact spans, expressed in `target`'s local coordinates.
    /// `None` when the two planes are not related by an exact similarity (non-coplanar).
    fn spans_in_frame(&self, target: &Frame) -> Option<Vec<Curve2>>
    {
        let Some(sim) = target.similarity_from(&self.frame)
        else
        {
            return self.lines_in_frame(target);
        };
        let spans = self.exact_spans().ok()?;
        let path = hcurve::join_curves(spans).ok()?;
        path.transform_similarity(&sim, &hcurve::policy())
            .ok()
            .map(|p| hcurve::done(p).curves().to_vec())
    }

    /// The spans of a curve of straight lines only, in `target`'s local coordinates. `None`
    /// when it has another kind of span, or a corner that is not in `target`'s plane.
    ///
    /// A straight line has no plane of its own. The frame it was given is a world plane it
    /// happens to lie in (see [`Frame::from_points`]), and that says nothing about the curve
    /// it is joined to: the level line of a profile drawn on XZ gets the frame of XY, and no
    /// similarity takes that one to the frame of the arc next to it. Its corners do lie in the
    /// plane of that arc, so they are read there. Without this the two were joined as curves
    /// in space, where a part of an ellipse only exists as the chords of its tessellation.
    fn lines_in_frame(&self, target: &Frame) -> Option<Vec<Curve2>>
    {
        if self.space.is_some()
        {
            return None;
        }
        let normal = target.x.cross(&target.y);
        let local = |p: &Point2| -> Option<Point2>
        {
            let world = self.frame.to_world(seg_local(p));
            let xy = ((world - target.origin).dot(&normal).abs() <= SAME_PLANE_TOL).then(|| target.to_local(&world))?;
            hcurve::point(xy[0], xy[1]).ok()
        };
        self.exact_spans()
            .ok()?
            .iter()
            .map(|span| match span.geometry()
            {
                CurveGeometry2::Line(_) => LineSeg2::try_new(local(span.start())?, local(span.end())?).ok().map(Curve2::from),
                _ => None,
            })
            .collect()
    }

    /// This curve's NURBS carrier, when it is exactly one spline span.
    fn single_spline(&self) -> Option<&hypercurve::NurbsCurve2>
    {
        let Geom::Path(pg) = &self.geom
        else
        {
            return None;
        };
        match pg.path.curves()
        {
            [only] => match only.geometry()
            {
                CurveGeometry2::Nurbs(n) => Some(n),
                _ => None,
            },
            _ => None,
        }
    }

    /// Store an exact path, dropping back to native line/arc geometry when every span is a
    /// line or arc. Keeps `subtype()`/`hasArcs()`/`degree()` reporting the sharper answer
    /// and keeps hypercurve's decided line/arc fast paths reachable after an operation.
    fn from_path_normalized(frame: Frame, path: CurvePath2, closed: bool) -> Self
    {
        if let Some(segs) = hcurve::segments_from_path(&path)
        {
            if closed
            {
                if let Ok(ct) = Contour2::try_new(segs.clone())
                {
                    return Curve3DJs::from_closed(frame, ct);
                }
            }
            else if let Ok(cs) = CurveString2::try_new(segs)
            {
                return Curve3DJs::from_open(frame, cs);
            }
        }
        Curve3DJs::from_path(frame, path, closed)
    }

    /// A clone of this curve lowered to line-only geometry, whatever it started as.
    ///
    /// Unlike [`Self::to_line_curve`] this also flattens native *arcs*, so it is guaranteed
    /// to make progress and cannot recurse. Used as the offset fallback: hypercurve
    /// certifies exact equidistance when offsetting an arc, which an arc whose centre came
    /// from an f64 boolean cannot satisfy (`RadiusMismatch`), and line work sidesteps that.
    fn to_polyline_curve(&self, q: &hcurve::TessQuality) -> Result<Curve3DJs, JsValue>
    {
        let pts = self.local_points(q).map_err(err)?;
        let geom = if self.closed()
        {
            Geom::Closed(hcurve::closed_contour(&pts).map_err(err)?)
        }
        else
        {
            Geom::Open(hcurve::open_polyline(&pts).map_err(err)?)
        };
        Ok(Curve3DJs { frame: self.frame.clone(), geom, space: None, holes: Vec::new() })
    }

    /// A clone of this curve with an exact path lowered to a fine line approximation.
    ///
    /// The last remaining lowering, kept only for `fillet`/`chamfer` on a `Geom::Path`:
    /// hypercurve's `CurvePath2::fillet_vertex_by_parameters` certifies radius and tangency
    /// in exact `Real`, which an f64-authored corner generally cannot satisfy — the same
    /// `RadiusMismatch` problem that made `hcurve::fillet_segments` build arcs by bulge.
    fn to_line_curve(&self) -> Result<Curve3DJs, JsValue>
    {
        let geom = match &self.geom
        {
            Geom::Open(cs) => Geom::Open(cs.clone()),
            Geom::Closed(ct) => Geom::Closed(ct.clone()),
            Geom::Path(pg) =>
            {
                let pts = hcurve::tessellate_path(&pg.path, &hcurve::quality()).map_err(err)?;
                if pg.closed
                {
                    Geom::Closed(hcurve::closed_contour(&pts).map_err(err)?)
                }
                else
                {
                    Geom::Open(hcurve::open_polyline(&pts).map_err(err)?)
                }
            }
        };
        Ok(Curve3DJs { frame: self.frame.clone(), geom, space: None, holes: Vec::new() })
    }

    /// 3D tessellation (local points lifted into world via the frame). A curve in space
    /// gives its own, not that of its planar projection.
    fn world_points(&self, q: &hcurve::TessQuality) -> Result<Vec<Point3<Real>>, String>
    {
        if let Some(space) = &self.space { return Ok(space.tessellate(q)); }
        Ok(self.local_points(q)?.iter().map(|xy| self.frame.to_world(*xy)).collect())
    }

    /// Cumulative arc length at each tessellation vertex, plus the points.
    fn arc_length_table(&self, q: &hcurve::TessQuality) -> Result<(Vec<Point3<Real>>, Vec<f64>), String>
    {
        let pts = self.world_points(q)?;
        let mut cum = vec![0.0f64; pts.len()];
        for i in 1..pts.len()
        {
            cum[i] = cum[i - 1] + (pts[i] - pts[i - 1]).norm() as f64;
        }
        Ok((pts, cum))
    }

    /// The native line/arc segments to solve arc length on exactly, if this curve has them.
    ///
    /// Native line/arc geometry has closed-form arc length, so a point is solved exactly and
    /// lies ON the curve. The tessellated walk (see [`arclen_lerp`]) interpolates BETWEEN two
    /// samples, so its result is off-curve by up to a chord sagitta. A curve in space has
    /// none: its planar geometry is only a projection.
    fn arclen_native_segments(&self) -> Option<&[hypercurve::Segment2]>
    {
        if self.space.is_some() { None } else { self.native_segments() }
    }

    /// World point at normalised arc-length fraction `t` in `[0, 1]`.
    fn point_at_arclen_frac(&self, t: f64) -> Result<Point3<Real>, JsValue>
    {
        if let Some(space) = &self.space { return Ok(space.point_at(t as Real)); }
        if let Some(segs) = self.arclen_native_segments()
        {
            let local = hcurve::point_at_arclen(segs, t).map_err(err)?;
            return Ok(self.frame.to_world(seg_local(&local)));
        }
        // The ends of a path are the ends of its first and last span: there is no length to
        // measure, and start() and end() are asked for all the time.
        if let (Geom::Path(pg), true) = (&self.geom, t <= 0.0 || t >= 1.0)
        {
            let end = if t <= 0.0 { pg.path.start() } else { pg.path.end() };
            return Ok(self.frame.to_world(seg_local(end)));
        }
        let (pts, cum) = self.arc_length_table(&metric_quality()).map_err(err)?;
        if pts.is_empty()
        {
            return Err(JsValue::from_str("Curve3DJs: empty curve"));
        }
        Ok(arclen_lerp(&pts, &cum, t))
    }

    /// World points at normalised arc-length fractions `ts` in `[0, 1]`: what
    /// [`Self::point_at_arclen_frac`] gives for each, but a curve without native geometry (a
    /// spline, an ellipse) builds its arc-length table — a full tessellation — once for all
    /// of `ts`, not once per point.
    fn points_at_arclen_fracs(&self, ts: &[f64]) -> Result<Vec<Point3<Real>>, JsValue>
    {
        if let Some(space) = &self.space { return Ok(space.points_at(ts)); }
        if let Some(segs) = self.arclen_native_segments()
        {
            return ts
                .iter()
                .map(|&t| {
                    let local = hcurve::point_at_arclen(segs, t).map_err(err)?;
                    Ok(self.frame.to_world(seg_local(&local)))
                })
                .collect();
        }
        let (pts, cum) = self.arc_length_table(&metric_quality()).map_err(err)?;
        if pts.is_empty()
        {
            return Err(JsValue::from_str("Curve3DJs: empty curve"));
        }
        Ok(ts.iter().map(|&t| arclen_lerp(&pts, &cum, t)).collect())
    }
}

/// The best-fit frame of the points, the points in it, and whether they all lie in it.
fn fit(pts: &[Point3<Real>]) -> Result<(Frame, Vec<[f64; 2]>, bool), String>
{
    let frame = Frame::from_points(pts)?;
    let local: Vec<[f64; 2]> = pts.iter().map(|p| frame.to_local(p)).collect();
    let flat = pts.iter().zip(&local).all(|(p, xy)| (frame.to_world(*xy) - p).norm() <= 1e-6);
    Ok((frame, local, flat))
}

/// Straight planar geometry through local points.
fn polyline_geom(local: &[[f64; 2]], closed: bool) -> Result<Geom, String>
{
    if closed { hcurve::closed_contour(local).map(Geom::Closed) } else { hcurve::open_polyline(local).map(Geom::Open) }
}

fn js_point(p: &Point3<Real>) -> Point3Js
{
    Point3Js::new(p.x as f64, p.y as f64, p.z as f64)
}

/// The curve in space behind a `Curve3DJs`, and a planar curve as one.
impl Curve3DJs
{
    /// A curve from a space curve. Its tessellation, projected on the best-fit plane, becomes
    /// the planar geometry. A polyline that turns out flat is kept as a planar curve only.
    fn from_space(space: SpaceCurve) -> Result<Curve3DJs, JsValue>
    {
        let pts = space.tessellate(&hcurve::quality());
        let ring = &pts[..pts.len() - usize::from(space.closed())];
        let (frame, local, flat) = fit(ring).map_err(err)?;
        let geom = polyline_geom(&local, space.closed()).map_err(err)?;
        let space = (!(flat && space.is_polyline())).then_some(space);
        Ok(Curve3DJs { frame, geom, space, holes: Vec::new() })
    }

    fn spaced(space: Result<SpaceCurve, String>) -> Result<Curve3DJs, JsValue>
    {
        Self::from_space(space.map_err(err)?)
    }

    /// The space curve moved along with the frame.
    fn moved(&self, shift: Vector3<Real>, turn: UnitQuaternion<Real>) -> Option<SpaceCurve>
    {
        self.space.as_ref().map(|s| s.transform(&Isometry3::from_parts(Translation3::from(shift), turn)))
    }

    /// One exact span of the planar geometry as a segment in space: a line or an arc as
    /// itself, anything else as the chords of its tessellation.
    fn span_segs(&self, span: &Curve2) -> Result<Vec<Seg>, String>
    {
        let world = |xy: [f64; 2]| self.frame.to_world(xy);
        match span.geometry()
        {
            CurveGeometry2::Line(_) => Ok(vec![Seg::Line { a: world(seg_local(span.start())), b: world(seg_local(span.end())) }]),
            CurveGeometry2::CircularArc(arc) if hcurve::arc_params(arc).is_some() =>
            {
                let p = hcurve::arc_params(arc).ok_or("arc without parameters")?;
                let (c, x) = (world(p.center), (world(p.start) - world(p.center)) / p.radius as Real);
                Ok(vec![Seg::Arc { c, x, y: self.frame.x.cross(&self.frame.y).cross(&x), r: p.radius as Real, sweep: p.sweep as Real }])
            },
            _ =>
            {
                let path = CurvePath2::try_new(vec![span.clone()]).map_err(|e| format!("{e:?}"))?;
                let pts: Vec<Point3<Real>> = hcurve::tessellate_path(&path, &metric_quality())?.iter().map(|xy| world(*xy)).collect();
                Ok(pts.windows(2).map(|w| Seg::Line { a: w[0], b: w[1] }).collect())
            },
        }
    }

    /// This curve as a space curve, whether it lies in a plane or not.
    pub(crate) fn to_space(&self) -> Result<SpaceCurve, String>
    {
        if let Some(space) = &self.space { return Ok(space.clone()); }
        let segs = self.exact_spans()?.iter().map(|span| self.span_segs(span)).collect::<Result<Vec<_>, _>>()?;
        SpaceCurve::from_segs(segs.concat(), self.closed())
    }

    /// One segment of a space curve as a curve of its own: a line or an arc as an exact planar
    /// curve, a helix or a cubic as a space curve.
    fn seg_curve(seg: &Seg) -> Result<Curve3DJs, JsValue>
    {
        match seg
        {
            Seg::Line { a, b } => Curve3DJs::make_polyline(vec![js_point(a), js_point(b)], false),
            Seg::Arc { .. } => Curve3DJs::make_arc(&js_point(&seg.start()), &js_point(&seg.point(0.5)), &js_point(&seg.end())),
            other => Self::spaced(SpaceCurve::from_segs(vec![other.clone()], false)),
        }
    }

    /// What a writer needs for one segment of a space curve: a cubic as itself, a line or an
    /// arc as its planar curve gives it, a helix as the chords of its tessellation.
    fn seg_params(seg: &Seg) -> Result<Vec<SpanParamsJs>, JsValue>
    {
        let a = |p: &Point3<Real>| [p.x as f64, p.y as f64, p.z as f64];
        if let Seg::Cubic { p } = seg
        {
            return Ok(vec![SpanParamsJs::Cubic { start: a(&p[0]), control1: a(&p[1]), control2: a(&p[2]), end: a(&p[3]) }]);
        }
        let curve = Self::seg_curve(seg)?;
        let pts = curve.world_points(&hcurve::quality()).map_err(err)?;
        if curve.space.is_some() { return Ok(pts.windows(2).map(|w| SpanParamsJs::Line { start: a(&w[0]), end: a(&w[1]) }).collect()); }
        Ok(curve.exact_spans().map_err(err)?.iter().map(|span| curve.span_params_of(span)).collect())
    }
}

/// Half the span of the chord a tangent is taken from, in arc-length fraction.
const TANGENT_EPS: f64 = 1.0e-4;

/// The arc-length fractions a tangent at `t` is taken between.
fn tangent_span(t: f64) -> [f64; 2]
{
    [(t - TANGENT_EPS).max(0.0), (t + TANGENT_EPS).min(1.0)]
}

/// Unit direction from `a` to `b`, or +X when they coincide.
fn unit_chord(a: Point3<Real>, b: Point3<Real>) -> Vector3<Real>
{
    let d = b - a;
    let n = d.norm();
    if n > 1e-12 { d / n } else { Vector3::x() }
}

/// Point at arc-length fraction `t` on a tessellation `pts` with cumulative lengths `cum`.
fn arclen_lerp(pts: &[Point3<Real>], cum: &[f64], t: f64) -> Point3<Real>
{
    let total = *cum.last().unwrap();
    if total <= 0.0
    {
        return pts[0];
    }
    let target = t.clamp(0.0, 1.0) * total;
    for i in 0..pts.len() - 1
    {
        if target <= cum[i + 1]
        {
            let seg = cum[i + 1] - cum[i];
            let f = if seg > 1e-12 { (target - cum[i]) / seg } else { 0.0 };
            return pts[i] + (pts[i + 1] - pts[i]) * (f as Real);
        }
    }
    *pts.last().unwrap()
}

/// A native segment endpoint (`Point2`) as an f64 local pair.
fn seg_local(p: &hypercurve::Point2) -> [f64; 2]
{
    [p.x().to_f64_lossy().unwrap_or(0.0), p.y().to_f64_lossy().unwrap_or(0.0)]
}

/// The ellipse an exact conic span lies on, in world space. See [`hcurve::EllipseParams`].
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct EllipseParamsJs
{
    center: [f64; 3],
    /// Centre-to-major-axis-endpoint **vector**, not a length: DXF's `ELLIPSE` groups
    /// 11/21/31 want it this way, and it carries the rotation for SVG's `A` at the same time.
    major_axis: [f64; 3],
    ratio: f64,
    start_param: f64,
    end_param: f64,
    ccw: bool,
}

/// One exact span, described for a format writer. See [`Curve3DJs::span_params`].
///
/// `RationalBezier` and `PolynomialBSpline` fold into `Spline` (a Bezier's clamped knot
/// vector is synthesised), so the eight `CurveGeometry2` families reach TypeScript as six
/// kinds plus `Unsupported`, which exists so a writer always has something safe to do.
#[derive(serde::Serialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
enum SpanParamsJs
{
    Line
    {
        start: [f64; 3], end: [f64; 3]
    },
    Arc
    {
        start: [f64; 3],
        /// The exact on-curve midpoint. A frame's normal can point at -Z
        /// (`Frame::from_points` picks whatever the input plane gives), so `ccw` is
        /// measured in the curve's own plane and is not always world CCW. Three exact
        /// points settle the world orientation without re-deriving the circle.
        mid: [f64; 3],
        end: [f64; 3],
        center: [f64; 3],
        radius: f64,
        ccw: bool,
        /// Signed, radians; positive counter-clockwise in the curve's plane.
        sweep: f64,
        /// `tan(sweep / 4)` — a DXF LWPOLYLINE vertex bulge, ready to write.
        bulge: f64,
    },
    Quadratic
    {
        start: [f64; 3], control: [f64; 3], end: [f64; 3]
    },
    Cubic
    {
        start: [f64; 3],
        control1: [f64; 3],
        control2: [f64; 3],
        end: [f64; 3],
    },
    Conic
    {
        start: [f64; 3],
        mid: [f64; 3],
        end: [f64; 3],
        control: [f64; 3],
        weight: f64,
        /// `None` when the span is a parabola or hyperbola, or when the reconstruction
        /// failed its own accuracy check — write it as a rational quadratic or tessellate
        /// it, but never as an ellipse.
        ellipse: Option<EllipseParamsJs>,
    },
    Spline
    {
        degree: usize,
        control_points: Vec<[f64; 3]>,
        knots: Vec<f64>,
        weights: Vec<f64>,
        rational: bool,
        /// The span's exact Bezier decomposition: one affine control net per knot interval,
        /// each of `degree + 1` points. Empty when hypercurve declines it.
        ///
        /// Carried alongside the control net rather than instead of it, because the two answer
        /// different questions: a DXF SPLINE entity wants the authored net and knot vector, and
        /// a renderer wants Bezier segments it can write as `Q`/`C`. The renderer used to
        /// derive these itself, by running Boehm knot insertion in f64 on the JavaScript side.
        beziers: Vec<Vec<[f64; 3]>>,
        start: [f64; 3],
        end: [f64; 3],
    },
    Unsupported
    {
        reason: String, start: [f64; 3], end: [f64; 3]
    },
}

impl SpanParamsJs
{
    /// Reject a spline whose knot vector does not match its control net.
    ///
    /// A clamped B-spline of degree `d` over `n` control points has exactly `n + d + 1`
    /// knots. Emitting one that does not is precisely how a filleted rectangle used to
    /// leave meshup as DXF — `71=2, 72=2, 73=8`, two knots where eleven were required —
    /// so the invariant is enforced at the source rather than in each writer. A span that
    /// fails it degrades to `Unsupported`, which every writer already tessellates.
    fn validated(self) -> Self
    {
        if let Self::Spline { ref control_points, degree, ref knots, ref start, ref end, .. } = self
        {
            let expected = control_points.len() + degree + 1;
            if knots.len() != expected || control_points.len() <= degree
            {
                return Self::Unsupported {
                    reason: format!(
                        "spline has {} knots for {} control points at degree {degree} (expected {expected})",
                        knots.len(),
                        control_points.len()
                    ),
                    start: *start,
                    end: *end,
                };
            }
        }
        self
    }
}

#[wasm_bindgen]
impl Curve3DJs
{
    /// Construct a polyline (open or closed) through 3D control points.
    #[wasm_bindgen(js_name = makePolyline)]
    pub fn make_polyline(points: Vec<Point3Js>, closed: bool) -> Result<Curve3DJs, JsValue>
    {
        let pts3: Vec<Point3<Real>> = points.iter().map(|p| p.inner).collect();
        let (frame, local, flat) = fit(&pts3).map_err(err)?;
        // Points that do not share a plane make a curve in space.
        if !flat { return Self::spaced(SpaceCurve::polyline(&pts3, closed)); }
        Ok(Curve3DJs { frame, geom: polyline_geom(&local, closed).map_err(err)?, space: None, holes: Vec::new() })
    }

    /// Construct a smooth NURBS curve of `degree` (>= 2) interpolating the given 3D points.
    ///
    /// Stored as the **exact** spline. This used to compute the NURBS and then immediately
    /// discard it for a 1e-5-chord polyline, so a spline arrived in meshup as ~2400
    /// degree-1 segments: `degree()` reported 1, `controlPoints()` returned thousands of
    /// sampled points rather than the solved control net, and every downstream operation
    /// worked on line work.
    #[wasm_bindgen(js_name = makeInterpolated)]
    pub fn make_interpolated(points: Vec<Point3Js>, degree: usize) -> Result<Curve3DJs, JsValue>
    {
        let pts3: Vec<Point3<Real>> = points.iter().map(|p| p.inner).collect();
        let (frame, local, flat) = fit(&pts3).map_err(err)?;
        // Through points that do not share a plane: a cubic spline in space, whatever `degree`.
        if !flat { return Self::spaced(SpaceCurve::interpolate(&pts3, false)); }
        let nurbs = hcurve::nurbs_interpolate(&local, degree).map_err(err)?;
        let curve = Curve2::try_nurbs(
            nurbs.degree(),
            nurbs.control_points().to_vec(),
            nurbs.weights().to_vec(),
            nurbs.knots().to_vec(),
            &hcurve::policy(),
        )
        .map(hcurve::done)
        .map_err(|e| err(format!("makeInterpolated: {e:?}")))?;
        let path = CurvePath2::try_new(vec![curve])
            .map_err(|e| err(format!("makeInterpolated: {e:?}")))?;
        Ok(Curve3DJs::from_path(frame, path, false))
    }

    /// A helix about `direction` through `pivot`, with the geometry of brep's helix (see
    /// [`SpaceCurve::helix`]): `angle` and `cone_semi_angle` in degrees.
    #[wasm_bindgen(js_name = makeHelix)]
    pub fn make_helix(radius: f64, height: f64, angle: f64, pivot: &Point3Js, direction: &Vector3Js,
                      lefthand: bool, cone_semi_angle: Option<f64>) -> Result<Curve3DJs, JsValue>
    {
        Self::spaced(SpaceCurve::helix(radius as Real, height as Real, angle as Real, pivot.inner, direction.inner,
                                       lefthand, cone_semi_angle.map(|a| a as Real)))
    }

    /// A smooth curve through this curve's vertices (see [`SpaceCurve::smooth`]).
    #[wasm_bindgen(js_name = smooth)]
    pub fn smooth(&self) -> Result<Curve3DJs, JsValue>
    {
        let space = self.to_space().map_err(err)?;
        Self::spaced(SpaceCurve::smooth(&space.vertices(), space.closed()))
    }

    /// Construct a circle of `radius` centred at `center`, in the plane whose
    /// normal is `normal`.
    #[wasm_bindgen(js_name = makeCircle)]
    pub fn make_circle(radius: f64, center: &Point3Js, normal: &Vector3Js) -> Result<Curve3DJs, JsValue>
    {
        let (frame, [cx, cy]) = Frame::plane_at(center.inner, normal.inner);
        let ct = hcurve::circle(cx, cy, radius).map_err(err)?;
        Ok(Curve3DJs::from_closed(frame, ct))
    }

    /// Construct a full **ellipse** (closed) with semi-axes `radius_x`/`radius_y`,
    /// its major axis rotated `rotation` radians in-plane, centred at `center`, in
    /// the plane whose normal is `normal`. Backed by exact rational conic spans.
    #[wasm_bindgen(js_name = makeEllipse)]
    pub fn make_ellipse(
        radius_x: f64,
        radius_y: f64,
        rotation: f64,
        center: &Point3Js,
        normal: &Vector3Js,
    ) -> Result<Curve3DJs, JsValue>
    {
        let (frame, [cx, cy]) = Frame::plane_at(center.inner, normal.inner);
        let path = hcurve::ellipse(radius_x, radius_y, rotation, cx, cy).map_err(err)?;
        Ok(Curve3DJs::from_path(frame, path, true))
    }

    /// Construct an **elliptical arc** from `start_angle` to `end_angle` (radians,
    /// in the pre-rotation circle parameter). A full turn yields a closed ellipse.
    /// Semi-axes `radius_x`/`radius_y`, rotated `rotation` radians in-plane, centred
    /// at `center`, in the plane whose normal is `normal`.
    #[wasm_bindgen(js_name = makeEllipticalArc)]
    pub fn make_elliptical_arc(
        radius_x: f64,
        radius_y: f64,
        rotation: f64,
        start_angle: f64,
        end_angle: f64,
        center: &Point3Js,
        normal: &Vector3Js,
    ) -> Result<Curve3DJs, JsValue>
    {
        let (frame, [cx, cy]) = Frame::plane_at(center.inner, normal.inner);
        let closed = (end_angle - start_angle).abs() >= std::f64::consts::TAU - 1.0e-9;
        let path = hcurve::elliptical_arc(radius_x, radius_y, rotation, cx, cy, start_angle, end_angle)
            .map_err(err)?;
        Ok(Curve3DJs::from_path(frame, path, closed))
    }

    /// Whether the curve is closed.
    #[wasm_bindgen(js_name = closed)]
    pub fn closed(&self) -> bool
    {
        match &self.geom
        {
            Geom::Closed(_) => true,
            Geom::Path(pg) => pg.closed,
            Geom::Open(_) => false,
        }
    }

    /// Tessellate to 3D points.
    #[wasm_bindgen(js_name = tessellate)]
    pub fn tessellate(&self, tol: Option<f64>) -> Result<Vec<Point3Js>, JsValue>
    {
        Ok(self.world_points(&tess_quality(tol)).map_err(err)?.iter().map(js_point).collect())
    }

    /// Approximate length / perimeter.
    #[wasm_bindgen(js_name = length)]
    pub fn length(&self, tol: Option<f64>) -> Result<f64, JsValue>
    {
        if let Some(space) = &self.space { return Ok(space.length() as f64); }
        // Length is a metric query: it follows METRIC_CHORD, not the display profile.
        let q = metric_quality_or(tol);
        match &self.geom
        {
            Geom::Open(cs) => hcurve::length_open(cs, &q).map_err(err),
            Geom::Closed(ct) => hcurve::length_closed(ct, &q).map_err(err),
            // Exact for line/arc spans, certified-chord for conic/Bezier/spline spans (their
            // arc length has no closed form). The frame is orthonormal, so local distances
            // equal world distances.
            Geom::Path(pg) => hcurve::length_path(&pg.path, &q).map_err(err),
        }
    }

    /// Copies of the interior holes (empty for a curve without any).
    #[wasm_bindgen(js_name = holes)]
    pub fn holes_js(&self) -> Vec<Curve3DJs>
    {
        self.cloned_holes()
    }

    /// Number of interior holes.
    #[wasm_bindgen(js_name = holeCount)]
    pub fn hole_count(&self) -> usize
    {
        self.holes.len()
    }

    /// A copy of this curve with a copy of `hole` added to its holes.
    ///
    /// Returns a new curve rather than mutating: the TypeScript layer shares one kernel
    /// curve between wrappers (`update(otherCurve)`), and a hole added in place would
    /// appear on every wrapper holding it. A hole must be a closed curve; whether it lies
    /// inside the boundary is the caller's business, as it always was.
    #[wasm_bindgen(js_name = withHole)]
    pub fn with_hole(&self, hole: &Curve3DJs) -> Result<Curve3DJs, JsValue>
    {
        if !hole.closed()
        {
            return Err(JsValue::from_str("Curve3DJs::withHole(): a hole must be a closed curve"));
        }
        let mut out = self.clone_js();
        // A hole's own holes are not part of this region (islands are separate regions).
        out.holes.push(hole.without_holes());
        Ok(out)
    }

    /// A copy of this curve without any holes — the bare boundary.
    #[wasm_bindgen(js_name = withoutHoles)]
    pub fn without_holes(&self) -> Curve3DJs
    {
        Curve3DJs {
            frame: self.frame.clone(),
            geom: self.geom.clone(),
            space: self.space.clone(),
            holes: Vec::new(),
        }
    }

    /// The area the region encloses: the boundary's unsigned area minus that of every hole,
    /// never below zero. `area()` stays the boundary's own signed area.
    #[wasm_bindgen(js_name = regionArea)]
    pub fn region_area(&self) -> Result<f64, JsValue>
    {
        let holes = self
            .holes
            .iter()
            .map(|h| h.area().map(f64::abs))
            .collect::<Result<Vec<_>, _>>()?
            .into_iter()
            .sum::<f64>();
        Ok((self.area()?.abs() - holes).max(0.0))
    }

    /// Signed area (closed curves only); `None`/error for open curves.
    #[wasm_bindgen(js_name = area)]
    pub fn area(&self) -> Result<f64, JsValue>
    {
        match &self.geom
        {
            Geom::Closed(ct) => hcurve::signed_area(ct).map_err(err),
            // Exact Green integral over the native conic/Bezier boundary — no sampling.
            // Falls back to the shoelace over a certified projection only if hypercurve
            // cannot decide the region (e.g. a self-touching boundary).
            Geom::Path(pg) if pg.closed => match hcurve::signed_area_path(&pg.path)
            {
                Ok(a) => Ok(a),
                Err(_) =>
                {
                    let pts = hcurve::tessellate_path(&pg.path, &metric_quality()).map_err(err)?;
                    let ct = hcurve::closed_contour(&pts).map_err(err)?;
                    hcurve::signed_area(&ct).map_err(err)
                }
            },
            Geom::Open(_) | Geom::Path(_) =>
            {
                Err(JsValue::from_str("Curve3DJs::area(): curve is not closed"))
            }
        }
    }

    /// Translate the curve by a world-space vector (moves the frame origin).
    #[wasm_bindgen(js_name = translate)]
    pub fn translate(&self, offset: &Vector3Js) -> Curve3DJs
    {
        let mut frame = self.frame.clone();
        frame.origin += offset.inner;
        let space = self.moved(offset.inner, UnitQuaternion::identity());
        let holes = self.holes.iter().map(|h| h.translate(offset)).collect();
        Curve3DJs { frame, geom: self.geom.clone(), space, holes }
    }

    /// One-sided offset by `distance`, returning a new curve in the same frame.
    ///
    /// Line/arc geometry is offset natively: hypercurve miters line-line corners and joins
    /// the rest with circular arcs, so `Circle(50).offset(10)` comes back as a circle of
    /// radius 60 — two arc spans — rather than the 128-gon this used to produce by
    /// tessellating the native result away.
    ///
    /// An exact path (conic / Bezier / spline) has no exact parallel — the offset of a
    /// general rational curve is not itself rational — so it uses hypercurve's *certified*
    /// Blend2D parallel, which stays a curve and carries a proven error bound. When
    /// hypercurve declines (an authored corner it will not blend, or a self-intersecting
    /// offset, which it does not trim), this falls back to offsetting a certified
    /// projection, i.e. the previous behaviour.
    /// `corner` selects how convex corners are reconnected: `"sharp"` (default) keeps them
    /// points, `"round"` arcs every one, `"smooth"` mitres but arcs a spike. See
    /// [`hcurve::CornerStyle`] — it was accepted and discarded by the TypeScript layer until
    /// this parameter existed to carry it.
    #[wasm_bindgen(js_name = offset)]
    pub fn offset(&self, distance: f64, tol: Option<f64>, corner: Option<String>) -> Result<Curve3DJs, JsValue>
    {
        let q = tess_quality(tol);
        let style = hcurve::CornerStyle::parse(corner.as_deref());
        let native = match &self.geom
        {
            Geom::Open(cs) => hcurve::offset_open(cs, distance, style)
                .map(|off| Curve3DJs::from_open(self.frame.clone(), off)),
            Geom::Closed(ct) => hcurve::offset_closed(ct, distance, style)
                .map(|off| Curve3DJs::from_closed(self.frame.clone(), off)),
            Geom::Path(pg) => match hcurve::offset_path(&pg.path, distance, PARALLEL_VERIFICATION_TOL)
            {
                Ok(Some(parallel)) => Ok(Curve3DJs::from_path_normalized(
                    self.frame.clone(),
                    parallel,
                    pg.closed,
                )),
                Ok(None) => Err("hcurve: certified parallel declined".to_string()),
                Err(e) => Err(e),
            },
        };
        match native
        {
            Ok(c) => Ok(c),
            // A curved path that hypercurve declined (an authored corner the certified
            // parallel will not blend, or an offset that would self-intersect, which the raw
            // parallel does not trim) falls back to offsetting its line projection.
            Err(_) if matches!(self.geom, Geom::Path(_)) =>
            {
                // The corner style has to travel with the fallback: a caller who asked for
                // sharp corners must not silently get smooth ones because their curve took the
                // line-projection route.
                self.to_polyline_curve(&q)?.offset(distance, tol, corner)
            }
            // Native line/arc geometry gets no such fallback, deliberately. hypercurve
            // certifies exact equidistance when offsetting an arc, so an arc whose centre
            // came from an f64 boolean is declined with `RadiusMismatch` — and lowering that
            // to line work first means running the exact offset over thousands of segments,
            // which costs seconds. Callers who want that trade can ask for it explicitly by
            // offsetting `toDegree1()`.
            Err(e) => Err(err(e)),
        }
    }

    /// Intersection points with another curve (both projected into this frame),
    /// returned as 3D points.
    #[wasm_bindgen(js_name = intersect)]
    pub fn intersect(&self, other: &Curve3DJs, tol: Option<f64>) -> Result<Vec<Point3Js>, JsValue>
    {
        // Intersection is a metric query, not a display route — see [`METRIC_CHORD`].
        let q = metric_quality_or(tol);

        // Exact mixed-family path intersection when either side is a conic/spline, so an
        // ellipse is not lowered to line work first. Declines (an algebraic contact with no
        // `Real` coordinates) fall through to the sampled path below.
        if matches!(self.geom, Geom::Path(_)) || matches!(other.geom, Geom::Path(_))
        {
            if let (Ok(pa), Some(pb)) = (
                self.exact_spans().and_then(hcurve::join_curves),
                other.spans_in_frame(&self.frame).and_then(|s| hcurve::join_curves(s).ok()),
            )
            {
                if let Some(hits) = hcurve::intersect_paths(&pa, &pb)
                {
                    return Ok(hits
                        .iter()
                        .map(|xy| {
                            let w = self.frame.to_world(*xy);
                            Point3Js::new(w.x as f64, w.y as f64, w.z as f64)
                        })
                        .collect());
                }
            }
        }

        let a = self.as_curve_string(&q).map_err(err)?;
        // Project other's tessellation into this frame as an open polyline.
        let other_local: Vec<[f64; 2]> = other
            .local_points(&q)
            .map_err(err)?
            .iter()
            .map(|xy| self.frame.to_local(&other.frame.to_world(*xy)))
            .collect();
        let b = hcurve::open_polyline(&other_local).map_err(err)?;

        let hits = hcurve::intersect_open(&a, &b).map_err(err)?;
        Ok(hits
            .iter()
            .map(|xy| {
                let w = self.frame.to_world(*xy);
                Point3Js::new(w.x as f64, w.y as f64, w.z as f64)
            })
            .collect())
    }

    /// World axis-aligned bounding box as `[minx,miny,minz, maxx,maxy,maxz]`.
    ///
    /// Solved exactly from the native geometry rather than min/maxed over a tessellation,
    /// which always fell short on an arc bulge that was not a sample point (a 30°-rotated
    /// 50x25 ellipse under-reported its x extent by ~4e-3).
    ///
    /// For each world axis `e`, `p·e = origin·e + u*(x·e) + v*(y·e)` is a linear functional
    /// of the local coordinates, so its extent is an exact support query in the in-plane
    /// direction `(x·e, y·e)` — see [`hcurve::support_extent`]. A degenerate direction
    /// (world axis perpendicular to the plane) contributes only the origin term.
    ///
    /// A curve in space is measured over its own tessellation.
    #[wasm_bindgen(js_name = bbox)]
    pub fn bbox(&self, tol: Option<f64>) -> Result<Vec<f64>, JsValue>
    {
        if let Some(space) = &self.space
        {
            let (lo, hi) = space.bbox(&tess_quality(tol));
            return Ok(vec![lo.x as f64, lo.y as f64, lo.z as f64, hi.x as f64, hi.y as f64, hi.z as f64]);
        }

        if let Some(exact) = self.bbox_exact()
        {
            return Ok(exact);
        }
        // hypercurve declines exact bounds for some families (a rational-quadratic span
        // blocks with `NativeTopology / Ordering`), so an ellipse has no exact box today.
        // Fall back to min/max over a certified projection — the previous behaviour.
        // A bounding box read off a display-quality polyline falls short of the true bulge
        // of every arc it samples, so this fallback measures a metric one.
        let q = metric_quality_or(tol);
        let pts = self.tessellate(Some(q.chord_tolerance))?;
        if pts.is_empty()
        {
            return Err(JsValue::from_str("Curve3DJs::bbox(): empty curve"));
        }
        let (mut mn, mut mx) = ([f64::MAX; 3], [f64::MIN; 3]);
        for p in &pts
        {
            for (i, c) in [p.x(), p.y(), p.z()].iter().enumerate()
            {
                mn[i] = mn[i].min(*c);
                mx[i] = mx[i].max(*c);
            }
        }
        Ok(vec![mn[0], mn[1], mn[2], mx[0], mx[1], mx[2]])
    }

    /// The exact world box, or `None` when hypercurve cannot decide bounds for this
    /// geometry. Line and circular-arc carriers always succeed, so an arc's bulge is
    /// measured rather than sampled.
    fn bbox_exact(&self) -> Option<Vec<f64>>
    {
        // Only line/arc carriers get an exact box — see `hcurve::SupportGeom`.
        let geom = match &self.geom
        {
            Geom::Open(cs) => hcurve::SupportGeom::Open(cs),
            Geom::Closed(ct) => hcurve::SupportGeom::Closed(ct),
            Geom::Path(_) => return None,
        };
        let o = self.frame.origin;
        let (fx, fy) = (self.frame.x, self.frame.y);
        let axis_world = [
            (o.x as f64, fx.x as f64, fy.x as f64),
            (o.y as f64, fx.y as f64, fy.y as f64),
            (o.z as f64, fx.z as f64, fy.z as f64),
        ];

        let (mut mn, mut mx) = ([0.0f64; 3], [0.0f64; 3]);
        for (i, (origin_c, dx, dy)) in axis_world.iter().enumerate()
        {
            if dx.hypot(*dy) <= 1.0e-15
            {
                // This world axis is normal to the curve's plane: the curve has no extent
                // along it beyond the plane's own offset.
                mn[i] = *origin_c;
                mx[i] = *origin_c;
                continue;
            }
            let (lo, hi) = hcurve::support_extent(&geom, *dx, *dy).ok()?;
            mn[i] = origin_c + lo;
            mx[i] = origin_c + hi;
        }
        Some(vec![mn[0], mn[1], mn[2], mx[0], mx[1], mx[2]])
    }

    /// Construct a straight line between two 3D points (open).
    #[wasm_bindgen(js_name = makeLine)]
    pub fn make_line(a: &Point3Js, b: &Point3Js) -> Result<Curve3DJs, JsValue>
    {
        Curve3DJs::make_polyline(vec![Point3Js { inner: a.inner }, Point3Js { inner: b.inner }], false)
    }

    /// Construct a circular arc through three 3D points (open).
    #[wasm_bindgen(js_name = makeArc)]
    pub fn make_arc(start: &Point3Js, mid: &Point3Js, end: &Point3Js) -> Result<Curve3DJs, JsValue>
    {
        let pts3 = [start.inner, mid.inner, end.inner];
        let frame = Frame::from_points(&pts3).map_err(err)?;
        let s = frame.to_local(&start.inner);
        let m = frame.to_local(&mid.inner);
        let e = frame.to_local(&end.inner);
        let cs = hcurve::arc_3pt(s, m, e).map_err(err)?;
        Ok(Curve3DJs::from_open(frame, cs))
    }

    /// Reverse the curve's direction.
    #[wasm_bindgen(js_name = reverse)]
    pub fn reverse(&self) -> Result<Curve3DJs, JsValue>
    {
        if let Some(space) = &self.space { return Ok(Self::from_space(space.reverse())?.with_holes_of(self)); }
        // Exact reversal for a mixed-family path.
        if let Geom::Path(pg) = &self.geom
        {
            let rev = pg
                .path
                .reversed(&hcurve::policy())
                .map(hcurve::done)
                .map_err(|e| err(format!("reverse: {e:?}")))?;
            return Ok(Curve3DJs::from_path(self.frame.clone(), rev, pg.closed).with_holes_of(self));
        }
        let segs: Vec<Segment2> = self
            .native_segments()
            .unwrap_or_default()
            .iter()
            .rev()
            .map(|s| s.reversed())
            .collect();
        let geom = match &self.geom
        {
            Geom::Open(_) => Geom::Open(
                CurveString2::try_new(segs).map_err(|e| err(format!("reverse: {e:?}")))?,
            ),
            Geom::Closed(_) => Geom::Closed(
                Contour2::try_new(segs).map_err(|e| err(format!("reverse: {e:?}")))?,
            ),
            Geom::Path(_) => unreachable!("Path handled above"),
        };
        Ok(Curve3DJs { frame: self.frame.clone(), geom, space: None, holes: self.cloned_holes() })
    }

    /// Point at normalised arc-length parameter `t` in `[0, 1]`.
    #[wasm_bindgen(js_name = pointAt)]
    pub fn point_at(&self, t: f64) -> Result<Point3Js, JsValue>
    {
        let p = self.point_at_arclen_frac(t)?;
        Ok(Point3Js::new(p.x as f64, p.y as f64, p.z as f64))
    }

    /// Points at many normalised arc-length parameters `ts` at once: the points `pointAt`
    /// gives one by one. On a spline or an ellipse every `pointAt` rebuilds the arc-length
    /// table from a full tessellation; this builds it once for all of them.
    #[wasm_bindgen(js_name = pointsAt)]
    pub fn points_at(&self, ts: Vec<f64>) -> Result<Vec<Point3Js>, JsValue>
    {
        Ok(self
            .points_at_arclen_fracs(&ts)?
            .iter()
            .map(|p| Point3Js::new(p.x as f64, p.y as f64, p.z as f64))
            .collect())
    }

    /// Unit tangent at normalised arc-length parameter `t` in `[0, 1]`.
    #[wasm_bindgen(js_name = tangentAt)]
    pub fn tangent_at(&self, t: f64) -> Result<Vector3Js, JsValue>
    {
        let [from, to] = tangent_span(t);
        let u = match &self.space
        {
            Some(space) => space.tangent_at(t as Real),
            None => unit_chord(self.point_at_arclen_frac(from)?, self.point_at_arclen_frac(to)?),
        };
        Ok(Vector3Js::new(u.x as f64, u.y as f64, u.z as f64))
    }

    /// Unit tangents at many normalised arc-length parameters `ts` at once — `tangentAt`
    /// in one go, with the same single arc-length table as [`Self::points_at`].
    #[wasm_bindgen(js_name = tangentsAt)]
    pub fn tangents_at(&self, ts: Vec<f64>) -> Result<Vec<Vector3Js>, JsValue>
    {
        if let Some(space) = &self.space { return Ok(space.tangents_at(&ts).iter().map(|u| Vector3Js::new(u.x, u.y, u.z)).collect()); }
        let spans: Vec<f64> = ts.iter().flat_map(|&t| tangent_span(t)).collect();
        Ok(self
            .points_at_arclen_fracs(&spans)?
            .chunks(2)
            .map(|ab| unit_chord(ab[0], ab[1]))
            .map(|u| Vector3Js::new(u.x as f64, u.y as f64, u.z as f64))
            .collect())
    }

    /// The arc-length parameter (in `[0, 1]`) at absolute length `len`.
    #[wasm_bindgen(js_name = paramAtLength)]
    pub fn param_at_length(&self, len: f64) -> Result<f64, JsValue>
    {
        if let Some(space) = &self.space { return Ok(space.param_at_length(len as Real) as f64); }
        let (_, cum) = self.arc_length_table(&metric_quality()).map_err(err)?;
        let total = cum.last().copied().unwrap_or(0.0);
        if total <= 0.0
        {
            return Ok(0.0);
        }
        Ok((len / total).clamp(0.0, 1.0))
    }

    /// Native sub-curve between arc-length fractions `t0`, `t1` in `[0, 1]`,
    /// preserving line/arc segments exactly (no tessellation). Always open.
    ///
    /// An exact [`Geom::Path`] still goes through a line approximation: the cut points are
    /// given as *arc-length* fractions, and inverting arc length on a rational conic has no
    /// closed form (hypercurve exposes `inverse_length_parameter_region` for polynomial
    /// Bezier spans only). Trimming a conic exactly needs that inversion, not just
    /// `Curve2::subcurve`, which takes a curve parameter.
    #[wasm_bindgen(js_name = trim)]
    pub fn trim(&self, t0: f64, t1: f64) -> Result<Curve3DJs, JsValue>
    {
        if let Some(space) = &self.space { return Self::spaced(space.trim(t0 as Real, t1 as Real)); }
        let Some(native) = self.native_segments()
        else
        {
            return self.to_line_curve()?.trim(t0, t1);
        };
        let segs = hcurve::trim_segments(native, t0, t1).map_err(err)?;
        let cs = CurveString2::try_new(segs).map_err(|e| err(format!("Curve3DJs::trim: {e:?}")))?;
        Ok(Curve3DJs::from_open(self.frame.clone(), cs))
    }

    /// The arc-length parameter (in `[0, 1]`) of the tessellation vertex closest
    /// to the given 3D point.
    #[wasm_bindgen(js_name = paramClosestToPoint)]
    pub fn param_closest_to_point(&self, p: &Point3Js) -> Result<f64, JsValue>
    {
        // Analytic per-segment projection for native line/arc geometry — a perpendicular
        // foot on a line, a radial projection on an arc — rather than projecting onto
        // tessellation chords. hypercurve has no point-inversion API, so a Geom::Path still
        // falls back to the sampled walk below.
        if let Some(space) = &self.space { return Ok(space.param_closest_to_point(&p.inner) as f64); }
        if let Some(segs) = self.native_segments()
        {
            let local = self.frame.to_local(&p.inner);
            let q = hcurve::point(local[0], local[1]).map_err(err)?;
            return hcurve::param_closest_to_point(segs, &q).map_err(err);
        }
        let (pts, cum) = self.arc_length_table(&metric_quality()).map_err(err)?;
        let total = cum.last().copied().unwrap_or(0.0);
        if pts.len() < 2 || total <= 0.0
        {
            return Ok(0.0);
        }
        // Project `p` onto each polyline segment (not just the sampled vertices) so
        // interior points of a straight span map to the correct arc-length fraction.
        let best = (0..pts.len() - 1).fold((f64::MAX, 0.0f64), |best, i| {
            let a = pts[i];
            let b = pts[i + 1];
            let ab = b - a;
            let len2 = ab.norm_squared() as f64;
            let u = if len2 <= 0.0 { 0.0 } else { ((p.inner - a).dot(&ab) as f64 / len2).clamp(0.0, 1.0) };
            let proj = a + ab * (u as Real);
            let d = (proj - p.inner).norm() as f64;
            if d < best.0
            {
                (d, cum[i] + u * (cum[i + 1] - cum[i]))
            }
            else
            {
                best
            }
        });
        Ok((best.1 / total).clamp(0.0, 1.0))
    }

    /// Defining vertices (span endpoints) as 3D points.
    ///
    /// One point per exact span, plus the final endpoint on an open curve — so an ellipse
    /// yields its four conic span joints, not several hundred sampled points.
    #[wasm_bindgen(js_name = controlPoints)]
    pub fn control_points(&self) -> Vec<Point3Js>
    {
        if let Some(space) = &self.space { return space.control_points(&hcurve::quality()).iter().map(js_point).collect(); }
        let lift = |p: &hypercurve::Point2| {
            let w = self.frame.to_world(seg_local(p));
            Point3Js::new(w.x as f64, w.y as f64, w.z as f64)
        };
        // A spline's control points are its control NET, not its two span endpoints. For
        // line/arc geometry the two notions coincide (a polyline's vertices are its control
        // points), which is why this used to be span-endpoints only.
        if let Some(nurbs) = self.single_spline()
        {
            return nurbs.control_points().iter().map(lift).collect();
        }
        let Ok(spans) = self.exact_spans()
        else
        {
            return Vec::new();
        };
        let mut out: Vec<Point3Js> = spans.iter().map(|c| lift(c.start())).collect();
        if !self.closed()
        {
            if let Some(last) = spans.last()
            {
                out.push(lift(last.end()));
            }
        }
        out
    }

    /// Classify the curve by its exact span families:
    /// `Line` | `Arc` | `Circle` | `Rect` | `Polyline` | `Ellipse` | `Spline`.
    #[wasm_bindgen(js_name = subtype)]
    pub fn subtype(&self) -> String
    {
        if let Some(space) = &self.space { return space.subtype().to_string(); }
        // An exact path is classified by what its spans actually are. This used to return
        // "Ellipse" for *any* Geom::Path, which mislabelled an interpolated NURBS.
        if let Geom::Path(pg) = &self.geom
        {
            let families: Vec<CurveFamily2> = pg.path.curves().iter().map(|c| c.family()).collect();
            let conic = families
                .iter()
                .any(|f| matches!(f, CurveFamily2::RationalQuadraticBezier));
            let spline = families.iter().any(|f| {
                matches!(f, CurveFamily2::Nurbs | CurveFamily2::PolynomialBSpline | CurveFamily2::CubicBezier | CurveFamily2::QuadraticBezier)
            });
            return if spline
            {
                "Spline".to_string()
            }
            else if conic
            {
                "Ellipse".to_string()
            }
            else
            {
                "Polyline".to_string()
            };
        }
        let segs = self.native_segments().unwrap_or_default();
        let closed = matches!(self.geom, Geom::Closed(_));
        let n = segs.len();
        let arcs = segs.iter().filter(|s| matches!(s, Segment2::Arc(_))).count();
        let lines = n - arcs;
        let kind = if closed && arcs > 0 && lines == 0
        {
            "Circle"
        }
        else if !closed && n == 1 && arcs == 1
        {
            "Arc"
        }
        else if !closed && n == 1 && arcs == 0
        {
            "Line"
        }
        else if closed && arcs == 0 && n == 4
        {
            "Rect"
        }
        else if arcs == 0
        {
            "Polyline"
        }
        else
        {
            "Spline"
        };
        kind.to_string()
    }

    /// One `Curve3DJs` per exact span (each an open single-span curve). A conic or spline
    /// span comes back as an exact single-span path, not as a chord.
    #[wasm_bindgen(js_name = spans)]
    pub fn spans(&self) -> Result<Vec<Curve3DJs>, JsValue>
    {
        if let Some(space) = &self.space { return space.segs().iter().map(Self::seg_curve).collect(); }
        self.exact_spans()
            .map_err(err)?
            .into_iter()
            .map(|c| {
                CurvePath2::try_new(vec![c])
                    .map(|p| Curve3DJs::from_path_normalized(self.frame.clone(), p, false))
                    .map_err(|e| err(format!("spans: {e:?}")))
            })
            .collect()
    }

    /// Number of exact spans.
    #[wasm_bindgen(js_name = segmentCount)]
    pub fn segment_count(&self) -> usize
    {
        if let Some(space) = &self.space { return space.segs().len(); }
        match &self.geom
        {
            Geom::Open(cs) => cs.segments().len(),
            Geom::Closed(ct) => ct.segments().len(),
            Geom::Path(pg) => pg.path.curves().len(),
        }
    }

    /// Every exact span, described by the parameters a file format needs to write it.
    ///
    /// One entry per span, in order, matching [`Self::segment_count`]. Each is a plain JS
    /// object tagged by `kind`, carrying world-space 3D points and — for arcs and conics —
    /// the centre, radius, sweep and axes that define the underlying circle or ellipse.
    ///
    /// This exists because the other accessors answer questions a *writer* cannot use.
    /// `subtype()` names the whole curve, not a span, and has no name for "lines and arcs
    /// mixed"; `controlPoints()` returns span endpoints, which is an arc's chord; `knots()`
    /// and `weights()` are empty unless the curve is one single NURBS span. Given only
    /// those, an exporter has to guess — and both of meshup's exporters guessed wrong, one
    /// re-deriving an arc's circle from three tessellated samples and the other writing a
    /// malformed SPLINE for any curve with a fillet in it.
    ///
    /// Deliberately plain data rather than a list of exported objects: a `Vec` of
    /// `#[wasm_bindgen]` structs would hand back N handles for the caller to `free()` on
    /// every export, and this crate has already been bitten by wasm-bindgen ownership
    /// (see `Curve3DJs::concat`, which must take its operand by reference, and
    /// `tests/unit/wasmOwnership.test.ts`). Plain objects own nothing.
    #[wasm_bindgen(js_name = spanParams)]
    pub fn span_params(&self) -> Result<JsValue, JsValue>
    {
        let out: Vec<SpanParamsJs> = match &self.space
        {
            Some(space) => space.segs().iter().map(Self::seg_params).collect::<Result<Vec<_>, _>>()?.into_iter().flatten().collect(),
            None => self.exact_spans().map_err(err)?.iter().map(|c| self.span_params_of(c)).collect(),
        };
        serde_wasm_bindgen::to_value(&out)
            .map_err(|e| JsValue::from_str(&format!("Curve3DJs::spanParams(): {e}")))
    }

    /// Effective polynomial degree: the max over exact spans (line = 1, arc/conic/quadratic
    /// = 2, cubic and above = 3+). A native re-architecture of curvo's single-NURBS
    /// `degree()`. An ellipse is degree 2 and an interpolated NURBS reports its real degree,
    /// where both used to report 1 from the line approximation.
    #[wasm_bindgen(js_name = degree)]
    pub fn degree(&self) -> usize
    {
        if let Some(space) = &self.space { return space.degree(); }
        match &self.geom
        {
            Geom::Open(_) | Geom::Closed(_) => self
                .native_segments()
                .unwrap_or_default()
                .iter()
                .map(|s| match s
                {
                    Segment2::Line(_) => 1usize,
                    Segment2::Arc(_) => 2usize,
                })
                .max()
                .unwrap_or(1),
            Geom::Path(pg) => pg
                .path
                .curves()
                .iter()
                .map(|c| match c.geometry()
                {
                    CurveGeometry2::PolynomialBSpline(s) => s.degree(),
                    CurveGeometry2::Nurbs(n) => n.degree(),
                    other => family_degree(other.family()),
                })
                .max()
                .unwrap_or(1),
        }
    }

    /// Parameter domain. Curves are re-parameterised by normalised arc length,
    /// so the domain is always `[0, 1]`.
    #[wasm_bindgen(js_name = knotsDomain)]
    pub fn knots_domain(&self) -> Vec<f64>
    {
        vec![0.0, 1.0]
    }

    /// The knot vector, when this curve is carried by a single spline span.
    ///
    /// Empty for line/arc geometry and for multi-span paths, which have no single knot
    /// vector. Line/arc curves are re-parameterised by arc length instead.
    #[wasm_bindgen(js_name = knots)]
    pub fn knots(&self) -> Vec<f64>
    {
        self.single_spline().map_or_else(Vec::new, |n| {
            n.knots().iter().filter_map(|r| r.to_f64_lossy()).collect()
        })
    }

    /// The per-control-point weights, when this curve is carried by a single spline span.
    /// Empty otherwise — a native arc is exact, not a weighted rational control net.
    #[wasm_bindgen(js_name = weights)]
    pub fn weights(&self) -> Vec<f64>
    {
        self.single_spline().map_or_else(Vec::new, |n| {
            n.weights().iter().filter_map(|r| r.to_f64_lossy()).collect()
        })
    }

    /// Fillet (round) interior corners with an arc of the given `radius`.
    /// Corners where the radius does not fit are left sharp. Works on both closed
    /// contours (every vertex) and open curve strings (interior vertices only —
    /// the two free endpoints are not corners).
    ///
    /// `at`: optional corner (vertex) indices to fillet. Omit for every corner. Vertex `vi`
    /// is the junction of segment `vi-1` and segment `vi`; closed curves start at 0, open
    /// curves at 1. Indices are resolved on the TS side (see Curve.fillet) so the tolerance
    /// policy for point matching stays out of the kernel.
    #[wasm_bindgen(js_name = fillet)]
    pub fn fillet(&self, radius: f64, at: Option<Vec<usize>>) -> Result<Curve3DJs, JsValue>
    {
        let only = at.as_deref();
        if let Some(space) = &self.space { return Self::spaced(space.fillet(radius as Real, only)); }
        match &self.geom
        {
            Geom::Closed(ct) =>
            {
                let segs = hcurve::fillet_segments(ct.segments(), radius, true, only).map_err(err)?;
                let c = Contour2::try_new(segs).map_err(|e| err(format!("Curve3DJs::fillet: {e:?}")))?;
                Ok(Curve3DJs::from_closed(self.frame.clone(), c))
            }
            Geom::Open(cs) =>
            {
                let segs = hcurve::fillet_segments(cs.segments(), radius, false, only).map_err(err)?;
                let c = CurveString2::try_new(segs).map_err(|e| err(format!("Curve3DJs::fillet: {e:?}")))?;
                Ok(Curve3DJs::from_open(self.frame.clone(), c))
            }
            // Fillet the line approximation of an exact conic path.
            Geom::Path(_) => self.to_line_curve()?.fillet(radius, at),
        }
    }

    /// Chamfer (bevel) interior corners, cutting back `setback` along each edge.
    /// Works on both closed contours and open curve strings (interior vertices only).
    ///
    /// `at`: optional corner (vertex) indices to chamfer. Omit for every corner. Indexing
    /// matches [`Curve3DJs::fillet`].
    #[wasm_bindgen(js_name = chamfer)]
    pub fn chamfer(&self, setback: f64, at: Option<Vec<usize>>) -> Result<Curve3DJs, JsValue>
    {
        let only = at.as_deref();
        if let Some(space) = &self.space { return Self::spaced(space.chamfer(setback as Real, only)); }
        match &self.geom
        {
            Geom::Closed(ct) =>
            {
                let segs = hcurve::chamfer_segments(ct.segments(), setback, true, only).map_err(err)?;
                let c = Contour2::try_new(segs).map_err(|e| err(format!("Curve3DJs::chamfer: {e:?}")))?;
                Ok(Curve3DJs::from_closed(self.frame.clone(), c))
            }
            Geom::Open(cs) =>
            {
                let segs = hcurve::chamfer_segments(cs.segments(), setback, false, only).map_err(err)?;
                let c = CurveString2::try_new(segs).map_err(|e| err(format!("Curve3DJs::chamfer: {e:?}")))?;
                Ok(Curve3DJs::from_open(self.frame.clone(), c))
            }
            // Chamfer the line approximation of an exact conic path.
            Geom::Path(_) => self.to_line_curve()?.chamfer(setback, at),
        }
    }

    /// Join this curve with `others`, in order, into one connected curve.
    ///
    /// Every span is carried across exactly and gaps are bridged with straight connectors,
    /// so joining an arc to a line keeps the arc. The TypeScript layer used to do this by
    /// concatenating `controlPoints()` and running a polyline through them — and since
    /// `controlPoints()` yields only span *endpoints*, a semicircle became its chord. That
    /// is why `Sketch().lineTo().arcTo().close()` lost its arcs: every `Sketch.end()`
    /// funnels through that join.
    ///
    /// `others` are mapped into this curve's plane by an exact similarity. With an operand
    /// out of that plane the result is a curve in space.
    /// NOTE: takes `other` by REFERENCE, one curve at a time, and callers fold.
    ///
    /// It originally took `Vec<Curve3DJs>`, which looks natural but is a trap: wasm-bindgen
    /// unwraps each element by *destroying it into a raw pointer*, so every operand's JS
    /// wrapper was freed on the way in. Callers that reused an input afterwards — and
    /// `Curve.Compound()` sits under every `Sketch.end()` and `ShapeCollection.combine()` —
    /// then hit "null pointer passed to rust". A borrowed argument cannot do that.
    #[wasm_bindgen(js_name = concat)]
    pub fn concat(&self, other: &Curve3DJs) -> Result<Curve3DJs, JsValue>
    {
        let planar = self.space.is_none() && other.space.is_none();
        // In the plane of this curve, or in that of the other when this one is the straight
        // line that has no plane of its own (see `lines_in_frame`).
        let (frame, mut spans, others) =
            if let Some(others) = other.spans_in_frame(&self.frame).filter(|_| planar)
            {
                (self.frame.clone(), self.exact_spans().map_err(err)?, others)
            }
            else if let Some(mine) = self.lines_in_frame(&other.frame).filter(|_| planar)
            {
                (other.frame.clone(), mine, other.exact_spans().map_err(err)?)
            }
            else
            {
                // Out of one plane the two are joined as curves in space.
                return Self::spaced(self.to_space().and_then(|a| a.join(&other.to_space()?)));
            };
        spans.extend(others);
        let path = hcurve::join_curves(spans).map_err(err)?;
        // Decide closure BEFORE normalizing: normalizing to a CurveString2/Contour2 fixes
        // the open/closed choice, so the test has to happen on the path itself.
        let closed = path_is_looped(&path);
        Ok(Curve3DJs::from_path_normalized(frame, path, closed))
    }

    /// Close the curve by appending a straight segment from its end back to its start,
    /// preserving every existing span. Returns an equivalent curve when already closed.
    #[wasm_bindgen(js_name = closePath)]
    pub fn close_path(&self) -> Result<Curve3DJs, JsValue>
    {
        if self.closed()
        {
            return Ok(self.clone_js());
        }
        if let Some(space) = &self.space { return Self::spaced(space.close()); }
        let path = hcurve::path_from_segments(self.native_segments().unwrap_or_default())
            .or_else(|_| Err("Curve3DJs::closePath(): empty curve".to_string()))
            .or_else(|_: String| self.exact_spans().and_then(hcurve::join_curves))
            .map_err(err)?;
        let closed = hcurve::close_path(&path).map_err(err)?;
        Ok(Curve3DJs::from_path_normalized(self.frame.clone(), closed, true))
    }

    /// Extend the curve by `length` along its endpoint tangent(s).
    ///
    /// `side` is `"start"`, `"end"` or `"both"`. The extension is a straight span appended
    /// to the exact geometry, so the original spans survive — this used to rebuild the whole
    /// curve as a polyline through `controlPoints()`, collapsing any arc to a chord.
    /// The straight span that continues `boundary` by `length`, beyond its end or before its
    /// start.
    ///
    /// A line span is continued exactly, from its own delta, so the two are certifiably
    /// collinear and the merge that follows can retire the old endpoint. Anything else falls
    /// back to the curve's world-space endpoint tangent, which is the only direction available
    /// for an arc or a Bezier and is collinear with nothing by construction anyway.
    fn extension_of(&self, boundary: &Curve2, length: f64, at_end: bool)
        -> Result<LineSeg2, JsValue>
    {
        if let Some(native) = match boundary.geometry()
        {
            CurveGeometry2::Line(l) =>
                hcurve::extend_line(&Segment2::Line(l.clone()), length, at_end),
            _ => None,
        }
        {
            return Ok(native);
        }

        let t = self.tangent_at(if at_end { 1.0 } else { 0.0 })?;
        let anchor = if at_end { boundary.end() } else { boundary.start() }.clone();
        let world = self.frame.to_world(seg_local(&anchor));
        let dir = Vector3::new(t.inner.x, t.inner.y, t.inner.z) * (length as Real);
        let tip = if at_end { world + dir } else { world - dir };
        let local = self.frame.to_local(&tip);
        let far = hcurve::point(local[0], local[1]).map_err(err)?;
        let (a, b) = if at_end { (anchor, far) } else { (far, anchor) };
        LineSeg2::try_new(a, b).map_err(|e| err(format!("extend: {e:?}")))
    }

    /// The line/arc segments of another curve, expressed EXACTLY in this curve's frame.
    ///
    /// `spans_in_frame` maps the other curve through an exact similarity, so the segments come
    /// back with their `Real` coordinates intact — no tessellation, no f64 round trip. `None`
    /// when the two are not coplanar, or when the other curve is not line/arc geometry (a
    /// spline has no `Segment2` form; those callers keep their sampled route).
    fn segments_in_frame(&self, other: &Curve3DJs) -> Option<CurveString2>
    {
        let mapped = other.spans_in_frame(&self.frame).and_then(|spans| {
            let segments = spans
                .iter()
                .map(|span| match span.geometry()
                {
                    CurveGeometry2::Line(l) => Some(Segment2::Line(l.clone())),
                    CurveGeometry2::CircularArc(a) => Some(Segment2::Arc(a.clone())),
                    _ => None,
                })
                .collect::<Option<Vec<_>>>()?;
            CurveString2::try_new(segments).ok()
        });
        mapped.or_else(|| self.straight_segments_via_world(other))
    }

    /// Express a STRAIGHT target in this curve's frame by way of world coordinates.
    ///
    /// A straight line lies in infinitely many planes and each curve fits its own: a line held at
    /// both x = 0 and y = 200 is fitted to the y-plane, while the curve being extended onto it
    /// sits in the x-plane. The two frames are then not related by a planar similarity at all, so
    /// `spans_in_frame` declines — correctly, as far as it can tell — even though every point of
    /// the target lies squarely in this curve's plane. Going through world coordinates asks the
    /// question that actually matters: are the target's points in MY plane? For a canonical frame
    /// that mapping is exact, so the extension stays exact too.
    ///
    /// Lines only. An arc is never planar-ambiguous — its plane is the one it curves in — so a
    /// frame mismatch there is a real one, and declining is the right answer.
    fn straight_segments_via_world(&self, other: &Curve3DJs) -> Option<CurveString2>
    {
        const PLANE_TOL: Real = 1.0e-9;

        let native = other.native_segments()?;
        let in_my_plane = |p: &Point3<Real>| {
            (p - self.frame.origin).dot(&self.frame.n).abs() <= PLANE_TOL
        };

        let mut segments = Vec::with_capacity(native.len());
        for segment in native
        {
            let Segment2::Line(line) = segment
            else
            {
                return None;
            };
            let a = other.frame.to_world(seg_local(line.start()));
            let b = other.frame.to_world(seg_local(line.end()));
            if !in_my_plane(&a) || !in_my_plane(&b)
            {
                return None;
            }
            let (pa, pb) = (self.frame.to_local(&a), self.frame.to_local(&b));
            segments.push(Segment2::Line(
                LineSeg2::try_new(
                    hcurve::point(pa[0], pa[1]).ok()?,
                    hcurve::point(pb[0], pb[1]).ok()?,
                )
                .ok()?,
            ));
        }
        CurveString2::try_new(segments).ok()
    }

    /// This curve and a partner expressed in ONE frame, together with the frame they are in.
    ///
    /// Normally that is this curve's own frame, with the partner mapped into it. When the partner
    /// cannot be mapped there, the pair is tried the other way round — this curve in the
    /// PARTNER's frame — because the obstacle is usually not that they are non-coplanar but that
    /// one of them is planar-ambiguous. A straight line lies in infinitely many planes and is
    /// fitted to one of them; a line along X is fitted to XY (its z is constant) and then cannot
    /// take an XZ elevation as a cutter, even though the line lies squarely in it. Working in the
    /// cutter's frame instead costs nothing: the result is the same geometry, carried in a frame
    /// that both curves are exact in.
    fn in_one_frame(&self, other: &Curve3DJs, what: &str)
        -> Result<(Frame, CurveString2, CurveString2), JsValue>
    {
        let own = |c: &Curve3DJs| {
            c.native_segments()
                .and_then(|segments| CurveString2::try_new(segments.to_vec()).ok())
        };

        if let (Some(mine), Some(theirs)) = (own(self), self.segments_in_frame(other))
        {
            return Ok((self.frame.clone(), mine, theirs));
        }
        if let (Some(mine), Some(theirs)) = (other.segments_in_frame(self), own(other))
        {
            return Ok((other.frame.clone(), mine, theirs));
        }
        Err(err(format!("Curve3DJs::{what}(): the two are not coplanar line/arc geometry")))
    }

    /// A probe that continues this curve's end segment along its OWN exact support, far enough
    /// to reach anything nearby. Built by hypercurve from the segment's exact delta, so the
    /// probe's carrier line IS the segment's carrier line — which is what makes a crossing
    /// found on the probe a point the segment itself can be extended to.
    fn support_probe(&self, native: &[Segment2], at_end: bool, reach: f64)
        -> Result<CurveString2, JsValue>
    {
        let index = if at_end { native.len().saturating_sub(1) } else { 0 };
        let segment = native
            .get(index)
            .ok_or_else(|| JsValue::from_str("Curve3DJs::extendToCurve(): empty curve"))?;
        let probe = hcurve::extend_line(segment, reach, at_end).ok_or_else(|| {
            JsValue::from_str(
                "Curve3DJs::extendToCurve(): the end to extend is an arc, which has no straight continuation",
            )
        })?;
        CurveString2::try_new(vec![Segment2::Line(probe)])
            .map_err(|e| err(format!("Curve3DJs::extendToCurve(): probe failed ({e:?})")))
    }

    /// Extend this open curve at `side` until it ends EXACTLY on `other`.
    ///
    /// The whole operation stays inside hypercurve's exact arithmetic: the crossing is found
    /// exactly, kept as a `Point2` with `Real` coordinates, and handed to
    /// `extend_endpoint_to_point`, which rebuilds the end segment with that point verbatim as
    /// its endpoint. The result therefore *touches* the other curve — not to 1e-6, not to
    /// 1e-12, but exactly.
    ///
    /// That distinction is the whole point. Measuring the reach in JavaScript and calling
    /// `extend(length)` lands the endpoint `anchor + direction * length`, which misses the
    /// crossing by a float residue; and since every boolean here is exact, a curve that stops a
    /// residue short of the shape it was extended to does not meet it at all — a cut along the
    /// two of them leaves a hair-thin bridge rather than separating the piece.
    ///
    /// Errors (so the caller can fall back) when: the curve is closed, either side is not
    /// line/arc geometry, the two are not coplanar, the end segment is an arc, or nothing
    /// crosses the probe ahead of the endpoint.
    #[wasm_bindgen(js_name = extendToCurve)]
    pub fn extend_to_curve(&self, other: &Curve3DJs, side: &str) -> Result<Curve3DJs, JsValue>
    {
        if self.closed()
        {
            return Err(JsValue::from_str("Curve3DJs::extendToCurve(): cannot extend a closed curve"));
        }
        let at_end = match side
        {
            "end" => true,
            "start" => false,
            other => return Err(err(format!("Curve3DJs::extendToCurve(): unknown side '{other}'"))),
        };

        let (frame, cs, target) = self.in_one_frame(other, "extendToCurve")?;
        let native = cs.segments();

        // Long enough to reach past the target, on the same rule the sampled route used.
        let reach = hcurve::length_open(&cs, &metric_quality()).map_err(err)? * 10.0
            + hcurve::length_open(&target, &metric_quality()).map_err(err)? * 2.0
            + 1000.0;
        let probe = self.support_probe(native, at_end, reach)?;

        let anchor = if at_end
        {
            native.last().map(Segment2::end)
        }
        else
        {
            native.first().map(Segment2::start)
        }
        .ok_or_else(|| JsValue::from_str("Curve3DJs::extendToCurve(): empty curve"))?
        .clone();

        // Nearest crossing ahead of the endpoint. Every hit on the probe is ahead of it by
        // construction (the probe starts at the endpoint and runs outward), so only a hit AT
        // the endpoint — the curve already touching — is dropped. Ordering is a choice, not a
        // coordinate: comparing in f64 costs the answer nothing.
        let hits = hcurve::intersect_open_exact(&probe, &target).map_err(err)?;
        let nearest = hits
            .into_iter()
            .filter_map(|hit| {
                let d = hit.distance_squared(&anchor).to_f64_lossy()?;
                (d > 0.0).then_some((d, hit))
            })
            .min_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal))
            .map(|(_, hit)| hit)
            .ok_or_else(|| {
                JsValue::from_str("Curve3DJs::extendToCurve(): nothing crosses ahead of that end")
            })?;

        let extended = hcurve::extend_to_point(&cs, nearest, at_end).map_err(err)?;
        Ok(Curve3DJs::from_open(frame, extended))
    }

    /// Split this open curve at every point where `cutter` crosses it, EXACTLY.
    ///
    /// The pieces are trimmed with hypercurve's `trim_between_points` between the curve's own
    /// endpoints and the exact crossings, so a piece ends precisely on the cutter instead of at
    /// the nearest sampled arc-length parameter. (`trim(t0, t1)` cannot do this: it maps a
    /// fraction of arc length onto f64 parameters, and the arc length of an arc is
    /// transcendental — there is no exact fraction to trim at.)
    ///
    /// Returns the pieces in order along the curve; a single piece means nothing crossed.
    #[wasm_bindgen(js_name = splitAtCurve)]
    pub fn split_at_curve(&self, cutter: &Curve3DJs) -> Result<Vec<Curve3DJs>, JsValue>
    {
        if self.closed()
        {
            return Err(JsValue::from_str("Curve3DJs::splitAtCurve(): cannot split a closed curve"));
        }
        let (frame, cs, knife) = self.in_one_frame(cutter, "splitAtCurve")?;
        let native = cs.segments();

        let start = native.first().map(Segment2::start).expect("non-empty").clone();
        let end = native.last().map(Segment2::end).expect("non-empty").clone();

        // Order the crossings along the curve. The parameter is only used to sort them; the
        // points themselves stay exact, and it is those that the trims cut at.
        let mut hits: Vec<(f64, Point2)> = hcurve::intersect_open_exact(&cs, &knife)
            .map_err(err)?
            .into_iter()
            .filter_map(|hit| {
                let t = hcurve::param_closest_to_point(native, &hit).ok()?;
                (t > 0.0 && t < 1.0).then_some((t, hit))
            })
            .collect();
        hits.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
        hits.dedup_by(|a, b| (a.0 - b.0).abs() <= 1.0e-12);

        let mut cuts: Vec<Point2> = Vec::with_capacity(hits.len() + 2);
        cuts.push(start);
        cuts.extend(hits.into_iter().map(|(_, hit)| hit));
        cuts.push(end);

        let mut pieces = Vec::with_capacity(cuts.len() - 1);
        for pair in cuts.windows(2)
        {
            match hcurve::trim_between_points(&cs, &pair[0], &pair[1])
            {
                Ok(piece) => pieces.push(Curve3DJs::from_open(frame.clone(), piece)),
                // A zero-length window (two crossings at one point) is not a piece.
                Err(_) =>
                {}
            }
        }
        if pieces.is_empty()
        {
            return Err(JsValue::from_str("Curve3DJs::splitAtCurve(): no piece survived the split"));
        }
        Ok(pieces)
    }

    #[wasm_bindgen(js_name = extend)]
    pub fn extend(&self, length: f64, side: &str) -> Result<Curve3DJs, JsValue>
    {
        if self.closed()
        {
            return Err(JsValue::from_str("Curve3DJs::extend(): cannot extend a closed curve"));
        }
        let (at_start, at_end) = match side
        {
            "start" => (true, false),
            "end" => (false, true),
            "both" => (true, true),
            other => return Err(err(format!("Curve3DJs::extend(): unknown side '{other}'"))),
        };
        if let Some(space) = &self.space { return Self::spaced(space.extend_sides(length as Real, at_start, at_end)); }

        let mut spans = self.exact_spans().map_err(err)?;
        // Only the TIP goes through world coordinates. The extension's other end is the exact
        // point the curve already ends at, reused verbatim — round-tripping it through
        // `to_world` and back left a sub-picometre gap that hypercurve could not certify as
        // zero, so `join_curves` bridged it with a connector line and every extended curve
        // carried a degenerate span. Nothing noticed, because the caller's collinear merge was
        // a TypeScript pass that dropped coincident vertices as a side effect.
        if at_end
        {
            let last = spans.last().map_or_else(|| unreachable!("non-empty"), Clone::clone);
            let seg = self.extension_of(&last, length, true)?;
            spans.push(Curve2::from(seg));
        }
        if at_start
        {
            let first = spans.first().map_or_else(|| unreachable!("non-empty"), Clone::clone);
            let seg = self.extension_of(&first, length, false)?;
            spans.insert(0, Curve2::from(seg));
        }
        let path = hcurve::join_curves(spans).map_err(err)?;
        Ok(Curve3DJs::from_path_normalized(self.frame.clone(), path, false))
    }

    /// Per-axis scale about `origin`, exact for **closed** curves.
    ///
    /// A per-axis scale is not a similarity, so hypercurve's `transform_similarity` cannot
    /// express it — but the map it induces *within* the curve's plane is a plain 2D affine,
    /// and `CurveRegion2::transform_affine` accepts one. Scaling a circle by `[2, 1, 1]`
    /// therefore yields an exact **ellipse** of rational conic spans.
    ///
    /// Returns an error for open curves (a region is required) and for a scale that
    /// collapses the plane; the caller falls back to resampling.
    #[wasm_bindgen(js_name = scaleNonUniform)]
    pub fn scale_non_uniform(
        &self,
        sx: f64,
        sy: f64,
        sz: f64,
        origin: &Point3Js,
    ) -> Result<Curve3DJs, JsValue>
    {
        let path = self
            .closed_path()
            .ok_or_else(|| JsValue::from_str("scaleNonUniform(): closed curve required"))?;

        let s = Vector3::new(sx as Real, sy as Real, sz as Real);
        let scale_v = |v: Vector3<Real>| Vector3::new(v.x * s.x, v.y * s.y, v.z * s.z);
        // Where the frame's own axes land under the scale.
        let (fx, fy) = (scale_v(self.frame.x), scale_v(self.frame.y));
        let n = fx.cross(&fy);
        if !(n.norm().is_finite()) || n.norm() <= 1.0e-12
        {
            return Err(JsValue::from_str("scaleNonUniform(): scale collapses the curve's plane"));
        }
        // Orthonormal basis of the image plane, and the scaled origin.
        let xn = fx / fx.norm();
        let yn = n.cross(&xn);
        let yn = yn / yn.norm();
        let o = self.frame.origin;
        let scaled_origin = Point3::new(
            origin.inner.x + (o.x - origin.inner.x) * s.x,
            origin.inner.y + (o.y - origin.inner.y) * s.y,
            origin.inner.z + (o.z - origin.inner.z) * s.z,
        );
        // Local (u,v) maps to u*fx + v*fy, re-expressed in the image basis.
        let (m00, m10) = (fx.dot(&xn) as f64, fx.dot(&yn) as f64);
        let (m01, m11) = (fy.dot(&xn) as f64, fy.dot(&yn) as f64);

        let paths = hcurve::transform_affine_path(&path, m00, m01, m10, m11, 0.0, 0.0)
            .ok_or_else(|| JsValue::from_str("scaleNonUniform(): hypercurve declined the transform"))?;
        let out = paths
            .into_iter()
            .next()
            .ok_or_else(|| JsValue::from_str("scaleNonUniform(): empty result"))?;
        let frame = Frame { origin: scaled_origin, x: xn, y: yn, n: xn.cross(&yn) };
        // Every hole takes the same map about the same origin. One a hole cannot take fails
        // the whole region: the caller's resampling fallback then handles boundary and holes
        // together, rather than this returning a region whose holes no longer fit it.
        let holes = self
            .holes
            .iter()
            .map(|h| h.scale_non_uniform(sx, sy, sz, origin))
            .collect::<Result<Vec<_>, _>>()?;
        let mut out = Curve3DJs::from_path_normalized(frame, out, true);
        out.holes = holes;
        Ok(out)
    }

    /// Mirror across the plane through `origin` with unit normal `normal`.
    ///
    /// Costs nothing geometrically. A reflection `R` is affine, so for a planar curve
    /// `R(o + x*u + y*v) = R(o) + R(x)*u + R(y)*v` — the local `(u, v)` coordinates are
    /// unchanged and only the frame moves. A mirrored circle therefore stays two arc spans,
    /// where this used to reflect the tessellated boundary and rebuild a ~500-segment
    /// polyline, permanently destroying the geometry to apply an isometry.
    ///
    /// The reflected frame's normal is recomputed from `x cross y`, which correctly flips:
    /// a reflection reverses orientation.
    #[wasm_bindgen(js_name = mirror)]
    pub fn mirror(&self, normal: &Vector3Js, origin: &Point3Js) -> Result<Curve3DJs, JsValue>
    {
        let n = normal.inner;
        let len = n.norm();
        if !(len.is_finite() && len > 0.0)
        {
            return Err(JsValue::from_str("Curve3DJs::mirror(): degenerate plane normal"));
        }
        let n = n / len;
        let reflect_pt = |p: Point3<Real>| -> Point3<Real> {
            let d = (p - origin.inner).dot(&n);
            p - n * (2.0 * d)
        };
        let reflect_vec = |v: Vector3<Real>| -> Vector3<Real> { v - n * (2.0 * v.dot(&n)) };

        let x = reflect_vec(self.frame.x);
        let y = reflect_vec(self.frame.y);
        let frame = Frame { origin: reflect_pt(self.frame.origin), x, y, n: x.cross(&y) };
        let holes = self
            .holes
            .iter()
            .map(|h| h.mirror(normal, origin))
            .collect::<Result<Vec<_>, _>>()?;
        Ok(Curve3DJs {
            frame,
            geom: self.geom.clone(),
            space: self.space.as_ref().map(|s| s.mirror(&n, &origin.inner)),
            holes,
        })
    }

    /// Deep copy.
    #[wasm_bindgen(js_name = clone)]
    pub fn clone_js(&self) -> Curve3DJs
    {
        Curve3DJs {
            frame: self.frame.clone(),
            geom: self.geom.clone(),
            space: self.space.clone(),
            holes: self.cloned_holes(),
        }
    }

    /// Merge runs of adjacent, same-direction line segments into one.
    ///
    /// Collinearity is certified exactly by hypercurve, which also handles the closed seam and
    /// leaves arcs and deliberate collinear reversals alone. An exact path has no native
    /// segment topology to merge, so it is returned unchanged.
    #[wasm_bindgen(js_name = mergeCollinear)]
    pub fn merge_collinear(&self) -> Result<Curve3DJs, JsValue>
    {
        match &self.geom
        {
            Geom::Closed(ct) =>
            {
                let segs = hcurve::merge_collinear(ct.segments(), true).map_err(err)?;
                let c = Contour2::try_new(segs)
                    .map_err(|e| err(format!("Curve3DJs::mergeCollinear: {e:?}")))?;
                Ok(Curve3DJs::from_closed(self.frame.clone(), c))
            }
            Geom::Open(cs) =>
            {
                let segs = hcurve::merge_collinear(cs.segments(), false).map_err(err)?;
                let c = CurveString2::try_new(segs)
                    .map_err(|e| err(format!("Curve3DJs::mergeCollinear: {e:?}")))?;
                Ok(Curve3DJs::from_open(self.frame.clone(), c))
            }
            Geom::Path(_) => Ok(self.clone_js()),
        }
    }

    /// Whether the curve crosses itself away from its shared vertices.
    ///
    /// Decided exactly by hypercurve, with the predicates its intersection kernel uses and an
    /// AABB prefilter — not by sampling. An exact path (conic / Bezier / spline) has no native
    /// self-contact query, so it is answered on its certified line projection, which is what
    /// the caller was doing for every curve.
    #[wasm_bindgen(js_name = selfIntersects)]
    pub fn self_intersects(&self, tol: Option<f64>) -> Result<bool, JsValue>
    {
        match &self.geom
        {
            Geom::Closed(ct) => hcurve::self_intersects(ct.segments(), true).map_err(err),
            Geom::Open(cs) => hcurve::self_intersects(cs.segments(), false).map_err(err),
            Geom::Path(_) => self.to_polyline_curve(&tess_quality(tol))?.self_intersects(tol),
        }
    }

    /// Whether the geometry is curved anywhere — a circular arc, or any conic / Bezier /
    /// spline span. Named for the line/arc case it was introduced for; on an exact path it
    /// answers the same underlying question ("is this more than straight line work?"), which
    /// the old line approximation always answered `false` to.
    #[wasm_bindgen(js_name = hasArcs)]
    pub fn has_arcs(&self) -> bool
    {
        if let Some(space) = &self.space { return space.segs().iter().any(|s| matches!(s, Seg::Arc { .. })); }
        match &self.geom
        {
            Geom::Open(_) | Geom::Closed(_) => self
                .native_segments()
                .unwrap_or_default()
                .iter()
                .any(|s| matches!(s, hypercurve::Segment2::Arc(_))),
            Geom::Path(pg) => pg
                .path
                .curves()
                .iter()
                .any(|c| !matches!(c.family(), CurveFamily2::Line)),
        }
    }

    /// Tessellate each native segment separately, returning a JS array of flat 3D
    /// point arrays (`Array<Float64Array>`, `[x,y,z,...]` per segment). Lets the TS
    /// layer rebuild a faithful compound curve (one span per arc/line) instead of a
    /// single flattened polyline.
    #[wasm_bindgen(js_name = segmentTessellations)]
    pub fn segment_tessellations(&self, tol: Option<f64>) -> Result<JsValue, JsValue>
    {
        let q = tess_quality(tol);
        let out = js_sys::Array::new();
        // One array per EXACT span, whatever the family. A conic path used to come back as
        // a single lumped polyline, so the TS layer could not tell its spans apart.
        for span in self.exact_spans().map_err(err)?
        {
            let path = CurvePath2::try_new(vec![span])
                .map_err(|e| err(format!("hcurve: span path failed ({e:?})")))?;
            let pts2d = hcurve::tessellate_path(&path, &q).map_err(err)?;
            let flat: Vec<f64> = pts2d
                .iter()
                .flat_map(|xy| {
                    let w = self.frame.to_world(*xy);
                    [w.x as f64, w.y as f64, w.z as f64]
                })
                .collect();
            out.push(&js_sys::Float64Array::from(flat.as_slice()).into());
        }
        Ok(out.into())
    }

    /// Whether the curve lies in a plane. A curve in space does not.
    #[wasm_bindgen(js_name = isPlanar)]
    pub fn is_planar(&self) -> bool
    {
        self.space.is_none()
    }

    /// The curve's plane as three vectors `[normal, localX, localY]`.
    #[wasm_bindgen(js_name = getOnPlane)]
    pub fn get_on_plane(&self) -> Vec<Vector3Js>
    {
        let v = |u: Vector3<Real>| Vector3Js::new(u.x as f64, u.y as f64, u.z as f64);
        vec![v(self.frame.n), v(self.frame.x), v(self.frame.y)]
    }

    /// Uniform scale about the world origin (hypercurve supports only uniform,
    /// similarity scaling of planar curves).
    #[wasm_bindgen(js_name = scale)]
    pub fn scale(&self, s: f64) -> Result<Curve3DJs, JsValue>
    {
        if !(s.is_finite() && s.abs() > 1e-12)
        {
            return Err(JsValue::from_str("Curve3DJs::scale(): invalid scale factor"));
        }
        let sim = hcurve::similarity(s, 0.0, 0.0, s, 0.0, 0.0).map_err(err)?;
        let geom = match &self.geom
        {
            Geom::Open(cs) => Geom::Open(hcurve::transform_open(cs, &sim).map_err(err)?),
            Geom::Closed(ct) => Geom::Closed(hcurve::transform_contour(ct, &sim).map_err(err)?),
            Geom::Path(pg) =>
            {
                let path = pg
                    .path
                    .transform_similarity(&sim, &hcurve::policy())
                    .map(hcurve::done)
                    .map_err(|e| err(format!("Curve3DJs::scale: {e:?}")))?;
                Geom::Path(PathGeom::new(path, pg.closed))
            }
        };
        let mut frame = self.frame.clone();
        frame.origin = Point3::new(frame.origin.x * s as Real, frame.origin.y * s as Real, frame.origin.z * s as Real);
        let space = self.space.as_ref().map(|c| c.scale(s as Real));
        let holes = self.holes.iter().map(|h| h.scale(s)).collect::<Result<Vec<_>, _>>()?;
        Ok(Curve3DJs { frame, geom, space, holes })
    }

    /// Rotate the curve by a unit quaternion `(w, x, y, z)` about the origin.
    #[wasm_bindgen(js_name = rotateQuaternion)]
    pub fn rotate_quaternion(&self, w: f64, x: f64, y: f64, z: f64) -> Curve3DJs
    {
        let q = nalgebra::UnitQuaternion::from_quaternion(nalgebra::Quaternion::new(
            w as Real, x as Real, y as Real, z as Real,
        ));
        let mut frame = self.frame.clone();
        frame.origin = q * frame.origin;
        frame.x = q * frame.x;
        frame.y = q * frame.y;
        frame.n = q * frame.n;
        let space = self.moved(Vector3::zeros(), q);
        let holes = self.holes.iter().map(|h| h.rotate_quaternion(w, x, y, z)).collect();
        Curve3DJs { frame, geom: self.geom.clone(), space, holes }
    }

    /// Rotate the curve by `angle` radians about a world axis through the origin.
    /// A planar curve rotates rigidly, so only its frame changes.
    #[wasm_bindgen(js_name = rotateAxis)]
    pub fn rotate_axis(&self, angle: f64, ax: f64, ay: f64, az: f64) -> Result<Curve3DJs, JsValue>
    {
        let axis = Vector3::new(ax as Real, ay as Real, az as Real);
        if axis.norm() < 1e-12
        {
            return Err(JsValue::from_str("Curve3DJs::rotateAxis(): zero axis"));
        }
        let rot = nalgebra::Rotation3::from_axis_angle(
            &nalgebra::Unit::new_normalize(axis),
            angle as Real,
        );
        let mut frame = self.frame.clone();
        frame.origin = rot * frame.origin;
        frame.x = rot * frame.x;
        frame.y = rot * frame.y;
        frame.n = rot * frame.n;
        let space = self.moved(Vector3::zeros(), UnitQuaternion::from_rotation_matrix(&rot));
        let holes = self
            .holes
            .iter()
            .map(|h| h.rotate_axis(angle, ax, ay, az))
            .collect::<Result<Vec<_>, _>>()?;
        Ok(Curve3DJs { frame, geom: self.geom.clone(), space, holes })
    }

    /// Boolean against another closed curve (`union`/`intersection`/`difference`/
    /// `xor`), computed on **native geometry** (arcs/lines preserved, nothing
    /// tessellated). The other curve is mapped into this curve's plane by an exact
    /// similarity; both must be closed and coplanar. Results are native regions
    /// (exterior + holes) in this frame — feed them straight into further booleans
    /// to keep chained ops fast and compact. Errors (→ caller may fall back) when
    /// inputs are open / non-coplanar or hypercurve declines the topology.
    #[wasm_bindgen(js_name = boolean)]
    pub fn boolean(&self, other: &Curve3DJs, op: &str, _tol: Option<f64>) -> Result<Vec<BooleanRegion3DJs>, JsValue>
    {
        let op = parse_op(op)?;

        // An exact operand goes through hypercurve's mixed-family region boolean, so a
        // conic boundary is never lowered to line work. `native_closed_contour()` below
        // tessellates a closed Geom::Path, which is why this method's "arcs preserved,
        // nothing tessellated" guarantee used to hold for circles but not for ellipses.
        if matches!(self.geom, Geom::Path(_)) || matches!(other.geom, Geom::Path(_))
        {
            if let (Some(pa), Some(pb)) = (self.closed_path(), other.closed_path_in_frame(&self.frame))
            {
                if let Some(paths) = hcurve::boolean_paths(&pa, &pb, op)
                {
                    return Ok(paths
                        .into_iter()
                        .map(|p| BooleanRegion3DJs {
                            exterior: Curve3DJs::from_path_normalized(self.frame.clone(), p, true),
                            holes: Vec::new(),
                        })
                        .collect());
                }
            }
        }

        let a = self
            .native_closed_contour()
            .ok_or_else(|| JsValue::from_str("Curve3DJs::boolean(): 'this' is not a closed region"))?;
        let b = other
            .contour_in_frame(&self.frame)
            .ok_or_else(|| JsValue::from_str("Curve3DJs::boolean(): other is not a coplanar closed region"))?;

        let regions = match hcurve::boolean_native(&a, &b, op)
        {
            Some(r) => r,
            // hypercurve declined even after its tolerance ladder and simulation-of-
            // simplicity nudge. This is reachable now that joins preserve arcs: a chained
            // boolean feeds back genuine arc-arc tangencies where it used to see chorded
            // line work, and an exactly-tangent arc pair is topology hypercurve will not
            // decide. Retry on line work rather than failing the operation outright.
            None =>
            {
                let (la, lb) = (self.to_polyline_curve(&hcurve::quality())?, other.to_polyline_curve(&hcurve::quality())?);
                let (pa, pb) = (
                    la.native_closed_contour().ok_or_else(|| {
                        JsValue::from_str("Curve3DJs::boolean(): 'this' is not a closed region")
                    })?,
                    lb.contour_in_frame(&self.frame).ok_or_else(|| {
                        JsValue::from_str("Curve3DJs::boolean(): other is not a coplanar closed region")
                    })?,
                );
                hcurve::boolean_native(&pa, &pb, op).ok_or_else(|| {
                    JsValue::from_str("Curve3DJs::boolean(): hypercurve declined the topology")
                })?
            }
        };

        Ok(regions
            .into_iter()
            .map(|nr| {
                let exterior = Curve3DJs::from_closed_normalized(self.frame.clone(), nr.exterior);
                let holes = nr
                    .holes
                    .into_iter()
                    .map(|h| Curve3DJs::from_closed_normalized(self.frame.clone(), h))
                    .collect();
                BooleanRegion3DJs { exterior, holes }
            })
            .collect())
    }
}

/// A boolean-result region: an exterior curve and the hole curves it owns.
/// Mirrors curvo's `BooleanRegionJs` for the hypercurve-backed `Curve3DJs`.
#[wasm_bindgen]
pub struct BooleanRegion3DJs
{
    exterior: Curve3DJs,
    holes: Vec<Curve3DJs>,
}

#[wasm_bindgen]
impl BooleanRegion3DJs
{
    /// The exterior boundary curve.
    #[wasm_bindgen(getter)]
    pub fn exterior(&self) -> Curve3DJs
    {
        self.exterior.clone_js()
    }

    /// The interior hole curves.
    #[wasm_bindgen(js_name = holes)]
    pub fn holes(&self) -> Vec<Curve3DJs>
    {
        self.holes.iter().map(|h| h.clone_js()).collect()
    }

    /// Number of holes.
    #[wasm_bindgen(js_name = holeCount)]
    pub fn hole_count(&self) -> usize
    {
        self.holes.len()
    }
}

impl Curve3DJs
{
    /// This curve's native closed contour (only when it is a closed region).
    fn native_closed_contour(&self) -> Option<Contour2>
    {
        match &self.geom
        {
            Geom::Closed(ct) => Some(ct.clone()),
            Geom::Path(pg) if pg.closed =>
            {
                // A line contour of the closed ellipse for native boolean ops. On the
                // display profile on purpose: the boolean's OUTPUT is geometry the caller
                // keeps and meshes, so its density is a rendering decision, not a metric one.
                let pts = hcurve::tessellate_path(&pg.path, &hcurve::quality()).ok()?;
                hcurve::closed_contour(&pts).ok()
            }
            Geom::Open(_) | Geom::Path(_) => None,
        }
    }

    /// This curve's native closed contour, mapped into `target`'s frame via an
    /// exact similarity. `None` if not a closed region or not coplanar with target.
    fn contour_in_frame(&self, target: &Frame) -> Option<Contour2>
    {
        let ct = self.native_closed_contour()?;
        let sim = target.similarity_from(&self.frame)?;
        ct.transform_similarity(&sim).ok()
    }

    /// This curve's geometry as an open curve string in its own local frame
    /// (a closed contour's segments are reused directly).
    fn as_curve_string(&self, q: &hcurve::TessQuality) -> Result<CurveString2, String>
    {
        match &self.geom
        {
            Geom::Open(cs) => Ok(cs.clone()),
            // A contour is line/arc topology already, and a `CurveString2` holds exactly the
            // same segments — it is only the closure that differs. Reusing them keeps the
            // exact arcs, where tessellating first handed `intersect` a polyline whose
            // accuracy was capped by whatever the display quality happened to be.
            Geom::Closed(ct) => CurveString2::try_new(ct.segments().to_vec())
                .map_err(|e| format!("hcurve: contour as curve string failed ({e:?})")),
            Geom::Path(pg) =>
            {
                let pts = hcurve::tessellate_path(&pg.path, q)?;
                hcurve::open_polyline(&pts)
            }
        }
    }

}

fn err(e: String) -> JsValue
{
    JsValue::from_str(&e)
}

fn parse_op(op: &str) -> Result<BooleanOp, JsValue>
{
    match op
    {
        "union" => Ok(BooleanOp::Union),
        "intersection" => Ok(BooleanOp::Intersection),
        "difference" => Ok(BooleanOp::Difference),
        "xor" => Ok(BooleanOp::Xor),
        other => Err(JsValue::from_str(&format!("Curve3DJs: unknown boolean op '{other}'"))),
    }
}

//// CURVE IMPORT (SVG / DXF) ////

/// The result of importing a document into native curves: the `Curve3DJs` list plus any
/// non-fatal warnings (unsupported or skipped content).
#[cfg(any(feature = "svg-io", feature = "dxf-io"))]
#[wasm_bindgen]
pub struct CurveImportJs
{
    curves: Vec<Curve3DJs>,
    warnings: Vec<String>,
}

#[cfg(any(feature = "svg-io", feature = "dxf-io"))]
#[wasm_bindgen]
impl CurveImportJs
{
    /// Move the imported curves out (call once). Leaves the result empty.
    #[wasm_bindgen(js_name = takeCurves)]
    pub fn take_curves(&mut self) -> Vec<Curve3DJs>
    {
        std::mem::take(&mut self.curves)
    }

    /// Non-fatal warnings gathered during import (skipped elements/commands).
    #[wasm_bindgen(getter)]
    pub fn warnings(&self) -> Vec<String>
    {
        self.warnings.clone()
    }
}

/// Lift imported planar curves into `Curve3DJs` on the XY plane at z = 0.
#[cfg(any(feature = "svg-io", feature = "dxf-io"))]
fn imported_to_curves(imported: Vec<crate::io::curves::ImportedCurve>) -> Vec<Curve3DJs>
{
    use crate::io::curves::ImportedCurve;

    let frame = Frame::from_center_normal(Point3::origin(), Vector3::z());
    imported
        .into_iter()
        .map(|c| match c
        {
            ImportedCurve::Open(cs) => Curve3DJs::from_open(frame.clone(), cs),
            ImportedCurve::Closed(ct) => Curve3DJs::from_closed(frame.clone(), ct),
            // A Bezier, an <ellipse> or a DXF ELLIPSE/SPLINE arrives as an exact path and
            // stays one.
            ImportedCurve::Path(path, closed) =>
            {
                Curve3DJs::from_path_normalized(frame.clone(), path, closed)
            }
        })
        .collect()
}

/// Import an SVG document into native planar curves. Lines, circular arcs and Béziers are
/// all kept exact — a `C` command arrives as a `CubicBezier2` span, not as chords.
/// Unsupported path commands (elliptical arcs with rx ≠ ry) are skipped and surfaced via
/// `warnings`. Coordinates are SVG-space (y-down) at z = 0.
#[cfg(feature = "svg-io")]
#[wasm_bindgen(js_name = importSvgCurves)]
pub fn import_svg_curves(doc: &str) -> Result<CurveImportJs, JsValue>
{
    let (imported, warnings) = crate::io::svg_curves::import_svg_curves(doc)
        .map_err(|e| err(format!("SVG import failed: {e:?}")))?;
    Ok(CurveImportJs { curves: imported_to_curves(imported), warnings })
}

/// Import a DXF drawing into native planar curves.
///
/// LWPOLYLINE and POLYLINE bulges become real arcs, ARC and CIRCLE are exact rather than
/// sampled, and ELLIPSE, SPLINE and INSERT (resolved against the block table) are read
/// instead of dropped. Entity types with no curve meaning are counted and reported via
/// `warnings`. 2D content only — `MeshJs.fromDXF` still handles 3D.
#[cfg(feature = "dxf-io")]
#[wasm_bindgen(js_name = importDxfCurves)]
pub fn import_dxf_curves(bytes: &[u8]) -> Result<CurveImportJs, JsValue>
{
    let (imported, warnings) = crate::io::dxf_curves::import_dxf_curves(bytes)
        .map_err(|e| err(format!("DXF import failed: {e:?}")))?;
    Ok(CurveImportJs { curves: imported_to_curves(imported), warnings })
}

/// Import a DXF drawing as **flat entity records** — the drawing, not geometry to model with.
///
/// The counterpart to [`import_dxf_curves`], which answers "what curves are in this file".
/// This one answers "what is in this file at all": every entity keeps its layer, colour,
/// linetype and extrusion, an ARC stays a centre/radius/angles, a polyline keeps its bulges,
/// and INSERTs are left unexpanded against the block table. Interpreting any of it — block
/// expansion, OCS, unit guessing — is the caller's job, which is the point: those are the
/// awkward parts, and they are better iterated on in TypeScript against real files.
///
/// Returned as a **JSON string**, not through `serde-wasm-bindgen`. That serializer silently
/// drops `#[serde(flatten)]` and internally-tagged enums, both of which `DxfDoc` uses for its
/// entity kinds, so entities arrived as `{}`. `serde_json` + `JSON.parse` keeps them.
///
/// Coordinates are exactly as the file has them: DXF's Y-up frame, in the file's own units.
#[cfg(feature = "dxf-io")]
#[wasm_bindgen(js_name = importDxfDocument)]
pub fn import_dxf_document(bytes: &[u8]) -> Result<String, JsValue>
{
    let doc = crate::io::dxf_entities::import_dxf_entities(bytes)
        .map_err(|e| err(format!("DXF import failed: {e:?}")))?;
    serde_json::to_string(&doc).map_err(|e| err(format!("DXF document serialisation failed: {e}")))
}
