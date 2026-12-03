//! Smooth curves through points, stored as cubic Bezier segments.

use super::{Seg, SpaceCurve};
use crate::float_types::{Real, tolerance};
use nalgebra::{Point3, Vector3, Vector4};

/// The points without repeats, and whether they form a ring. A last point on the first one
/// closes the curve and is dropped.
fn distinct(points: &[Point3<Real>], closed: bool) -> (Vec<Point3<Real>>, bool)
{
    let mut pts: Vec<Point3<Real>> = points.to_vec();
    pts.dedup_by(|b, a| (*b - *a).norm() <= tolerance());
    let ring = pts.len() > 2 && (pts[0] - pts[pts.len() - 1]).norm() <= tolerance();
    if ring
    {
        pts.pop();
    }
    let closed = (closed || ring) && pts.len() > 2;
    (pts, closed)
}

/// Solve a tridiagonal system (`a` below, `b` on, `c` above the diagonal) by Thomas' sweep.
fn tridiagonal(a: &[Real], b: &[Real], c: &[Real], d: &[Vector4<Real>]) -> Vec<Vector4<Real>>
{
    let n = b.len();
    let swept: Vec<(Real, Vector4<Real>)> = (0..n)
        .scan((0.0, Vector4::zeros()), |(c_prev, d_prev), i| {
            let pivot = b[i] - a[i] * *c_prev;
            *d_prev = (d[i] - *d_prev * a[i]) / pivot;
            *c_prev = c[i] / pivot;
            Some((*c_prev, *d_prev))
        })
        .collect();
    let mut solved: Vec<Vector4<Real>> = swept
        .iter()
        .rev()
        .scan(Vector4::zeros(), |next, (c, d)| {
            *next = d - *next * *c;
            Some(*next)
        })
        .collect();
    solved.reverse();
    solved
}

/// The tangents (derivative to the spline parameter) that make the cubic through `q` with
/// span lengths `h` twice continuously differentiable.
fn tangents(q: &[Point3<Real>], h: &[Real], closed: bool) -> Vec<Vector3<Real>>
{
    let n = q.len();
    let spans = h.len();
    let chord = |i: usize| (q[(i + 1) % n] - q[i]) / h[i];
    let lift = |v: Vector3<Real>| Vector4::new(v.x, v.y, v.z, 0.0);
    if !closed && n == 3
    {
        // Three points: the parabola through them (the two ends ask for the same thing).
        let bend = (chord(1) - chord(0)) / (h[0] + h[1]);
        return vec![chord(0) - bend * h[0], (chord(0) * h[1] + chord(1) * h[0]) / (h[0] + h[1]), chord(1) + bend * h[1]];
    }
    let inner = |i: usize, before: usize| {
        (h[i], 2.0 * (h[before] + h[i]), h[before], lift((chord(before) * h[i] + chord(i) * h[before]) * 3.0))
    };
    if !closed
    {
        // Not-a-knot ends: the first two spans are one cubic, and so are the last two. It is
        // what OCC's interpolation does without end tangents, so both kernels draw one curve.
        let (h0, h1, hy, hz) = (h[0], h[1], h[spans - 2], h[spans - 1]);
        let first = ((chord(0) * ((3.0 * h0 + 2.0 * h1) * h1) + chord(1) * (h0 * h0)) / (h0 + h1), h0 + h1);
        let last = ((chord(spans - 2) * (hz * hz) + chord(spans - 1) * ((3.0 * hz + 2.0 * hy) * hy)) / (hy + hz), hy + hz);
        let rows: Vec<(Real, Real, Real, Vector4<Real>)> = (0..n)
            .map(|i| match i
            {
                0 => (0.0, h1, first.1, lift(first.0)),
                i if i == n - 1 => (last.1, hy, 0.0, lift(last.0)),
                i => inner(i, i - 1),
            })
            .collect();
        let (a, b, c, d) = unzip(rows);
        return tridiagonal(&a, &b, &c, &d).iter().map(|m| m.xyz()).collect();
    }
    // A ring: the same row everywhere, with two corner entries. Sherman-Morrison turns it into
    // one tridiagonal solve with a second right-hand side, carried in the fourth component.
    let (a, mut b, c, mut d) = unzip((0..n).map(|i| inner(i, (i + n - 1) % n)).collect());
    let gamma = -b[0];
    b[0] -= gamma;
    b[n - 1] -= a[0] * c[n - 1] / gamma;
    d[0].w = gamma;
    d[n - 1].w = c[n - 1];
    let solved = tridiagonal(&a, &b, &c, &d);
    let (first, last) = (solved[0], solved[n - 1]);
    let factor = (first.xyz() + last.xyz() * (a[0] / gamma)) / (1.0 + first.w + last.w * a[0] / gamma);
    solved.iter().map(|m| m.xyz() - factor * m.w).collect()
}

type Rows = (Vec<Real>, Vec<Real>, Vec<Real>, Vec<Vector4<Real>>);

fn unzip(rows: Vec<(Real, Real, Real, Vector4<Real>)>) -> Rows
{
    rows.into_iter().fold((Vec::new(), Vec::new(), Vec::new(), Vec::new()), |mut acc, (a, b, c, d)| {
        acc.0.push(a);
        acc.1.push(b);
        acc.2.push(c);
        acc.3.push(d);
        acc
    })
}

impl SpaceCurve
{
    /// The cubic spline through the points, twice continuously differentiable, spaced by the
    /// distance between the points and with not-a-knot ends: the curve OCC's interpolation
    /// gives, so a spline is the same on both kernels. Three points give a parabola. With
    /// `closed`, or a last point on the first, it is a smooth ring.
    pub fn interpolate(points: &[Point3<Real>], closed: bool) -> Result<SpaceCurve, String>
    {
        let (q, closed) = distinct(points, closed);
        if q.len() < 3
        {
            return SpaceCurve::polyline(&q, false);
        }
        let n = q.len();
        let spans = if closed { n } else { n - 1 };
        let h: Vec<Real> = (0..spans).map(|i| (q[(i + 1) % n] - q[i]).norm()).collect();
        let m = tangents(&q, &h, closed);
        let segs = (0..spans)
            .map(|i| {
                let j = (i + 1) % n;
                Seg::Cubic { p: [q[i], q[i] + m[i] * (h[i] / 3.0), q[j] - m[j] * (h[i] / 3.0), q[j]] }
            })
            .collect();
        SpaceCurve::from_segs(segs, closed)
    }

    /// A smooth curve through the points that only looks at each point's neighbours
    /// (centripetal Catmull-Rom): once continuously differentiable, and a change of one point
    /// moves the curve only near it.
    pub fn smooth(points: &[Point3<Real>], closed: bool) -> Result<SpaceCurve, String>
    {
        let (q, closed) = distinct(points, closed);
        if q.len() < 3
        {
            return SpaceCurve::polyline(&q, false);
        }
        let n = q.len() as isize;
        // The point at any index: round the ring, or mirrored past the ends of an open curve.
        let at = |i: isize| -> Point3<Real> {
            if closed
            {
                q[i.rem_euclid(n) as usize]
            }
            else if i < 0
            {
                q[0] + (q[0] - q[1])
            }
            else if i >= n
            {
                q[q.len() - 1] + (q[q.len() - 1] - q[q.len() - 2])
            }
            else
            {
                q[i as usize]
            }
        };
        let spans = if closed { n } else { n - 1 };
        let segs = (0..spans)
            .map(|i| {
                let (p0, p1, p2, p3) = (at(i - 1), at(i), at(i + 1), at(i + 2));
                let (d1, d2, d3) = ((p1 - p0).norm().sqrt(), (p2 - p1).norm().sqrt(), (p3 - p2).norm().sqrt());
                let m1 = (p1 - p0) / d1 - (p2 - p0) / (d1 + d2) + (p2 - p1) / d2;
                let m2 = (p2 - p1) / d2 - (p3 - p1) / (d2 + d3) + (p3 - p2) / d3;
                Seg::Cubic { p: [p1, p1 + m1 * (d2 / 3.0), p2 - m2 * (d2 / 3.0), p2] }
            })
            .collect();
        SpaceCurve::from_segs(segs, closed)
    }
}

#[cfg(test)]
mod tests
{
    use super::*;

    fn points() -> Vec<Point3<Real>>
    {
        vec![
            Point3::new(0.0, 0.0, 0.0),
            Point3::new(10.0, 2.0, 5.0),
            Point3::new(12.0, 14.0, -3.0),
            Point3::new(30.0, 15.0, 8.0),
            Point3::new(31.0, 40.0, 2.0),
        ]
    }

    /// Whether every joint is hit, and how far first and second derivative jump there. A span's
    /// length in the spline parameter is the distance between its ends to the power `spacing`.
    fn joints(curve: &SpaceCurve, through: &[Point3<Real>], spacing: Real) -> (Real, Real)
    {
        let segs = curve.segs();
        segs.iter().zip(through).for_each(|(s, p)| assert!((s.start() - p).norm() < 1e-9));
        let pairs = segs.len() - usize::from(!curve.closed());
        (0..pairs)
            .map(|i| {
                let (a, b) = (&segs[i], &segs[(i + 1) % segs.len()]);
                // Derivatives to the spline parameter: each segment's own, over its span length.
                let h = |s: &Seg| (s.end() - s.start()).norm().powf(spacing);
                ((a.d1(1.0) / h(a) - b.d1(0.0) / h(b)).norm(), (a.d2(1.0) / (h(a) * h(a)) - b.d2(0.0) / (h(b) * h(b))).norm())
            })
            .fold((0.0, 0.0), |(d1, d2): (Real, Real), (a, b)| (d1.max(a), d2.max(b)))
    }

    #[test]
    fn interpolation_is_twice_continuous()
    {
        let pts = points();
        let open = SpaceCurve::interpolate(&pts, false).unwrap();
        assert_eq!(open.segs().len(), 4);
        assert!((open.end() - pts[4]).norm() < 1e-9);
        let (d1, d2) = joints(&open, &pts, 1.0);
        assert!(d1 < 1e-9 && d2 < 1e-9, "{d1} {d2}");
        // Not-a-knot ends: the third derivative does not jump at the second and the last but
        // one point either.
        let third = |s: &Seg| (s.d2(1.0) - s.d2(0.0)) / (s.end() - s.start()).norm().powi(3);
        let segs = open.segs();
        assert!((third(&segs[0]) - third(&segs[1])).norm() < 1e-9 && (third(&segs[2]) - third(&segs[3])).norm() < 1e-9);
        // Three points: one parabola.
        let parabola = SpaceCurve::interpolate(&pts[..3], false).unwrap();
        assert!(third(&parabola.segs()[0]).norm() < 1e-9 && joints(&parabola, &pts[..3], 1.0).1 < 1e-9);
        let ring = SpaceCurve::interpolate(&pts, true).unwrap();
        assert!(ring.closed());
        assert_eq!(ring.segs().len(), 5);
        let (d1, d2) = joints(&ring, &pts, 1.0);
        assert!(d1 < 1e-9 && d2 < 1e-9, "{d1} {d2}");
    }

    #[test]
    fn smooth_is_once_continuous_and_local()
    {
        let pts = points();
        let open = SpaceCurve::smooth(&pts, false).unwrap();
        let (d1, _) = joints(&open, &pts, 0.5);
        assert!(d1 < 1e-9, "{d1}");
        let mut moved = pts.clone();
        moved[4] = Point3::new(50.0, 50.0, 50.0);
        assert_eq!(SpaceCurve::smooth(&moved, false).unwrap().segs()[0], open.segs()[0]);
        let ring = SpaceCurve::smooth(&pts, true).unwrap();
        assert_eq!(ring.segs().len(), 5);
        assert!(joints(&ring, &pts, 0.5).0 < 1e-9);
    }

    #[test]
    fn points_on_a_line_stay_on_it()
    {
        let pts: Vec<Point3<Real>> = [0.0, 1.0, 5.0, 6.0].iter().map(|&x| Point3::new(x, 2.0 * x, -x)).collect();
        [SpaceCurve::interpolate(&pts, false).unwrap(), SpaceCurve::smooth(&pts, false).unwrap()].iter().for_each(|c| {
            assert!((c.length() - (pts[3] - pts[0]).norm()).abs() < 1e-9);
        });
        let twice = [pts[0], pts[0], pts[3]];
        assert!(SpaceCurve::interpolate(&twice, false).unwrap().is_polyline());
    }
}
