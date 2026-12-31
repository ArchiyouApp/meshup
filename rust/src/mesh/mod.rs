//! `Mesh` struct and implementations of the `CSGOps` trait for `Mesh`

use crate::float_types::{
    parry3d::{
        bounding_volume::Aabb,
        query::{PointQuery, RayCast},
        shape::Shape,
    },
    rapier3d::prelude::{
        ColliderBuilder, ColliderSet, Ray, RigidBodyBuilder, RigidBodyHandle, RigidBodySet,
        SharedShape, TriMesh, Triangle,
    },
    {Real, tolerance},
};

#[cfg(feature = "mesh-bbopt")]
use crate::float_types::bounding_volume::BoundingVolume;

use crate::mesh::{bsp::Node, plane::Plane};
use crate::polygon::Polygon;
use crate::vertex::Vertex;

#[cfg(feature = "sketch")]
use crate::sketch::Sketch;

use crate::csg::CSG;
use geo::{CoordsIter, Geometry, Polygon as GeoPolygon};
use nalgebra::{
    Isometry3, Matrix3, Matrix4, Point3, Quaternion, Unit, Vector3, partial_max, partial_min,
};
use std::{
    cmp::PartialEq,
    collections::HashMap,
    fmt::Debug,
    num::NonZeroU32,
    sync::OnceLock,
};
#[cfg(feature = "bmesh")]
use crate::bmesh::BMesh;

/// Selects which boolean algorithm is used by `Mesh` operations (`union`, `difference`, `intersection`, `xor`).
///
/// - `Bsp` – the original BSP-tree based algorithm (classic csgrs).
/// - `BoolMesh` – the `boolmesh` crate's robust manifold algorithm (default).
#[cfg(feature = "bmesh")]
#[derive(Clone, Debug, PartialEq, Default)]
pub enum BoolAlgorithm
{
    Bsp,
    #[default]
    BoolMesh,
}

#[cfg(feature = "parallel")]
use rayon::{iter::IntoParallelRefIterator, prelude::*};

// Always compiled: `bsp_parallel` replaces single methods of `bsp::Node`, which are gated inside `bsp.rs`.
pub mod bsp;

#[cfg(feature = "parallel")]
pub mod bsp_parallel;

pub mod bvh;
pub mod edge_projection;
pub mod hlr;
pub mod reconstruct;
mod sheets;

#[cfg(feature = "chull")]
pub mod convex_hull;
pub mod flatten_slice;

#[cfg(feature = "metaballs")]
pub mod metaballs;
pub mod plane;
pub mod connectivity;
pub mod manifold;
pub mod quality;
#[cfg(feature = "sdf")]
pub mod sdf;
pub mod shapes;
pub mod smoothing;
#[cfg(feature = "sdf")]
pub mod tpms;
pub mod triangulated;

#[derive(Clone, Debug)]
pub struct Mesh<S: Clone + Send + Sync + Debug>
{
    /// 3D polygons for volumetric shapes
    pub polygons: Vec<Polygon<S>>,

    /// Lazily calculated AABB that spans `polygons`.
    pub bounding_box: OnceLock<Aabb>,

    /// Lazily built Parry TriMesh reused by BVH-style query operations.
    pub query_trimesh: OnceLock<Option<TriMesh>>,

    /// Metadata
    pub metadata: Option<S>,

    /// Which boolean kernel to use for `union` / `difference` / `intersection` / `xor`.
    #[cfg(feature = "bmesh")]
    pub bool_algorithm: BoolAlgorithm,
}

impl<S: Clone + Send + Sync + Debug + PartialEq> Mesh<S> {
    /// Compare just the `metadata` fields of two meshes
    #[inline]
    pub fn same_metadata(&self, other: &Self) -> bool {
        self.metadata == other.metadata
    }

    /// Example: retain only polygons whose metadata matches `needle`
    #[inline]
    pub fn filter_polygons_by_metadata(&self, needle: &S) -> Mesh<S> {
        let polys = self
            .polygons
            .iter()
            .filter(|&p| p.metadata.as_ref() == Some(needle))
            .cloned()
            .collect();

        Mesh {
            polygons: polys,
            bounding_box: std::sync::OnceLock::new(),
            query_trimesh: std::sync::OnceLock::new(),
            metadata: self.metadata.clone(),
            #[cfg(feature = "bmesh")]
            bool_algorithm: self.bool_algorithm.clone(),
        }
    }
}

impl<S: Clone + Send + Sync + Debug> Mesh<S>
{
    /// Set the boolean algorithm to `boolmesh` for this mesh (builder-style).
    ///
    /// Subsequent `union`, `difference`, `intersection`, and `xor` calls on the
    /// returned mesh will use boolmesh's robust manifold kernel instead of the
    /// classic BSP algorithm.
    #[cfg(feature = "bmesh")]
    pub fn with_boolmesh(mut self) -> Self
    {
        self.bool_algorithm = BoolAlgorithm::BoolMesh;
        self
    }

    /// Set the boolean algorithm to the classic BSP tree for this mesh (builder-style).
    #[cfg(feature = "bmesh")]
    pub fn with_bsp(mut self) -> Self
    {
        self.bool_algorithm = BoolAlgorithm::Bsp;
        self
    }

    /// Build a Mesh from an existing polygon list
    pub fn from_polygons(polygons: &[Polygon<S>], metadata: Option<S>) -> Self {
        let mut mesh = Mesh::new();
        mesh.polygons = polygons.to_vec();
        mesh.metadata = metadata;
        mesh
    }

    /// Split polygons into (may_touch, cannot_touch) using bounding‑box tests
    #[cfg(feature = "mesh-bbopt")]
    fn partition_polys(
        polys: &[Polygon<S>],
        other_bb: &Aabb,
    ) -> (Vec<Polygon<S>>, Vec<Polygon<S>>) {
        polys
            .iter()
            .cloned()
            .partition(|p| p.bounding_box().intersects(other_bb))
    }

    /// Helper to collect all vertices from the CSG.
    #[cfg(not(feature = "parallel"))]
    pub fn vertices(&self) -> Vec<Vertex> {
        self.polygons
            .iter()
            .flat_map(|p| p.vertices.clone())
            .collect()
    }

    /// Parallel helper to collect all vertices from the CSG.
    #[cfg(feature = "parallel")]
    pub fn vertices(&self) -> Vec<Vertex> {
        self.polygons
            .par_iter()
            .flat_map(|p| p.vertices.clone())
            .collect()
    }

    /// Triangulate each polygon in the Mesh returning a Mesh containing triangles
    pub fn triangulate(&self) -> Mesh<S> {
        let triangles = self.polygons
            .iter()
            .flat_map(|poly| {
                poly.triangulate().into_iter().map(move |triangle| {
                    Polygon::new(triangle.to_vec(), poly.metadata.clone())
                })
            })
            .collect::<Vec<_>>();

        Mesh::from_polygons(&triangles, self.metadata.clone())
    }

    /// Subdivide all polygons in this Mesh 'levels' times, returning a new Mesh.
    /// This results in a triangular mesh with more detail.
    pub fn subdivide_triangles(&self, levels: NonZeroU32) -> Mesh<S> {
        #[cfg(feature = "parallel")]
        let new_polygons: Vec<Polygon<S>> = self
            .polygons
            .par_iter()
            .flat_map(|poly| {
                let sub_tris = poly.subdivide_triangles(levels);
                // Convert each small tri back to a Polygon
                sub_tris.into_par_iter().map(move |tri| {
                    Polygon::new(vec![tri[0], tri[1], tri[2]], poly.metadata.clone())
                })
            })
            .collect();

        #[cfg(not(feature = "parallel"))]
        let new_polygons: Vec<Polygon<S>> = self
            .polygons
            .iter()
            .flat_map(|poly| {
                let sub_tris = poly.subdivide_triangles(levels);
                sub_tris.into_iter().map(move |tri| {
                    Polygon::new(vec![tri[0], tri[1], tri[2]], poly.metadata.clone())
                })
            })
            .collect();

        Mesh::from_polygons(&new_polygons, self.metadata.clone())
    }

    /// Subdivide all polygons in this Mesh 'levels' times, in place.
    /// This results in a triangular mesh with more detail.
    ///
    /// ## Example
    /// ```
    /// use meshup::mesh::Mesh;
    /// use core::num::NonZeroU32;
    /// let mut cube: Mesh<()> = Mesh::cube(2.0, None);
    /// // subdivide_triangles(1) => each polygon (quad) is triangulated => 2 triangles => each tri subdivides => 4
    /// // So each face with 4 vertices => 2 triangles => each becomes 4 => total 8 per face => 6 faces => 48
    /// cube.subdivide_triangles_mut(1.try_into().expect("not zero"));
    /// assert_eq!(cube.polygons.len(), 48);
    ///
    /// let mut cube: Mesh<()> = Mesh::cube(2.0, None);
    /// cube.subdivide_triangles_mut(2.try_into().expect("not zero"));
    /// assert_eq!(cube.polygons.len(), 192);
    /// ```
    pub fn subdivide_triangles_mut(&mut self, levels: NonZeroU32) {
        #[cfg(feature = "parallel")]
        {
            self.polygons = self
                .polygons
                .par_iter_mut()
                .flat_map(|poly| {
                    let sub_tris = poly.subdivide_triangles(levels);
                    // Convert each small tri back to a Polygon
                    sub_tris
                        .into_par_iter()
                        .map(move |tri| Polygon::new(tri.to_vec(), poly.metadata.clone()))
                })
                .collect();
        }

        #[cfg(not(feature = "parallel"))]
        {
            self.polygons = self
                .polygons
                .iter()
                .flat_map(|poly| {
                    let polytri = poly.subdivide_triangles(levels);
                    polytri
                        .into_iter()
                        .map(move |tri| Polygon::new(tri.to_vec(), poly.metadata.clone()))
                })
                .collect();
        }

            self.invalidate_bounding_box();
    }

    /// Renormalize all polygons in this Mesh by re-computing each polygon’s plane
    /// and assigning that plane’s normal to all vertices.
    pub fn renormalize(&mut self) {
        for poly in &mut self.polygons {
            poly.set_new_normal();
        }
    }

    /// **Mathematical Foundation: Dihedral Angle Calculation**
    ///
    /// Computes the dihedral angle between two polygons sharing an edge.
    /// The angle is computed as the angle between the normal vectors of the two polygons.
    ///
    /// Returns the angle in radians.
    pub fn dihedral_angle(p1: &Polygon<S>, p2: &Polygon<S>) -> Real {
        let n1 = p1.plane.normal();
        let n2 = p2.plane.normal();
        let dot = n1.dot(&n2).clamp(-1.0, 1.0);
        dot.acos()
    }

    /// Extracts vertices and indices from the Mesh's tessellated polygons.
    pub fn get_vertices_and_indices(&self) -> (Vec<Point3<Real>>, Vec<[u32; 3]>) {
        let tri_csg = self.triangulate();

        #[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
        struct QuantizedPoint(i64, i64, i64);

        fn quantize_point(point: &Point3<Real>, weld_tolerance: Real) -> QuantizedPoint {
            QuantizedPoint(
                (point.x / weld_tolerance).round() as i64,
                (point.y / weld_tolerance).round() as i64,
                (point.z / weld_tolerance).round() as i64,
            )
        }

        let weld_tolerance = (tolerance() * 0.01).max(Real::EPSILON * 1024.0);
        let mut vertex_map = HashMap::new();
        let mut vertices = Vec::new();
        let mut indices = Vec::with_capacity(tri_csg.polygons.len());

        for polygon in &tri_csg.polygons {
            let mut triangle = [0_u32; 3];

            for (slot, vertex) in polygon.vertices.iter().take(3).enumerate() {
                let key = quantize_point(&vertex.position, weld_tolerance);
                let index = *vertex_map.entry(key).or_insert_with(|| {
                    let next_index = vertices.len() as u32;
                    vertices.push(vertex.position);
                    next_index
                });
                triangle[slot] = index;
            }

            indices.push(triangle);
        }

        (vertices, indices)
    }

    /// Casts a ray defined by `origin` + t * `direction` against all triangles
    /// of this Mesh and returns a list of (intersection_point, distance),
    /// sorted by ascending distance.
    ///
    /// # Parameters
    /// - `origin`: The ray’s start point.
    /// - `direction`: The ray’s direction vector.
    ///
    /// # Returns
    /// A `Vec` of `(Point3<Real>, Real)` where:
    /// - `Point3<Real>` is the intersection coordinate in 3D,
    /// - `Real` is the distance (the ray parameter t) from `origin`.
    pub fn ray_intersections(
        &self,
        origin: &Point3<Real>,
        direction: &Vector3<Real>,
    ) -> Vec<(Point3<Real>, Real)> {
        let ray = Ray::new(*origin, *direction);
        let iso = Isometry3::identity(); // No transformation on the triangles themselves.

        let mut hits: Vec<_> = self
            .polygons
            .iter()
            .flat_map(|poly| poly.triangulate())
            .filter_map(|tri| {
                let a = tri[0].position;
                let b = tri[1].position;
                let c = tri[2].position;
                let triangle = Triangle::new(a, b, c);
                triangle
                    .cast_ray_and_get_normal(&iso, &ray, Real::MAX, true)
                    .map(|hit| {
                        let point_on_ray = ray.point_at(hit.time_of_impact);
                        (Point3::from(point_on_ray.coords), hit.time_of_impact)
                    })
            })
            .collect();

        // 4) Sort hits by ascending distance (toi):
        hits.sort_by(|a, b| a.1.partial_cmp(&b.1).unwrap_or(std::cmp::Ordering::Equal));
        // 5) remove duplicate hits if they fall within tolerance
        hits.dedup_by(|a, b| (a.1 - b.1).abs() < tolerance());

        hits
    }

    /// Find all intersection points between a polyline (sequence of line segments)
    /// and this Mesh's triangulated surface.
    ///
    /// Each consecutive pair of points in `polyline` defines a segment.
    /// Every segment is tested against every triangle of the mesh.
    ///
    /// # Parameters
    /// - `polyline`: ordered 3-D vertices; N points produce N-1 segments.
    ///
    /// # Returns
    /// A `Vec` of intersection `Point3<Real>`, deduplicated and in
    /// the order they appear along the polyline.
    pub fn intersect_polyline(&self, polyline: &[Point3<Real>]) -> Vec<Point3<Real>> {
        if polyline.len() < 2 {
            return Vec::new();
        }

        let iso = Isometry3::identity();
        let tol = tolerance();

        // Pre-triangulate the mesh once
        let triangles: Vec<[Vertex; 3]> = self
            .polygons
            .iter()
            .flat_map(|poly| poly.triangulate())
            .collect();

        let mut hits: Vec<Point3<Real>> = Vec::new();

        for seg in polyline.windows(2) {
            let seg_start = seg[0];
            let seg_end = seg[1];
            let seg_dir = seg_end - seg_start;
            let seg_len = seg_dir.norm();
            if seg_len < tol {
                continue;
            }
            let dir = seg_dir / seg_len; // unit direction
            let ray = Ray::new(seg_start, dir);

            let mut seg_hits: Vec<(Point3<Real>, Real)> = Vec::new();

            for tri in &triangles {
                let a = tri[0].position;
                let b = tri[1].position;
                let c = tri[2].position;
                let triangle = Triangle::new(a, b, c);

                if let Some(hit) = triangle.cast_ray_and_get_normal(&iso, &ray, seg_len + tol, true)
                {
                    let t = hit.time_of_impact;
                    // Only accept hits within the segment length (with tolerance)
                    if t >= -tol && t <= seg_len + tol {
                        let point = Point3::from(ray.point_at(t).coords);
                        seg_hits.push((point, t));
                    }
                }
            }

            // Sort this segment's hits by parameter
            seg_hits.sort_by(|a, b| a.1.partial_cmp(&b.1).unwrap_or(std::cmp::Ordering::Equal));

            for (pt, _) in seg_hits {
                // Deduplicate against the last added point
                if let Some(last) = hits.last() {
                    if (pt - last).norm() < tol {
                        continue;
                    }
                }
                hits.push(pt);
            }
        }

        hits
    }

    /// Convert the polygons in this Mesh to a Parry `TriMesh`, wrapped in a `SharedShape` to be used in Rapier.\
    /// Useful for collision detection or physics simulations.
    ///
    /// ## Errors
    /// If any 3d polygon has fewer than 3 vertices, or Parry returns a `TriMeshBuilderError`
    pub fn to_rapier_shape(&self) -> SharedShape {
        let (vertices, indices) = self.get_vertices_and_indices();
        let trimesh = TriMesh::new(vertices, indices).unwrap();
        SharedShape::new(trimesh)
    }

    /// Convert the polygons in this Mesh to a Parry `TriMesh`.\
    /// Useful for collision detection.
    ///
    /// ## Errors
    /// If any 3d polygon has fewer than 3 vertices, or Parry returns a `TriMeshBuilderError`
    pub fn to_trimesh(&self) -> Option<TriMesh> {
        let (vertices, indices) = self.get_vertices_and_indices();
        TriMesh::new(vertices, indices).ok()
    }

    fn cached_trimesh(&self) -> Option<&TriMesh> {
        self.query_trimesh
            .get_or_init(|| {
                let (vertices, indices) = self.get_vertices_and_indices();
                TriMesh::new(vertices, indices).ok()
            })
            .as_ref()
    }

    /// Uses Parry to check if a point is inside a `Mesh`'s as a `TriMesh`.\
    /// Note: this only use the 3d geometry of `CSG`
    ///
    /// ## Errors
    /// If any 3d polygon has fewer than 3 vertices
    ///
    /// ## Example
    /// ```
    /// # use meshup::mesh::Mesh;
    /// # use nalgebra::Point3;
    /// # use nalgebra::Vector3;
    /// let csg_cube = Mesh::<()>::cube(6.0, None);
    ///
    /// assert!(csg_cube.contains_vertex(&Point3::new(3.0, 3.0, 3.0)));
    /// assert!(csg_cube.contains_vertex(&Point3::new(1.0, 2.0, 5.9)));
    ///
    /// assert!(!csg_cube.contains_vertex(&Point3::new(3.0, 3.0, 6.0)));
    /// assert!(!csg_cube.contains_vertex(&Point3::new(3.0, 3.0, -6.0)));
    /// ```
    pub fn contains_vertex(&self, point: &Point3<Real>) -> bool {
        self.ray_intersections(point, &Vector3::new(1.0, 1.0, 1.0))
            .len()
            % 2
            == 1
    }

    /// Approximate mass properties using Rapier.
    pub fn mass_properties(
        &self,
        density: Real,
    ) -> (Real, Point3<Real>, Unit<Quaternion<Real>>) {
        let trimesh = self.to_trimesh().unwrap();
        let mp = trimesh.mass_properties(density);

        (
            mp.mass(),
            mp.local_com,                     // a Point3<Real>
            mp.principal_inertia_local_frame, // a Unit<Quaternion<Real>>
        )
    }

    /// +MESHUP
    /// Surface area: the sum of the areas of all polygons, holes left out.
    pub fn surface_area(&self) -> Real {
        self.area_moments().0
    }

    /// +MESHUP
    /// Area-weighted centroid of the surface, or `None` when it has no area. A flat mesh has
    /// no volume and so no centre of mass: this is its centre.
    pub fn area_centroid(&self) -> Option<Point3<Real>> {
        let (area, moment) = self.area_moments();
        (area > 0.0).then(|| Point3::from(moment / area))
    }

    /// +MESHUP
    /// Total area and first moment of area (each triangle's area times its centroid), in one
    /// pass over the triangulation of every polygon. Triangulated, not fanned from a corner:
    /// a fan from a corner that does not see the whole of a concave face covers area outside
    /// it, and a fan knows nothing of holes.
    fn area_moments(&self) -> (Real, Vector3<Real>) {
        self.polygons
            .iter()
            .flat_map(|poly| poly.triangulate())
            .fold((0.0, Vector3::zeros()), |(area, moment), [a, b, c]| {
                let (a, b, c) = (a.position, b.position, c.position);
                let t = 0.5 * (b - a).cross(&(c - a)).norm();
                (area + t, moment + (a.coords + b.coords + c.coords) * (t / 3.0))
            })
    }

    /// Create a Rapier rigid body + collider from this Mesh, using
    /// an axis-angle `rotation` in 3D (the vector’s length is the
    /// rotation in radians, and its direction is the axis).
    pub fn to_rigid_body(
        &self,
        rb_set: &mut RigidBodySet,
        co_set: &mut ColliderSet,
        translation: Vector3<Real>,
        rotation: Vector3<Real>, // rotation axis scaled by angle (radians)
        density: Real,
    ) -> RigidBodyHandle {
        let shape = self.to_rapier_shape();

        // Build a Rapier RigidBody
        let rb = RigidBodyBuilder::dynamic()
            .translation(translation)
            // Now `rotation(...)` expects an axis-angle Vector3.
            .rotation(rotation)
            .build();
        let rb_handle = rb_set.insert(rb);

        // Build the collider
        let coll = ColliderBuilder::new(shape).density(density).build();
        co_set.insert_with_parent(coll, rb_handle, rb_set);

        rb_handle
    }

    /// Convert a Mesh into a Bevy `Mesh`.
    #[cfg(feature = "bevymesh")]
    pub fn to_bevy_mesh(&self) -> bevy_mesh::Mesh {
        use bevy_asset::RenderAssetUsages;
        use bevy_mesh::{Indices, Mesh, PrimitiveTopology};

        let triangulated_mesh = &self.triangulate();
        let polygons = &triangulated_mesh.polygons;

        // Prepare buffers
        let mut positions_32 = Vec::new();
        let mut normals_32 = Vec::new();
        let mut indices = Vec::with_capacity(polygons.len() * 3);

        let mut index_start = 0u32;

        // Each polygon is assumed to have exactly 3 vertices after tessellation.
        for poly in polygons {
            // skip any degenerate polygons
            if poly.vertices.len() != 3 {
                continue;
            }

            // push 3 positions/normals
            for v in &poly.vertices {
                positions_32.push([v.position.x as f32, v.position.y as f32, v.position.z as f32]);
                normals_32.push([v.normal.x as f32, v.normal.y as f32, v.normal.z as f32]);
            }

            // triangle indices
            indices.push(index_start);
            indices.push(index_start + 1);
            indices.push(index_start + 2);
            index_start += 3;
        }

        // Create the mesh with the new 2-argument constructor
        let mut mesh =
            Mesh::new(PrimitiveTopology::TriangleList, RenderAssetUsages::default());

        // Insert attributes. Note the `<Vec<[f32; 3]>>` usage.
        mesh.insert_attribute(Mesh::ATTRIBUTE_POSITION, positions_32);
        mesh.insert_attribute(Mesh::ATTRIBUTE_NORMAL, normals_32);

        // Insert triangle indices
        mesh.insert_indices(Indices::U32(indices));

        mesh
    }
}

// ── BVH-accelerated spatial queries ──────────────────────────────────────────
//
// These methods build a Parry `TriMesh` on demand.  Parry's TriMesh maintains
// an internal QBVH (Bounding Volume Hierarchy) that accelerates ray casts,
// point projections, and shape–shape queries to O(log n) or better.
impl<S: Clone + Send + Sync + Debug> Mesh<S> {
    /// BVH-accelerated first-hit raycast.
    ///
    /// Returns the closest intersection with `origin + t * direction` where
    /// `t ∈ [0, max_dist]`, or `None` if no hit.
    pub fn raycast_first(
        &self,
        origin: &Point3<Real>,
        direction: &Vector3<Real>,
        max_dist: Real,
    ) -> Option<bvh::RaycastHit> {
        let trimesh = self.cached_trimesh()?;
        let dir = direction.normalize();
        let ray = Ray::new(*origin, dir);
        let hit = trimesh.cast_local_ray_and_get_normal(&ray, max_dist, true)?;
        let point = Point3::from(ray.origin.coords + ray.dir * hit.time_of_impact);
        Some(bvh::RaycastHit {
            point,
            normal: hit.normal,
            distance: hit.time_of_impact,
            triangle_index: 0, // TODO: extract once FeatureId is in scope
        })
    }

    /// Batch first-hit visibility test for multiple origins along a shared ray direction.
    ///
    /// Uses the mesh's cached BVH (built on the first spatial query), then dispatches one
    /// ray per origin.  Returns a `Vec<bool>` where `true` means the ray hit something
    /// (sample is occluded / hidden) and `false` means no hit (sample is visible).
    ///
    /// This is much cheaper than calling `raycast_first` N times from the JS side
    /// because it avoids N JS→WASM boundary crossings and N BVH re-builds.
    pub fn raycast_batch_visibility(
        &self,
        origins: &[(Real, Real, Real)],
        direction: &Vector3<Real>,
        max_dist: Real,
    ) -> Vec<bool> {
        let dir = direction.normalize();
        let Some(trimesh) = self.cached_trimesh() else {
            return vec![false; origins.len()];
        };
        origins
            .iter()
            .map(|&(ox, oy, oz)| {
                let ray = Ray::new(Point3::new(ox, oy, oz), dir);
                trimesh.cast_local_ray(&ray, max_dist, true).is_some()
            })
            .collect()
    }

    /// Batch first-hit incidence test for multiple origins along a shared ray direction.
    ///
    /// Like [`Self::raycast_batch_visibility`], but tells how the ray meets the surface it
    /// hits first: the result holds, per origin, `-1.0` when the ray hits nothing and
    /// otherwise the cosine of the angle between the ray and the surface normal at the
    /// hit (`0.0` grazing … `1.0` head-on, whichever side of the surface is hit).
    ///
    /// Made for sun studies: on an occluder mesh any value `>= 0` means "in shadow", and
    /// on a glazing mesh the cosine is the angle of incidence the glass transmits at.
    pub fn raycast_batch_incidence(
        &self,
        origins: &[(Real, Real, Real)],
        direction: &Vector3<Real>,
        max_dist: Real,
    ) -> Vec<f32> {
        let dir = direction.normalize();
        let Some(trimesh) = self.cached_trimesh() else {
            return vec![-1.0; origins.len()];
        };
        origins
            .iter()
            .map(|&(ox, oy, oz)| {
                let ray = Ray::new(Point3::new(ox, oy, oz), dir);
                trimesh
                    .cast_local_ray_and_get_normal(&ray, max_dist, true)
                    .map_or(-1.0, |hit| hit.normal.dot(&dir).abs() as f32)
            })
            .collect()
    }

    /// All-hits raycast: returns every triangle intersection along the ray.
    ///
    /// Iterates all triangles of the mesh and returns a `RaycastHit` for each
    /// one that is pierced by `origin + t * direction` (t ∈ [0, max_dist]).
    /// Results are sorted by ascending distance and deduplicated within
    /// floating-point tolerance.
    pub fn raycast_all(
        &self,
        origin: &Point3<Real>,
        direction: &Vector3<Real>,
        max_dist: Real,
    ) -> Vec<bvh::RaycastHit> {
        let dir = direction.normalize();
        let ray = Ray::new(*origin, dir);
        let iso = Isometry3::identity();

        let mut hits: Vec<bvh::RaycastHit> = self
            .polygons
            .iter()
            .flat_map(|poly| poly.triangulate())
            .filter_map(|tri| {
                let triangle = Triangle::new(tri[0].position, tri[1].position, tri[2].position);
                triangle
                    .cast_ray_and_get_normal(&iso, &ray, max_dist, false)
                    .map(|hit| {
                        let point = Point3::from(ray.origin.coords + ray.dir * hit.time_of_impact);
                        bvh::RaycastHit {
                            point,
                            normal: hit.normal,
                            distance: hit.time_of_impact,
                            triangle_index: 0,
                        }
                    })
            })
            .collect();

        hits.sort_by(|a, b| a.distance.partial_cmp(&b.distance).unwrap_or(std::cmp::Ordering::Equal));
        hits.dedup_by(|a, b| (a.distance - b.distance).abs() < tolerance());
        hits
    }

    /// Project a query point onto the nearest mesh surface.
    ///
    /// Uses Parry's `PointQuery` (BVH-accelerated) for the closest surface
    /// point, then derives the outward normal from the signed displacement.
    pub fn closest_point(&self, query: &Point3<Real>) -> Option<bvh::ClosestPointResult> {
        let trimesh = self.cached_trimesh()?;
        let proj = trimesh.project_local_point(query, true /* solid */);
        let diff = *query - proj.point;
        let dist = diff.norm();
        // Outward normal: from surface toward query; reversed inside the mesh.
        let normal = if dist < tolerance() {
            Vector3::z()
        } else if proj.is_inside {
            -diff.normalize()
        } else {
            diff.normalize()
        };
        Some(bvh::ClosestPointResult {
            point: proj.point,
            normal,
            distance: dist,
            is_inside: proj.is_inside,
        })
    }

    /// Sample the signed distance field at a query point.
    ///
    /// Returns a **negative** value if the point is inside the mesh, positive
    /// if outside.  Wraps [`closest_point`](Self::closest_point).
    pub fn sample_sdf(&self, query: &Point3<Real>) -> Option<bvh::SdfSample> {
        let r = self.closest_point(query)?;
        let signed = if r.is_inside { -r.distance } else { r.distance };
        Some(bvh::SdfSample {
            distance: signed,
            is_inside: r.is_inside,
            closest_point: r.point,
        })
    }

    /// Test whether this mesh physically overlaps another.
    ///
    /// Uses Parry's BVH-accelerated TriMesh–TriMesh intersection test.
    /// Returns `false` if either mesh can't be tessellated.
    pub fn hits(&self, other: &Mesh<S>) -> bool {
        match (self.cached_trimesh(), other.cached_trimesh()) {
            (Some(t1), Some(t2)) => {
                let iso = Isometry3::identity();
                crate::float_types::parry3d::query::intersection_test(
                    &iso, t1, &iso, t2,
                )
                .unwrap_or(false)
            }
            _ => false,
        }
    }

    /// Minimum separating distance between this mesh and another using the legacy uncached path.
    ///
    /// Returns `0.0` if they intersect, `Real::MAX` on error.
    pub fn distance_to_mesh_legacy(&self, other: &Mesh<S>) -> Real {
        match (self.to_trimesh(), other.to_trimesh()) {
            (Some(t1), Some(t2)) => {
                let iso = Isometry3::identity();
                crate::float_types::parry3d::query::distance(
                    &iso, &t1, &iso, &t2,
                )
                .unwrap_or(Real::MAX)
            }
            _ => Real::MAX,
        }
    }

    /// Minimum separating distance between this mesh and another.
    ///
    /// Returns `0.0` if they intersect, `Real::MAX` on error.
    pub fn distance_to_mesh(&self, other: &Mesh<S>) -> Real {
        match (self.cached_trimesh(), other.cached_trimesh()) {
            (Some(t1), Some(t2)) => {
                let iso = Isometry3::identity();
                crate::float_types::parry3d::query::distance(
                    &iso, t1, &iso, t2,
                )
                .unwrap_or(Real::MAX)
            }
            _ => Real::MAX,
        }
    }

    /// Orthographically project every vertex of this mesh onto a plane.
    ///
    /// Produces a new `Mesh` whose vertices all lie on the plane defined by
    /// `plane_origin` and `plane_normal`.  Useful for shadow/elevation
    /// projections.
    pub fn project_to_plane(
        &self,
        plane_origin: &Point3<Real>,
        plane_normal: &Vector3<Real>,
    ) -> Mesh<S> {
        let n = plane_normal.normalize();
        let polys: Vec<Polygon<S>> = self
            .polygons
            .iter()
            .map(|poly| {
                let verts: Vec<Vertex> = poly
                    .vertices
                    .iter()
                    .map(|v| {
                        // P' = P - dot(P - O, N) * N
                        let d = (v.position - plane_origin).dot(&n);
                        let projected = Point3::from(v.position - n * d);
                        Vertex::new(projected, n)
                    })
                    .collect();
                Polygon::new(verts, poly.metadata.clone())
            })
            .collect();
        Mesh::from_polygons(&polys, self.metadata.clone())
    }

    /// Minimum absolute distance from any vertex of this mesh to a plane.
    ///
    /// Returns `0.0` if any vertex lies on the plane.
    pub fn distance_to_plane(
        &self,
        plane_origin: &Point3<Real>,
        plane_normal: &Vector3<Real>,
    ) -> Real {
        let n = plane_normal.normalize();
        self.polygons
            .iter()
            .flat_map(|p| p.vertices.iter())
            .map(|v| (v.position - plane_origin).dot(&n).abs())
            .fold(Real::MAX, |acc, d| if d < acc { d } else { acc })
    }
}

impl<S: Clone + Send + Sync + Debug> CSG for Mesh<S>
{
    /// Returns a new empty Mesh
    fn new() -> Self
    {
        Mesh {
            polygons: Vec::new(),
            bounding_box: OnceLock::new(),
            query_trimesh: OnceLock::new(),
            metadata: None,
            #[cfg(feature = "bmesh")]
            bool_algorithm: BoolAlgorithm::BoolMesh,
        }
    }

    /// Return a new Mesh representing union of the two Meshes.
    ///
    /// ```text
    /// let c = a.union(b);
    ///     +-------+            +-------+
    ///     |       |            |       |
    ///     |   a   |            |   c   |
    ///     |    +--+----+   =   |       +----+
    ///     +----+--+    |       +----+       |
    ///          |   b   |            |   c   |
    ///          |       |            |       |
    ///          +-------+            +-------+
    /// ```
    fn union(&self, other: &Mesh<S>) -> Mesh<S>
    {
        // ── boolmesh fast-path ──────────────────────────────────────────────────
        #[cfg(feature = "bmesh")]
        if self.bool_algorithm == BoolAlgorithm::BoolMesh
        {
            if self.is_manifold() && other.is_manifold() {
                if let (Ok(bm_self), Ok(bm_other)) = (
                    BMesh::try_from_mesh(self.clone()),
                    BMesh::try_from_mesh(other.clone()),
                ) {
                    if let Ok(res_bm) = bm_self.try_union(&bm_other)
                    {
                        let mut res  = Mesh::from(res_bm);
                        res.bool_algorithm = BoolAlgorithm::BoolMesh;
                        return res;
                    }
                }
            }
        }
        // ── BSP path ────────────────────────────────────────────────────────────
        // avoid splitting obvious non‑intersecting faces
        #[cfg(feature = "mesh-bbopt")]
        let final_polys = {
            let (a_clip, a_passthru) =
                Self::partition_polys(&self.polygons, &other.bounding_box());
            let (b_clip, b_passthru) =
                Self::partition_polys(&other.polygons, &self.bounding_box());

            let mut a = Node::from_polygons(&a_clip);
            let mut b = Node::from_polygons(&b_clip);

            a.clip_to(&b);
            b.clip_to(&a);
            b.invert();
            b.clip_to(&a);
            b.invert();
            a.build(&b.all_polygons());

            // combine results and untouched faces
            let mut final_polys = a.all_polygons();
            final_polys.extend(a_passthru);
            final_polys.extend(b_passthru);
            final_polys
        };

        #[cfg(not(feature = "mesh-bbopt"))]
        let final_polys = {
            let mut a = Node::from_polygons(&self.polygons);
            let mut b = Node::from_polygons(&other.polygons);

            a.clip_to(&b);
            b.clip_to(&a);
            b.invert();
            b.clip_to(&a);
            b.invert();
            a.build(&b.all_polygons());

            a.all_polygons()
        };

        Mesh {
            polygons: final_polys,
            bounding_box: OnceLock::new(),
            query_trimesh: OnceLock::new(),
            metadata: self.metadata.clone(),
            #[cfg(feature = "bmesh")]
            bool_algorithm: self.bool_algorithm.clone(),
        }
    }

    /// Return a new Mesh representing diffarence of the two Meshes.
    ///
    /// ```text
    /// let c = a.difference(b);
    ///     +-------+            +-------+
    ///     |       |            |       |
    ///     |   a   |            |   c   |
    ///     |    +--+----+   =   |    +--+
    ///     +----+--+    |       +----+
    ///          |   b   |
    ///          |       |
    ///          +-------+
    /// ```
    fn difference(&self, other: &Mesh<S>) -> Mesh<S>
    {
        // ── boolmesh fast-path ──────────────────────────────────────────────────
        #[cfg(feature = "bmesh")]
        if self.bool_algorithm == BoolAlgorithm::BoolMesh
        {
            if self.is_manifold() && other.is_manifold() {
                if let (Ok(bm_self), Ok(bm_other)) = (
                    BMesh::try_from_mesh(self.clone()),
                    BMesh::try_from_mesh(other.clone()),
                ) {
                    if let Ok(res_bm) = bm_self.try_difference(&bm_other)
                    {
                        let mut res  = Mesh::from(res_bm);
                        res.bool_algorithm = BoolAlgorithm::BoolMesh;
                        return res;
                    }
                }
            }
        }
        // ── BSP path ────────────────────────────────────────────────────────────
        // avoid splitting obvious non‑intersecting faces
        #[cfg(feature = "mesh-bbopt")]
        let final_polys = {
            let (a_clip, a_passthru) =
                Self::partition_polys(&self.polygons, &other.bounding_box());
            let (b_clip, _b_passthru) =
                Self::partition_polys(&other.polygons, &self.bounding_box());

            // propagate self.metadata to new polygons by overwriting intersecting
            // polygon.metadata in other.
            let b_clip_retagged: Vec<Polygon<S>> = b_clip
                .iter()
                .map(|poly| {
                    let mut p = poly.clone();
                    p.metadata = self.metadata.clone();
                    p
                })
                .collect();

            let mut a = Node::from_polygons(&a_clip);
            let mut b = Node::from_polygons(&b_clip_retagged);

            a.invert();
            a.clip_to(&b);
            b.clip_to(&a);
            b.invert();
            b.clip_to(&a);
            b.invert();
            a.build(&b.all_polygons());
            a.invert();

            // combine results and untouched faces
            let mut final_polys = a.all_polygons();
            final_polys.extend(a_passthru);
            final_polys
        };

        #[cfg(not(feature = "mesh-bbopt"))]
        let final_polys = {
            let mut a = Node::from_polygons(&self.polygons);
            let mut b = Node::from_polygons(&other.polygons);

            a.invert();
            a.clip_to(&b);
            b.clip_to(&a);
            b.invert();
            b.clip_to(&a);
            b.invert();
            a.build(&b.all_polygons());
            a.invert();

            a.all_polygons()
        };

        Mesh {
            polygons: final_polys,
            bounding_box: OnceLock::new(),
            query_trimesh: OnceLock::new(),
            metadata: self.metadata.clone(),
            #[cfg(feature = "bmesh")]
            bool_algorithm: self.bool_algorithm.clone(),
        }
    }

    /// Return a new CSG representing intersection of the two CSG's.
    ///
    /// ```text
    /// let c = a.intersect(b);
    ///     +-------+
    ///     |       |
    ///     |   a   |
    ///     |    +--+----+   =   +--+
    ///     +----+--+    |       +--+
    ///          |   b   |
    ///          |       |
    ///          +-------+
    /// ```
    fn intersection(&self, other: &Mesh<S>) -> Mesh<S>
    {
        // ── boolmesh fast-path ──────────────────────────────────────────────────
        #[cfg(feature = "bmesh")]
        if self.bool_algorithm == BoolAlgorithm::BoolMesh
        {
            if self.is_manifold() && other.is_manifold() {
                if let (Ok(bm_self), Ok(bm_other)) = (
                    BMesh::try_from_mesh(self.clone()),
                    BMesh::try_from_mesh(other.clone()),
                ) {
                    if let Ok(res_bm) = bm_self.try_intersection(&bm_other)
                    {
                        let mut res  = Mesh::from(res_bm);
                        res.bool_algorithm = BoolAlgorithm::BoolMesh;
                        return res;
                    }
                }
            }
        }
        // ── BSP path ────────────────────────────────────────────────────────────
        let mut a = Node::from_polygons(&self.polygons);
        let mut b = Node::from_polygons(&other.polygons);

        a.invert();
        b.clip_to(&a);
        b.invert();
        a.clip_to(&b);
        b.clip_to(&a);
        a.build(&b.all_polygons());
        a.invert();

        Mesh {
            polygons: a.all_polygons(),
            bounding_box: OnceLock::new(),
            query_trimesh: OnceLock::new(),
            metadata: self.metadata.clone(),
            #[cfg(feature = "bmesh")]
            bool_algorithm: self.bool_algorithm.clone(),
        }
    }

    /// Return a new CSG representing space in this CSG excluding the space in the
    /// other CSG plus the space in the other CSG excluding the space in this CSG.
    ///
    /// ```text
    /// let c = a.xor(b);
    ///     +-------+            +-------+
    ///     |       |            |       |
    ///     |   a   |            |   a   |
    ///     |    +--+----+   =   |    +--+----+
    ///     +----+--+    |       +----+--+    |
    ///          |   b   |            |       |
    ///          |       |            |       |
    ///          +-------+            +-------+
    /// ```
    fn xor(&self, other: &Mesh<S>) -> Mesh<S> {
        // 3D and 2D xor:
        // A \ B
        let a_sub_b = self.difference(other);

        // B \ A
        let b_sub_a = other.difference(self);

        // Union those two
        a_sub_b.union(&b_sub_a)
    }

    /// **Mathematical Foundation: General 3D Transformations**
    ///
    /// Apply an arbitrary 3D transform (as a 4x4 matrix) to Mesh.
    /// This implements the complete theory of affine transformations in homogeneous coordinates.
    ///
    /// ## **Transformation Mathematics**
    ///
    /// ### **Homogeneous Coordinates**
    /// Points and vectors are represented in 4D homogeneous coordinates:
    /// - **Point**: (x, y, z, 1)ᵀ → transforms as p' = Mp
    /// - **Vector**: (x, y, z, 0)ᵀ → transforms as v' = Mv
    /// - **Normal**: n'ᵀ = nᵀM⁻¹ (inverse transpose rule)
    ///
    /// ### **Normal Vector Transformation**
    /// Normals require special handling to remain perpendicular to surfaces:
    /// ```text
    /// If: T(p)·n = 0 (tangent perpendicular to normal)
    /// Then: T(p)·T(n) ≠ 0 in general
    /// But: T(p)·(M⁻¹)ᵀn = 0 ✓
    /// ```
    /// **Proof**: (Mp)ᵀ(M⁻¹)ᵀn = pᵀMᵀ(M⁻¹)ᵀn = pᵀ(M⁻¹M)ᵀn = pᵀn = 0
    ///
    /// ### **Numerical Stability**
    /// - **Degeneracy Detection**: Check determinant before inversion
    /// - **Homogeneous Division**: Validate w-coordinate after transformation
    /// - **Precision**: Maintain accuracy through matrix decomposition
    ///
    /// ## **Algorithm Complexity**
    /// - **Vertices**: O(n) matrix-vector multiplications
    /// - **Matrix Inversion**: O(1) for 4×4 matrices
    /// - **Plane Updates**: O(n) plane reconstructions from transformed vertices
    ///
    /// The polygon z-coordinates and normal vectors are fully transformed in 3D
    fn transform(&self, mat: &Matrix4<Real>) -> Mesh<S> {
        // Normals go by the inverse transpose of the linear part alone: a translation leaves them
        // as they are. Not the 4x4 one with transform_vector(): that divides by the matrix's bottom
        // row, which there holds the translation, so moving a solid along a face's normal turned
        // that normal around.
        let linear = mat.fixed_view::<3, 3>(0, 0).into_owned();
        let normal_matrix = match linear.try_inverse() {
            Some(inv) => inv.transpose(),
            None => {
                eprintln!(
                    "Warning: Transformation matrix is not invertible, using identity for normals"
                );
                Matrix3::identity()
            },
        };

        let mut mesh = self.clone();

        for poly in &mut mesh.polygons {
            for vert in &mut poly.vertices {
                // Transform position using homogeneous coordinates
                let hom_position = mat * vert.position.to_homogeneous();
                match Point3::from_homogeneous(hom_position) {
                    Some(transformed_position) => vert.position = transformed_position,
                    None => {
                        eprintln!(
                            "Warning: Invalid homogeneous coordinates after transformation, skipping vertex"
                        );
                        continue;
                    },
                }

                // Transform normal using inverse transpose rule
                vert.normal = (normal_matrix * vert.normal).normalize();
            }

            // Reconstruct plane from transformed vertices for consistency
            poly.plane = Plane::from_vertices(poly.vertices.clone());

            // Invalidate the polygon's bounding box
            poly.bounding_box = OnceLock::new();
        }

        // invalidate the old cached bounding box
        mesh.bounding_box = OnceLock::new();
        mesh.query_trimesh = OnceLock::new();

        mesh
    }

    /// Returns a [`parry3d::bounding_volume::Aabb`] indicating the 3D bounds of all `polygons`.
    fn bounding_box(&self) -> Aabb {
        *self.bounding_box.get_or_init(|| {
            // Track overall min/max in x, y, z among all 3D polygons
            let mut min_x = Real::MAX;
            let mut min_y = Real::MAX;
            let mut min_z = Real::MAX;
            let mut max_x = -Real::MAX;
            let mut max_y = -Real::MAX;
            let mut max_z = -Real::MAX;

            // 1) Gather from the 3D polygons
            for poly in &self.polygons {
                for v in &poly.vertices {
                    min_x = *partial_min(&min_x, &v.position.x).unwrap();
                    min_y = *partial_min(&min_y, &v.position.y).unwrap();
                    min_z = *partial_min(&min_z, &v.position.z).unwrap();

                    max_x = *partial_max(&max_x, &v.position.x).unwrap();
                    max_y = *partial_max(&max_y, &v.position.y).unwrap();
                    max_z = *partial_max(&max_z, &v.position.z).unwrap();
                }
            }

            // If still uninitialized (e.g., no polygons), return a trivial AABB at origin
            if min_x > max_x {
                return Aabb::new(Point3::origin(), Point3::origin());
            }

            // Build a parry3d Aabb from these min/max corners
            let mins = Point3::new(min_x, min_y, min_z);
            let maxs = Point3::new(max_x, max_y, max_z);
            Aabb::new(mins, maxs)
        })
    }

    /// Invalidates object's cached bounding box.
    fn invalidate_bounding_box(&mut self) {
        self.bounding_box = OnceLock::new();
        self.query_trimesh = OnceLock::new();
    }

    /// Invert this Mesh (flip inside vs. outside)
    fn inverse(&self) -> Mesh<S> {
        let mut mesh = self.clone();
        for p in &mut mesh.polygons {
            p.flip();
        }
        mesh
    }
}

#[cfg(feature = "sketch")]
impl<S: Clone + Send + Sync + Debug> From<Sketch<S>> for Mesh<S> {
    /// Convert a Sketch into a Mesh.
    fn from(sketch: Sketch<S>) -> Self {
        /// Helper function to convert a geo::Polygon to a Vec<crate::mesh::polygon::Polygon>
        fn geo_poly_to_csg_polys<S: Clone + Debug + Send + Sync>(
            poly2d: &GeoPolygon<Real>,
            metadata: &Option<S>,
        ) -> Vec<Polygon<S>> {
            let mut all_polygons = Vec::new();

            // Handle the exterior ring
            let outer_vertices_3d: Vec<_> = poly2d
                .exterior()
                .coords_iter()
                .map(|c| Vertex::new(Point3::new(c.x, c.y, 0.0), Vector3::z()))
                .collect();

            if outer_vertices_3d.len() >= 3 {
                all_polygons.push(Polygon::new(outer_vertices_3d, metadata.clone()));
            }

            // Handle interior rings (holes)
            for ring in poly2d.interiors() {
                let hole_vertices_3d: Vec<_> = ring
                    .coords_iter()
                    .map(|c| Vertex::new(Point3::new(c.x, c.y, 0.0), Vector3::z()))
                    .collect();
                if hole_vertices_3d.len() >= 3 {
                    all_polygons.push(Polygon::new(hole_vertices_3d, metadata.clone()));
                }
            }
            all_polygons
        }

        let final_polygons = sketch
            .geometry
            .iter()
            .flat_map(|geom| -> Vec<Polygon<S>> {
                match geom {
                    Geometry::Polygon(poly2d) => {
                        geo_poly_to_csg_polys(poly2d, &sketch.metadata)
                    },
                    Geometry::MultiPolygon(multipoly) => multipoly
                        .iter()
                        .flat_map(|poly2d| geo_poly_to_csg_polys(poly2d, &sketch.metadata))
                        .collect(),
                    _ => vec![],
                }
            })
            .collect();

        Mesh {
            polygons: final_polygons,
            bounding_box: OnceLock::new(),
            query_trimesh: OnceLock::new(),
            metadata: None,
            #[cfg(feature = "bmesh")]
            bool_algorithm: BoolAlgorithm::BoolMesh,
        }
    }
}

#[cfg(feature = "bmesh")]
impl<S: Clone + Send + Sync + Debug> From<BMesh<S>> for Mesh<S> {
    fn from(bmesh: BMesh<S>) -> Self {
        // Empty BMesh -> empty Mesh
        let Some(manifold) = bmesh.manifold else {
            return Mesh::<S>::new();
        };

        // Convert boolmesh vertices (glam) into nalgebra points
        let mut points: Vec<Point3<Real>> = Vec::with_capacity(manifold.ps.len());
        for p in &manifold.ps {
            points.push(Point3::new(p.x as Real, p.y as Real, p.z as Real));
        }

        // Each 3 half-edges in hs correspond to 1 triangle face
        let mut polygons: Vec<Polygon<S>> = Vec::with_capacity(manifold.hs.len() / 3);

        for halfs in manifold.hs.chunks_exact(3) {
            let i0 = halfs[0].tail;
            let i1 = halfs[1].tail;
            let i2 = halfs[2].tail;

            // Safeguard against invalid indices
            if i0 >= points.len() || i1 >= points.len() || i2 >= points.len() {
                continue;
            }

            let p0 = points[i0];
            let p1 = points[i1];
            let p2 = points[i2];

            // Compute triangle normal
            let e1: Vector3<Real> = p1 - p0;
            let e2: Vector3<Real> = p2 - p0;
            let mut n = e1.cross(&e2);
            if let Some(unit) = n.try_normalize(1e-12) {
                n = unit;
            }

            let v0 = Vertex::new(p0, n);
            let v1 = Vertex::new(p1, n);
            let v2 = Vertex::new(p2, n);

            polygons.push(Polygon::new(vec![v0, v1, v2], bmesh.metadata.clone()));
        }

        Mesh::from_polygons(&polygons, bmesh.metadata.clone())
    }
}

#[cfg(test)]
mod tests {
    use super::Mesh;
    use crate::polygon::Polygon;
    use crate::vertex::Vertex;
    use nalgebra::{Point3, Vector3};

    fn near_equal_tetra_mesh() -> Mesh<()> {
        let base: Polygon<()> = Polygon::new(
            vec![
                Vertex::new(Point3::new(0.0, 0.0, 0.0), Vector3::z()),
                Vertex::new(Point3::new(0.0, 1.0, 0.0), Vector3::z()),
                Vertex::new(Point3::new(1.0, 0.0, 0.0), Vector3::z()),
            ],
            None,
        );
        let side_y: Polygon<()> = Polygon::new(
            vec![
                Vertex::new(Point3::new(1e-10, 0.0, 0.0), Vector3::z()),
                Vertex::new(Point3::new(1.0, 0.0, 0.0), Vector3::z()),
                Vertex::new(Point3::new(0.0, 0.0, 1.0 + 1e-10), Vector3::z()),
            ],
            None,
        );
        let side_x: Polygon<()> = Polygon::new(
            vec![
                Vertex::new(Point3::new(0.0, 0.0, 0.0), Vector3::z()),
                Vertex::new(Point3::new(0.0, 0.0, 1.0), Vector3::z()),
                Vertex::new(Point3::new(1e-10, 1.0, 0.0), Vector3::z()),
            ],
            None,
        );
        let top: Polygon<()> = Polygon::new(
            vec![
                Vertex::new(Point3::new(1.0, 0.0, 0.0), Vector3::z()),
                Vertex::new(Point3::new(0.0, 1.0, 0.0), Vector3::z()),
                Vertex::new(Point3::new(0.0, 0.0, 1.0), Vector3::z()),
            ],
            None,
        );

        Mesh::from_polygons(&[base, side_y, side_x, top], None)
    }

    #[test]
    fn get_vertices_and_indices_welds_near_equal_vertices() {
        let mesh = near_equal_tetra_mesh();
        let (vertices, indices) = mesh.get_vertices_and_indices();

        assert_eq!(vertices.len(), 4);
        assert_eq!(indices.len(), 4);
    }

    #[cfg(feature = "bmesh")]
    #[test]
    fn bmesh_conversion_accepts_welded_near_equal_vertices() {
        let mesh = near_equal_tetra_mesh();

        assert!(crate::bmesh::BMesh::<()>::try_from_mesh(mesh).is_ok());
    }
}
