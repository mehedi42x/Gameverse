/** Perspective camera and third-person follow camera. */
import { vec3, add, sub, scale, clamp, lerpVec3, mat4Perspective, mat4LookAt, mat4Multiply, DEG2RAD } from "../../core/src/index.ts";
import type { Mat4, Vec3 } from "../../core/src/index.ts";

export class PerspectiveCamera {
  position: Vec3 = vec3(0, 2, 8);
  target: Vec3 = vec3();
  up: Vec3 = vec3(0, 1, 0);
  fovYRad: number;
  aspect: number;
  near: number;
  far: number;
  constructor(fovDegrees = 70, aspect = 16 / 9, near = 0.1, far = 500) {
    this.fovYRad = fovDegrees * DEG2RAD;
    this.aspect = aspect; this.near = near; this.far = far;
  }
  viewMatrix(): Mat4 { return mat4LookAt(this.position, this.target, this.up); }
  projectionMatrix(): Mat4 { return mat4Perspective(this.fovYRad, this.aspect, this.near, this.far); }
  viewProjectionMatrix(): Mat4 { return mat4Multiply(this.projectionMatrix(), this.viewMatrix()); }
  forward(): Vec3 {
    const d = sub(this.target, this.position);
    const l = Math.hypot(d.x, d.y, d.z) || 1;
    return scale(d, 1 / l);
  }
}

/**
 * Third-person camera orbiting a target. Yaw 0 places the camera behind a
 * character facing -Z; pitch is clamped so it cannot flip over the target.
 */
export class ThirdPersonCamera {
  readonly camera: PerspectiveCamera;
  yaw = 0;
  pitch = 0.35;
  distance = 7;
  minDistance = 2.5;
  maxDistance = 14;
  heightOffset = 1.6;
  smoothing = 12; // higher = snappier follow
  constructor(camera = new PerspectiveCamera()) { this.camera = camera; }
  rotate(deltaYaw: number, deltaPitch: number): void {
    this.yaw += deltaYaw;
    this.pitch = clamp(this.pitch + deltaPitch, -0.15, 1.25);
  }
  zoom(delta: number): void {
    this.distance = clamp(this.distance + delta, this.minDistance, this.maxDistance);
  }
  desiredPosition(target: Vec3): Vec3 {
    const cp = Math.cos(this.pitch);
    return add(target, vec3(
      Math.sin(this.yaw) * cp * this.distance,
      Math.sin(this.pitch) * this.distance + this.heightOffset,
      Math.cos(this.yaw) * cp * this.distance,
    ));
  }
  /** Move the camera toward its orbit position; dt=0 snaps. */
  update(target: Vec3, dt: number): PerspectiveCamera {
    const desired = this.desiredPosition(target);
    const t = dt <= 0 ? 1 : 1 - Math.exp(-this.smoothing * dt);
    this.camera.position = lerpVec3(this.camera.position, desired, clamp(t, 0, 1));
    this.camera.target = add(target, vec3(0, this.heightOffset, 0));
    return this.camera;
  }
}
