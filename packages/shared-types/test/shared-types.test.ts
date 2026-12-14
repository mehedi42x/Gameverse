import { test } from "node:test";
import assert from "node:assert/strict";
import {
  validateUsername, validateEmail, validatePassword, validateManifest,
  proximityVolume, shouldSubscribeVoice, validateMovement,
  isValidCharacterTransition, validateChatMessage,
} from "../src/index.ts";

test("username/email/password validation", () => {
  assert.equal(validateUsername("Mehedi_42"), null);
  assert.ok(validateUsername("1bad"));
  assert.ok(validateUsername("ab"));
  assert.equal(validateEmail("a@b.com"), null);
  assert.ok(validateEmail("not-an-email"));
  assert.equal(validatePassword("Str0ngPassw0rd"), null);
  assert.ok(validatePassword("weak"));
  assert.ok(validatePassword("alllowercase1"));
});

test("manifest validation rejects protected character replacement", () => {
  const good = {
    formatVersion: 1, gameId: "g1", developerId: "u1", version: "1.0.0",
    engineCompatibility: ">=0.1.0", entryScene: "scenes/main.json",
    maxPlayers: 20, gameMode: "adventure", permissions: [], assets: ["scenes/main.json"],
  };
  assert.deepEqual(validateManifest(good), []);
  const evil = { ...good, assets: ["character/boy.glb"] };
  assert.ok(validateManifest(evil).some((p) => p.includes("Protected")));
  assert.ok(validateManifest({ ...good, maxPlayers: 51 }).length > 0);
  assert.ok(validateManifest({ ...good, assets: ["../secret"] }).length > 0);
});

test("proximity voice volume and hysteresis", () => {
  assert.equal(proximityVolume(3), 1);
  assert.equal(proximityVolume(8), 0.7);
  assert.equal(proximityVolume(12), 0.4);
  assert.equal(proximityVolume(19), 0.15);
  assert.equal(proximityVolume(21), 0);
  assert.equal(shouldSubscribeVoice(17, false), true);
  assert.equal(shouldSubscribeVoice(20, false), false);
  assert.equal(shouldSubscribeVoice(20, true), true); // hysteresis band
  assert.equal(shouldSubscribeVoice(23, true), false);
});

test("server movement validation catches teleport and speed hacks", () => {
  const a = { x: 0, y: 0, z: 0 };
  assert.equal(validateMovement(a, { x: 4, y: 0, z: 0 }, 1, "walk").ok, true);
  assert.equal(validateMovement(a, { x: 8, y: 0, z: 0 }, 1, "run").ok, true);
  assert.equal(validateMovement(a, { x: 30, y: 0, z: 0 }, 1, "run").reason, "teleport");
  assert.equal(validateMovement(a, { x: 8, y: 0, z: 0 }, 1, "walk").ok, false);
  assert.equal(validateMovement(a, { x: Number.NaN, y: 0, z: 0 }, 1, "walk").reason, "invalid");
});

test("character state machine transitions", () => {
  assert.equal(isValidCharacterTransition("idle", "walk"), true);
  assert.equal(isValidCharacterTransition("jump", "fall"), true);
  assert.equal(isValidCharacterTransition("death", "respawn"), true);
  assert.equal(isValidCharacterTransition("death", "run"), false);
  assert.equal(isValidCharacterTransition("idle", "respawn"), false);
});

test("chat validation", () => {
  assert.equal(validateChatMessage("hello room"), null);
  assert.ok(validateChatMessage("   "));
  assert.ok(validateChatMessage("x".repeat(301)));
});
