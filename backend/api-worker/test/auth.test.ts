import { test } from "node:test";
import assert from "node:assert/strict";
import { hashPassword, verifyPassword, newSessionToken, hashToken } from "../src/auth.ts";

test("password hashing round-trip, wrong password rejected", async () => {
  const stored = await hashPassword("Str0ngPassw0rd");
  assert.ok(stored.startsWith("pbkdf2-sha256$"));
  assert.ok(!stored.includes("Str0ngPassw0rd"));
  assert.equal(await verifyPassword("Str0ngPassw0rd", stored), true);
  assert.equal(await verifyPassword("WrongPassw0rd1", stored), false);
  assert.equal(await verifyPassword("Str0ngPassw0rd", "garbage"), false);
  // Same password hashes differently each time (random salt).
  assert.notEqual(await hashPassword("Str0ngPassw0rd"), stored);
});

test("session tokens are random and only hashes are stored", async () => {
  const a = newSessionToken();
  const b = newSessionToken();
  assert.notEqual(a, b);
  assert.equal(a.length, 64);
  const h = await hashToken(a);
  assert.notEqual(h, a);
  assert.equal(h, await hashToken(a));
});
