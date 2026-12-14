/** GameVerse engine core: vector/matrix math and a fixed-timestep loop. */
import type { Vec3 } from "../../../packages/shared-types/src/index.ts";
export type { Vec3 };

export const vec3 = (x = 0, y = 0, z = 0): Vec3 => ({ x, y, z });
export const add = (a: Vec3, b: Vec3): Vec3 => vec3(a.x + b.x, a.y + b.y, a.z + b.z);
export const sub = (a: Vec3, b: Vec3): Vec3 => vec3(a.x - b.x, a.y - b.y, a.z - b.z);
export const scale = (a: Vec3, s: number): Vec3 => vec3(a.x * s, a.y * s, a.z * s);
export const dot = (a: Vec3, b: Vec3): number => a.x * b.x + a.y * b.y + a.z * b.z;
export const cross = (a: Vec3, b: Vec3): Vec3 =>
  vec3(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x);
export const length = (a: Vec3): number => Math.hypot(a.x, a.y, a.z);
export const lengthXZ = (a: Vec3): number => Math.hypot(a.x, a.z);
export function normalize(a: Vec3): Vec3 {
  const l = length(a);
  return l < 1e-9 ? vec3() : scale(a, 1 / l);
}
export const clamp = (v: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, v));
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
export const lerpVec3 = (a: Vec3, b: Vec3, t: number): Vec3 =>
  vec3(lerp(a.x, b.x, t), lerp(a.y, b.y, t), lerp(a.z, b.z, t));
export const isFiniteVec3 = (a: Vec3): boolean =>
  Number.isFinite(a.x) && Number.isFinite(a.y) && Number.isFinite(a.z);
export const DEG2RAD = Math.PI / 180;

/** Column-major 4x4 matrix (WebGL convention), 16 elements. */
export type Mat4 = number[];
export function mat4Identity(): Mat4 {
  return [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1];
}
export function mat4Multiply(a: Mat4, b: Mat4): Mat4 {
  const out = new Array<number>(16).fill(0);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
    let s = 0;
    for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k];
    out[c * 4 + r] = s;
  }
  return out;
}
export function mat4Perspective(fovYRad: number, aspect: number, near: number, far: number): Mat4 {
  if (!(aspect > 0) || !(near > 0) || !(far > near)) throw new Error("Invalid perspective frustum");
  const f = 1 / Math.tan(fovYRad / 2);
  const m = new Array<number>(16).fill(0);
  m[0] = f / aspect; m[5] = f;
  m[10] = (far + near) / (near - far); m[11] = -1;
  m[14] = (2 * far * near) / (near - far);
  return m;
}
export function mat4LookAt(eye: Vec3, target: Vec3, up: Vec3): Mat4 {
  const z = normalize(sub(eye, target)); // camera looks down -Z
  const x = normalize(cross(up, z));
  const y = cross(z, x);
  return [
    x.x, y.x, z.x, 0,
    x.y, y.y, z.y, 0,
    x.z, y.z, z.z, 0,
    -dot(x, eye), -dot(y, eye), -dot(z, eye), 1,
  ];
}
/** Compose T * Ry * Rx * Rz * S from position, Euler rotation (radians), scale. */
export function mat4Compose(pos: Vec3, rot: Vec3, scl: Vec3): Mat4 {
  const cx = Math.cos(rot.x), sx = Math.sin(rot.x);
  const cy = Math.cos(rot.y), sy = Math.sin(rot.y);
  const cz = Math.cos(rot.z), sz = Math.sin(rot.z);
  const rx: Mat4 = [1,0,0,0, 0,cx,sx,0, 0,-sx,cx,0, 0,0,0,1];
  const ry: Mat4 = [cy,0,-sy,0, 0,1,0,0, sy,0,cy,0, 0,0,0,1];
  const rz: Mat4 = [cz,sz,0,0, -sz,cz,0,0, 0,0,1,0, 0,0,0,1];
  const s: Mat4 = [scl.x,0,0,0, 0,scl.y,0,0, 0,0,scl.z,0, 0,0,0,1];
  const t: Mat4 = [1,0,0,0, 0,1,0,0, 0,0,1,0, pos.x,pos.y,pos.z,1];
  return mat4Multiply(t, mat4Multiply(ry, mat4Multiply(rx, mat4Multiply(rz, s))));
}
export function mat4TransformPoint(m: Mat4, p: Vec3): Vec3 {
  const w = m[3] * p.x + m[7] * p.y + m[11] * p.z + m[15] || 1;
  return vec3(
    (m[0] * p.x + m[4] * p.y + m[8] * p.z + m[12]) / w,
    (m[1] * p.x + m[5] * p.y + m[9] * p.z + m[13]) / w,
    (m[2] * p.x + m[6] * p.y + m[10] * p.z + m[14]) / w,
  );
}

export interface LoopStep { steps: number; alpha: number; droppedSeconds: number }
/**
 * Fixed-timestep loop: simulation advances in fixed steps regardless of
 * frame rate; alpha is the interpolation factor between the last two states.
 * Excess accumulated time beyond maxSteps is dropped (spiral-of-death guard).
 */
export class GameLoop {
  readonly fixedDt: number;
  readonly maxSteps: number;
  private accumulator = 0;
  totalSteps = 0;
  constructor(fixedDt = 1 / 60, maxSteps = 5) {
    if (!(fixedDt > 0) || maxSteps < 1) throw new Error("Invalid GameLoop configuration");
    this.fixedDt = fixedDt;
    this.maxSteps = Math.floor(maxSteps);
  }
  advance(frameDt: number, update: (dt: number) => void): LoopStep {
    if (!Number.isFinite(frameDt) || frameDt < 0) throw new Error("frameDt must be >= 0");
    this.accumulator += frameDt;
    let steps = 0;
    while (this.accumulator >= this.fixedDt && steps < this.maxSteps) {
      update(this.fixedDt);
      this.accumulator -= this.fixedDt;
      steps++;
    }
    let dropped = 0;
    if (this.accumulator >= this.fixedDt) {
      dropped = this.accumulator;
      this.accumulator = 0;
    }
    this.totalSteps += steps;
    return { steps, alpha: this.accumulator / this.fixedDt, droppedSeconds: dropped };
  }
  reset(): void { this.accumulator = 0; this.totalSteps = 0; }
}
