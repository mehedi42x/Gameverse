import { test } from "node:test";
import assert from "node:assert/strict";
import { CharacterController, CHARACTER_DEFINITIONS, getCharacterDefinition } from "../src/index.ts";
import { neutralIntent } from "../../input/src/index.ts";
import { PLATFORM } from "../../../packages/shared-types/src/index.ts";
import { vec3 } from "../../core/src/index.ts";

function grounded(c: CharacterController): void {
  for (let i = 0; i < 120 && !c.grounded; i++) c.update(1/60, neutralIntent());
}
test("exactly Boy and Girl, frozen protected definitions", () => {
  assert.deepEqual(Object.keys(CHARACTER_DEFINITIONS).sort(), ["boy", "girl"]);
  assert.equal(Object.isFrozen(CHARACTER_DEFINITIONS.boy), true);
  assert.equal(getCharacterDefinition("girl").runSpeed, PLATFORM.maxRunSpeed);
  assert.throws(() => { (CHARACTER_DEFINITIONS.boy as { runSpeed: number }).runSpeed = 999; });
  assert.equal(CHARACTER_DEFINITIONS.boy.runSpeed, PLATFORM.maxRunSpeed);
});
test("walk/run movement respects platform speeds", () => {
  const c = new CharacterController("boy", vec3(0, 0, 0));
  grounded(c);
  const walk = { ...neutralIntent(), moveZ: 1 };
  c.update(1/60, walk);
  assert.ok(Math.abs(c.horizontalSpeed - PLATFORM.maxWalkSpeed) < 1e-9);
  assert.ok(c.position.z < 0); // forward = -Z at yaw 0
  c.update(1/60, { ...walk, run: true });
  assert.ok(Math.abs(c.horizontalSpeed - PLATFORM.maxRunSpeed) < 1e-9);
  c.update(1/60, { ...walk, crouch: true });
  assert.ok(c.horizontalSpeed < PLATFORM.maxWalkSpeed);
  assert.equal(c.crouching, true);
});
test("jump rises then lands; no double jump", () => {
  const c = new CharacterController("girl", vec3(0, 0, 0));
  grounded(c);
  c.update(1/60, { ...neutralIntent(), jump: true });
  assert.ok(c.velocity.y > 0);
  const vyAfterJump = c.velocity.y;
  c.update(1/60, { ...neutralIntent(), jump: true }); // mid-air: must not re-jump
  assert.ok(c.velocity.y < vyAfterJump);
  let maxY = 0;
  for (let i = 0; i < 240 && !c.grounded; i++) { c.update(1/60, neutralIntent()); maxY = Math.max(maxY, c.position.y); }
  assert.ok(maxY > 0.8, `maxY=${maxY}`);
  assert.equal(c.grounded, true);
  assert.equal(c.position.y, 0);
});
test("death stops movement, respawn restores", () => {
  const c = new CharacterController("boy", vec3(0, 0, 0));
  grounded(c); c.kill();
  const before = c.position;
  c.update(1/60, { ...neutralIntent(), moveZ: 1 });
  assert.deepEqual(c.position, before);
  c.respawn(vec3(5, 0, 5));
  assert.equal(c.dead, false);
  assert.deepEqual(c.position, vec3(5, 0, 5));
});
