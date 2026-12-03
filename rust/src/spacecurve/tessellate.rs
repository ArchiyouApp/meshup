//! A curve as points, as dense as the tessellation profile asks.

use super::{Seg, SpaceCurve};
use crate::float_types::{Real, TAU, tolerance};
use crate::hcurve::TessQuality;
use nalgebra::{Point3, Vector3};

/// A point of the tessellation with the curve's unit tangent there.
#[derive(Clone, Copy, Debug)]
pub struct Sample
{
    pub point: Point3<Real>,
    pub tangent: Vector3<Real>,
}

impl Seg
{
    /// Into how many chords this segment is cut.
    ///
    /// * An arc turns `segments_per_turn` chords a turn, as an arc of the planar curve.
    /// * A helix does the same without a ceiling (a thread has many turns), at least 8 a turn.
    /// * A cubic takes its count from Wang's bound on the chord deviation, with the tolerance
    ///   read as a fraction of the segment's own size.
    pub fn chords(&self, quality: &TessQuality) -> usize
    {
        let clamp = |n: usize| {
            let lo = quality.min_segments.max(1);
            n.clamp(lo, quality.max_segments.max(lo))
        };
        match self
        {
            Seg::Line { .. } => 1,
            Seg::Arc { sweep, .. } => clamp((quality.segments_per_turn as Real * sweep.abs() / TAU).ceil() as usize),
            Seg::Helix { sweep, .. } =>
            {
                ((sweep.abs() / TAU * (quality.segments_per_turn as Real).max(8.0) - 1e-9).ceil() as usize).max(1)
            },
            Seg::Cubic { p } =>
            {
                let bend = (p[0].coords - p[1].coords * 2.0 + p[2].coords)
                    .norm()
                    .max((p[1].coords - p[2].coords * 2.0 + p[3].coords).norm());
                let size = (p[1] - p[0]).norm() + (p[2] - p[1]).norm() + (p[3] - p[2]).norm();
                let allowed = quality.chord_tolerance as Real * size;
                if allowed <= 0.0 || bend <= tolerance() { 1 } else { clamp((3.0 * bend / (4.0 * allowed)).sqrt().ceil() as usize) }
            },
        }
    }
}

impl SpaceCurve
{
    /// The curve as points: every segment's chords, the end point included. A closed curve
    /// ends on its start point.
    pub fn tessellate(&self, quality: &TessQuality) -> Vec<Point3<Real>>
    {
        self.segs
            .iter()
            .flat_map(|s| {
                let n = s.chords(quality);
                (0..n).map(move |k| s.point(k as Real / n as Real))
            })
            .chain(std::iter::once(self.end()))
            .collect()
    }

    /// The points that define the curve, as a polyline's vertices do: a line's start, an arc's
    /// start, a cubic's start and its two control points, and for a helix (which has no such
    /// points) the points of its tessellation. The end point closes the list.
    pub fn control_points(&self, quality: &TessQuality) -> Vec<Point3<Real>>
    {
        self.segs
            .iter()
            .flat_map(|s| match s
            {
                Seg::Cubic { p } => p[..3].to_vec(),
                Seg::Helix { .. } =>
                {
                    let n = s.chords(quality);
                    (0..n).map(|k| s.point(k as Real / n as Real)).collect()
                },
                _ => vec![s.start()],
            })
            .chain(std::iter::once(self.end()))
            .collect()
    }

    /// The points of [`Self::tessellate`] with the unit tangent at each. On a corner between
    /// two segments the tangent is the bisector of the one coming in and the one going out.
    pub fn samples(&self, quality: &TessQuality) -> Vec<Sample>
    {
        let count = self.segs.len();
        let incoming = |i: usize| -> Option<Vector3<Real>> {
            match (i, self.closed)
            {
                (0, true) => Some(self.segs[count - 1].tangent(1.0)),
                (0, false) => None,
                _ => Some(self.segs[i - 1].tangent(1.0)),
            }
        };
        let bisector = |a: Vector3<Real>, b: Vector3<Real>| if (a + b).norm() > tolerance() { (a + b).normalize() } else { b };
        let last = self.segs[count - 1].tangent(1.0);
        let end_tangent = if self.closed { bisector(last, self.segs[0].tangent(0.0)) } else { last };
        self.segs
            .iter()
            .enumerate()
            .flat_map(|(i, s)| {
                let n = s.chords(quality);
                let first = incoming(i).map_or_else(|| s.tangent(0.0), |t| bisector(t, s.tangent(0.0)));
                (0..n).map(move |k| {
                    let u = k as Real / n as Real;
                    Sample { point: s.point(u), tangent: if k == 0 { first } else { s.tangent(u) } }
                })
            })
            .chain(std::iter::once(Sample { point: self.end(), tangent: end_tangent }))
            .collect()
    }
}

#[cfg(test)]
mod tests
{
    use super::*;

    #[test]
    fn helix_keeps_the_count_of_helix_points()
    {
        let q = TessQuality { segments_per_turn: 64.0, ..TessQuality::default() };
        let h = SpaceCurve::helix(5.0, 15.0, 3600.0, Point3::origin(), Vector3::z(), false, None).unwrap();
        let pts = h.tessellate(&q);
        assert_eq!(pts.len(), 641);
        assert!((pts[640] - Point3::new(5.0, 0.0, 15.0)).norm() < 1e-9);
        let coarse = TessQuality { segments_per_turn: 4.0, ..TessQuality::default() };
        assert_eq!(h.tessellate(&coarse).len(), 81);
    }

    #[test]
    fn cubic_stays_within_its_tolerance()
    {
        let s = Seg::Cubic {
            p: [Point3::new(0.0, 0.0, 0.0), Point3::new(40.0, 0.0, 10.0), Point3::new(40.0, 50.0, -20.0), Point3::new(0.0, 60.0, 30.0)],
        };
        let q = TessQuality::default();
        let n = s.chords(&q);
        let size = 150.0;
        let worst = (0..n)
            .map(|k| {
                let (a, b) = (k as Real / n as Real, (k + 1) as Real / n as Real);
                let mid = s.point((a + b) / 2.0);
                (mid - nalgebra::center(&s.point(a), &s.point(b))).norm()
            })
            .fold(0.0, Real::max);
        assert!(worst <= q.chord_tolerance * size, "{worst} over {n} chords");
        let straight = Seg::Cubic {
            p: [Point3::origin(), Point3::new(1.0, 0.0, 0.0), Point3::new(2.0, 0.0, 0.0), Point3::new(3.0, 0.0, 0.0)],
        };
        assert_eq!(straight.chords(&q), 1);
    }

    #[test]
    fn control_points_define_the_curve()
    {
        let q = TessQuality::default();
        let pts = [Point3::new(0.0, 0.0, 0.0), Point3::new(1.0, 0.0, 0.0), Point3::new(1.0, 1.0, 2.0)];
        assert_eq!(SpaceCurve::polyline(&pts, false).unwrap().control_points(&q), pts.to_vec());
        assert_eq!(SpaceCurve::interpolate(&pts, false).unwrap().control_points(&q).len(), 7);
        let helix = SpaceCurve::helix(5.0, 15.0, 720.0, Point3::origin(), Vector3::z(), false, None).unwrap();
        assert_eq!(helix.control_points(&q), helix.tessellate(&q));
    }

    #[test]
    fn corner_samples_take_the_bisector()
    {
        let pts = [Point3::new(0.0, 0.0, 0.0), Point3::new(1.0, 0.0, 0.0), Point3::new(1.0, 1.0, 0.0)];
        let samples = SpaceCurve::polyline(&pts, false).unwrap().samples(&TessQuality::default());
        assert_eq!(samples.len(), 3);
        assert!((samples[0].tangent - Vector3::x()).norm() < 1e-12);
        assert!((samples[1].tangent - Vector3::new(1.0, 1.0, 0.0).normalize()).norm() < 1e-12);
        assert!((samples[2].tangent - Vector3::y()).norm() < 1e-12);
    }
}
