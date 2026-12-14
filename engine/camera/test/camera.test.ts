import { test } from "node:test";
import assert from "node:assert/strict";
import { PerspectiveCamera, ThirdPersonCamera } from "../src/index.ts";
import { mat4TransformPoint, vec3 } from "../../core/src/index.ts";

test("projection maps near plane in front of camera", () => {
  const cam = new PerspectiveCamera(70, 1, 0.1, 100);
  cam.position = vec3(0, 0, 0); cam.target = vec3(0, 0, -1);
  const p = mat4TransformPoint(cam.viewProjectionMatrix(), vec3(0, 0, -1));
  assert.ok(Math.abs(p.x) < 1e-6 && Math.abs(p.y) < 1e-6);
  assert.ok(p.z > -1 && p.z < 1);
  const behind = mat4TransformPoint(cam.viewMatrix(), vec3(0, 0, 5));
  assert.ok(behind.z > 0); // behind camera in view space
});
test("third-person camera orbits, clamps pitch and follows", () => {
  const tp = new ThirdPersonCamera();
  tp.rotate(0, 10);
  assert.ok(tp.pitch <= 1.25);
  tp.pitch = 0; tp.yaw = 0; tp.distance = 7;
  const cam = tp.update(vec3(0, 0, 0), 0);
  assert.ok(Math.abs(cam.position.z - 7) < 1e-6);
  assert.ok(Math.abs(cam.target.y - tp.heightOffset) < 1e-6);
  tp.zoom(100); assert.equal(tp.distance, tp.maxDistance);
});
