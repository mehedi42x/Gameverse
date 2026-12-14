/**
 * Simple deterministic physics: AABB colliders, capsule approximated as an
 * AABB for resolution, gravity, ground detection, axis-separated movement.
 *
 * NOTE: Rapier integration is still pending (see README). This module is the
 * platform's own lightweight motor used for character movement validation;
 * it is not a general rigid-body engine.
 */
import { vec3, clamp } from "../../core/src/index.ts";
import type { Vec3 } from "../../core/src/index.ts";

export interface Aabb { min: Vec3; max: Vec3 }
export function aabbFromCenterSize(center: Vec3, size: Vec3): Aabb {
  return {
    min: vec3(center.x - size.x / 2, center.y - size.y / 2, center.z - size.z / 2),
    max: vec3(center.x + size.x / 2, center.y + size.y / 2, center.z + size.z / 2),
  };
}
export const aabbsOverlap = (a: Aabb, b: Aabb): boolean =>
  a.min.x < b.max.x && a.max.x > b.min.x &&
  a.min.y < b.max.y && a.max.y > b.min.y &&
  a.min.z < b.max.z && a.max.z > b.min.z;

/** Capsule standing on `position` (feet center), extending up `height`. */
export interface Capsule { position: Vec3; radius: number; height: number }
export function capsuleAabb(c: Capsule): Aabb {
  return {
    min: vec3(c.position.x - c.radius, c.position.y, c.position.z - c.radius),
    max: vec3(c.position.x + c.radius, c.position.y + c.height, c.position.z + c.radius),
  };
}
/** True capsule-vs-AABB test via closest point on the capsule's core segment. */
export function capsuleOverlapsAabb(c: Capsule, box: Aabb): boolean {
  const segBottom = c.position.y + c.radius;
  const segTop = c.position.y + Math.max(c.radius, c.height - c.radius);
  const closest = vec3(
    clamp(c.position.x, box.min.x, box.max.x),
    clamp(clamp((box.min.y + box.max.y) / 2, segBottom, segTop), box.min.y, box.max.y),
    clamp(c.position.z, box.min.z, box.max.z),
  );
  const segY = clamp(closest.y, segBottom, segTop);
  const d2 = (closest.x - c.position.x) ** 2 + (closest.y - segY) ** 2 + (closest.z - c.position.z) ** 2;
  return d2 < c.radius * c.radius;
}

export interface PhysicsBody {
  /** Feet-center position. */
  position: Vec3;
  velocity: Vec3;
  radius: number;
  height: number;
  grounded: boolean;
}
export const GRAVITY = -22; // game units/s^2, tuned for character feel
export const TERMINAL_VELOCITY = -40;

export interface StepOptions { gravity?: number; groundY?: number }
/**
 * Integrate one step: gravity, then axis-separated movement resolving AABB
 * penetration. Sets grounded when landing on a collider top or groundY plane.
 * Horizontal velocity is controlled by the caller (character motor).
 */
export function stepBody(body: PhysicsBody, dt: number, colliders: readonly Aabb[], opts: StepOptions = {}): void {
  if (!(dt > 0) || dt > 0.1) throw new Error("dt must be in (0, 0.1]");
  const gravity = opts.gravity ?? GRAVITY;
  const groundY = opts.groundY ?? 0;
  body.velocity.y = Math.max(TERMINAL_VELOCITY, body.velocity.y + gravity * dt);
  const wasGrounded = body.grounded;
  body.grounded = false;

  const axes = ["x", "z", "y"] as const;
  for (const axis of axes) {
    body.position[axis] += body.velocity[axis] * dt;
    for (const box of colliders) {
      const self = capsuleAabb({ position: body.position, radius: body.radius, height: body.height });
      if (!aabbsOverlap(self, box)) continue;
      if (axis === "y") {
        if (body.velocity.y <= 0 && self.min.y < box.max.y && body.position.y >= box.max.y - body.height) {
          body.position.y = box.max.y;
          body.velocity.y = 0;
          body.grounded = true;
        } else if (body.velocity.y > 0) {
          body.position.y = box.min.y - body.height;
          body.velocity.y = 0;
        }
      } else {
        // Push out along the movement axis.
        if (body.velocity[axis] > 0) body.position[axis] = box.min[axis] - body.radius;
        else if (body.velocity[axis] < 0) body.position[axis] = box.max[axis] + body.radius;
        body.velocity[axis] = 0;
      }
    }
  }
  if (body.position.y <= groundY) {
    body.position.y = groundY;
    if (body.velocity.y < 0) body.velocity.y = 0;
    body.grounded = true;
  }
  // Stay grounded while standing still on a surface (gravity re-checks each step).
  if (wasGrounded && body.velocity.y === 0 && body.position.y === groundY) body.grounded = true;
}

/** Probe just below the feet for ground (collider top or groundY plane). */
export function isGrounded(body: PhysicsBody, colliders: readonly Aabb[], groundY = 0, probe = 0.05): boolean {
  if (body.position.y <= groundY + probe) return true;
  const feet: Aabb = {
    min: vec3(body.position.x - body.radius, body.position.y - probe, body.position.z - body.radius),
    max: vec3(body.position.x + body.radius, body.position.y + 0.01, body.position.z + body.radius),
  };
  return colliders.some((box) => aabbsOverlap(feet, box) && Math.abs(box.max.y - body.position.y) <= probe + 0.01);
}
