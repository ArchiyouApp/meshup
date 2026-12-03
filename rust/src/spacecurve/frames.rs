//! Frames along a curve, for carrying a profile along it.

use super::SpaceCurve;
use super::tessellate::Sample;
use crate::float_types::{Real, tolerance};
use crate::hcurve::TessQuality;
use crate::sketch::sweep::ax2_x_direction;
use nalgebra::{Isometry3, Matrix3, Rotation3, Translation3, Unit, UnitQuaternion, Vector3};

fn frame(sample: &Sample, x: &Vector3<Real>) -> Isometry3<Real>
{
    let t = sample.tangent;
    // Take out what drifted along the tangent, so the three axes stay square.
    let x = (x - t * x.dot(&t)).normalize();
    let rotation = Rotation3::from_matrix_unchecked(Matrix3::from_columns(&[x, t.cross(&x), t]));
    Isometry3::from_parts(Translation3::from(sample.point.coords), UnitQuaternion::from_rotation_matrix(&rotation))
}

/// The x axis of the next frame from this one's by double reflection (Wang, Jüttler, Zheng,
/// Liu 2008): mirror in the plane halfway to the next point, then in the plane that takes the
/// mirrored tangent onto the next tangent.
fn transport(x: &Vector3<Real>, from: &Sample, to: &Sample) -> Vector3<Real>
{
    let step = to.point - from.point;
    let step_sq = step.norm_squared();
    if step_sq < tolerance() * tolerance()
    {
        return *x;
    }
    let x_mirrored = x - step * (2.0 / step_sq * step.dot(x));
    let t_mirrored = from.tangent - step * (2.0 / step_sq * step.dot(&from.tangent));
    let turn = to.tangent - t_mirrored;
    let turn_sq = turn.norm_squared();
    if turn_sq < 1e-24 { x_mirrored } else { x_mirrored - turn * (2.0 / turn_sq * turn.dot(&x_mirrored)) }
}

impl SpaceCurve
{
    /// One frame per tessellation point; the frame's +Z is the curve's tangent there.
    ///
    /// * Without `up` the frames turn as little as possible along the curve (rotation
    ///   minimizing). On a closed curve the turn left over at the seam is spread along its
    ///   length, so the last frame is the first one.
    /// * With `up` every frame is built from the tangent and that one direction:
    ///   `x = up × t`, `y = t × x`. With `up` along a helix axis x stays radial. Where `up` runs
    ///   along the tangent the previous x is kept.
    pub fn frames(&self, quality: &TessQuality, up: Option<Vector3<Real>>) -> Vec<Isometry3<Real>>
    {
        let samples = self.samples(quality);
        match up.filter(|u| u.norm() > tolerance())
        {
            Some(up) => Self::frames_up(&samples, &up.normalize()),
            None => self.frames_transported(&samples),
        }
    }

    fn frames_up(samples: &[Sample], up: &Vector3<Real>) -> Vec<Isometry3<Real>>
    {
        samples
            .iter()
            .scan(ax2_x_direction(&samples[0].tangent), |x_prev, s| {
                let x = up.cross(&s.tangent);
                let x = if x.norm() > tolerance() { x.normalize() } else { *x_prev };
                *x_prev = x;
                Some(frame(s, &x))
            })
            .collect()
    }

    fn frames_transported(&self, samples: &[Sample]) -> Vec<Isometry3<Real>>
    {
        let start = Rotation3::rotation_between(&Vector3::z(), &samples[0].tangent).unwrap_or_else(Rotation3::identity);
        let first = start * Vector3::x();
        let xs: Vec<Vector3<Real>> = std::iter::once(first)
            .chain(samples.windows(2).scan(first, |x, pair| {
                *x = transport(x, &pair[0], &pair[1]);
                Some(*x)
            }))
            .collect();
        if !self.closed
        {
            return samples.iter().zip(&xs).map(|(s, x)| frame(s, x)).collect();
        }
        // What the last frame is turned about the tangent against the first, taken out
        // evenly along the length.
        let (t, last) = (samples[0].tangent, xs[xs.len() - 1]);
        let twist = last.cross(&first).dot(&t).atan2(last.dot(&first));
        let walked: Vec<Real> = std::iter::once(0.0)
            .chain(samples.windows(2).scan(0.0, |total, pair| {
                *total += (pair[1].point - pair[0].point).norm();
                Some(*total)
            }))
            .collect();
        let total = walked[walked.len() - 1].max(tolerance());
        samples
            .iter()
            .zip(&xs)
            .zip(&walked)
            .map(|((s, x), w)| {
                let back = UnitQuaternion::from_axis_angle(&Unit::new_normalize(s.tangent), twist * w / total);
                frame(s, &(back * x))
            })
            .collect()
    }
}

#[cfg(test)]
mod tests
{
    use super::super::Seg;
    use super::*;
    use crate::float_types::TAU;
    use nalgebra::Point3;

    fn axes(f: &Isometry3<Real>) -> (Vector3<Real>, Vector3<Real>, Vector3<Real>)
    {
        (f * Vector3::x(), f * Vector3::y(), f * Vector3::z())
    }

    #[test]
    fn frames_follow_the_tangent()
    {
        let q = TessQuality::default();
        let helix = SpaceCurve::helix(5.0, 15.0, 1080.0, Point3::origin(), Vector3::z(), false, Some(10.0)).unwrap();
        let samples = helix.samples(&q);
        [None, Some(Vector3::z())].iter().for_each(|up| {
            let frames = helix.frames(&q, *up);
            assert_eq!(frames.len(), samples.len());
            frames.iter().zip(&samples).for_each(|(f, s)| {
                assert!((f.translation.vector - s.point.coords).norm() < 1e-12);
                assert!((axes(f).2 - s.tangent).norm() < 1e-9);
            });
        });
    }

    #[test]
    fn up_along_the_axis_keeps_x_radial()
    {
        let helix = SpaceCurve::helix(5.0, 15.0, 3600.0, Point3::origin(), Vector3::z(), false, None).unwrap();
        helix.frames(&TessQuality::default(), Some(Vector3::z())).iter().for_each(|f| {
            let p = f.translation.vector;
            let inward = -Vector3::new(p.x, p.y, 0.0).normalize();
            assert!((axes(f).0 - inward).norm() < 1e-9);
        });
    }

    #[test]
    fn straight_line_keeps_one_frame()
    {
        let line = SpaceCurve::polyline(&[Point3::origin(), Point3::new(0.0, 0.0, 5.0), Point3::new(0.0, 0.0, 9.0)], false).unwrap();
        line.frames(&TessQuality::default(), None).iter().for_each(|f| {
            let (x, y, z) = axes(f);
            assert!((x - Vector3::x()).norm() < 1e-12 && (y - Vector3::y()).norm() < 1e-12 && (z - Vector3::z()).norm() < 1e-12);
        });
    }

    #[test]
    fn planar_curve_keeps_its_normal_in_the_frame()
    {
        // Rotation minimizing on a planar curve: the plane's normal keeps its place in the frame.
        let arc = SpaceCurve::from_segs(
            vec![Seg::Arc { c: Point3::origin(), x: Vector3::x(), y: Vector3::y(), r: 3.0, sweep: 5.0 }],
            false,
        )
        .unwrap();
        let frames = arc.frames(&TessQuality::default(), None);
        let normal_in_first = frames[0].inverse_transform_vector(&Vector3::z());
        frames.iter().for_each(|f| {
            assert!((f.inverse_transform_vector(&Vector3::z()) - normal_in_first).norm() < 1e-9);
        });
    }

    #[test]
    fn closed_curve_ends_on_its_first_frame()
    {
        // A closed curve out of plane: transport alone comes back turned.
        let ring: Vec<Point3<Real>> = (0..48)
            .map(|k| {
                let a = TAU * k as Real / 48.0;
                Point3::new(4.0 * a.cos(), 4.0 * a.sin(), (2.0 * a).sin())
            })
            .collect();
        let curve = SpaceCurve::interpolate(&ring, true).unwrap();
        let frames = curve.frames(&TessQuality::default(), None);
        let (first, last) = (axes(&frames[0]), axes(&frames[frames.len() - 1]));
        assert!((first.0 - last.0).norm() < 1e-9 && (first.1 - last.1).norm() < 1e-9);
        frames.iter().for_each(|f| {
            let (x, y, z) = axes(f);
            assert!(x.dot(&y).abs() < 1e-9 && x.dot(&z).abs() < 1e-9 && (x.cross(&y) - z).norm() < 1e-9);
        });
    }
}
