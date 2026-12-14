import { test } from "node:test";
import assert from "node:assert/strict";
import { GameLoop, vec3, cross, normalize, mat4Compose, mat4TransformPoint } from "../src/index.ts";

test("vec3 math", () => {
  assert.deepEqual(cross(vec3(1,0,0), vec3(0,1,0)), vec3(0,0,1));
  assert.equal(Math.round(normalize(vec3(3,0,4)).x * 100), 60);
  assert.deepEqual(normalize(vec3()), vec3());
});
test("compose translates and scales", () => {
  const m = mat4Compose(vec3(10,0,0), vec3(), vec3(2,2,2));
  assert.deepEqual(mat4TransformPoint(m, vec3(1,0,0)), vec3(12,0,0));
});
test("fixed timestep loop", () => {
  const loop = new GameLoop(1/60, 5);
  let n = 0;
  assert.equal(loop.advance(1/30, () => n++).steps, 2);
  const r = loop.advance(1, () => n++);
  assert.equal(r.steps, 5);
  assert.ok(r.droppedSeconds > 0.9);
  assert.equal(n, 7);
});
