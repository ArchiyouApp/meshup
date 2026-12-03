//! Cutting, turning round, extending and moving a curve.

use super::{Seg, SpaceCurve};
use crate::float_types::{Real, tolerance};
use nalgebra::{Isometry3, Point3, Vector3};

impl Seg
{
    /// The two parts of this segment before and after `u`.
    pub fn split(&self, u: Real) -> (Seg, Seg)
    {
        match self
        {
            Seg::Line { a, b } =>
            {
                let m = self.point(u);
                (Seg::Line { a: *a, b: m }, Seg::Line { a: m, b: *b })
            },
            Seg::Arc { c, x, y, r, sweep } =>
            {
                let (s, co) = (u * sweep).sin_cos();
                (
                    Seg::Arc { c: *c, x: *x, y: *y, r: *r, sweep: sweep * u },
                    Seg::Arc { c: *c, x: x * co + y * s, y: y * co - x * s, r: *r, sweep: sweep * (1.0 - u) },
                )
            },
            Seg::Helix { c, x, y, z, r0, r1, rise, sweep } =>
            {
                let (s, co) = (u * sweep).sin_cos();
                let r = r0 + (r1 - r0) * u;
                (
                    Seg::Helix { c: *c, x: *x, y: *y, z: *z, r0: *r0, r1: r, rise: rise * u, sweep: sweep * u },
                    Seg::Helix {
                        c: c + z * (rise * u),
                        x: x * co + y * s,
                        y: y * co - x * s,
                        z: *z,
                        r0: r,
                        r1: *r1,
                        rise: rise * (1.0 - u),
                        sweep: sweep * (1.0 - u),
                    },
                )
            },
            Seg::Cubic { p } =>
            {
                // De Casteljau.
                let mix = |a: &Point3<Real>, b: &Point3<Real>| a + (b - a) * u;
                let (q0, q1, q2) = (mix(&p[0], &p[1]), mix(&p[1], &p[2]), mix(&p[2], &p[3]));
                let (r0, r1) = (mix(&q0, &q1), mix(&q1, &q2));
                let m = mix(&r0, &r1);
                (Seg::Cubic { p: [p[0], q0, r0, m] }, Seg::Cubic { p: [m, r1, q2, p[3]] })
            },
        }
    }

    /// The part between `u0` and `u1` (`u0 < u1`).
    pub fn part(&self, u0: Real, u1: Real) -> Seg
    {
        let head = self.split(u1).0;
        if u1 > 0.0 { head.split(u0 / u1).1 } else { head }
    }

    /// The same segment run from its end to its start.
    pub fn reversed(&self) -> Seg
    {
        match self
        {
            Seg::Line { a, b } => Seg::Line { a: *b, b: *a },
            Seg::Arc { c, x, y, r, sweep } =>
            {
                let (s, co) = sweep.sin_cos();
                Seg::Arc { c: *c, x: x * co + y * s, y: y * co - x * s, r: *r, sweep: -sweep }
            },
            Seg::Helix { c, x, y, z, r0, r1, rise, sweep } =>
            {
                let (s, co) = sweep.sin_cos();
                Seg::Helix {
                    c: c + z * *rise,
                    x: x * co + y * s,
                    y: y * co - x * s,
                    z: *z,
                    r0: *r1,
                    r1: *r0,
                    rise: -rise,
                    sweep: -sweep,
                }
            },
            Seg::Cubic { p } => Seg::Cubic { p: [p[3], p[2], p[1], p[0]] },
        }
    }

    /// This segment under a map that takes points by `point`, directions by `direction` and
    /// lengths by the factor `scale`.
    fn mapped(
        &self,
        point: &impl Fn(&Point3<Real>) -> Point3<Real>,
        direction: &impl Fn(&Vector3<Real>) -> Vector3<Real>,
        scale: Real,
    ) -> Seg
    {
        match self
        {
            Seg::Line { a, b } => Seg::Line { a: point(a), b: point(b) },
            Seg::Arc { c, x, y, r, sweep } =>
            {
                Seg::Arc { c: point(c), x: direction(x), y: direction(y), r: r * scale, sweep: *sweep }
            },
            Seg::Helix { c, x, y, z, r0, r1, rise, sweep } => Seg::Helix {
                c: point(c),
                x: direction(x),
                y: direction(y),
                z: direction(z),
                r0: r0 * scale,
                r1: r1 * scale,
                rise: rise * scale,
                sweep: *sweep,
            },
            Seg::Cubic { p } => Seg::Cubic { p: [point(&p[0]), point(&p[1]), point(&p[2]), point(&p[3])] },
        }
    }
}

impl SpaceCurve
{
    fn mapped(
        &self,
        point: impl Fn(&Point3<Real>) -> Point3<Real>,
        direction: impl Fn(&Vector3<Real>) -> Vector3<Real>,
        scale: Real,
    ) -> SpaceCurve
    {
        let segs: Vec<Seg> = self.segs.iter().map(|s| s.mapped(&point, &direction, scale)).collect();
        let cum = self.cum.iter().map(|c| c * scale).collect();
        SpaceCurve { segs, closed: self.closed, cum }
    }

    /// The curve moved and turned.
    pub fn transform(&self, by: &Isometry3<Real>) -> SpaceCurve
    {
        self.mapped(|p| by * p, |v| by.rotation * v, 1.0)
    }

    /// The curve scaled by one factor about the world origin.
    pub fn scale(&self, factor: Real) -> SpaceCurve
    {
        let sign = if factor < 0.0 { -1.0 } else { 1.0 };
        self.mapped(|p| Point3::from(p.coords * factor), |v| v * sign, factor.abs())
    }

    /// The curve mirrored in the plane through `origin` with `normal`.
    pub fn mirror(&self, normal: &Vector3<Real>, origin: &Point3<Real>) -> SpaceCurve
    {
        let n = normal.normalize();
        let flip = |v: &Vector3<Real>| v - n * (2.0 * v.dot(&n));
        self.mapped(|p| origin + flip(&(p - origin)), flip, 1.0)
    }

    /// The curve run from its end to its start.
    pub fn reverse(&self) -> SpaceCurve
    {
        let segs: Vec<Seg> = self.segs.iter().rev().map(Seg::reversed).collect();
        let total = self.length();
        let cum = self.cum.iter().rev().map(|c| total - c).collect();
        SpaceCurve { segs, closed: self.closed, cum }
    }

    /// The open part between arc-length fractions `t0` and `t1`, in either order.
    pub fn trim(&self, t0: Real, t1: Real) -> Result<SpaceCurve, String>
    {
        let (t0, t1) = if t0 <= t1 { (t0, t1) } else { (t1, t0) };
        let ((i0, u0), (i1, u1)) = (self.locate(t0), self.locate(t1));
        let segs: Vec<Seg> = if i0 == i1
        {
            vec![self.segs[i0].part(u0, u1)]
        }
        else
        {
            std::iter::once(self.segs[i0].split(u0).1)
                .chain(self.segs[i0 + 1..i1].iter().cloned())
                .chain(std::iter::once(self.segs[i1].split(u1).0))
                .collect()
        };
        SpaceCurve::from_segs(segs, false)
    }

    /// The parts before and after arc-length fraction `t`. A part without length is left out.
    pub fn split(&self, t: Real) -> Vec<SpaceCurve>
    {
        [self.trim(0.0, t), self.trim(t, 1.0)].into_iter().flatten().collect()
    }

    /// The curve closed by a line from its end back to its start.
    pub fn close(&self) -> Result<SpaceCurve, String>
    {
        let (end, start) = (self.end(), self.start());
        let bridge = (!self.closed && (start - end).norm() > tolerance()).then_some(Seg::Line { a: end, b: start });
        SpaceCurve::from_segs(self.segs.iter().cloned().chain(bridge).collect(), true)
    }

    /// [`Self::extend`] at the start, the end or both.
    pub fn extend_sides(&self, length: Real, at_start: bool, at_end: bool) -> Result<SpaceCurve, String>
    {
        let curve = if at_end { self.extend(length, true)? } else { self.clone() };
        if at_start { curve.extend(length, false) } else { Ok(curve) }
    }

    /// The curve continued straight by `length` along its tangent, at its end or its start.
    /// A straight end segment is made longer; any other gets a line added.
    pub fn extend(&self, length: Real, at_end: bool) -> Result<SpaceCurve, String>
    {
        if !at_end
        {
            return Ok(self.reverse().extend(length, true)?.reverse());
        }
        let last = self.segs.len() - 1;
        let to = self.end() + self.segs[last].tangent(1.0) * length;
        let tail: Vec<Seg> = match &self.segs[last]
        {
            Seg::Line { a, .. } => vec![Seg::Line { a: *a, b: to }],
            other => vec![other.clone(), Seg::Line { a: self.end(), b: to }],
        };
        SpaceCurve::from_segs(self.segs[..last].iter().cloned().chain(tail).collect(), false)
    }
}

#[cfg(test)]
mod tests
{
    use super::super::tests::sample_segs;
    use super::*;
    use nalgebra::{Translation3, UnitQuaternion};

    fn same_points(a: &Seg, b: &Seg, map: impl Fn(Real) -> Real) -> bool
    {
        (0..=10).all(|k| {
            let u = k as Real / 10.0;
            (a.point(u) - b.point(map(u))).norm() < 1e-9
        })
    }

    #[test]
    fn split_parts_follow_the_segment()
    {
        sample_segs().iter().for_each(|s| {
            let (head, tail) = s.split(0.3);
            assert!(same_points(&head, s, |u| 0.3 * u), "head of {s:?}");
            assert!(same_points(&tail, s, |u| 0.3 + 0.7 * u), "tail of {s:?}");
            assert!(same_points(&s.part(0.2, 0.9), s, |u| 0.2 + 0.7 * u), "part of {s:?}");
            assert!((head.length() + tail.length() - s.length()).abs() < 1e-9);
        });
    }

    #[test]
    fn reversed_runs_back()
    {
        sample_segs().iter().for_each(|s| {
            assert!(same_points(&s.reversed(), s, |u| 1.0 - u), "{s:?}");
            assert!(same_points(&s.reversed().reversed(), s, |u| u), "{s:?}");
        });
    }

    fn zigzag() -> SpaceCurve
    {
        let pts = [Point3::new(0.0, 0.0, 0.0), Point3::new(4.0, 0.0, 0.0), Point3::new(4.0, 3.0, 0.0), Point3::new(4.0, 3.0, 5.0)];
        SpaceCurve::polyline(&pts, false).unwrap()
    }

    #[test]
    fn trim_keeps_the_points_between()
    {
        let c = zigzag();
        let part = c.trim(0.25, 0.75).unwrap();
        assert!((part.length() - 6.0).abs() < 1e-12);
        assert!((part.start() - c.point_at(0.25)).norm() < 1e-12);
        assert!((part.end() - c.point_at(0.75)).norm() < 1e-12);
        assert_eq!(part.segs().len(), 3);
        assert_eq!(c.trim(0.75, 0.25).unwrap(), part);
        let halves = c.split(0.5);
        assert_eq!(halves.len(), 2);
        assert!((halves[0].end() - halves[1].start()).norm() < 1e-12);
        assert_eq!(c.split(0.0).len(), 1);
        let helix = SpaceCurve::helix(5.0, 15.0, 3600.0, Point3::origin(), Vector3::z(), false, None).unwrap();
        let turn = helix.trim(0.1, 0.2).unwrap();
        assert!((turn.length() - helix.length() / 10.0).abs() < 1e-9);
        assert!((turn.end() - helix.point_at(0.2)).norm() < 1e-9);
    }

    #[test]
    fn reverse_twice_is_the_curve()
    {
        let c = zigzag();
        let back = c.reverse();
        assert!((back.start() - c.end()).norm() < 1e-12);
        assert!((back.point_at(0.25) - c.point_at(0.75)).norm() < 1e-12);
        assert_eq!(back.reverse(), c);
    }

    #[test]
    fn moved_curves_keep_their_length()
    {
        let helix = SpaceCurve::helix(5.0, 15.0, 720.0, Point3::origin(), Vector3::z(), false, Some(20.0)).unwrap();
        let by = Isometry3::from_parts(Translation3::new(1.0, 2.0, 3.0), UnitQuaternion::from_euler_angles(0.3, -1.1, 2.0));
        let moved = helix.transform(&by);
        assert!((moved.length() - helix.length()).abs() < 1e-9);
        assert!((moved.point_at(0.4) - by * helix.point_at(0.4)).norm() < 1e-9);
        let scaled = helix.scale(-2.0);
        assert!((scaled.length() - 2.0 * helix.length()).abs() < 1e-9);
        assert!((scaled.point_at(0.4).coords + helix.point_at(0.4).coords * 2.0).norm() < 1e-9);
        let mirrored = helix.mirror(&Vector3::new(1.0, 1.0, 0.0), &Point3::new(1.0, 0.0, 0.0));
        let p = helix.point_at(0.4);
        let n = Vector3::new(1.0, 1.0, 0.0).normalize();
        let expect = p - n * (2.0 * (p - Point3::new(1.0, 0.0, 0.0)).dot(&n));
        assert!((mirrored.point_at(0.4) - expect).norm() < 1e-9);
    }

    #[test]
    fn close_and_extend()
    {
        let c = zigzag();
        let ring = c.close().unwrap();
        assert!(ring.closed());
        assert_eq!(ring.segs().len(), 4);
        let longer = c.extend(2.0, true).unwrap();
        assert_eq!(longer.segs().len(), 3);
        assert!((longer.end() - Point3::new(4.0, 3.0, 7.0)).norm() < 1e-12);
        let before = c.extend(1.0, false).unwrap();
        assert!((before.start() - Point3::new(-1.0, 0.0, 0.0)).norm() < 1e-12);
        let helix = SpaceCurve::helix(5.0, 15.0, 360.0, Point3::origin(), Vector3::z(), false, None).unwrap();
        assert_eq!(helix.extend(1.0, true).unwrap().segs().len(), 2);
    }
}
