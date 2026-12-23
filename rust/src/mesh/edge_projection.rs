//! Edge projection and hidden-line removal.
//!
//! Turning a solid into a line drawing is two separate jobs: deciding **which
//! edges are worth drawing at all**, and deciding **which parts of them you can
//! see**. This module owns the first job for every strategy, and holds the
//! original implementation of the second.
//!
//! # Stage 1-3: choosing the edges (shared by every strategy)
//!
//! ## 1. Collect edges from polygon rings, not triangles
//!
//! `extract_edges` walks `mesh.polygons` and takes each polygon's outer ring
//! plus its hole rings. Each edge is keyed by its two endpoints quantised to a
//! 1 µm grid, so the same edge discovered from both adjoining faces lands on one
//! entry — and that entry accumulates *both* face normals, which is what makes
//! classification possible below.
//!
//! Using polygon boundaries rather than triangle edges is deliberate.
//! Triangulating a face invents interior edges that are not features of the
//! shape, and CSG leaves plenty of them behind.
//!
//! ## 2. Repair BSP splitting
//!
//! A boolean operation splits an edge wherever an operand's BSP plane crossed
//! it, leaving several collinear fragments where the model has one edge.
//! `merge_collinear_edges` groups edges by (direction, adjacent-normal
//! signature) and re-chains fragments that share an endpoint, so one logical
//! edge becomes one edge again rather than a row of separate polylines.
//!
//! ## 3. Classify against the view
//!
//! `classify_edge`, in priority order:
//!
//! ```text
//! 1 adjacent face        -> Boundary    naked edge of an open shell; always kept
//! |n0 . n1| > cos(angle) -> smooth seam or coplanar split:
//!     faces turn away      -> Silhouette  the contour of a curved surface (a cylinder's sides)
//!     otherwise            -> dropped     a BSP artifact or tessellation seam
//! (n0.v) * (n1.v) <= 0   -> Silhouette  the faces straddle the view: outer contour
//! otherwise              -> Feature     a crease between two faces
//! ```
//!
//! `Boundary | Silhouette` is what `EdgeKind::is_outline` reports, and what
//! ends up in `silhouette_indices`.
//!
//! **This is where `feature_angle_deg` bites.** On a tessellated sphere or
//! cylinder nearly every triangle edge passes a low threshold, so thousands of
//! edges survive and whichever visibility solver runs next does thousands of
//! times more work. If a curved model projects slowly, raise the feature angle
//! before suspecting the solver.
//!
//! # Stage 4: deciding visibility — the sampling solver
//!
//! This module's own answer, and the default. Inspired by
//! [`three-edge-projection`](https://github.com/gkjohnson/three-edge-projection),
//! though that library computes exact intervals where this samples.
//!
//! Because its tolerances are absolute lengths, the scene is first scaled to
//! `Mesh::PROJECTION_CANONICAL_EXTENT`, solved, and scaled back — see the note
//! on that constant. A parry3d `TriMesh` (BVH) is built over the mesh plus its
//! occluders, and a ray origin is placed `far_dist` beyond everything.
//!
//! Then per edge, sample and cast:
//!
//! ```text
//! edge:  *---x---x---x---x---x---x---*     x = sample position
//!                    |
//!                    ray fired from far away back toward the sample;
//!                    anything hit first means this sample is hidden
//! ```
//!
//! Sample count is `max(n_samples, ceil(projected_len / 25) + 1)`, capped at
//! `EDGE_MAX_SAMPLES`. Where two neighbouring samples *disagree*, the interval
//! is bisected to locate the transition — up to `EDGE_ADAPTIVE_MAX_DEPTH`
//! levels, floored by `EDGE_MIN_PROJECTED_SEGMENT_LEN`. Runs of equal
//! visibility are then chained into polylines by `chain_segments`.
//!
//! ## Two consequences worth knowing before you rely on it
//!
//! **Endpoints are approximate.** A transition is only ever located to bisection
//! depth, floored at 1.0 unit in a space normalised to 100 — so every
//! visible/hidden boundary can sit ~1% of the model away from the silhouette it
//! should land on. Endpoints are also inset by 2% before sampling (so rays do
//! not graze a vertex), which shortens edges slightly.
//!
//! **An occluder narrower than the sample spacing is missed entirely.**
//!
//! ```text
//! edge:  *---x---x---x---x---x---x---*
//!                  ###                    ### = occluder, thinner than the gap
//!        every sample reports "visible", so no interval disagrees,
//!        so bisection never runs, so the occlusion is never found
//! ```
//!
//! Bisection can only refine what sampling already straddled: it cannot find
//! what sampling stepped over. Raising `n_samples` moves the threshold but never
//! removes it. This is why a small shape crossing a large one loses its
//! occlusion, and why [`crate::mesh::hlr::exact`] exists.
//!
//! # The alternatives
//!
//! [`crate::mesh::hlr`] holds solvers that compute occlusion instead of probing
//! for it, selectable with [`HlrStrategy`]. They reuse stages 1-3 above
//! unchanged and replace only stage 4.

use parry3d_f64::bounding_volume::Aabb;

use crate::csg::CSG;
use std::collections::{BTreeMap, HashMap};
use std::fmt::Debug;

use nalgebra::{Matrix4, Point3, Vector3};

use crate::float_types::{
    parry3d::query::RayCast,
    rapier3d::prelude::{Ray, TriMesh},
    {Real, tolerance},
};
use crate::mesh::Mesh;

const EDGE_FEATURE_ANGLE_MIN_DEG: Real = 0.0;
const EDGE_FEATURE_ANGLE_MAX_DEG: Real = 180.0;
const EDGE_MIN_SAMPLES: usize = 2;
const EDGE_MAX_SAMPLES: usize = 4096;
const EDGE_TARGET_PROJECTED_SEGMENT_LEN: Real = 25.0;
const EDGE_MIN_PROJECTED_SEGMENT_LEN: Real = 1.0;
const EDGE_ADAPTIVE_MAX_DEPTH: usize = 8;

#[derive(Debug, Clone, Copy)]
struct EdgeVisibilitySample {
    t: Real,
    visible: bool,
}

// ─── public result types ─────────────────────────────────────────────────────

/// A polyline of 3-D points that lie on the projection plane.
pub type Polyline3D = Vec<Point3<Real>>;

/// Output of [`Mesh::project_edges`].
#[derive(Debug, Clone, Default)]
pub struct EdgeProjectionResult {
    /// Polylines whose samples are unoccluded (visible to the viewer).
    pub visible_polylines: Vec<Polyline3D>,
    /// Polylines whose samples are occluded (hidden behind other geometry).
    pub hidden_polylines: Vec<Polyline3D>,
    /// Indices into `visible_polylines` whose source edge is a silhouette
    /// or naked boundary — i.e. the outer contour of the projection.
    /// Returned as indices rather than duplicated polylines so the consumer
    /// can tag the existing visible shapes in-place without doubling memory
    /// or shape counts.
    pub silhouette_indices: Vec<u32>,
}

/// Which hidden-line-removal algorithm to run.
///
/// The algorithms are implemented side by side so they can be compared on the
/// same model; nothing here changes the behaviour of an existing caller.
///
/// - [`HlrStrategy::Raycast`] — the original sampling solver in this module.
///   Visibility is probed at a finite number of points along each edge and the
///   transitions are located by bisection, so segment endpoints are only
///   approximate and an occluder narrower than the sample spacing can be missed
///   entirely. This is the default and is left exactly as it was.
/// - [`HlrStrategy::Exact`] — the analytic solver in [`crate::mesh::hlr`].
///   Occlusion is computed as exact parametric intervals, so endpoints land on
///   the true silhouette crossing and no occluder can slip between samples.
///
/// The `'clip'` and `'painter'` strategies are orchestrated per shape on the
/// TypeScript side and never reach this enum.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum HlrStrategy {
    /// Sampling + bisection (original behaviour, default).
    #[default]
    Raycast,
    /// Exact parametric interval occlusion.
    Exact,
}

impl HlrStrategy {
    /// Parse a strategy name coming from the JS bridge.
    ///
    /// Unknown names fall back to [`HlrStrategy::Raycast`] so an older caller
    /// or a typo degrades to today's behaviour rather than failing.
    pub fn from_name(name: &str) -> Self {
        match name {
            "exact" => HlrStrategy::Exact,
            _ => HlrStrategy::Raycast,
        }
    }
}

/// Classification of an edge with respect to the current view.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum EdgeKind {
    /// Naked edge of an open mesh (single adjacent face).
    Boundary,
    /// Adjacent faces straddle the view direction — part of the outer contour.
    Silhouette,
    /// Dihedral crease between two faces, both facing the same side of the view.
    Feature,
}

impl EdgeKind {
    /// Edges that contribute to the outer contour of the projection.
    #[inline]
    pub(crate) fn is_outline(self) -> bool {
        matches!(self, EdgeKind::Boundary | EdgeKind::Silhouette)
    }
}

/// Output of [`Mesh::project_edges_section`].
#[cfg(feature = "sketch")]
#[derive(Debug, Clone)]
pub struct SectionElevationResult<S: Clone + Debug + Send + Sync> {
    /// 2-D sketch of the cut outline produced by slicing the mesh.
    pub cut: crate::sketch::Sketch<S>,
    /// Visible projected edge polylines.
    pub visible_polylines: Vec<Polyline3D>,
    /// Hidden projected edge polylines.
    pub hidden_polylines: Vec<Polyline3D>,
    /// Indices into `visible_polylines` forming the outer silhouette.
    /// See [`EdgeProjectionResult::silhouette_indices`].
    pub silhouette_indices: Vec<u32>,
}

// ─── Mesh impl ───────────────────────────────────────────────────────────────

impl<S: Clone + Send + Sync + Debug> Mesh<S> {
    /// Project silhouette, boundary, and feature edges onto a plane with
    /// full BVH-accelerated hidden-line removal.
    ///
    /// # Parameters
    /// - `view_normal` — direction toward the viewer (used for silhouette
    ///   classification and as the ray direction for HLR).
    /// - `plane_origin` / `plane_normal` — defines the projection plane.
    ///   Both endpoints of each edge are projected onto this plane before
    ///   chaining into polylines.
    /// - `feature_angle_deg` — minimum dihedral angle (degrees) between
    ///   adjacent face normals for an edge to be considered a feature crease.
    ///   Typical value: `15.0` (matches three-edge-projection default).
    ///   Accepted range is `[0, 180]`; the threshold is monotonic so higher
    ///   values strictly drop more crease edges. On smooth tessellated
    ///   surfaces (spheres, cylinders) the default low threshold keeps almost
    ///   every triangle edge, which moves the cost into the per-sample HLR
    ///   ray casts — raise it to reduce work, or pre-decimate the mesh.
    /// - `n_samples` — number of visibility samples per edge.
    ///   More samples give finer HLR at the cost of more ray casts.
    /// - `occluders` — additional meshes that can occlude edges of `self`.
    ///   The mesh itself is always included as an occluder.
    /// Canonical extent the hidden-line solve is normalised to before running.
    ///
    /// The solve is a long chain of ray casts, dot products and epsilon comparisons, and
    /// its floating-point conditioning depends on the magnitude of the coordinates it is
    /// handed. The same notched box therefore came back with 11 visible edges at size 100
    /// but 13 at size 13 and 17 at size 5 — the surplus being short mis-classified
    /// fragments strewn along a silhouette line, which read as a stray dashed line in a
    /// drawing. Whether a face hides an edge is a question about shape, and its answer
    /// must not change with the unit the model was drawn in.
    ///
    /// Rather than chase each tolerance individually, the geometry is scaled into the
    /// range these tolerances were tuned for, solved, and scaled back — which makes every
    /// absolute epsilon downstream behave as a relative one.
    const PROJECTION_CANONICAL_EXTENT: Real = 100.0;

    /// Project visible and hidden edges using the requested HLR algorithm.
    ///
    /// [`HlrStrategy::Raycast`] delegates to [`Mesh::project_edges`] unchanged,
    /// so passing it is byte-for-byte identical to calling that method directly.
    /// [`HlrStrategy::Exact`] runs the analytic solver in [`crate::mesh::hlr`],
    /// which needs no scale normalisation because it contains no absolute
    /// sample spacing, and ignores `n_samples`.
    #[allow(clippy::too_many_arguments)]
    pub fn project_edges_with_strategy(
        &self,
        view_normal: &Vector3<Real>,
        plane_origin: &Point3<Real>,
        plane_normal: &Vector3<Real>,
        feature_angle_deg: Real,
        n_samples: usize,
        occluders: &[&Mesh<S>],
        strategy: HlrStrategy,
    ) -> EdgeProjectionResult {
        match strategy {
            HlrStrategy::Raycast => self.project_edges(
                view_normal, plane_origin, plane_normal, feature_angle_deg, n_samples, occluders),
            HlrStrategy::Exact => crate::mesh::hlr::project_edges_exact(
                self, view_normal, plane_origin, plane_normal, feature_angle_deg, occluders),
        }
    }

    /// Project visible and hidden edges, normalising scale first (see above).
    pub fn project_edges(
        &self,
        view_normal: &Vector3<Real>,
        plane_origin: &Point3<Real>,
        plane_normal: &Vector3<Real>,
        feature_angle_deg: Real,
        n_samples: usize,
        occluders: &[&Mesh<S>],
    ) -> EdgeProjectionResult {
        let extent = {
            let mut bb = self.bounding_box();
            for m in occluders {
                let o = m.bounding_box();
                bb = Aabb::new(bb.mins.inf(&o.mins), bb.maxs.sup(&o.maxs));
            }
            let d = bb.maxs - bb.mins;
            d.x.max(d.y).max(d.z)
        };

        // Degenerate or already canonical → solve in place, no copies.
        if !extent.is_finite() || extent <= tolerance() {
            return self.project_edges_normalized(
                view_normal, plane_origin, plane_normal, feature_angle_deg, n_samples, occluders);
        }
        let k = Self::PROJECTION_CANONICAL_EXTENT / extent;
        if (k - 1.0).abs() < 1e-9 {
            return self.project_edges_normalized(
                view_normal, plane_origin, plane_normal, feature_angle_deg, n_samples, occluders);
        }

        let scaling = Matrix4::new_scaling(k);
        let scaled_self = self.transform(&scaling);
        let scaled_occluders: Vec<Mesh<S>> =
            occluders.iter().map(|m| m.transform(&scaling)).collect();
        let scaled_refs: Vec<&Mesh<S>> = scaled_occluders.iter().collect();
        // The plane origin is a position, so it scales with everything else. The view and
        // plane NORMALS are directions and are unaffected by a uniform scaling.
        let scaled_origin = Point3::from(plane_origin.coords * k);

        let mut result = scaled_self.project_edges_normalized(
            view_normal, &scaled_origin, plane_normal, feature_angle_deg, n_samples, &scaled_refs);

        // Undo the normalisation so callers get their own coordinate system back.
        let inv = 1.0 / k;
        for polyline in result
            .visible_polylines
            .iter_mut()
            .chain(result.hidden_polylines.iter_mut())
        {
            for p in polyline.iter_mut() {
                *p = Point3::from(p.coords * inv);
            }
        }
        result
    }

    fn project_edges_normalized(
        &self,
        view_normal: &Vector3<Real>,
        plane_origin: &Point3<Real>,
        plane_normal: &Vector3<Real>,
        feature_angle_deg: Real,
        n_samples: usize,
        occluders: &[&Mesh<S>],
    ) -> EdgeProjectionResult {
        // Build TriMesh for self + all additional occluders.
        let mut trimeshes: Vec<TriMesh> = Vec::new();
        if let Some(t) = self.to_trimesh() {
            trimeshes.push(t);
        }
        for m in occluders {
            if let Some(t) = m.to_trimesh() {
                trimeshes.push(t);
            }
        }

        let view_dir = view_normal.normalize();
        let plane_n = plane_normal.normalize();
        let feature_thresh = normalize_feature_angle_rad(feature_angle_deg);
        let n = n_samples.max(EDGE_MIN_SAMPLES);

        // Pre-compute a `far_dist` large enough to start rays beyond the entire
        // scene along the view direction.  Used by the back-to-front HLR casts.
        let far_dist: Real = {
            let mut max_d: Real = 1.0;
            for tm in &trimeshes {
                for v in tm.vertices() {
                    let d = v.coords.dot(&view_dir).abs();
                    if d > max_d { max_d = d; }
                }
            }
            max_d * 4.0 + 1.0
        };

        let raw_edges = extract_edges(self);
        // Merge collinear edge segments that have the same face-normal signature.
        // BSP splitting creates extra vertices on existing edges (e.g. a cube edge
        // split at an intersecting BSP plane), producing collinear sub-edges that
        // would otherwise appear as multiple separate polylines.
        let edges = merge_collinear_edges(raw_edges);
        let mut result = EdgeProjectionResult::default();

        for (_key, edge) in &edges {
            // Skip degenerate edges (zero-length or near-zero after merging)
            if (edge.v1 - edge.v0).norm() < 1e-6 {
                continue;
            }
            let kind = match classify_edge(&edge.face_normals, &view_dir, feature_thresh) {
                Some(k) => k,
                None => continue,
            };

            let proj_v0 = project_point(&edge.v0, plane_origin, &plane_n);
            let proj_v1 = project_point(&edge.v1, plane_origin, &plane_n);
            let projected_len = (proj_v1 - proj_v0).norm();
            let vis = hlr_sample_edge(
                &edge.v0,
                &edge.v1,
                &trimeshes,
                &view_dir,
                n,
                far_dist,
                projected_len,
            );

            chain_segments(&vis, &proj_v0, &proj_v1, kind, &mut result);
        }

        result
    }

    /// What a section looks at: this mesh with everything on the viewer's side of the cut
    /// plane taken away, and the cut closed with a cap.
    ///
    /// The polygons are split by the plane (no boolean, so no BSP of the whole mesh against a
    /// box) and only what lies beyond it is kept, plus faces lying in the plane. Without that,
    /// a floor plan showed the roof above the cut. The cap is the cut region itself, facing
    /// the viewer: an opened wall would otherwise show its own bottom edge through the top.
    #[cfg(feature = "sketch")]
    pub fn beyond_section(
        &self,
        cut_plane: &crate::mesh::plane::Plane,
        section_normal: &Vector3<Real>,
        section_offset: Real,
        cut: &crate::sketch::Sketch<S>,
    ) -> Mesh<S>
    {
        use crate::mesh::plane::{BACK, SPANNING};

        // Which side the plane calls the far one: test a point just behind it, away from the viewer
        let on_plane = Point3::from(cut_plane.normal() * cut_plane.offset());
        let behind = cut_plane.orient_point(&Point3::from(on_plane.coords - cut_plane.normal()));
        let far_is_back = behind == BACK;

        let mut polygons: Vec<crate::polygon::Polygon<S>> = self
            .polygons
            .iter()
            .flat_map(|polygon|
            {
                // split_polygon() splits the outer ring only, as one convex piece: a face with holes
                // (a wall with its window openings) or a notch (a door, open at the bottom) that
                // the plane runs through goes in as triangles, so the openings stay open
                let pieces: Vec<crate::polygon::Polygon<S>> =
                    if (polygon.holes.is_empty() && Self::is_convex_ring(polygon)) || cut_plane.classify_polygon(polygon) != SPANNING
                    {
                        vec![polygon.clone()]
                    }
                    else
                    {
                        polygon
                            .triangulate()
                            .into_iter()
                            .map(|[a, b, c]| crate::polygon::Polygon::new(vec![a, b, c], polygon.metadata.clone()))
                            .collect()
                    };
                pieces.into_iter().flat_map(|piece|
                {
                    let (coplanar_front, coplanar_back, front, back) = cut_plane.split_polygon(&piece);
                    let beyond = if far_is_back { back } else { front };
                    coplanar_front.into_iter().chain(coplanar_back).chain(beyond)
                }).collect::<Vec<_>>()
            })
            .collect();

        if polygons.is_empty()
        {
            return Mesh::from_polygons(&polygons, self.metadata.clone());
        }

        polygons.extend(Self::section_cap(cut, section_normal, section_offset, self.metadata.clone()));
        Mesh::from_polygons(&polygons, self.metadata.clone())
    }

    /// Does the outer ring of a polygon turn one way only? Corners on a straight side do not count
    #[cfg(feature = "sketch")]
    fn is_convex_ring(polygon: &crate::polygon::Polygon<S>) -> bool
    {
        let ring = &polygon.vertices;
        let n = ring.len();
        if n < 4 { return true; }
        let normal = polygon.plane.normal();
        let turns: Vec<Real> = (0..n)
            .map(|i|
            {
                let [a, b, c] = [i, (i + 1) % n, (i + 2) % n].map(|at| ring[at].position);
                let (before, after) = (b - a, c - b);
                let scale = before.norm() * after.norm() * normal.norm();
                if scale > 0.0 { before.cross(&after).dot(&normal) / scale } else { 0.0 }
            })
            .collect();
        !(turns.iter().any(|t| *t > 1e-9) && turns.iter().any(|t| *t < -1e-9))
    }

    /// The occluders of a section, each cut back the same way as the mesh itself
    #[cfg(feature = "sketch")]
    fn occluders_beyond_section(
        occluders: &[&Mesh<S>],
        cut_plane: &crate::mesh::plane::Plane,
        section_normal: &Vector3<Real>,
        section_offset: Real,
    ) -> Vec<Mesh<S>>
    {
        occluders
            .iter()
            .map(|occluder|
            {
                let cut = occluder.slice(cut_plane.clone());
                occluder.beyond_section(cut_plane, section_normal, section_offset, &cut)
            })
            .filter(|occluder| !occluder.polygons.is_empty())
            .collect()
    }

    /// The cut region as triangles in the section plane, facing the viewer. The slice sketch
    /// is flat on XY (its Z is dropped), so it is lifted back onto the plane; a vertical cut
    /// has no such lift and gets no cap (its cut profile is degenerate anyway).
    #[cfg(feature = "sketch")]
    fn section_cap(
        cut: &crate::sketch::Sketch<S>,
        section_normal: &Vector3<Real>,
        section_offset: Real,
        metadata: Option<S>,
    ) -> Vec<crate::polygon::Polygon<S>>
    {
        use crate::vertex::Vertex;

        if section_normal.z.abs() < 1e-9
        {
            return Vec::new();
        }
        let lift = |p: &Point3<Real>| Point3::new(
            p.x,
            p.y,
            (section_offset - section_normal.x * p.x - section_normal.y * p.y) / section_normal.z,
        );
        let normal = section_normal.normalize();

        Self::cap_triangles(cut)
            .iter()
            .filter_map(|triangle|
            {
                let [a, b, c] = triangle.map(|[x, y]| lift(&Point3::new(x, y, 0.0)));
                let face = (b - a).cross(&(c - a));
                if face.norm() < tolerance() { return None; }
                let [a, c] = if face.dot(&normal) < 0.0 { [c, a] } else { [a, c] };
                Some(crate::polygon::Polygon::new(
                    vec![Vertex::new(a, normal), Vertex::new(b, normal), Vertex::new(c, normal)],
                    metadata.clone(),
                ))
            })
            .collect()
    }

    /// The cut region as flat triangles, without ever giving up the run.
    ///
    /// `Sketch::triangulate()` loads a constrained Delaunay triangulation that panics when two
    /// edges of the rings cross, and a slice can give such rings (a wall with openings in it, a
    /// random layout of windows): in WASM that panic ends the whole run. Here crossing edges are
    /// skipped instead, and only the triangles inside the region are kept. A region that cannot
    /// be triangulated gets no cap, which costs at most a line seen through the cut.
    #[cfg(all(feature = "sketch", feature = "delaunay"))]
    fn cap_triangles(cut: &crate::sketch::Sketch<S>) -> Vec<[[Real; 2]; 3]>
    {
        use geo::{Contains, Coord};
        use spade::{ConstrainedDelaunayTriangulation, Point2, Triangulation};

        let polygons: Vec<geo::Polygon<Real>> = cut
            .geometry
            .iter()
            .flat_map(|geometry| match geometry
            {
                geo::Geometry::Polygon(polygon) => vec![polygon.clone()],
                geo::Geometry::MultiPolygon(multi) => multi.0.clone(),
                _ => Vec::new(),
            })
            .collect();

        polygons
            .iter()
            .flat_map(|polygon|
            {
                // each ring once around, without repeated points
                let rings: Vec<Vec<Coord<Real>>> = std::iter::once(polygon.exterior())
                    .chain(polygon.interiors().iter())
                    .map(|ring|
                    {
                        let mut coords: Vec<Coord<Real>> = ring.coords().copied().collect();
                        coords.dedup();
                        if coords.len() > 1 && coords.first() == coords.last() { coords.pop(); }
                        coords
                    })
                    .filter(|coords| coords.len() >= 3)
                    .collect();
                if rings.iter().flatten().any(|c| !c.x.is_finite() || !c.y.is_finite())
                {
                    return Vec::new();
                }

                let offsets: Vec<usize> = rings
                    .iter()
                    .scan(0, |next, ring| { let at = *next; *next += ring.len(); Some(at) })
                    .collect();
                let edges: Vec<[usize; 2]> = rings
                    .iter()
                    .zip(offsets.iter())
                    .flat_map(|(ring, &at)| (0..ring.len()).map(move |i| [at + i, at + (i + 1) % ring.len()]))
                    .collect();
                let vertices: Vec<Point2<Real>> = rings.iter().flatten().map(|c| Point2::new(c.x, c.y)).collect();

                let Ok(cdt) = ConstrainedDelaunayTriangulation::<Point2<Real>>::try_bulk_load_cdt(vertices, edges, |_| {})
                else
                {
                    return Vec::new();
                };
                cdt.inner_faces()
                    .filter_map(|face|
                    {
                        let [a, b, c] = face.positions();
                        let centroid = geo::Point::new((a.x + b.x + c.x) / 3.0, (a.y + b.y + c.y) / 3.0);
                        polygon.contains(&centroid).then_some([[a.x, a.y], [b.x, b.y], [c.x, c.y]])
                    })
                    .collect::<Vec<_>>()
            })
            .collect()
    }

    /// Without a triangulator there is no cap (see above)
    #[cfg(all(feature = "sketch", not(feature = "delaunay")))]
    fn cap_triangles(_cut: &crate::sketch::Sketch<S>) -> Vec<[[Real; 2]; 3]>
    {
        Vec::new()
    }

    /// [`Mesh::project_edges_section`] with a selectable HLR algorithm.
    #[cfg(feature = "sketch")]
    #[allow(clippy::too_many_arguments)]
    pub fn project_edges_section_with_strategy(
        &self,
        section_normal: &Vector3<Real>,
        section_offset: Real,
        view_normal: &Vector3<Real>,
        plane_origin: &Point3<Real>,
        plane_normal: &Vector3<Real>,
        feature_angle_deg: Real,
        n_samples: usize,
        occluders: &[&Mesh<S>],
        strategy: HlrStrategy,
    ) -> SectionElevationResult<S> {
        use crate::mesh::plane::Plane;
        let cut_plane = Plane::from_normal(*section_normal, section_offset);
        let cut = self.slice(cut_plane.clone());
        let beyond = self.beyond_section(&cut_plane, section_normal, section_offset, &cut);
        let occluders_beyond = Self::occluders_beyond_section(occluders, &cut_plane, section_normal, section_offset);
        let occluder_refs: Vec<&Mesh<S>> = occluders_beyond.iter().collect();
        let edge_result = if beyond.polygons.is_empty()
        {
            EdgeProjectionResult::default()
        }
        else
        {
            beyond.project_edges_with_strategy(
                view_normal,
                plane_origin,
                plane_normal,
                feature_angle_deg,
                n_samples,
                &occluder_refs,
                strategy,
            )
        };
        SectionElevationResult {
            cut,
            visible_polylines: edge_result.visible_polylines,
            hidden_polylines: edge_result.hidden_polylines,
            silhouette_indices: edge_result.silhouette_indices,
        }
    }

    /// Slice the mesh at `section_plane` and project its visible edges.
    ///
    /// Returns the cut `Sketch`, visible edge polylines, and hidden edge
    /// polylines, suitable for architectural section-elevation drawings.
    #[cfg(feature = "sketch")]
    pub fn project_edges_section(
        &self,
        section_normal: &Vector3<Real>,
        section_offset: Real,
        view_normal: &Vector3<Real>,
        plane_origin: &Point3<Real>,
        plane_normal: &Vector3<Real>,
        feature_angle_deg: Real,
        n_samples: usize,
        occluders: &[&Mesh<S>],
    ) -> SectionElevationResult<S> {
        use crate::mesh::plane::Plane;
        let cut_plane = Plane::from_normal(*section_normal, section_offset);
        let cut = self.slice(cut_plane.clone());
        let beyond = self.beyond_section(&cut_plane, section_normal, section_offset, &cut);
        let occluders_beyond = Self::occluders_beyond_section(occluders, &cut_plane, section_normal, section_offset);
        let occluder_refs: Vec<&Mesh<S>> = occluders_beyond.iter().collect();
        let edge_result = if beyond.polygons.is_empty()
        {
            EdgeProjectionResult::default()
        }
        else
        {
            beyond.project_edges(
                view_normal,
                plane_origin,
                plane_normal,
                feature_angle_deg,
                n_samples,
                &occluder_refs,
            )
        };
        SectionElevationResult {
            cut,
            visible_polylines: edge_result.visible_polylines,
            hidden_polylines: edge_result.hidden_polylines,
            silhouette_indices: edge_result.silhouette_indices,
        }
    }
}

// ─── plain projection: stages 1-3, no visibility ────────────────────────────

/// Project the edges of `meshes` and the segments of `polylines` onto a plane,
/// without deciding what hides what: an x-ray drawing of everything.
///
/// The edges are chosen as for a hidden-line drawing — stages 1-3 above, so a
/// curved surface keeps its silhouette and a flat seam is dropped — and are
/// flattened onto the plane. Stage 4 is skipped: nothing is hidden, everything
/// lands in `visible_polylines`, and the outline edges (boundary, silhouette,
/// and every polyline segment) are listed in `silhouette_indices`.
///
/// Without a visibility pass, edges that lie behind each other now land on top
/// of each other: the back edges of a box on its front ones. Those are merged
/// (see [`merge_overlapping_segments`]), across meshes too, so every line is
/// drawn once.
pub fn project_edges_flat<S: Clone + Debug + Send + Sync>(
    meshes: &[&Mesh<S>],
    polylines: &[Vec<Point3<Real>>],
    view_normal: &Vector3<Real>,
    plane_origin: &Point3<Real>,
    plane_normal: &Vector3<Real>,
    feature_angle_deg: Real,
) -> EdgeProjectionResult {
    let view_dir = view_normal.normalize();
    let plane_n = plane_normal.normalize();
    let feature_thresh = normalize_feature_angle_rad(feature_angle_deg);

    let mesh_segments = meshes.iter().flat_map(|mesh| {
        merge_collinear_edges(extract_edges(*mesh))
            .into_iter()
            .filter_map(|(_key, edge)| {
                let kind = classify_edge(&edge.face_normals, &view_dir, feature_thresh)?;
                Some((
                    project_point(&edge.v0, plane_origin, &plane_n),
                    project_point(&edge.v1, plane_origin, &plane_n),
                    kind.is_outline(),
                ))
            })
            .collect::<Vec<_>>()
    });
    // A free-standing polyline has no faces to classify: its segments are
    // outline, as in [`crate::mesh::hlr::project_polylines_exact`].
    let polyline_segments = polylines.iter().flat_map(|line| {
        line.windows(2)
            .map(|pair| (
                project_point(&pair[0], plane_origin, &plane_n),
                project_point(&pair[1], plane_origin, &plane_n),
                true,
            ))
            .collect::<Vec<_>>()
    });
    let segments: Vec<(Point3<Real>, Point3<Real>, bool)> =
        mesh_segments.chain(polyline_segments).collect();

    let mut result = EdgeProjectionResult::default();
    for (p0, p1, outline) in merge_overlapping_segments(&segments) {
        if outline {
            result.silhouette_indices.push(result.visible_polylines.len() as u32);
        }
        result.visible_polylines.push(vec![p0, p1]);
    }
    result
}

/// Merge segments that lie on the same line and overlap or touch, so a line
/// drawn by several edges comes out once. A merged segment is outline when any
/// of the segments in it was.
///
/// Segments are grouped by their line — its direction, and where it passes the
/// origin — both quantised relative to the size of the drawing, then merged as
/// intervals along that line. Output is in a stable order.
pub(crate) fn merge_overlapping_segments(
    segments: &[(Point3<Real>, Point3<Real>, bool)],
) -> Vec<(Point3<Real>, Point3<Real>, bool)> {
    let extent = segments.iter()
        .flat_map(|(a, b, _)| [a.coords.amax(), b.coords.amax()])
        .fold(0.0 as Real, Real::max)
        .max(1.0);
    let tol = extent * 1e-9;   // overlap / touch tolerance along a line
    let grid = extent * 1e-7;  // quantisation of where a line lies

    // line key -> (a point on the line, its direction, intervals along it)
    type Line = (Point3<Real>, Vector3<Real>, Vec<(Real, Real, bool)>);
    let mut lines: std::collections::BTreeMap<((i64, i64, i64), (i64, i64, i64)), Line> =
        std::collections::BTreeMap::new();

    for (a, b, outline) in segments {
        let d = b - a;
        let len = d.norm();
        if len <= tol {
            continue;
        }
        let key_dir = dir_key(&d);
        // One direction per line, whichever way the segment was drawn
        let dir = {
            let n = d / len;
            let k = Vector3::new(key_dir.0 as Real, key_dir.1 as Real, key_dir.2 as Real);
            if n.dot(&k) < 0.0 { -n } else { n }
        };
        // Where the line passes closest to the origin: the same for every
        // segment on it, whatever part of the line it covers
        let foot = a.coords - dir * a.coords.dot(&dir);
        let qf = |x: Real| (x / grid).round() as i64;
        let key = (key_dir, (qf(foot.x), qf(foot.y), qf(foot.z)));

        let (t0, t1) = (a.coords.dot(&dir), b.coords.dot(&dir));
        let entry = lines.entry(key).or_insert_with(|| (Point3::from(foot), dir, Vec::new()));
        entry.2.push((t0.min(t1), t0.max(t1), *outline));
    }

    lines.into_values().flat_map(|(foot, dir, mut spans)| {
        spans.sort_by(|x, y| x.0.total_cmp(&y.0));
        let merged = spans.into_iter().fold(Vec::<(Real, Real, bool)>::new(), |mut acc, span| {
            match acc.last_mut() {
                Some(last) if span.0 <= last.1 + tol => {
                    last.1 = last.1.max(span.1);
                    last.2 |= span.2;
                }
                _ => acc.push(span),
            }
            acc
        });
        merged.into_iter()
            .map(|(t0, t1, outline)| (foot + dir * t0, foot + dir * t1, outline))
            .collect::<Vec<_>>()
    }).collect()
}

// ─── internal record ─────────────────────────────────────────────────────────

#[derive(Debug, Clone)]
pub(crate) struct EdgeRecord {
    pub(crate) v0: Point3<Real>,
    pub(crate) v1: Point3<Real>,
    /// Normals of the faces adjacent to this edge.
    pub(crate) face_normals: Vec<Vector3<Real>>,
}

// Canonical edge key: two quantised vertex triples in lexicographic order.
type EdgeKey = (i64, i64, i64, i64, i64, i64);

/// Quantise a coordinate to a stable integer (1 µm grid).
#[inline]
fn q(x: Real) -> i64 {
    (x * 1_000_000.0).round() as i64
}

#[inline]
fn vkey(p: &Point3<Real>) -> (i64, i64, i64) {
    (q(p.x), q(p.y), q(p.z))
}

// ─── helpers: edge extraction ─────────────────────────────────────────────────

/// Extract edges from polygon **boundaries** (not triangulation edges).
///
/// Using polygon boundary edges rather than triangle edges prevents collinear
/// interior triangulation edges — commonly introduced by CSG operations — from
/// appearing as separate feature edges and inflating the edge count.
///
/// Each polygon contributes:
/// - Its outer boundary edges (consecutive vertex pairs, wrapping around).
/// - Each hole's boundary edges.
///
/// The polygon's face normal is recorded against every one of its edges so that
/// `should_keep_edge` can classify silhouette / feature / back-facing edges.
pub(crate) fn extract_edges<S: Clone + Debug + Send + Sync>(
    mesh: &Mesh<S>,
) -> BTreeMap<EdgeKey, EdgeRecord> {
    // Ordered: the order of a HashMap differs with where things lie in memory, and the walks that
    // string edges together follow it. One drawing then came in 5, 6 or 7 pieces.
    let mut edges: BTreeMap<EdgeKey, EdgeRecord> = BTreeMap::new();

    for poly in &mesh.polygons {
        // Use the polygon's own plane normal (already computed and normalised).
        let face_normal: Vector3<Real> = poly.plane.normal().normalize();

        // Collect all boundary rings: outer vertices + each hole.
        let rings: Vec<&Vec<crate::vertex::Vertex>> =
            std::iter::once(&poly.vertices)
                .chain(poly.holes.iter())
                .collect();

        for ring in rings {
            let n = ring.len();
            if n < 2 { continue; }
            for i in 0..n {
                let a = ring[i].position;
                let b = ring[(i + 1) % n].position;
                let (ka, kb) = (vkey(&a), vkey(&b));
                if ka == kb { continue; } // zero-length edge
                let key: EdgeKey = if ka <= kb {
                    (ka.0, ka.1, ka.2, kb.0, kb.1, kb.2)
                } else {
                    (kb.0, kb.1, kb.2, ka.0, ka.1, ka.2)
                };
                let rec = edges.entry(key).or_insert_with(|| EdgeRecord {
                    v0: a,
                    v1: b,
                    face_normals: Vec::new(),
                });
                rec.face_normals.push(face_normal);
            }
        }
    }

    edges
}

// ─── helpers: collinear edge merging ─────────────────────────────────────────

/// Quantise a direction vector to a canonical signed integer triple.
/// Two edges are collinear iff their direction vectors (or negations) have the
/// same canonical key.  The sign convention: first non-zero component is positive.
#[inline]
fn dir_key(d: &Vector3<Real>) -> (i64, i64, i64) {
    // Normalise then quantise to 1e-4 grid.
    let len = d.norm();
    if len < 1e-12 {
        return (0, 0, 0);
    }
    let n = d / len;
    let ix = (n.x * 10_000.0).round() as i64;
    let iy = (n.y * 10_000.0).round() as i64;
    let iz = (n.z * 10_000.0).round() as i64;
    // Make canonical: flip so first non-zero component is positive.
    if ix < 0 || (ix == 0 && iy < 0) || (ix == 0 && iy == 0 && iz < 0) {
        (-ix, -iy, -iz)
    } else {
        (ix, iy, iz)
    }
}

/// Normal signature for an edge: sorted pair of quantised normal keys.
/// Used to group edges that lie between the same pair of geometric faces.
type NormalSig = ((i64, i64, i64), (i64, i64, i64));

fn normal_sig(face_normals: &[Vector3<Real>]) -> NormalSig {
    if face_normals.is_empty() {
        return ((0, 0, 0), (0, 0, 0));
    }
    let k0 = {
        let n = face_normals[0];
        let s = if n.x < 0.0 || (n.x == 0.0 && n.y < 0.0) || (n.x == 0.0 && n.y == 0.0 && n.z < 0.0) { -1.0 } else { 1.0 };
        ((n.x * s * 1000.0).round() as i64, (n.y * s * 1000.0).round() as i64, (n.z * s * 1000.0).round() as i64)
    };
    if face_normals.len() < 2 {
        let mut pair = (k0, k0);
        if pair.0 > pair.1 { std::mem::swap(&mut pair.0, &mut pair.1); }
        return pair;
    }
    let k1 = {
        let n = face_normals[1];
        let s = if n.x < 0.0 || (n.x == 0.0 && n.y < 0.0) || (n.x == 0.0 && n.y == 0.0 && n.z < 0.0) { -1.0 } else { 1.0 };
        ((n.x * s * 1000.0).round() as i64, (n.y * s * 1000.0).round() as i64, (n.z * s * 1000.0).round() as i64)
    };
    let mut pair = (k0, k1);
    if pair.0 > pair.1 { std::mem::swap(&mut pair.0, &mut pair.1); }
    pair
}

/// Merge collinear consecutive edge segments that share the same face-normal signature.
///
/// After CSG/BSP operations, a single logical edge (e.g. a cube edge) may be split into
/// several collinear segments by the BSP planes of the operand mesh.  This function
/// stitches them back together so each logical edge appears as one `EdgeRecord`.
pub(crate) fn merge_collinear_edges(
    edges: BTreeMap<EdgeKey, EdgeRecord>,
) -> BTreeMap<EdgeKey, EdgeRecord> {
    // ── 1. Group edges by (direction, normal_signature) ───────────────────
    // key: (dir_key, normal_sig)
    type GroupKey = ((i64, i64, i64), NormalSig);
    let mut groups: BTreeMap<GroupKey, Vec<EdgeRecord>> = BTreeMap::new();

    for (_, rec) in edges {
        let dir = rec.v1 - rec.v0;
        let dk = dir_key(&dir);
        let ns = normal_sig(&rec.face_normals);
        groups.entry((dk, ns)).or_default().push(rec);
    }

    let mut result: BTreeMap<EdgeKey, EdgeRecord> = BTreeMap::new();

    for ((dk, _ns), group) in groups {
        if dk == (0, 0, 0) {
            // degenerate
            for rec in group {
                let (ka, kb) = (vkey(&rec.v0), vkey(&rec.v1));
                let key = if ka <= kb { (ka.0,ka.1,ka.2,kb.0,kb.1,kb.2) } else { (kb.0,kb.1,kb.2,ka.0,ka.1,ka.2) };
                result.insert(key, rec);
            }
            continue;
        }

        // ── 2. Build adjacency: endpoint → list of edge indices ───────────
        // Only edges that are actually collinear (same direction key) are in this group.
        // We want to chain them: find sequences where v1 of one = v0 of next.

        // Build a map from quantised vertex key to edge index (both endpoints)
        let mut endpoint_map: HashMap<(i64,i64,i64), Vec<usize>> = HashMap::new();
        for (i, rec) in group.iter().enumerate() {
            endpoint_map.entry(vkey(&rec.v0)).or_default().push(i);
            endpoint_map.entry(vkey(&rec.v1)).or_default().push(i);
        }

        let mut used = vec![false; group.len()];

        // ── 3. Walk chains from endpoints (vertices with degree == 1) ─────
        // A chain start is a vertex that appears in only one edge of this group.
        let chain_starts: Vec<usize> = (0..group.len())
            .filter(|&i| {
                let k0 = vkey(&group[i].v0);
                let k1 = vkey(&group[i].v1);
                endpoint_map[&k0].len() == 1 || endpoint_map[&k1].len() == 1
            })
            .collect();

        // Helper: walk from an edge in a direction to build the merged span.
        let walk_chain = |start_idx: usize, used: &mut Vec<bool>, group: &[EdgeRecord], ep_map: &HashMap<(i64,i64,i64), Vec<usize>>| -> EdgeRecord {
            used[start_idx] = true;
            let mut chain_start = group[start_idx].v0;
            let mut chain_end = group[start_idx].v1;
            let face_normals = group[start_idx].face_normals.clone();

            // Extend forward (from chain_end)
            loop {
                let ek = vkey(&chain_end);
                let next = ep_map.get(&ek).and_then(|idxs| {
                    idxs.iter().find(|&&j| !used[j]).copied()
                });
                match next {
                    Some(j) => {
                        used[j] = true;
                        // chain_end is either group[j].v0 or group[j].v1
                        if vkey(&group[j].v0) == ek {
                            chain_end = group[j].v1;
                        } else {
                            chain_end = group[j].v0;
                        }
                    }
                    None => break,
                }
            }

            // Extend backward (from chain_start)
            loop {
                let sk = vkey(&chain_start);
                let prev = ep_map.get(&sk).and_then(|idxs| {
                    idxs.iter().find(|&&j| !used[j]).copied()
                });
                match prev {
                    Some(j) => {
                        used[j] = true;
                        if vkey(&group[j].v1) == sk {
                            chain_start = group[j].v0;
                        } else {
                            chain_start = group[j].v1;
                        }
                    }
                    None => break,
                }
            }

            EdgeRecord { v0: chain_start, v1: chain_end, face_normals }
        };

        // Start walks from chain start edges first
        let mut processed_starts: std::collections::HashSet<usize> = std::collections::HashSet::new();
        for &si in &chain_starts {
            if used[si] { continue; }
            processed_starts.insert(si);
            let merged = walk_chain(si, &mut used, &group, &endpoint_map);
            let (ka, kb) = (vkey(&merged.v0), vkey(&merged.v1));
            let key = if ka <= kb { (ka.0,ka.1,ka.2,kb.0,kb.1,kb.2) } else { (kb.0,kb.1,kb.2,ka.0,ka.1,ka.2) };
            result.insert(key, merged);
        }

        // Handle any remaining (e.g. isolated single edges or loops)
        for i in 0..group.len() {
            if used[i] { continue; }
            let merged = walk_chain(i, &mut used, &group, &endpoint_map);
            let (ka, kb) = (vkey(&merged.v0), vkey(&merged.v1));
            let key = if ka <= kb { (ka.0,ka.1,ka.2,kb.0,kb.1,kb.2) } else { (kb.0,kb.1,kb.2,ka.0,ka.1,ka.2) };
            result.insert(key, merged);
        }
    }

    result
}

// ─── helpers: edge classification ─────────────────────────────────────────────

/// Classify an edge with respect to the current view direction, returning the
/// kind to keep or `None` if it should be discarded.
///
/// Rules (in priority order):
/// - **Boundary** (one adjacent face): always keep.
/// - **Smooth seams first**: if the adjacent faces are closer than the
///   threshold (`|n0 · n1|` close to 1) the edge is a BSP-split artifact or a
///   tessellation seam. It is kept only where one face turns towards the viewer
///   and the other away: that is the silhouette of a curved surface, such as
///   the two lengthwise lines of a cylinder seen from the side. Truly coplanar
///   splits and anti-parallel (opposite-winding CSG artifact) seams are
///   always skipped.
/// - **Silhouette**: adjacent faces straddle the silhouette plane
///   (`dot(n0, view) × dot(n1, view) ≤ 0`).
/// - **Feature/crease**: angle between adjacent face normals ≥ `feature_thresh`.
///   Kept for all orientations; HLR will classify as visible or hidden.
///   *Performance note:* once the coplanar guard passes, this branch keeps
///   the edge unconditionally. On smooth tessellated surfaces (spheres,
///   cylinders) almost every triangle edge passes a modest threshold, so the
///   bulk of the work shifts to the HLR ray casts. Increase
///   `feature_angle_deg` to drop more crease edges before HLR.
/// - Otherwise: skip (returns `None`).
///
/// `feature_thresh` is in radians, in the range `[0, π]`. The test uses
/// `|n0 · n1| > cos(feature_thresh)` so the threshold behaves monotonically
/// across the full range: increasing it strictly grows the set of edges
/// classified as coplanar. (The previous `sin(thresh)`-based check folded
/// values >90° back to their supplement.)
/// `1 - n0 · n1` below which two faces count as one plane (about 0.08°).
const COPLANAR_EPS: Real = 1e-6;
/// `n · view` above which a face counts as facing the viewer.
const FACING_EPS: Real = 1e-6;

pub(crate) fn classify_edge(
    face_normals: &[Vector3<Real>],
    view_dir: &Vector3<Real>,
    feature_thresh: Real,
) -> Option<EdgeKind> {
    match face_normals.len() {
        0 => None,
        1 => Some(EdgeKind::Boundary), // naked edge of an open mesh
        _ => {
            let n0 = face_normals[0];
            let n1 = face_normals[1];

            // Coplanar guard via `|cos(angle)| > cos(threshold)`. Equivalent
            // to the previous `|cross|² < sin²(threshold)` check for
            // thresholds in [0°, 90°], but monotonic across [0°, 180°]:
            // thresholds above 90° produce a negative `cos_thresh` and the
            // guard rejects every edge past this point (only boundaries and
            // silhouettes survive). The absolute value also catches the
            // anti-parallel (opposite-winding) case where dot ≈ -1.
            let dot = n0.dot(&n1);
            let cos_thresh = feature_thresh.cos();
            let d0 = n0.dot(view_dir);
            let d1 = n1.dot(view_dir);
            if dot.abs() > cos_thresh {
                // A seam between two facets of one smooth surface is drawn only
                // where the surface turns away from the viewer: the outline of
                // a cylinder or sphere. "Front" needs a margin, so that the
                // numeric noise between two split polygons of one plane seen
                // edge-on doesn't count as a turn.
                let smooth_seam = dot > 0.0 && dot < 1.0 - COPLANAR_EPS;
                let turns_away = (d0 > FACING_EPS) != (d1 > FACING_EPS);
                return if smooth_seam && turns_away { Some(EdgeKind::Silhouette) } else { None };
            }

            // Silhouette: sign change across view direction
            if d0 * d1 <= 0.0 {
                return Some(EdgeKind::Silhouette);
            }

            // Feature crease: dihedral angle ≥ threshold (already ensured by the
            // coplanar guard above).
            // Keep back-facing feature edges too — HLR will classify as hidden.
            Some(EdgeKind::Feature)
        }
    }
}

/// Back-compat shim for existing tests that only care whether an edge is kept.
#[cfg(test)]
fn should_keep_edge(
    face_normals: &[Vector3<Real>],
    view_dir: &Vector3<Real>,
    feature_thresh: Real,
) -> bool {
    classify_edge(face_normals, view_dir, feature_thresh).is_some()
}

// ─── helpers: orthographic projection ─────────────────────────────────────────

/// Project `p` orthographically onto the plane `(origin, normal)`.
#[inline]
pub(crate) fn project_point(
    p: &Point3<Real>,
    origin: &Point3<Real>,
    normal: &Vector3<Real>,
) -> Point3<Real> {
    let d = (*p - *origin).dot(normal);
    Point3::from(p.coords - normal * d)
}

// ─── helpers: HLR ray sampling ───────────────────────────────────────────────

/// Sample `n` positions along edge `(v0, v1)` and return a visibility flag
/// for each (`true` = visible, `false` = hidden).
///
/// Rays are cast **back-to-front**: from `far_dist` units ahead of each sample
/// in the view direction, back toward the sample, stopping `min_gap` before the
/// sample to avoid self-intersection.  Because the ray always originates outside
/// the mesh, only front-face intersections need to be checked (`solid = false`).
///
/// This correctly classifies both:
/// - Front-facing visible edges (no occluder between sample and viewer).
/// - Back-facing hidden edges (the mesh itself occludes the sample — the reverse
///   ray hits a front face of the closed shell before reaching the back edge).
fn hlr_sample_edge(
    v0: &Point3<Real>,
    v1: &Point3<Real>,
    trimeshes: &[TriMesh],
    view_dir: &Vector3<Real>,
    n: usize,
    far_dist: Real,
    projected_len: Real,
) -> Vec<EdgeVisibilitySample> {
    // Stop just before reaching the sample to skip the surface self-intersection.
    let min_gap = tolerance() * 100.0;
    let toi_limit = far_dist - min_gap;
    let edge_len = (v1 - v0).norm();
    let base_sample_count = allocated_sample_count_for_projected_length(n, projected_len);

    if edge_len <= tolerance() * 10.0 {
        let p = Point3::from((v0.coords + v1.coords) * 0.5);
        let ray_origin = Point3::from(p.coords + view_dir * far_dist);
        let ray = Ray::new(ray_origin, -(*view_dir));
        let visible = !trimeshes
            .iter()
            .any(|tm| tm.cast_local_ray(&ray, toi_limit, false).is_some());
        return vec![
            EdgeVisibilitySample { t: 0.0, visible },
            EdgeVisibilitySample { t: 1.0, visible },
        ];
    }

    // Keep the original 2% inset for normal and long edges because that is
    // robust against vertex-coincident misses, but taper it down for genuinely
    // short edges so they are not disproportionately shortened.
    let short_edge_threshold = tolerance() * 5_000.0;
    let short_edge_t = 0.002;
    let long_edge_t = 0.02;
    let t_min = if edge_len >= short_edge_threshold {
        long_edge_t
    } else {
        let alpha = (edge_len / short_edge_threshold).clamp(0.0, 1.0);
        short_edge_t + (long_edge_t - short_edge_t) * alpha
    }
    .clamp(0.0, 0.49);
    let t_max = 1.0 - t_min;

    let base_samples: Vec<EdgeVisibilitySample> = (0..base_sample_count)
        .map(|i| {
            let t_raw = i as Real / (base_sample_count - 1) as Real;
            let t = t_min + t_raw * (t_max - t_min);
            EdgeVisibilitySample {
                t,
                visible: sample_edge_visibility(
                    v0,
                    v1,
                    trimeshes,
                    view_dir,
                    far_dist,
                    toi_limit,
                    t,
                ),
            }
        })
        .collect();

    let adaptive_min_t_span = adaptive_min_t_span_for_projected_length(projected_len);
    let mut refined_samples: Vec<EdgeVisibilitySample> = Vec::with_capacity(base_samples.len() + 2);
    if let Some(first) = base_samples.first().copied() {
        refined_samples.push(EdgeVisibilitySample {
            t: 0.0,
            visible: first.visible,
        });
    }
    for i in 0..base_samples.len() - 1 {
        let left = base_samples[i];
        let right = base_samples[i + 1];
        if i == 0 {
            refined_samples.push(left);
        }

        if left.visible != right.visible {
            collect_transition_samples(
                &mut refined_samples,
                v0,
                v1,
                trimeshes,
                view_dir,
                far_dist,
                toi_limit,
                left,
                right,
                adaptive_min_t_span,
                0,
            );
        }

        if refined_samples.len() >= EDGE_MAX_SAMPLES {
            break;
        }
        refined_samples.push(right);
    }

    if refined_samples.last().map(|s| s.t < 1.0).unwrap_or(true) {
        refined_samples.push(EdgeVisibilitySample {
            t: 1.0,
            visible: base_samples.last().map(|s| s.visible).unwrap_or(true),
        });
    }

    refined_samples
}

fn sample_edge_visibility(
    v0: &Point3<Real>,
    v1: &Point3<Real>,
    trimeshes: &[TriMesh],
    view_dir: &Vector3<Real>,
    far_dist: Real,
    toi_limit: Real,
    t: Real,
) -> bool {
    let p = Point3::from(v0.coords + (v1.coords - v0.coords) * t);
    let ray_origin = Point3::from(p.coords + view_dir * far_dist);
    let ray = Ray::new(ray_origin, -(*view_dir));
    !trimeshes
        .iter()
        .any(|tm| tm.cast_local_ray(&ray, toi_limit, false).is_some())
}

fn collect_transition_samples(
    out: &mut Vec<EdgeVisibilitySample>,
    v0: &Point3<Real>,
    v1: &Point3<Real>,
    trimeshes: &[TriMesh],
    view_dir: &Vector3<Real>,
    far_dist: Real,
    toi_limit: Real,
    left: EdgeVisibilitySample,
    right: EdgeVisibilitySample,
    min_t_span: Real,
    depth: usize,
) {
    if depth >= EDGE_ADAPTIVE_MAX_DEPTH || out.len() >= EDGE_MAX_SAMPLES {
        return;
    }

    let span = right.t - left.t;
    if span <= min_t_span {
        return;
    }

    let mid_t = (left.t + right.t) * 0.5;
    let mid = EdgeVisibilitySample {
        t: mid_t,
        visible: sample_edge_visibility(
            v0,
            v1,
            trimeshes,
            view_dir,
            far_dist,
            toi_limit,
            mid_t,
        ),
    };

    if left.visible != mid.visible {
        collect_transition_samples(
            out,
            v0,
            v1,
            trimeshes,
            view_dir,
            far_dist,
            toi_limit,
            left,
            mid,
            min_t_span,
            depth + 1,
        );
    }

    if out.last().map(|s| (s.t - mid.t).abs() > tolerance()).unwrap_or(true) {
        out.push(mid);
    }

    if mid.visible != right.visible {
        collect_transition_samples(
            out,
            v0,
            v1,
            trimeshes,
            view_dir,
            far_dist,
            toi_limit,
            mid,
            right,
            min_t_span,
            depth + 1,
        );
    }
}

#[inline]
fn allocated_sample_count_for_projected_length(base_samples: usize, projected_len: Real) -> usize {
    let base = base_samples.max(EDGE_MIN_SAMPLES);
    if !projected_len.is_finite() || projected_len <= tolerance() {
        return base;
    }

    let length_based_segments = (projected_len / EDGE_TARGET_PROJECTED_SEGMENT_LEN)
        .ceil()
        .max(1.0) as usize;
    (length_based_segments + 1)
        .max(base)
        .min(EDGE_MAX_SAMPLES)
}

#[inline]
fn adaptive_min_t_span_for_projected_length(projected_len: Real) -> Real {
    if !projected_len.is_finite() || projected_len <= tolerance() {
        return 0.5;
    }

    (EDGE_MIN_PROJECTED_SEGMENT_LEN / projected_len)
        .clamp(1.0 / EDGE_MAX_SAMPLES as Real, 0.25)
}

#[inline]
pub(crate) fn normalize_feature_angle_rad(feature_angle_deg: Real) -> Real {
    let clamped_deg = if feature_angle_deg.is_finite() {
        feature_angle_deg
            .max(EDGE_FEATURE_ANGLE_MIN_DEG)
            .min(EDGE_FEATURE_ANGLE_MAX_DEG)
    } else {
        EDGE_FEATURE_ANGLE_MIN_DEG
    };
    clamped_deg * std::f64::consts::PI as Real / 180.0
}

// ─── helpers: segment chaining ───────────────────────────────────────────────

/// Convert the per-sample visibility flags into polylines and append them to
/// `result`.
///
/// Consecutive samples with the same visibility are merged into one polyline.
/// Sample positions are linearly interpolated `proj_v0 → proj_v1`.
///
/// `kind` carries the source edge's classification (boundary / silhouette /
/// feature). When a visible polyline's source edge is part of the outer
/// contour (boundary or silhouette), its index in `result.visible_polylines`
/// is recorded in `result.silhouette_indices` so consumers can identify the
/// outline subset without re-running the classifier or duplicating data.
fn chain_segments(
    vis: &[EdgeVisibilitySample],
    proj_v0: &Point3<Real>,
    proj_v1: &Point3<Real>,
    kind: EdgeKind,
    result: &mut EdgeProjectionResult,
) {
    if vis.len() < 2 {
        return;
    }
    let sample_pt = |t: Real| -> Point3<Real> {
        Point3::from(proj_v0.coords + (proj_v1.coords - proj_v0.coords) * t)
    };
    let is_outline = kind.is_outline();

    let mut run_start = 0usize;
    for i in 1..=vis.len() {
        let end_of_run = i == vis.len() || vis[i].visible != vis[i - 1].visible;
        if end_of_run {
            let end = i.min(vis.len() - 1);
            if run_start < end {
                let pts: Vec<Point3<Real>> =
                    vis[run_start..=end].iter().map(|sample| sample_pt(sample.t)).collect();
                if pts.len() >= 2 {
                    if vis[run_start].visible {
                        if is_outline {
                            result.silhouette_indices
                                .push(result.visible_polylines.len() as u32);
                        }
                        result.visible_polylines.push(pts);
                    } else {
                        result.hidden_polylines.push(pts);
                    }
                }
            }
            run_start = i;
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use crate::csg::CSG;
    use nalgebra::{Point3, Vector3};

    fn translate(
        m: crate::mesh::Mesh<()>,
        dx: Real, dy: Real, dz: Real,
    ) -> crate::mesh::Mesh<()> {
        crate::mesh::Mesh {
            polygons: m.polygons.into_iter().map(|p| {
                let verts: Vec<_> = p.vertices.iter().map(|v| {
                    let mut vv = *v;
                    vv.position = Point3::new(v.position.x + dx, v.position.y + dy, v.position.z + dz);
                    vv
                }).collect();
                crate::polygon::Polygon::new(verts, p.metadata.clone())
            }).collect(),
            bounding_box: std::sync::OnceLock::new(),
            query_trimesh: std::sync::OnceLock::new(),
            metadata: m.metadata,
            #[cfg(feature = "bmesh")]
            bool_algorithm: m.bool_algorithm,
        }
    }

    #[test]
    fn edge_count_plain_cube() {
        let c = translate(crate::mesh::Mesh::<()>::cube(10.0, None), -5.0, -5.0, -5.0);
        let view = Vector3::new(1.0_f64, 1.0, 1.0).normalize();
        let origin = Point3::new(0.0, 0.0, 0.0);
        let r = c.project_edges(&view, &origin, &view, 15.0, 8, &[]);
        eprintln!("cube: vis={} hid={} sil={}",
            r.visible_polylines.len(),
            r.hidden_polylines.len(),
            r.silhouette_indices.len());
        assert_eq!(r.visible_polylines.len(), 9, "cube should have 9 visible edges");
        assert_eq!(r.hidden_polylines.len(), 3, "cube should have 3 hidden edges");
        // The isometric silhouette of a cube is a hexagon → 6 edges.
        assert_eq!(r.silhouette_indices.len(), 6, "cube silhouette should have 6 edges");
        // Indices must reference valid visible polylines.
        let vis_len = r.visible_polylines.len();
        for &idx in &r.silhouette_indices {
            assert!((idx as usize) < vis_len, "silhouette index out of range");
        }
    }

    #[test]
    fn flat_projection_of_a_cube_from_the_front_is_one_rectangle() {
        // The back edges land on the front ones and are merged; the edges along
        // the view collapse to points and are dropped.
        let c = translate(crate::mesh::Mesh::<()>::cube(10.0, None), -5.0, -5.0, -5.0);
        let front = Vector3::new(0.0_f64, -1.0, 0.0);
        let r = project_edges_flat(&[&c], &[], &front, &Point3::origin(), &front, 15.0);
        assert_eq!(r.visible_polylines.len(), 4, "a square: {:?}", r.visible_polylines);
        assert!(r.hidden_polylines.is_empty());
        assert_eq!(r.silhouette_indices.len(), 4, "all four are outline");
    }

    #[test]
    fn flat_projection_merges_lines_across_meshes() {
        // Two touching cubes from the front: bottom and top run through, and the
        // shared side is drawn once: 5 lines.
        let a = translate(crate::mesh::Mesh::<()>::cube(10.0, None), 0.0, 0.0, 0.0);
        let b = translate(crate::mesh::Mesh::<()>::cube(10.0, None), 10.0, 0.0, 0.0);
        let front = Vector3::new(0.0_f64, -1.0, 0.0);
        let r = project_edges_flat(&[&a, &b], &[], &front, &Point3::origin(), &front, 15.0);
        assert_eq!(r.visible_polylines.len(), 5, "{:?}", r.visible_polylines);
    }

    #[test]
    fn flat_projection_keeps_the_silhouette_of_a_sphere() {
        // The ring around the equator is outline, the rest are creases.
        let sphere = crate::mesh::Mesh::<()>::sphere(5.0, 12, 8, None);
        let top = Vector3::new(0.0_f64, 0.0, 1.0);
        let r = project_edges_flat(&[&sphere], &[], &top, &Point3::origin(), &top, 15.0);
        assert!(!r.silhouette_indices.is_empty());
        assert!(r.silhouette_indices.len() < r.visible_polylines.len());
        // A feature angle above the facets' own angle (~30 deg) drops the
        // creases but keeps the outline.
        let smooth = project_edges_flat(&[&sphere], &[], &top, &Point3::origin(), &top, 45.0);
        assert!(!smooth.silhouette_indices.is_empty());
        assert_eq!(smooth.silhouette_indices.len(), smooth.visible_polylines.len());
    }

    #[test]
    fn a_cylinder_seen_from_the_side_keeps_its_lengthwise_outline() {
        // 32 segments are ~11 deg apart: smoother than a 15 deg feature angle, so
        // every lengthwise seam is a smooth seam. Only the two where the side
        // turns away from the viewer are drawn, plus the two cap circles.
        let cyl = crate::mesh::Mesh::<()>::cylinder(5.0, 20.0, 32, None);
        let side = Vector3::new(1.0_f64, 0.3, 0.0).normalize();
        let r = project_edges_flat(&[&cyl], &[], &side, &Point3::origin(), &side, 15.0);
        let lengthwise: Vec<&Vec<Point3<Real>>> = r.visible_polylines.iter()
            .filter(|pl| pl.len() >= 2 && (pl[0].z - pl[pl.len() - 1].z).abs() > 19.0)
            .collect();
        assert_eq!(lengthwise.len(), 2, "{:?}", r.visible_polylines);
        // And the raycasting solver agrees.
        let rc = cyl.project_edges(&side, &Point3::origin(), &side, 15.0, 8, &[]);
        let rc_lengthwise = rc.visible_polylines.iter()
            .filter(|pl| pl.len() >= 2 && (pl[0].z - pl[pl.len() - 1].z).abs() > 19.0)
            .count();
        assert_eq!(rc_lengthwise, 2, "{:?}", rc.visible_polylines);
    }

    #[test]
    fn overlapping_segments_merge_only_on_the_same_line() {
        let p = |x: Real, y: Real| Point3::new(x, y, 0.0);
        let merged = merge_overlapping_segments(&[
            (p(0.0, 0.0), p(2.0, 0.0), false),
            (p(3.0, 0.0), p(1.0, 0.0), true),   // reversed, overlaps the first
            (p(5.0, 0.0), p(6.0, 0.0), false),  // same line, apart
            (p(0.0, 1.0), p(3.0, 1.0), false),  // parallel line
        ]);
        let spans: Vec<(Real, Real, Real, bool)> = merged.iter()
            .map(|(a, b, o)| (a.y, a.x.min(b.x), a.x.max(b.x), *o)).collect();
        assert_eq!(merged.len(), 3, "{:?}", spans);
        assert!(spans.contains(&(0.0, 0.0, 3.0, true)), "{:?}", spans);
        assert!(spans.contains(&(0.0, 5.0, 6.0, false)), "{:?}", spans);
        assert!(spans.contains(&(1.0, 0.0, 3.0, false)), "{:?}", spans);
    }

    #[test]
    fn edge_count_subtracted_box() {
        let c1 = translate(crate::mesh::Mesh::<()>::cube(10.0, None), -5.0, -5.0, -5.0);
        let c2 = translate(crate::mesh::Mesh::<()>::cube(2.0, None), 4.0, 4.0, 4.0);
        let sub = c1.difference(&c2);

        eprintln!("Polygon count: {}", sub.polygons.len());
        for (i, poly) in sub.polygons.iter().enumerate() {
            let n = poly.plane.normal();
            eprintln!("  poly[{}] verts={} n=({:.3},{:.3},{:.3})", i, poly.vertices.len(), n.x, n.y, n.z);
        }

        let view = Vector3::new(1.0_f64, 1.0, 1.0).normalize();
        let origin = Point3::new(0.0, 0.0, 0.0);
        let r = sub.project_edges(&view, &origin, &view, 15.0, 8, &[]);

        eprintln!("sub: vis={} hid={}", r.visible_polylines.len(), r.hidden_polylines.len());
        for (i, pl) in r.visible_polylines.iter().enumerate() {
            if let (Some(p0), Some(p1)) = (pl.first(), pl.last()) {
                eprintln!("  vis[{}]: ({:.2},{:.2},{:.2})->({:.2},{:.2},{:.2})", i,
                    p0.x,p0.y,p0.z, p1.x,p1.y,p1.z);
            }
        }

        assert_eq!(r.visible_polylines.len(), 18, "sub should have 18 visible edges");
        assert_eq!(r.hidden_polylines.len(), 3, "sub should have 3 hidden edges");
    }

    #[test]
    fn probe_where_planarity_is_lost() {
        let n = Vector3::new(-1.0_f64, -1.0, 1.0).normalize();
        let origin = Point3::new(0.0, 0.0, 0.0);

        // Max |p . n| over every returned point = distance from the projection plane.
        fn dev(r: &EdgeProjectionResult, n: &Vector3<Real>) -> Real {
            let mut max: Real = 0.0;
            for pl in r.visible_polylines.iter().chain(r.hidden_polylines.iter()) {
                for p in pl {
                    let d = (p.coords.dot(n)).abs();
                    if d > max { max = d; }
                }
            }
            max
        }

        for size in [100.0 as Real, 4000.0] {
            let m = translate(crate::mesh::Mesh::<()>::cube(size, None),
                -size / 2.0, -size / 2.0, -size / 2.0);

            // A: the public path (normalises internally, then scales back)
            let a = m.project_edges(&n, &origin, &n, 10.0, 16, &[]);
            // B: bypass normalisation entirely — solve at the raw size
            let b = m.project_edges_normalized(&n, &origin, &n, 10.0, 16, &[]);
            // C: normalise by hand, measure BEFORE scaling back
            let k = 100.0 / size;
            let scaled = m.transform(&nalgebra::Matrix4::new_scaling(k));
            let c = scaled.project_edges_normalized(&n, &origin, &n, 10.0, 16, &[]);

            eprintln!(
                "WHERE size={size:6} | public={:.3e} | raw(no-norm)={:.3e} | normalised-before-scaleback={:.3e}",
                dev(&a, &n), dev(&b, &n), dev(&c, &n));
        }
    }

    /// The hidden-line solve must answer the same question the same way whatever unit the
    /// model is drawn in.
    ///
    /// Reproduces the reported artefact: a cube with a smaller cube subtracted from one
    /// corner, projected isometrically. This came back with 11 visible edges at size 100
    /// but 13 at size 13 and 17 at size 5, the surplus being short fragments along the
    /// notch's silhouette that looked like a stray dashed line in the drawing.
    ///
    /// Note the `.reconstruct_ngons()`: the WASM booleans apply it (see wasm/mesh_js.rs),
    /// and the raw BSP output does NOT trip this. Testing the plain `difference()` misses
    /// the bug entirely.
    #[test]
    fn notched_box_projection_is_scale_invariant() {
        fn counts_at(size: Real) -> (usize, usize) {
            let main = translate(
                crate::mesh::Mesh::<()>::cube(size, None),
                -size / 2.0, -size / 2.0, -size / 2.0,
            );
            // Notch CENTRED on the leftfronttop corner, matching Mesh.moveTo() in the TS API.
            let notch = translate(
                crate::mesh::Mesh::<()>::cube(size / 2.0, None),
                -size / 2.0 - size / 4.0, -size / 2.0 - size / 4.0, size / 2.0 - size / 4.0,
            );
            let sub = main.difference(&notch).reconstruct_ngons();

            let view = Vector3::new(1.0_f64, 1.0, 1.0).normalize();
            let origin = Point3::new(0.0, 0.0, 0.0);
            let r = sub.project_edges(&view, &origin, &view, 10.0, 16, &[]);
            (r.visible_polylines.len(), r.hidden_polylines.len())
        }

        let reference = counts_at(100.0);
        assert_eq!(reference.0, 11, "the notched box has 11 visible edges from [1,1,1]");
        for size in [5.0 as Real, 8.0, 13.0, 20.0, 60.0, 250.0, 1000.0] {
            assert_eq!(
                counts_at(size), reference,
                "edge count changed at size {size} — the projection is scale-dependent again",
            );
        }
    }

    #[test]
    fn projected_length_allocation_scales_up_long_edges() {
        let short = allocated_sample_count_for_projected_length(8, 10.0);
        let long = allocated_sample_count_for_projected_length(8, 300.0);

        assert_eq!(short, 8);
        assert!(long > short, "long projected edges should allocate more initial samples");
    }

    // ── classification coverage ──────────────────────────────────────────

    #[test]
    fn coplanar_guard_rejects_parallel_normals() {
        // Two perfectly aligned face normals → angle = 0° → must be rejected.
        let n = Vector3::new(0.0_f64, 0.0, 1.0);
        let view = Vector3::new(0.5_f64, 0.0, 0.5).normalize();
        let thresh = normalize_feature_angle_rad(15.0);
        assert!(!should_keep_edge(&[n, n], &view, thresh));
    }

    #[test]
    fn coplanar_guard_rejects_antiparallel_normals() {
        // Anti-parallel normals (a common CSG/BSP artifact from opposite winding)
        // would pass the silhouette `d0*d1 ≤ 0` test as a false silhouette.
        // The coplanar guard must catch them first.
        let n0 = Vector3::new(0.0_f64, 0.0, 1.0);
        let n1 = -n0;
        let view = Vector3::new(0.0_f64, 0.0, 1.0); // straight on
        let thresh = normalize_feature_angle_rad(15.0);
        assert!(!should_keep_edge(&[n0, n1], &view, thresh));
    }

    #[test]
    fn feature_angle_threshold_is_monotonic_past_90deg() {
        // Regression: the previous sin²-threshold folded thresholds > 90°
        // back to (180° - thresh). With the cos check, a 170° threshold
        // must reject what a 10° threshold barely keeps.
        // n0, n1 separated by ~60° — well past 10° but well under 170°.
        let n0 = Vector3::new(1.0_f64, 0.0, 0.0);
        let n1 = Vector3::new(0.5_f64, (3.0_f64).sqrt() / 2.0, 0.0); // 60° from n0
        let view = Vector3::new(0.0_f64, 0.0, 1.0); // perpendicular → silhouette test fails
        let low_thresh = normalize_feature_angle_rad(10.0);
        let high_thresh = normalize_feature_angle_rad(170.0);
        assert!(
            should_keep_edge(&[n0, n1], &view, low_thresh),
            "60° pair should pass at 10° threshold",
        );
        assert!(
            !should_keep_edge(&[n0, n1], &view, high_thresh),
            "60° pair must be rejected at 170° threshold (monotonic)",
        );
    }

    #[test]
    fn boundary_edge_always_kept() {
        // Single adjacent face = naked / boundary edge — must always be kept,
        // regardless of view direction or threshold.
        let n = Vector3::new(0.0_f64, 0.0, 1.0);
        let view = Vector3::new(0.0_f64, 0.0, 1.0);
        let thresh = normalize_feature_angle_rad(90.0);
        assert!(should_keep_edge(&[n], &view, thresh));
    }

    #[test]
    fn silhouette_classification_on_sphere() {
        // A sphere projected from +Z should have many silhouette edges (around
        // the equator from that viewpoint). Coarse stacks/segments keep the
        // test fast while still producing a clear silhouette ring.
        let sphere = crate::mesh::Mesh::<()>::sphere(5.0, 12, 8, None);
        let view = Vector3::new(0.0_f64, 0.0, 1.0);
        let origin = Point3::new(0.0, 0.0, 0.0);
        let r = sphere.project_edges(&view, &origin, &view, 15.0, 4, &[]);
        assert!(
            !r.visible_polylines.is_empty(),
            "sphere should produce visible silhouette polylines"
        );
        assert!(
            !r.hidden_polylines.is_empty(),
            "sphere should produce hidden polylines (back hemisphere)"
        );
    }

    #[test]
    fn sphere_high_feature_angle_drops_most_edges() {
        // With a very high feature angle, only true silhouettes and boundaries
        // should remain. A sphere has no boundaries, so this filters to the
        // silhouette only — strictly fewer polylines than the low-threshold case.
        let sphere = crate::mesh::Mesh::<()>::sphere(5.0, 12, 8, None);
        let view = Vector3::new(0.0_f64, 0.0, 1.0);
        let origin = Point3::new(0.0, 0.0, 0.0);
        let low = sphere.project_edges(&view, &origin, &view, 5.0, 4, &[]);
        let high = sphere.project_edges(&view, &origin, &view, 175.0, 4, &[]);
        let low_total = low.visible_polylines.len() + low.hidden_polylines.len();
        let high_total = high.visible_polylines.len() + high.hidden_polylines.len();
        assert!(
            high_total < low_total,
            "high feature angle should keep strictly fewer edges (low={low_total} high={high_total})",
        );
    }

    #[cfg(feature = "sketch")]
    #[test]
    fn section_produces_cut_and_projected_edges() {
        // Slice a centered cube through Z=0 and project along Z. Expect a
        // non-empty cut Sketch (the square at Z=0) and projected visible edges.
        let cube = translate(crate::mesh::Mesh::<()>::cube(10.0, None), -5.0, -5.0, -5.0);
        let section_normal = Vector3::new(0.0_f64, 0.0, 1.0);
        let view_normal = Vector3::new(0.0_f64, 0.0, 1.0);
        let plane_origin = Point3::new(0.0, 0.0, 0.0);
        let plane_normal = Vector3::new(0.0_f64, 0.0, -1.0);
        let r = cube.project_edges_section(
            &section_normal, 0.0,
            &view_normal, &plane_origin, &plane_normal,
            15.0, 4, &[],
        );
        // The cut Sketch should contain the square cross-section as at least
        // one geometry feature.
        assert!(
            !r.cut.geometry.0.is_empty(),
            "cube sliced at Z=0 should produce a non-empty cut sketch"
        );
        // Visible projected edges must exist (the top face boundary).
        assert!(
            !r.visible_polylines.is_empty(),
            "section should produce visible projected edges of the cube"
        );
    }

    #[cfg(feature = "sketch")]
    #[test]
    fn a_plan_leaves_a_door_open() {
        // The long faces have a notch, the door: no line may run across it along them. Without
        // the window: a face with a hole was cut right already
        let up = Vector3::new(0.0_f64, 0.0, 1.0);
        let mut wall = crate::mesh::flatten_slice::tests::wall_with_openings(0);
        wall.polygons.iter_mut().for_each(|p| p.holes.clear());
        let r = wall.project_edges_section(
            &up, 1.5, &up, &Point3::new(0.0, 0.0, 0.0), &Vector3::new(0.0, 0.0, -1.0), 15.0, 4, &[],
        );
        let across = r.visible_polylines.iter().flat_map(|line| line.windows(2)).filter(|pair| {
            let middle = (pair[0].x + pair[1].x) / 2.0;
            (pair[1].x - pair[0].x).abs() > 1e-6 && middle > 1.5 && middle < 2.3
        }).count();
        assert_eq!(across, 0, "lines across the door: {:?}", r.visible_polylines);
        assert!(!r.visible_polylines.is_empty());
    }
}
