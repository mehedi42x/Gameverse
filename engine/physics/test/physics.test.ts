import { test } from "node:test";
import assert from "node:assert/strict";
import { aabbFromCenterSize, aabbsOverlap, capsuleOverlapsAabb, stepBody, isGrounded } from "../src/index.ts";
import type { PhysicsBody } from "../src/index.ts";
import { vec3 } from "../../core/src/index.ts";

const body = (y: number): PhysicsBody =>
  ({ position: vec3(0, y, 0), velocity: vec3(), radius: 0.35, height: 1.7, grounded: false });

test("AABB and capsule overlap", () => {
  const a = aabbFromCenterSize(vec3(), vec3(2, 2, 2));
  assert.equal(aabbsOverlap(a, aabbFromCenterSize(vec3(1.5,0,0), vec3(2,2,2))), true);
  assert.equal(aabbsOverlap(a, aabbFromCenterSize(vec3(3,0,0), vec3(2,2,2))), false);
  assert.equal(capsuleOverlapsAabb({ position: vec3(0,0,0), radius: 0.35, height: 1.7 },
    aabbFromCenterSize(vec3(0.5,0.5,0), vec3(1,1,1))), true);
  assert.equal(capsuleOverlapsAabb({ position: vec3(0,0,0), radius: 0.35, height: 1.7 },
    aabbFromCenterSize(vec3(3,0.5,0), vec3(1,1,1))), false);
});
test("gravity pulls body to ground plane and grounds it", () => {
  const b = body(3);
  for (let i = 0; i < 120 && !b.grounded; i++) stepBody(b, 1/60, []);
  assert.equal(b.position.y, 0);
  assert.equal(b.grounded, true);
  assert.equal(isGrounded(b, []), true);
});
test("lands on top of a box collider", () => {
  const box = aabbFromCenterSize(vec3(0, 0.5, 0), vec3(4, 1, 4)); // top at y=1
  const b = body(3);
  for (let i = 0; i < 180 && !b.grounded; i++) stepBody(b, 1/60, [box]);
  assert.equal(b.position.y, 1);
  assert.equal(b.grounded, true);
});
test("horizontal movement is blocked by a wall", () => {
  const wall = aabbFromCenterSize(vec3(2, 1, 0), vec3(1, 2, 4)); // min.x = 1.5
  const b = body(0); b.grounded = true;
  for (let i = 0; i < 120; i++) { b.velocity.x = 5; stepBody(b, 1/60, [wall]); }
  assert.ok(b.position.x <= 1.5 - 0.35 + 1e-9, `x=${b.position.x}`);
  assert.ok(b.position.x > 1);
});
