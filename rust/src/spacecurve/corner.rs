//! Rounding and cutting the corners between straight segments.

use super::{Seg, SpaceCurve};
use crate::float_types::{PI, Real, tolerance};
use nalgebra::{Point3, Vector3};

/// A corner between two lines that can be cut back.
#[derive(Clone, Copy)]
struct Corner
{
    vertex: Point3<Real>,
    /// Unit direction from the vertex back along the line coming in.
    back: Vector3<Real>,
    /// Unit direction from the vertex along the line going out.
    out: Vector3<Real>,
    /// The angle between `back` and `out`.
    angle: Real,
    /// How far both lines are cut back from the vertex.
    setback: Real,
}

impl Corner
{
    fn piece(&self, fillet: bool) -> Seg
    {
        let (from, to) = (self.vertex + self.back * self.setback, self.vertex + self.out * self.setback);
        if !fillet
        {
            return Seg::Line { a: from, b: to };
        }
        // Two lines always share a plane, so the arc that touches both is exact.
        let radius = self.setback * (self.angle / 2.0).tan();
        let centre = self.vertex + (self.back + self.out).normalize() * (radius / (self.angle / 2.0).sin());
        Seg::Arc { c: centre, x: (from - centre) / radius, y: -self.back, r: radius, sweep: PI - self.angle }
    }
}

impl SpaceCurve
{
    /// The curve with its corners rounded by arcs of `radius`.
    ///
    /// Only corners between two straight segments are rounded: there the arc is exact. A
    /// corner on a curved segment stays as it is, and so does one where the radius does not
    /// fit on its lines. `only` picks corners by vertex index: vertex `i` joins segment `i - 1`
    /// and segment `i`, vertex 0 is the seam of a closed curve.
    pub fn fillet(&self, radius: Real, only: Option<&[usize]>) -> Result<SpaceCurve, String>
    {
        self.corners(radius, only, true)
    }

    /// The curve with its corners cut off, `setback` from the corner along both lines. The
    /// same corners as [`Self::fillet`].
    pub fn chamfer(&self, setback: Real, only: Option<&[usize]>) -> Result<SpaceCurve, String>
    {
        self.corners(setback, only, false)
    }

    fn corners(&self, amount: Real, only: Option<&[usize]>, fillet: bool) -> Result<SpaceCurve, String>
    {
        let n = self.segs.len();
        if !(amount.is_finite() && amount > 0.0) || n < 2
        {
            return Ok(self.clone());
        }
        // The corner wanted at each vertex, before looking at whether it fits.
        let wanted: Vec<Option<Corner>> = (0..n)
            .map(|vi| {
                if (vi == 0 && !self.closed) || only.is_some_and(|sel| !sel.contains(&vi))
                {
                    return None;
                }
                let (Seg::Line { a, b: vertex }, Seg::Line { b, .. }) = (&self.segs[(vi + n - 1) % n], &self.segs[vi])
                else
                {
                    return None;
                };
                let (back, out) = ((a - vertex).normalize(), (b - vertex).normalize());
                let angle = back.dot(&out).clamp(-1.0, 1.0).acos();
                let bent = angle > 1e-6 && PI - angle > 1e-6;
                let setback = if fillet { amount / (angle / 2.0).tan() } else { amount };
                bent.then_some(Corner { vertex: *vertex, back, out, angle, setback })
            })
            .collect();
        // A line shared by two corners gives each half its length.
        let room = |seg: usize, other_end: usize| {
            let length = self.segs[seg].length();
            if wanted[other_end].is_some() { length / 2.0 } else { length }
        };
        let fitting: Vec<Option<Corner>> = (0..n)
            .map(|vi| {
                let before = (vi + n - 1) % n;
                wanted[vi].filter(|c| {
                    c.setback <= room(before, before) + tolerance() && c.setback <= room(vi, (vi + 1) % n) + tolerance()
                })
            })
            .collect();
        let cut = |vi: usize| fitting[vi].map_or(0.0, |c| c.setback);
        let segs: Vec<Seg> = self
            .segs
            .iter()
            .enumerate()
            .flat_map(|(i, seg)| {
                let after = (i + 1) % n;
                let kept = match seg
                {
                    Seg::Line { a, b } =>
                    {
                        let along = (b - a).normalize();
                        Seg::Line { a: a + along * cut(i), b: b - along * cut(after) }
                    },
                    other => other.clone(),
                };
                std::iter::once(kept).chain(fitting[after].map(|c| c.piece(fillet)))
            })
            .collect();
        SpaceCurve::from_segs(segs, self.closed)
    }
}

#[cfg(test)]
mod tests
{
    use super::*;

    fn path() -> SpaceCurve
    {
        // Three legs, no two corners in one plane.
        let pts = [Point3::new(0.0, 0.0, 0.0), Point3::new(10.0, 0.0, 0.0), Point3::new(10.0, 8.0, 0.0), Point3::new(10.0, 8.0, 6.0)];
        SpaceCurve::polyline(&pts, false).unwrap()
    }

    #[test]
    fn fillet_arcs_touch_both_lines()
    {
        let rounded = path().fillet(2.0, None).unwrap();
        assert_eq!(rounded.segs().len(), 5);
        let segs = rounded.segs();
        (0..segs.len() - 1).for_each(|i| {
            assert!((segs[i].end() - segs[i + 1].start()).norm() < 1e-9, "joint {i}");
            assert!((segs[i].tangent(1.0) - segs[i + 1].tangent(0.0)).norm() < 1e-9, "tangent at joint {i}");
        });
        [1, 3].iter().for_each(|&i| {
            let Seg::Arc { r, sweep, .. } = &segs[i] else { panic!("segment {i} is no arc") };
            assert!((r - 2.0).abs() < 1e-9 && (sweep - PI / 2.0).abs() < 1e-9);
        });
        // Each right corner trades 2·r of line for a quarter circle.
        assert!((rounded.length() - (24.0 - 8.0 + 2.0 * PI)).abs() < 1e-9);
    }

    #[test]
    fn chamfer_cuts_the_corner()
    {
        let cut = path().chamfer(1.0, Some(&[2])).unwrap();
        assert_eq!(cut.segs().len(), 4);
        assert!((cut.segs()[2].start() - Point3::new(10.0, 7.0, 0.0)).norm() < 1e-12);
        assert!((cut.segs()[2].end() - Point3::new(10.0, 8.0, 1.0)).norm() < 1e-12);
    }

    #[test]
    fn corner_that_does_not_fit_stays()
    {
        // The middle leg (8) is shared by two corners: 4 each. Radius 5 fits on neither.
        assert_eq!(path().fillet(5.0, None).unwrap(), path());
        // Alone, the first corner has the whole leg.
        assert_eq!(path().fillet(5.0, Some(&[1])).unwrap().segs().len(), 4);
        // Exactly half: the middle leg is used up and dropped.
        assert_eq!(path().fillet(4.0, None).unwrap().segs().len(), 4);
    }

    #[test]
    fn closed_curve_rounds_its_seam()
    {
        let square = [Point3::new(0.0, 0.0, 0.0), Point3::new(4.0, 0.0, 0.0), Point3::new(4.0, 4.0, 3.0), Point3::new(0.0, 4.0, 3.0)];
        let ring = SpaceCurve::polyline(&square, true).unwrap().fillet(1.0, None).unwrap();
        assert!(ring.closed());
        assert_eq!(ring.segs().len(), 8);
        assert!((ring.end() - ring.start()).norm() < 1e-9);
        assert!(matches!(ring.segs()[7], Seg::Arc { .. }));
    }

    #[test]
    fn curved_neighbours_are_left_alone()
    {
        let helix = SpaceCurve::helix(5.0, 15.0, 360.0, Point3::origin(), Vector3::z(), false, None).unwrap();
        let lead = SpaceCurve::polyline(&[Point3::new(5.0, -4.0, 0.0), Point3::new(5.0, 0.0, 0.0)], false).unwrap();
        let joined = lead.join(&helix).unwrap();
        assert_eq!(joined.fillet(1.0, None).unwrap(), joined);
    }
}
