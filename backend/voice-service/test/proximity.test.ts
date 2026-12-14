import { test } from "node:test";
import assert from "node:assert/strict";
import {
  computeSubscriptions, pairKey, ProximityManager, type PlayerPosition,
} from "../src/proximity.ts";

const at = (userId: string, x: number, voiceEnabled = true): PlayerPosition => ({
  userId, position: { x, y: 0, z: 0 }, voiceEnabled,
});

test("subscribe diffs with volume bands", () => {
  const players = [at("me", 0), at("near", 3), at("mid", 8), at("far", 12), at("gone", 30)];
  const diffs = computeSubscriptions(players, new Map());
  const me = diffs.get("me")!;
  assert.deepEqual(me.subscribe.map((s) => s.speakerId), ["near", "mid", "far"]);
  assert.deepEqual(me.subscribe.map((s) => s.volume), [1, 0.7, 0.4]);
  assert.deepEqual(me.unsubscribe, []);
  // Deterministic listener order.
  assert.deepEqual([...diffs.keys()], ["far", "gone", "me", "mid", "near"]);
});

test("hysteresis: stays subscribed at 20, drops beyond 22, no re-subscribe at 20", () => {
  const mgr = new ProximityManager();
  let diff = mgr.update([at("me", 0), at("you", 10)]).get("me")!;
  assert.deepEqual(diff.subscribe.map((s) => s.speakerId), ["you"]);

  diff = mgr.update([at("me", 0), at("you", 21)]).get("me")!;
  assert.deepEqual(diff.unsubscribe, []); // hysteresis band keeps subscription
  assert.equal(diff.active[0].volume, 0); // but silent beyond hearing distance 20

  diff = mgr.update([at("me", 0), at("you", 23)]).get("me")!;
  assert.deepEqual(diff.unsubscribe, ["you"]);
  assert.deepEqual(diff.active, []);

  diff = mgr.update([at("me", 0), at("you", 20)]).get("me")!;
  assert.deepEqual(diff.subscribe, []); // 20 > subscribe threshold 18
  diff = mgr.update([at("me", 0), at("you", 18)]).get("me")!;
  assert.deepEqual(diff.subscribe.map((s) => s.speakerId), ["you"]);
});

test("per-listener cap keeps nearest N in a crowded room", () => {
  const players = [at("me", 0)];
  for (let i = 1; i <= 30; i++) players.push(at(`p${String(i).padStart(2, "0")}`, i * 0.5));
  const me = computeSubscriptions(players, new Map(), { cap: 12 }).get("me")!;
  assert.equal(me.active.length, 12);
  assert.equal(me.active[0].speakerId, "p01");
  assert.equal(me.active[11].speakerId, "p12");
});

test("blocked (either direction) and muted pairs are excluded", () => {
  const players = [at("me", 0), at("a", 2), at("b", 3), at("c", 4), at("d", 5, false)];
  const me = computeSubscriptions(players, new Map(), {
    blocked: new Set([pairKey("me", "a"), pairKey("b", "me")]),
    muted: new Set([pairKey("me", "c")]),
  }).get("me")!;
  assert.deepEqual(me.active, []); // a blocked by me, b blocked me, c muted, d voice off
});

test("leaving player is unsubscribed; removePlayer cleans state", () => {
  const mgr = new ProximityManager();
  mgr.update([at("me", 0), at("you", 5)]);
  const diff = mgr.update([at("me", 0)]).get("me")!;
  assert.deepEqual(diff.unsubscribe, ["you"]);
  mgr.update([at("me", 0), at("you", 5)]);
  mgr.removePlayer("you");
  assert.deepEqual(mgr.activeFor("me"), []);
});
