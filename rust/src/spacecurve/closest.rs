//! The point of a curve nearest to a point in space.

use super::{Seg, SpaceCurve};
use crate::float_types::{Real, TAU};
use nalgebra::Point3;

impl Seg
{
    /// The parameter of the point of this segment nearest to `p`.
    pub fn closest_param(&self, p: &Point3<Real>) -> Real
    {
        match self
        {
            Seg::Line { a, b } =>
            {
                let d = b - a;
                ((p - a).dot(&d) / d.norm_squared()).clamp(0.0, 1.0)
            },
            Seg::Arc { c, x, y, sweep, .. } =>
            {
                // The foot on the full circle, taken into the arc's own turn; outside the arc
                // the nearer end wins.
                let d = p - c;
                let angle = d.dot(y).atan2(d.dot(x));
                [-TAU, 0.0, TAU]
                    .iter()
                    .map(|turn| (angle + turn) / sweep)
                    .find(|u| (0.0..=1.0).contains(u))
                    .unwrap_or_else(|| self.nearer_end(p))
            },
            Seg::Helix { sweep, .. } => self.search(p, ((sweep.abs() / TAU * 16.0).ceil() as usize).max(8)),
            Seg::Cubic { .. } => self.search(p, 16),
        }
    }

    fn nearer_end(&self, p: &Point3<Real>) -> Real
    {
        if (self.start() - p).norm() <= (self.end() - p).norm() { 0.0 } else { 1.0 }
    }

    /// The nearest of `n + 1` even samples, then narrowed between its two neighbours and
    /// finished with Newton steps on `(C − P) · C' = 0`.
    fn search(&self, p: &Point3<Real>, n: usize) -> Real
    {
        let distance = |u: Real| (self.point(u) - p).norm_squared();
        let best = (0..=n)
            .map(|k| k as Real / n as Real)
            .min_by(|a, b| distance(*a).total_cmp(&distance(*b)))
            .unwrap_or(0.0);
        let bracket = ((best - 1.0 / n as Real).max(0.0), (best + 1.0 / n as Real).min(1.0));
        let (lo, hi) = (0..40).fold(bracket, |(lo, hi), _| {
            let (a, b) = (lo + (hi - lo) / 3.0, hi - (hi - lo) / 3.0);
            if distance(a) <= distance(b) { (lo, b) } else { (a, hi) }
        });
        let polished = (0..4).fold((lo + hi) / 2.0, |u, _| {
            let (off, d1) = (self.point(u) - p, self.d1(u));
            let slope = d1.norm_squared() + off.dot(&self.d2(u));
            let next = if slope > 0.0 { (u - off.dot(&d1) / slope).clamp(bracket.0, bracket.1) } else { u };
            if distance(next) <= distance(u) { next } else { u }
        });
        // The narrowing closes in on an end of the bracket without landing on it.
        [bracket.0, bracket.1].into_iter().fold(polished, |u, end| if distance(end) < distance(u) { end } else { u })
    }
}

impl SpaceCurve
{
    /// The arc-length fraction of the point of the curve nearest to `p`.
    pub fn param_closest_to_point(&self, p: &Point3<Real>) -> Real
    {
        self.segs
            .iter()
            .enumerate()
            .map(|(i, s)| {
                let u = s.closest_param(p);
                (i, u, (s.point(u) - p).norm_squared())
            })
            .min_by(|a, b| a.2.total_cmp(&b.2))
            .map_or(0.0, |(i, u, _)| self.fraction(i, u))
    }
}

#[cfg(test)]
mod tests
{
    use super::super::tests::sample_segs;
    use super::*;
    use nalgebra::Vector3;

    #[test]
    fn nearest_is_no_further_than_any_sample()
    {
        let probes = [Point3::new(1.0, 2.0, 3.0), Point3::new(-7.0, 9.0, 4.0), Point3::new(6.0, 0.5, 11.0), Point3::new(0.0, 0.0, 40.0)];
        sample_segs().iter().for_each(|s| {
            probes.iter().for_each(|p| {
                let found = (s.point(s.closest_param(p)) - p).norm();
                let sampled = (0..=4000).map(|k| (s.point(k as Real / 4000.0) - p).norm()).fold(Real::MAX, Real::min);
                assert!(found <= sampled + 1e-9, "{s:?} from {p:?}: {found} > {sampled}");
            });
        });
    }

    #[test]
    fn point_on_a_helix_finds_itself()
    {
        let h = SpaceCurve::helix(5.0, 15.0, 3600.0, Point3::origin(), Vector3::z(), false, None).unwrap();
        [0.0, 0.123, 0.5, 0.987, 1.0].iter().for_each(|&t| {
            assert!((h.param_closest_to_point(&h.point_at(t)) - t).abs() < 1e-9, "at {t}");
        });
    }

    #[test]
    fn arc_outside_its_sweep_gives_an_end()
    {
        let arc = Seg::Arc { c: Point3::origin(), x: Vector3::x(), y: Vector3::y(), r: 2.0, sweep: 1.0 };
        assert!((arc.closest_param(&Point3::new(3.0, 1.5, 0.0)) - (0.5 as Real).atan2(1.0) / 1.0).abs() < 1.0);
        assert_eq!(arc.closest_param(&Point3::new(1.0, -5.0, 0.0)), 0.0);
        assert_eq!(arc.closest_param(&Point3::new(-5.0, 1.0, 0.0)), 1.0);
        let back = Seg::Arc { c: Point3::origin(), x: Vector3::x(), y: Vector3::y(), r: 2.0, sweep: -1.0 };
        assert!((back.closest_param(&Point3::new(2.0, -2.0, 0.0)) - std::f64::consts::FRAC_PI_4 as Real).abs() < 1e-12);
    }
}
