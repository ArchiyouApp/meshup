/**
 *  alignByPoints.ts
 *  Move and turn a shape so points on it go to other points. The same for a Solid, a Curve, a
 *  Polygon and every shape of a ShapeCollection.
 */

import { Point } from './Point';
import { Vector } from './Vector';
import { deg } from './utils';
import { isPointLike } from './types';
import type { PointLike } from './types';

/** Two or three points */
export type AlignPoints = [PointLike, PointLike] | [PointLike, PointLike, PointLike];

/** What a shape needs to be aligned */
interface Alignable
{
    translate(by: PointLike): unknown;
    rotateAround(angleDeg: number, axis: PointLike, pivot: PointLike): unknown;
    scale(factor: number, origin: PointLike): unknown;
}

const NONE = 1e-10;

/** The part of `v` square to the unit vector `axis` */
const squareTo = (v: Vector, axis: Vector): Vector => v.copy().subtract(axis.copy().scale(v.dot(axis)));

/** Move and turn `shape`: the first source point lands on the first target, the second on the line
 *  to the second target, and a third fixes the turn around that line. With two points world Z
 *  stays as upright as it can, so nothing rolls over.
 *
 *  Every turn is about the first target, never about the shape's own center: that would take the
 *  first point off its place again.
 *
 *  @param withScale  Also scale uniformly, so the second point lands too
 */
export function alignShapeByPoints(shape: Alignable, sourcePoints: AlignPoints, targetPoints: AlignPoints, withScale = false): void
{
    const valid = (points: unknown): boolean => Array.isArray(points) && (points.length === 2 || points.length === 3) && points.every(p => isPointLike(p));
    if (!valid(sourcePoints) || !valid(targetPoints))
    {
        throw new Error('alignByPoints(): sourcePoints and targetPoints must be arrays of 2 or 3 PointLike objects');
    }
    if (sourcePoints.length !== targetPoints.length)
    {
        throw new Error('alignByPoints(): sourcePoints and targetPoints must have the same length.');
    }

    // NOTE: Vector math mutates in place, so always work on copies here
    const [p1, p2, p3] = sourcePoints.map(p => Vector.from(p)) as [Vector, Vector, Vector?];
    const [q1, q2, q3] = targetPoints.map(p => Vector.from(p)) as [Vector, Vector, Vector?];
    const from = p2.copy().subtract(p1), to = q2.copy().subtract(q1);
    if (from.length() < NONE || to.length() < NONE)
    {
        throw new Error('alignByPoints(): the first two points are the same, they give no direction');
    }
    const pivot = new Point(q1.x, q1.y, q1.z);

    shape.translate(q1.copy().subtract(p1));
    if (withScale) { shape.scale(to.length() / from.length(), pivot); }

    // 1. the line between the first two points
    const turn = from.copy().rotationBetween(to);
    const sinHalf = Math.hypot(turn.x, turn.y, turn.z);
    if (sinHalf > NONE)
    {
        shape.rotateAround(deg(2 * Math.atan2(sinHalf, turn.w)), [turn.x / sinHalf, turn.y / sinHalf, turn.z / sinHalf], pivot);
    }

    // 2. the turn around it: by the third point, else by what is up
    const axis = to.copy().normalize();
    const beside = (p3 ? p3.copy().subtract(p1) : Vector.from(0, 0, 1)).rotateQuaternion(turn.w, turn.x, turn.y, turn.z);
    const is = squareTo(beside, axis);
    const wanted = squareTo(q3 ? q3.copy().subtract(q1) : Vector.from(0, 0, 1), axis);
    // relative to the length it is of: a rounding rest is no direction
    if (is.length() < 1e-9 * Math.max(1, beside.length()) || wanted.length() < 1e-9) { return; }
    const angle = Math.atan2(is.copy().cross(wanted).dot(axis), is.dot(wanted));
    if (Math.abs(angle) > NONE)
    {
        shape.rotateAround(deg(angle), [axis.x, axis.y, axis.z], pivot);
    }
}
