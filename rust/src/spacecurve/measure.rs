//! Arc length, and evaluation by arc-length fraction.

use super::{Seg, SpaceCurve};
use crate::float_types::Real;
use crate::hcurve::TessQuality;
use nalgebra::{Point3, Vector3};

/// Nodes and weights of 5-point Gauss-Legendre on `[-1, 1]`.
const GAUSS: [(Real, Real); 5] = [
    (0.0, 0.568_888_888_888_888_9),
    (-0.538_469_310_105_683, 0.478_628_670_499_366_5),
    (0.538_469_310_105_683, 0.478_628_670_499_366_5),
    (-0.906_179_845_938_664, 0.236_926_885_056_189_1),
    (0.906_179_845_938_664, 0.236_926_885_056_189_1),
];

fn gauss(speed: &impl Fn(Real) -> Real, a: Real, b: Real) -> Real
{
    let (half, mid) = ((b - a) / 2.0, (a + b) / 2.0);
    GAUSS.iter().map(|(x, w)| w * speed(mid + half * x)).sum::<Real>() * half
}

/// The integral of `speed` over `[a, b]`: halve the interval until both halves together agree
/// with the whole.
fn integrate(speed: &impl Fn(Real) -> Real, a: Real, b: Real, whole: Real, depth: usize) -> Real
{
    let mid = (a + b) / 2.0;
    let (left, right) = (gauss(speed, a, mid), gauss(speed, mid, b));
    if depth == 0 || (left + right - whole).abs() <= 1e-12 * (left + right).abs().max(1e-300)
    {
        return left + right;
    }
    integrate(speed, a, mid, left, depth - 1) + integrate(speed, mid, b, right, depth - 1)
}

impl Seg
{
    /// Whether the point moves at one speed over `u`, so length and `u` are proportional.
    fn constant_speed(&self) -> bool
    {
        match self
        {
            Seg::Line { .. } | Seg::Arc { .. } => true,
            Seg::Helix { r0, r1, .. } => r0 == r1,
            Seg::Cubic { .. } => false,
        }
    }

    pub fn length(&self) -> Real
    {
        match self
        {
            Seg::Line { a, b } => (b - a).norm(),
            Seg::Arc { r, sweep, .. } => (r * sweep).abs(),
            Seg::Helix { r0, r1, rise, sweep, .. } if r0 == r1 => (r0 * sweep).hypot(*rise),
            _ => self.length_to(1.0),
        }
    }

    /// The arc length from the start to `u`.
    pub fn length_to(&self, u: Real) -> Real
    {
        if self.constant_speed()
        {
            return self.length() * u;
        }
        if u <= 0.0
        {
            return 0.0;
        }
        let speed = |v: Real| self.d1(v).norm();
        // A conical helix is cut per turn first, so no Gauss interval has to span a period.
        let pieces = match self
        {
            Seg::Helix { sweep, .. } => ((sweep.abs() * u / crate::float_types::TAU).ceil() as usize).max(1),
            _ => 1,
        };
        (0..pieces)
            .map(|i| {
                let (a, b) = (u * i as Real / pieces as Real, u * (i + 1) as Real / pieces as Real);
                integrate(&speed, a, b, gauss(&speed, a, b), 16)
            })
            .sum()
    }

    /// The `u` at arc length `s` from the start: Newton, kept inside a bracket by bisection.
    pub fn param_at_length(&self, s: Real) -> Real
    {
        let total = self.length();
        if total <= 0.0 || s <= 0.0
        {
            return 0.0;
        }
        if s >= total
        {
            return 1.0;
        }
        if self.constant_speed()
        {
            return s / total;
        }
        (0..32)
            .try_fold((s / total, 0.0 as Real, 1.0 as Real), |(u, lo, hi), _| {
                let miss = self.length_to(u) - s;
                if miss.abs() <= 1e-12 * total
                {
                    return Err(u);
                }
                let (lo, hi) = if miss > 0.0 { (lo, u) } else { (u, hi) };
                let speed = self.d1(u).norm();
                let newton = if speed > 0.0 { u - miss / speed } else { Real::NAN };
                let next = if newton > lo && newton < hi { newton } else { (lo + hi) / 2.0 };
                Ok((next, lo, hi))
            })
            .map_or_else(|u| u, |(u, _, _)| u)
    }
}

impl SpaceCurve
{
    pub fn length(&self) -> Real
    {
        self.cum[self.cum.len() - 1]
    }

    /// The segment and its own parameter at arc-length fraction `t` (clamped to `[0, 1]`).
    pub fn locate(&self, t: Real) -> (usize, Real)
    {
        let s = t.clamp(0.0, 1.0) * self.length();
        let i = self.cum[1..].partition_point(|&end| end < s).min(self.segs.len() - 1);
        (i, self.segs[i].param_at_length(s - self.cum[i]))
    }

    /// The arc-length fraction of parameter `u` on segment `i`.
    pub fn fraction(&self, i: usize, u: Real) -> Real
    {
        ((self.cum[i] + self.segs[i].length_to(u)) / self.length()).clamp(0.0, 1.0)
    }

    pub fn point_at(&self, t: Real) -> Point3<Real>
    {
        let (i, u) = self.locate(t);
        self.segs[i].point(u)
    }

    pub fn points_at(&self, ts: &[Real]) -> Vec<Point3<Real>>
    {
        ts.iter().map(|&t| self.point_at(t)).collect()
    }

    /// The unit tangent at arc-length fraction `t`. On a corner it is the outgoing one.
    pub fn tangent_at(&self, t: Real) -> Vector3<Real>
    {
        let (i, u) = self.locate(t);
        let corner = u >= 1.0 && i + 1 < self.segs.len();
        if corner { self.segs[i + 1].tangent(0.0) } else { self.segs[i].tangent(u) }
    }

    pub fn tangents_at(&self, ts: &[Real]) -> Vec<Vector3<Real>>
    {
        ts.iter().map(|&t| self.tangent_at(t)).collect()
    }

    /// The arc-length fraction at length `len` from the start.
    pub fn param_at_length(&self, len: Real) -> Real
    {
        (len / self.length()).clamp(0.0, 1.0)
    }

    /// Lower and upper corner of the box around the curve, over its tessellation.
    pub fn bbox(&self, quality: &TessQuality) -> (Point3<Real>, Point3<Real>)
    {
        let points = self.tessellate(quality);
        points.iter().fold((points[0], points[0]), |(lo, hi), p| (lo.inf(p), hi.sup(p)))
    }
}

#[cfg(test)]
mod tests
{
    use super::super::tests::sample_segs;
    use super::*;

    /// Length as the sum of many chords.
    fn chorded(s: &Seg, to: Real) -> Real
    {
        let n = 20_000;
        (0..n).map(|i| (s.point(to * (i + 1) as Real / n as Real) - s.point(to * i as Real / n as Real)).norm()).sum()
    }

    #[test]
    fn lengths_in_closed_form()
    {
        let segs = sample_segs();
        assert!((segs[0].length() - 13.0).abs() < 1e-12);
        assert!((segs[1].length() - 10.0).abs() < 1e-12);
        let helix = SpaceCurve::helix(5.0, 15.0, 3600.0, Point3::origin(), Vector3::z(), false, None).unwrap();
        let turns = (5.0 * crate::float_types::TAU * 10.0 as Real).hypot(15.0);
        assert!((helix.length() - turns).abs() < 1e-9);
    }

    #[test]
    fn integrated_lengths_match_many_chords()
    {
        sample_segs().iter().for_each(|s| {
            assert!((s.length() - chorded(s, 1.0)).abs() < 1e-6, "{s:?}");
            assert!((s.length_to(0.37) - chorded(s, 0.37)).abs() < 1e-6, "{s:?}");
        });
    }

    #[test]
    fn param_at_length_round_trip()
    {
        sample_segs().iter().for_each(|s| {
            [0.0, 0.2, 0.61, 1.0].iter().for_each(|&u| {
                assert!((s.param_at_length(s.length_to(u)) - u).abs() < 1e-9, "{s:?} at {u}");
            });
        });
    }

    #[test]
    fn curve_walks_by_arc_length()
    {
        let pts = [Point3::new(0.0, 0.0, 0.0), Point3::new(2.0, 0.0, 0.0), Point3::new(2.0, 0.0, 6.0)];
        let c = SpaceCurve::polyline(&pts, false).unwrap();
        assert!((c.length() - 8.0).abs() < 1e-12);
        assert!((c.point_at(0.25) - pts[1]).norm() < 1e-12);
        assert!((c.point_at(0.625) - Point3::new(2.0, 0.0, 3.0)).norm() < 1e-12);
        assert!((c.tangent_at(0.1) - Vector3::x()).norm() < 1e-12);
        assert!((c.tangent_at(0.25) - Vector3::z()).norm() < 1e-12);
        assert!((c.fraction(1, 0.5) - 0.625).abs() < 1e-12);
        assert!((c.param_at_length(4.0) - 0.5).abs() < 1e-12);
    }
}
