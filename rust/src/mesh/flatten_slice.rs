//! Provides functions for flattening a `Mesh` against the Z=0 `Plane`
//! or slicing a `Mesh` with an arbitrary `Plane` into a `Sketch`

use crate::float_types::{Real, tolerance};
use crate::mesh::Mesh;
use crate::mesh::plane::{BACK, FRONT, Plane};
use crate::polygon::Polygon;
use crate::vertex::Vertex;
use crate::sketch::Sketch;
use geo::{
    BooleanOps, Geometry, GeometryCollection, LineString, MultiPolygon, Orient,
    Polygon as GeoPolygon, coord, orient::Direction,
};
use hashbrown::HashMap;
use nalgebra::Point3;
use std::fmt::Debug;
use std::sync::OnceLock;

impl<S: Clone + Debug + Send + Sync> Mesh<S> {
    /// Flattens any 3D polygons by projecting them onto the XY plane (z=0),
    /// unifies them into one or more 2D polygons, and returns a purely 2D Sketch.
    ///
    /// - All `polygons` in the Mesh are tessellated, projected into XY, and unioned.
    /// - The output is a Sketch containing the final 2D shape.
    pub fn flatten(&self) -> Sketch<S> {
        // Convert all 3D polygons into a collection of 2D polygons
        let mut flattened_3d = Vec::new(); // will store geo::Polygon<Real>

        for poly in &self.polygons {
            // Tessellate this polygon into triangles
            let triangles = poly.triangulate();
            // Each triangle has 3 vertices [v0, v1, v2].
            // Project them onto XY => build a 2D polygon (triangle).
            for tri in triangles {
                let ring = vec![
                    (tri[0].position.x, tri[0].position.y),
                    (tri[1].position.x, tri[1].position.y),
                    (tri[2].position.x, tri[2].position.y),
                    (tri[0].position.x, tri[0].position.y), // close ring explicitly
                ];
                let polygon_2d = geo::Polygon::new(LineString::from(ring), vec![]);
                flattened_3d.push(polygon_2d);
            }
        }

        // Union all these polygons together into one MultiPolygon
        // (We could chain them in a fold-based union.)
        let unioned_from_3d = if flattened_3d.is_empty() {
            MultiPolygon::new(Vec::new())
        } else {
            // Start with the first polygon as a MultiPolygon
            let mut mp_acc = MultiPolygon(vec![flattened_3d[0].clone()]);
            // Union in the rest
            for p in flattened_3d.iter().skip(1) {
                mp_acc = mp_acc.union(&MultiPolygon(vec![p.clone()]));
            }
            mp_acc
        };

        // Ensure consistent orientation (CCW for exteriors):
        let oriented = unioned_from_3d.orient(Direction::Default);

        // Store final polygons as a MultiPolygon in a new GeometryCollection
        let mut new_gc = GeometryCollection::default();
        new_gc.0.push(Geometry::MultiPolygon(oriented));

        // Return a Sketch: polygons empty, geometry has the final shape
        Sketch {
            geometry: new_gc,
            bounding_box: OnceLock::new(),
            metadata: self.metadata.clone(),
        }
    }

    /// Slice this solid by a given `plane`, returning a new `Sketch` whose polygons
    /// are either:
    /// - The polygons that lie exactly in the slicing plane (coplanar), or
    /// - Polygons formed by the intersection edges (each a line, possibly open or closed).
    ///
    /// The returned `Sketch` can contain:
    /// - **Closed polygons** that are coplanar,
    /// - **Open polygons** (poly-lines) if the plane cuts through edges,
    /// - Potentially **closed loops** if the intersection lines form a cycle.
    ///
    /// # Example
    /// ```
    /// use meshup::mesh::Mesh;
    /// use meshup::mesh::plane::Plane;
    /// use meshup::sketch::Sketch;
    /// use nalgebra::Vector3;
    /// let cylinder = Mesh::<()>::cylinder(1.0, 2.0, 32, None);
    /// let plane_z0 = Plane::from_normal(Vector3::z(), 0.0);
    /// let cross_section = cylinder.slice(plane_z0);
    /// // `cross_section` will contain:
    /// //   - Possibly an open or closed polygon(s) at z=0
    /// //   - Or empty if no intersection
    /// ```
    pub fn slice(&self, plane: Plane) -> Sketch<S> {
        // Where the plane crosses each face. Not by way of a BSP: that splits faces as if they
        // were convex, and a wall with a door in it is not
        let intersection_edges = plane_crossings(&self.polygons, &plane);

        // "Knit" those intersection edges into polylines. Each edge is [vA, vB].
        let polylines_3d = unify_intersection_edges(&intersection_edges);

        let mut new_gc = GeometryCollection::default();

        // Convert the "chains" or loops into open/closed polygons
        for mut chain in polylines_3d {
            let n = chain.len();
            if n < 2 {
                // degenerate
                continue;
            }

            // check if first and last point are within tolerance of each other
            let dist_sq = (chain[0].position - chain[n - 1].position).norm_squared();
            if dist_sq < tolerance() * tolerance() {
                // Force them to be exactly the same, closing the line
                chain[n - 1] = chain[0];
            }

            let polyline = LineString::new(
                chain
                    .iter()
                    .map(|vertex| {
                        coord! {x: vertex.position.x, y: vertex.position.y}
                    })
                    .collect(),
            );

            if polyline.is_closed() {
                let polygon = GeoPolygon::new(polyline, vec![]);
                let oriented = polygon.orient(Direction::Default);
                new_gc.0.push(Geometry::Polygon(oriented));
            } else {
                new_gc.0.push(Geometry::LineString(polyline));
            }
        }

        // Return Sketch
        Sketch {
            geometry: new_gc,
            bounding_box: OnceLock::new(),
            metadata: self.metadata.clone(),
        }
    }
}

/// The segments in which `plane` crosses the polygons: per polygon every stretch of the plane
/// inside it, so between its notches and holes.
///
/// The crossings of all its rings lie on one line; sorted along it they go in, out, in, out.
/// A corner on the plane counts as in front of it: the slice is that of the material just
/// behind the plane, and its outlines stay closed when the plane runs along an edge.
fn plane_crossings<S: Clone + Debug + Send + Sync>(polygons: &[Polygon<S>], plane: &Plane) -> Vec<[Vertex; 2]> {
    let corners = || polygons.iter().flat_map(|polygon| polygon.vertices.iter());
    let has = |side: i8| corners().any(|v| plane.orient_point(&v.position) == side);
    // a plane that only touches the mesh does not cut it
    if !has(FRONT) || !has(BACK) {
        return Vec::new();
    }

    let crossing = |a: &Vertex, b: &Vertex| -> Option<Vertex> {
        let (side_a, side_b) = (plane.orient_point(&a.position), plane.orient_point(&b.position));
        if (side_a == BACK) == (side_b == BACK) {
            return None;
        }
        if side_a != BACK && side_a != FRONT {
            return Some(*a);
        }
        if side_b != BACK && side_b != FRONT {
            return Some(*b);
        }
        let denom = plane.normal().dot(&(b.position - a.position));
        Some(a.interpolate(b, (plane.offset() - plane.normal().dot(&a.position.coords)) / denom))
    };

    polygons
        .iter()
        .flat_map(|polygon| {
            let mut points: Vec<Vertex> = std::iter::once(&polygon.vertices)
                .chain(polygon.holes.iter())
                .flat_map(|ring| {
                    (0..ring.len()).filter_map(|i| crossing(&ring[i], &ring[(i + 1) % ring.len()])).collect::<Vec<_>>()
                })
                .collect();
            let Some(first) = points.first().map(|v| v.position) else {
                return Vec::new();
            };
            // the direction of the line: to the point furthest from the first
            let along = points
                .iter()
                .map(|v| v.position - first)
                .max_by(|a, b| a.norm_squared().total_cmp(&b.norm_squared()))
                .unwrap_or_default();
            points.sort_by(|a, b| {
                (a.position - first).dot(&along).total_cmp(&(b.position - first).dot(&along))
            });
            points
                .chunks_exact(2)
                .map(|pair| [pair[0], pair[1]])
                .filter(|[a, b]| (b.position - a.position).norm() > tolerance())
                .collect()
        })
        .collect()
}

// Build a small helper for hashing endpoints:
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
struct EndKey(i64, i64, i64);

/// Round a floating to a grid for hashing
fn quantize(x: Real) -> i64 {
    // For example, scale by 1e8
    (x * 1e8).round() as i64
}

/// Convert a Vertex's position to an EndKey
fn make_key(position: &Point3<Real>) -> EndKey {
    EndKey(quantize(position.x), quantize(position.y), quantize(position.z))
}

/// Take a list of intersection edges `[Vertex;2]` and merge them into polylines.
/// Each edge is a line segment between two 3D points.  We want to "knit" them together by
/// matching endpoints that lie within tolerance of each other, forming either open or closed chains.
///
/// This returns a `Vec` of polylines, where each polyline is a `Vec<Vertex>`.
fn unify_intersection_edges(edges: &[[Vertex; 2]]) -> Vec<Vec<Vertex>> {
    // We will store adjacency by a "key" that identifies an endpoint up to tolerance,
    // then link edges that share the same key.

    // Adjacency map: key -> list of (edge_index, is_start_or_end)
    // We'll store "(edge_idx, which_end)" as which_end = 0 or 1 for edges[edge_idx][0/1].
    let mut adjacency: HashMap<EndKey, Vec<(usize, usize)>> = HashMap::new();

    // Collect all endpoints
    for (i, edge) in edges.iter().enumerate() {
        for (end_idx, v) in edge.iter().enumerate() {
            let k = make_key(&v.position);
            adjacency.entry(k).or_default().push((i, end_idx));
        }
    }

    // We'll keep track of which edges have been “visited” in the final polylines.
    let mut visited = vec![false; edges.len()];

    let mut chains: Vec<Vec<Vertex>> = Vec::new();

    // For each edge not yet visited, we "walk" outward from one end, building a chain
    for start_edge_idx in 0..edges.len() {
        if visited[start_edge_idx] {
            continue;
        }
        // Mark it visited
        visited[start_edge_idx] = true;

        // Our chain starts with `edges[start_edge_idx]`. We can build a small function to “walk”:
        // We'll store it in the direction edge[0] -> edge[1]
        let e = &edges[start_edge_idx];
        let mut chain = vec![e[0], e[1]];

        // We walk "forward" from edge[1] if possible
        extend_chain_forward(&mut chain, &adjacency, &mut visited, edges);

        // We also might walk "backward" from edge[0], but
        // we can do that by reversing the chain at the end if needed. Alternatively,
        // we can do a separate pass.  Let's do it in place for clarity:
        chain.reverse();
        extend_chain_forward(&mut chain, &adjacency, &mut visited, edges);
        // Then reverse back so it goes in the original direction
        chain.reverse();

        chains.push(chain);
    }

    chains
}

/// Extends a chain "forward" by repeatedly finding any unvisited edge that starts
/// at the chain's current end vertex.
fn extend_chain_forward(
    chain: &mut Vec<Vertex>,
    adjacency: &HashMap<EndKey, Vec<(usize, usize)>>,
    visited: &mut [bool],
    edges: &[[Vertex; 2]],
) {
    loop {
        // The chain's current end point:
        let last_v = chain.last().unwrap();
        let key = make_key(&last_v.position);

        // Find candidate edges that share this endpoint
        let Some(candidates) = adjacency.get(&key) else {
            break;
        };

        // Among these candidates, we want one whose "other endpoint" we can follow
        // and is not visited yet.
        let mut found_next = None;
        for &(edge_idx, end_idx) in candidates {
            if visited[edge_idx] {
                continue;
            }
            // If this is edges[edge_idx][end_idx], the "other" end is edges[edge_idx][1-end_idx].
            // We want that other end to continue the chain.
            let other_end_idx = 1 - end_idx;
            let next_vertex = &edges[edge_idx][other_end_idx];

            // But we must also confirm that the last_v is indeed edges[edge_idx][end_idx]
            // (within tolerance) which we have checked via the key, so likely yes.

            // Mark visited
            visited[edge_idx] = true;
            found_next = Some(*next_vertex);
            break;
        }

        match found_next {
            Some(v) => {
                chain.push(v);
            },
            None => {
                break;
            },
        }
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use geo::Area;
    use nalgebra::Vector3;

    /// A wall 5 x 0.265 x 3 with a door from the floor to 2 and a window from 0.9 to 2. Each long
    /// face is one polygon, with a notch for the door and a hole for the window, as a mesh has
    /// them after its coplanar faces are merged (a boolean gives triangles). The faces start at
    /// their corner number `turn`.
    pub(crate) fn wall_with_openings(turn: usize) -> Mesh<()> {
        let outline = [(0.0, 0.0), (1.5, 0.0), (1.5, 2.0), (2.3, 2.0), (2.3, 0.0), (5.0, 0.0), (5.0, 3.0), (0.0, 3.0)];
        let window = [(3.0, 0.9), (3.0, 2.0), (4.0, 2.0), (4.0, 0.9)]; // the other way round
        let ring = |corners: &[(Real, Real)], y: Real, n: Vector3<Real>| -> Vec<Vertex> {
            corners.iter().map(|(x, z)| Vertex::new(Point3::new(*x, y, *z), n)).collect()
        };
        let face = |y: Real, n: Vector3<Real>, flip: bool| {
            let (mut outer, mut hole) = (ring(&outline, y, n), ring(&window, y, n));
            if flip {
                outer.reverse();
                hole.reverse();
            }
            let count = outer.len();
            outer.rotate_left(turn % count);
            let mut polygon = Polygon::new(outer, None);
            polygon.holes.push(hole);
            polygon
        };
        let sides = |corners: &[(Real, Real)]| -> Vec<Polygon<()>> {
            (0..corners.len()).map(|i| {
                let ((ax, az), (bx, bz)) = (corners[i], corners[(i + 1) % corners.len()]);
                let n = Vector3::new(bz - az, 0.0, ax - bx).normalize();
                let at = |x: Real, y: Real, z: Real| Vertex::new(Point3::new(x, y, z), n);
                Polygon::new(vec![at(bx, 0.0, bz), at(ax, 0.0, az), at(ax, 0.265, az), at(bx, 0.265, bz)], None)
            }).collect()
        };
        let faces = [face(0.0, -Vector3::y(), false), face(0.265, Vector3::y(), true)];
        Mesh::from_polygons(&[faces.to_vec(), sides(&outline), sides(&window)].concat(), None)
    }

    /// The area of a level cut and how many closed outlines and open lines it has
    fn cut_at(mesh: &Mesh<()>, z: Real) -> (Real, usize, usize) {
        mesh.slice(Plane::from_normal(Vector3::z(), z)).geometry.0.iter().fold((0.0, 0, 0), |(area, closed, open), g| match g {
            Geometry::Polygon(p) => (area + p.unsigned_area(), closed + 1, open),
            _ => (area, closed, open + 1),
        })
    }

    #[test]
    fn a_slice_leaves_doors_and_windows_open() {
        // whatever corner each face starts at: that decided which crossings were paired
        (0..8).for_each(|turn| {
            let mesh = wall_with_openings(turn);
            let check = |z: Real, width: Real, outlines: usize| {
                let (area, closed, open) = cut_at(&mesh, z);
                assert!((area - width * 0.265).abs() < 1e-9, "at {z}, turned {turn}: area {area}");
                assert_eq!((closed, open), (outlines, 0), "at {z}, turned {turn}");
            };
            check(0.5, 4.2, 2); // door only
            check(1.5, 3.2, 3); // door and window
            check(2.5, 5.0, 1); // above both
            check(0.9, 4.2, 2); // along the sill: the wall just below it
            check(2.0, 3.2, 3); // along the heads
        });
    }

    #[test]
    fn a_plane_that_only_touches_does_not_cut() {
        assert_eq!(cut_at(&wall_with_openings(0), 3.0), (0.0, 0, 0));
        assert_eq!(cut_at(&wall_with_openings(0), 0.0), (0.0, 0, 0));
    }
}
