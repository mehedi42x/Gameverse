import { test } from "node:test";
import assert from "node:assert/strict";
import { InputState, joystickFromOffset, clampJoystick } from "../src/index.ts";

test("keyboard axes and intents", () => {
  const input = new InputState();
  input.keyDown("KeyW"); input.keyDown("KeyD"); input.keyDown("ShiftLeft"); input.keyDown("Space");
  const intent = input.intent();
  assert.ok(Math.abs(Math.hypot(intent.moveX, intent.moveZ) - 1) < 1e-9); // diagonal normalized
  assert.ok(intent.moveX > 0 && intent.moveZ > 0);
  assert.equal(intent.run, true); assert.equal(intent.jump, true); assert.equal(intent.crouch, false);
  assert.equal(input.wasPressed("KeyW"), true);
  input.endFrame();
  assert.equal(input.wasPressed("KeyW"), false);
  input.keyUp("KeyW"); input.keyUp("KeyD");
  assert.equal(input.intent().moveZ, 0);
});
test("joystick math: deadzone, clamp, screen Y", () => {
  assert.deepEqual(joystickFromOffset(2, 2, 50), { x: 0, z: 0, magnitude: 0 });
  const up = joystickFromOffset(0, -100, 50); // drag up = forward
  assert.equal(up.z, 1); assert.equal(up.magnitude, 1);
  const diag = clampJoystick(1, 1);
  assert.ok(Math.abs(Math.hypot(diag.x, diag.z) - 1) < 1e-9);
});
test("injectable event source attach/detach", () => {
  const listeners = new Map<string, Array<(e: never) => void>>();
  const source = {
    addEventListener: (t: string, fn: (e: never) => void) => { listeners.set(t, [...(listeners.get(t) ?? []), fn]); },
    removeEventListener: (t: string, fn: (e: never) => void) => { listeners.set(t, (listeners.get(t) ?? []).filter((f) => f !== fn)); },
  };
  const input = new InputState();
  const detach = input.attach(source);
  for (const fn of listeners.get("keydown") ?? []) fn({ code: "KeyW" } as never);
  assert.equal(input.intent().moveZ, 1);
  detach();
  assert.equal((listeners.get("keydown") ?? []).length, 0);
});
