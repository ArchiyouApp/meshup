//! A curve in space: a chain of simple segments in f64.
//!
//! The planar curve (`hcurve`, exact arithmetic) is where booleans, offsets and exact corners
//! live. This is its counterpart for what does not lie in a plane: a helix, a polyline or a
//! spline through 3D points, a sweep path. Such a curve needs evaluation, length,
//! tessellation, closest point, cutting and stable frames, and no booleans, so plain f64 does.
//!
//! * [`Seg`] is one piece with its own parameter `u` in `[0, 1]`: a line, a circular arc, a
//!   helix on a cylinder or cone, or a cubic Bezier. A spline is stored as its Bezier pieces,
//!   so nothing here knows about knots.
//! * [`SpaceCurve`] is the chain. Its public parameter `t` in `[0, 1]` is the fraction of the
//!   **arc length**, as on the planar curve.

mod closest;
mod corner;
mod edit;
mod frames;
mod measure;
mod spline;
mod tessellate;

use crate::float_types::{Real, TAU, tolerance};
use crate::sketch::sweep::ax2_x_direction;
use nalgebra::{Point3, Vector3};

/// One piece of a space curve, parametrised over `u` in `[0, 1]`.
#[derive(Clone, Debug, PartialEq)]
pub enum Seg
{
    Line
    {
        a: Point3<Real>,
        b: Point3<Real>,
    },
    /// `c + r·(cos(u·sweep)·x + sin(u·sweep)·y)`, with `x ⟂ y` unit vectors.
    Arc
    {
        c: Point3<Real>,
        x: Vector3<Real>,
        y: Vector3<Real>,
        r: Real,
        sweep: Real,
    },
    /// `c + r(u)·(cos(u·sweep)·x + sin(u·sweep)·y) + u·rise·z`, with `r(u)` from `r0` to `r1`:
    /// a helix on a cylinder (`r0 == r1`) or on a cone.
    Helix
    {
        c: Point3<Real>,
        x: Vector3<Real>,
        y: Vector3<Real>,
        z: Vector3<Real>,
        r0: Real,
        r1: Real,
        rise: Real,
        sweep: Real,
    },
    /// A cubic Bezier.
    Cubic
    {
        p: [Point3<Real>; 4],
    },
}

impl Seg
{
    pub fn point(&self, u: Real) -> Point3<Real>
    {
        match self
        {
            Seg::Line { a, b } => a + (b - a) * u,
            Seg::Arc { c, x, y, r, sweep } =>
            {
                let (s, co) = (u * sweep).sin_cos();
                c + (x * co + y * s) * *r
            },
            Seg::Helix { c, x, y, z, r0, r1, rise, sweep } =>
            {
                let (s, co) = (u * sweep).sin_cos();
                c + (x * co + y * s) * (r0 + (r1 - r0) * u) + z * (u * rise)
            },
            Seg::Cubic { p } =>
            {
                let v = 1.0 - u;
                Point3::from(
                    p[0].coords * (v * v * v)
                        + p[1].coords * (3.0 * v * v * u)
                        + p[2].coords * (3.0 * v * u * u)
                        + p[3].coords * (u * u * u),
                )
            },
        }
    }

    /// First derivative to `u`.
    pub fn d1(&self, u: Real) -> Vector3<Real>
    {
        match self
        {
            Seg::Line { a, b } => b - a,
            Seg::Arc { x, y, r, sweep, .. } =>
            {
                let (s, co) = (u * sweep).sin_cos();
                (y * co - x * s) * (r * sweep)
            },
            Seg::Helix { x, y, z, r0, r1, rise, sweep, .. } =>
            {
                let (s, co) = (u * sweep).sin_cos();
                let r = r0 + (r1 - r0) * u;
                (x * co + y * s) * (r1 - r0) + (y * co - x * s) * (r * sweep) + z * *rise
            },
            Seg::Cubic { p } =>
            {
                let v = 1.0 - u;
                (p[1] - p[0]) * (3.0 * v * v) + (p[2] - p[1]) * (6.0 * v * u) + (p[3] - p[2]) * (3.0 * u * u)
            },
        }
    }

    /// Second derivative to `u`.
    pub fn d2(&self, u: Real) -> Vector3<Real>
    {
        match self
        {
            Seg::Line { .. } => Vector3::zeros(),
            Seg::Arc { x, y, r, sweep, .. } =>
            {
                let (s, co) = (u * sweep).sin_cos();
                (x * co + y * s) * (-r * sweep * sweep)
            },
            Seg::Helix { x, y, r0, r1, sweep, .. } =>
            {
                let (s, co) = (u * sweep).sin_cos();
                let r = r0 + (r1 - r0) * u;
                (y * co - x * s) * (2.0 * (r1 - r0) * sweep) - (x * co + y * s) * (r * sweep * sweep)
            },
            Seg::Cubic { p } =>
            {
                let v = 1.0 - u;
                (p[2] - p[1] * 2.0 + p[0].coords) * (6.0 * v) + (p[3] - p[2] * 2.0 + p[1].coords) * (6.0 * u)
            },
        }
    }

    pub fn start(&self) -> Point3<Real>
    {
        self.point(0.0)
    }

    pub fn end(&self) -> Point3<Real>
    {
        self.point(1.0)
    }

    /// The unit tangent at `u`. Where the derivative vanishes (a cubic with a doubled end
    /// point) the direction is read a little further in.
    pub fn tangent(&self, u: Real) -> Vector3<Real>
    {
        let d = self.d1(u);
        if d.norm() > tolerance()
        {
            return d.normalize();
        }
        let inward = if u < 0.5 { u + 1e-4 } else { u - 1e-4 };
        let d = self.d1(inward);
        if d.norm() > 0.0 { d.normalize() } else { (self.end() - self.start()).normalize() }
    }

    pub const fn is_line(&self) -> bool
    {
        matches!(self, Seg::Line { .. })
    }
}

/// A chain of segments, each starting where the previous one ends.
#[derive(Clone, Debug, PartialEq)]
pub struct SpaceCurve
{
    segs: Vec<Seg>,
    closed: bool,
    /// Arc length up to the start of each segment, and the total as the last entry.
    cum: Vec<Real>,
}

impl SpaceCurve
{
    /// A curve from segments that already join end to start. `closed` says the last one ends
    /// on the first one's start. Segments without length are dropped.
    pub fn from_segs(segs: Vec<Seg>, closed: bool) -> Result<Self, String>
    {
        let segs: Vec<Seg> = segs.into_iter().filter(|s| s.length() > tolerance() * 1e-3).collect();
        if segs.is_empty()
        {
            return Err("spacecurve: a curve needs at least one segment with length".to_string());
        }
        let cum = std::iter::once(0.0)
            .chain(segs.iter().scan(0.0, |total, s| {
                *total += s.length();
                Some(*total)
            }))
            .collect();
        Ok(Self { segs, closed, cum })
    }

    /// Straight segments through the points. With `closed` the last point is joined back to the
    /// first (unless it already lies on it).
    pub fn polyline(points: &[Point3<Real>], closed: bool) -> Result<Self, String>
    {
        let ring = closed && points.len() > 1 && (points[0] - points[points.len() - 1]).norm() > tolerance();
        let segs = points
            .windows(2)
            .map(|w| Seg::Line { a: w[0], b: w[1] })
            .chain(ring.then(|| Seg::Line { a: points[points.len() - 1], b: points[0] }))
            .collect();
        Self::from_segs(segs, closed)
    }

    /// A helix with the geometry of OCC's helix on a cylinder or cone (brep's
    /// `Wire.makeHelix()`):
    ///
    /// * it starts at `pivot + radius · X`, with X picked from `direction` by `gp_Ax2`'s rule;
    /// * `angle` in degrees, `lefthand` turns the other way about `direction`;
    /// * with `cone_semi_angle` (degrees) the surface parameter runs along the cone's
    ///   generatrix, so per turn the radius grows by `pitch · sin α` and the height by
    ///   `pitch · cos α`. A tapered helix is `height · cos α` tall. 0 and ±90 give a cylinder.
    pub fn helix(
        radius: Real,
        height: Real,
        angle: Real,
        pivot: Point3<Real>,
        direction: Vector3<Real>,
        lefthand: bool,
        cone_semi_angle: Option<Real>,
    ) -> Result<Self, String>
    {
        let z = if direction.norm() > tolerance() { direction.normalize() } else { Vector3::z() };
        let x = ax2_x_direction(&z);
        let y = z.cross(&x);
        let (grow, rise) = match cone_semi_angle.map(|a| a.clamp(-90.0, 90.0))
        {
            Some(a) if a != 0.0 && a.abs() != 90.0 => (a.to_radians().sin(), a.to_radians().cos()),
            _ => (0.0, 1.0),
        };
        let hand = if lefthand { -1.0 } else { 1.0 };
        Self::from_segs(
            vec![Seg::Helix {
                c: pivot,
                x,
                y,
                z,
                r0: radius,
                r1: radius + height * grow,
                rise: height * rise,
                sweep: hand * TAU * angle / 360.0,
            }],
            false,
        )
    }

    /// This curve followed by `other`. A gap between the two is bridged by a line.
    pub fn join(&self, other: &SpaceCurve) -> Result<Self, String>
    {
        let (end, start) = (self.end(), other.start());
        let bridge = ((start - end).norm() > tolerance()).then_some(Seg::Line { a: end, b: start });
        let segs: Vec<Seg> = self.segs.iter().cloned().chain(bridge).chain(other.segs.iter().cloned()).collect();
        let closed = (other.end() - self.start()).norm() <= tolerance() && segs.len() > 1;
        Self::from_segs(segs, closed)
    }

    pub fn segs(&self) -> &[Seg]
    {
        &self.segs
    }

    pub const fn closed(&self) -> bool
    {
        self.closed
    }

    pub fn start(&self) -> Point3<Real>
    {
        self.segs[0].start()
    }

    pub fn end(&self) -> Point3<Real>
    {
        self.segs[self.segs.len() - 1].end()
    }

    /// The start of every segment and the end of the last: the corners of a polyline.
    pub fn vertices(&self) -> Vec<Point3<Real>>
    {
        self.segs.iter().map(Seg::start).chain(std::iter::once(self.end())).collect()
    }

    /// Whether every segment is a line.
    pub fn is_polyline(&self) -> bool
    {
        self.segs.iter().all(Seg::is_line)
    }

    /// What the planar curve calls its like: `Line`, `Polyline`, or `Spline` for anything
    /// with a curved segment.
    pub fn subtype(&self) -> &'static str
    {
        match (self.is_polyline(), self.segs.len())
        {
            (true, 1) => "Line",
            (true, _) => "Polyline",
            _ => "Spline",
        }
    }

    /// The highest polynomial degree among the segments, counting an arc as 2 and a helix as 3.
    pub fn degree(&self) -> usize
    {
        self.segs
            .iter()
            .map(|s| match s
            {
                Seg::Line { .. } => 1,
                Seg::Arc { .. } => 2,
                Seg::Helix { .. } | Seg::Cubic { .. } => 3,
            })
            .max()
            .unwrap_or(1)
    }
}

#[cfg(test)]
mod tests
{
    use super::*;

    fn close(a: Point3<Real>, b: Point3<Real>, eps: Real) -> bool
    {
        (a - b).norm() < eps
    }

    /// Central difference of `point`, to check the analytic derivatives against.
    fn numeric_d1(s: &Seg, u: Real) -> Vector3<Real>
    {
        (s.point(u + 1e-6) - s.point(u - 1e-6)) / 2e-6
    }

    pub(super) fn sample_segs() -> Vec<Seg>
    {
        vec![
            Seg::Line { a: Point3::new(0.0, 0.0, 0.0), b: Point3::new(3.0, 4.0, 12.0) },
            Seg::Arc { c: Point3::new(1.0, 2.0, 3.0), x: Vector3::x(), y: Vector3::z(), r: 5.0, sweep: -2.0 },
            Seg::Helix {
                c: Point3::origin(),
                x: Vector3::x(),
                y: Vector3::y(),
                z: Vector3::z(),
                r0: 5.0,
                r1: 8.0,
                rise: 15.0,
                sweep: 7.0,
            },
            Seg::Cubic {
                p: [
                    Point3::new(0.0, 0.0, 0.0),
                    Point3::new(4.0, 0.0, 1.0),
                    Point3::new(4.0, 5.0, -2.0),
                    Point3::new(0.0, 6.0, 3.0),
                ],
            },
        ]
    }

    #[test]
    fn derivatives_match_the_points()
    {
        sample_segs().iter().for_each(|s| {
            [0.1, 0.5, 0.83].iter().for_each(|&u| {
                assert!((s.d1(u) - numeric_d1(s, u)).norm() < 1e-5, "d1 of {s:?} at {u}");
                let d2 = (s.d1(u + 1e-6) - s.d1(u - 1e-6)) / 2e-6;
                assert!((s.d2(u) - d2).norm() < 1e-4, "d2 of {s:?} at {u}");
            });
        });
    }

    #[test]
    fn helix_start_end_as_occ()
    {
        let h = SpaceCurve::helix(5.0, 15.0, 3600.0, Point3::origin(), Vector3::z(), false, None).unwrap();
        assert!(close(h.start(), Point3::new(5.0, 0.0, 0.0), 1e-9));
        assert!(close(h.end(), Point3::new(5.0, 0.0, 15.0), 1e-9));
        // Right hand about +Z: from +X towards +Y.
        assert!(h.segs()[0].point(0.025).y > 0.0);
        let left = SpaceCurve::helix(5.0, 15.0, 360.0, Point3::origin(), Vector3::z(), true, None).unwrap();
        assert!(left.segs()[0].point(0.25).y < 0.0);
        let along_x =
            SpaceCurve::helix(2.0, 4.0, 360.0, Point3::new(1.0, 1.0, 1.0), Vector3::x(), false, None).unwrap();
        assert!(close(along_x.end(), along_x.start() + Vector3::x() * 4.0, 1e-9));
    }

    #[test]
    fn helix_on_a_cone_rises_cos_alpha()
    {
        let alpha = (80.0 as Real).to_radians();
        let h = SpaceCurve::helix(5.0, 15.0, 3600.0, Point3::origin(), Vector3::z(), false, Some(80.0)).unwrap();
        let end = h.end();
        assert!((end.z - 15.0 * alpha.cos()).abs() < 1e-9);
        assert!((end.x - (5.0 + 15.0 * alpha.sin())).abs() < 1e-9);
    }

    #[test]
    fn polyline_closes_and_drops_empty_segments()
    {
        let pts = [Point3::new(0.0, 0.0, 0.0), Point3::new(1.0, 0.0, 0.0), Point3::new(1.0, 0.0, 0.0), Point3::new(1.0, 1.0, 1.0)];
        assert_eq!(SpaceCurve::polyline(&pts, false).unwrap().segs().len(), 2);
        let ring = SpaceCurve::polyline(&pts, true).unwrap();
        assert_eq!(ring.segs().len(), 3);
        assert!(close(ring.end(), ring.start(), 1e-12));
        assert!(SpaceCurve::polyline(&pts[1..3], false).is_err());
    }

    #[test]
    fn join_bridges_a_gap()
    {
        let a = SpaceCurve::polyline(&[Point3::origin(), Point3::new(1.0, 0.0, 0.0)], false).unwrap();
        let b = SpaceCurve::polyline(&[Point3::new(1.0, 0.0, 2.0), Point3::new(1.0, 3.0, 2.0)], false).unwrap();
        let joined = a.join(&b).unwrap();
        assert_eq!(joined.segs().len(), 3);
        assert!((joined.length() - 6.0).abs() < 1e-12);
    }
}
