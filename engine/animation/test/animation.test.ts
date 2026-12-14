import { test } from "node:test";
import assert from "node:assert/strict";
import { AnimationStateMachine, stateFromMotion, transitionPath } from "../src/index.ts";

test("state from motion", () => {
  assert.equal(stateFromMotion({ horizontalSpeed: 0, verticalVelocity: 0, grounded: true }), "idle");
  assert.equal(stateFromMotion({ horizontalSpeed: 4, verticalVelocity: 0, grounded: true }), "walk");
  assert.equal(stateFromMotion({ horizontalSpeed: 9, verticalVelocity: 0, grounded: true }), "run");
  assert.equal(stateFromMotion({ horizontalSpeed: 0, verticalVelocity: 5, grounded: false }), "jump");
  assert.equal(stateFromMotion({ horizontalSpeed: 0, verticalVelocity: -5, grounded: false }), "fall");
  assert.equal(stateFromMotion({ horizontalSpeed: 0, verticalVelocity: 0, grounded: true, dead: true }), "death");
});
test("invalid transitions are rejected, valid ones blend", () => {
  const sm = new AnimationStateMachine(0.2);
  assert.equal(sm.transitionTo("land"), false); // idle -> land forbidden
  assert.equal(sm.current, "idle");
  assert.equal(sm.transitionTo("walk"), true);
  sm.update(0.1);
  const w = sm.weights();
  assert.ok(Math.abs((w.idle ?? 0) + (w.walk ?? 0) - 1) < 1e-9);
  assert.ok((w.walk ?? 0) > 0.4 && (w.walk ?? 0) < 0.6);
  sm.update(0.2);
  assert.deepEqual(sm.weights(), { walk: 1 });
});
test("motion updates route through valid paths (death -> respawn -> idle)", () => {
  assert.deepEqual(transitionPath("death", "idle"), ["death", "respawn", "idle"]);
  const sm = new AnimationStateMachine(0.1);
  sm.updateFromMotion({ horizontalSpeed: 0, verticalVelocity: 0, grounded: true, dead: true });
  assert.equal(sm.current, "death");
  sm.update(0.2);
  sm.updateFromMotion({ horizontalSpeed: 0, verticalVelocity: 0, grounded: true });
  assert.equal(sm.current, "respawn");
  sm.update(0.2);
  assert.equal(sm.current, "idle");
});
