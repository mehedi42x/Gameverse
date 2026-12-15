import { test } from "node:test";
import assert from "node:assert/strict";
import { RoomCore, encodeMove, decodeMove, encodeSnapshot,
  decodeSnapshot, interestEvery, MOVE_BYTES } from "../src/room.ts";

// Multiplayer Networking 2.0: binary protocol, authoritative
// validation, interest management, in-process load simulation.
// NOTE: simulation only — real 50-player claim needs device/load test.

test("binary movement codec round-trips and rejects malformed", () => {
  const buf = encodeMove({ seq: 42, x: 1.5, y: 2, z: -3.25, rot: 0.7, state: 2 });
  assert.equal(buf.byteLength, MOVE_BYTES); // 24 B vs ~70 B JSON
  const m = decodeMove(buf)!;
  assert.equal(m.seq, 42); assert.ok(Math.abs(m.x - 1.5) < 1e-6);
  assert.equal(decodeMove(new ArrayBuffer(10)), null);
  const bad = new DataView(encodeMove({ seq: 1, x: NaN, y: 0, z: 0, rot: 0, state: 0 }));
  assert.equal(decodeMove(bad.buffer as ArrayBuffer), null);
});

test("capacity is developer-controlled 1-50, slot assignment", () => {
  const solo = new RoomCore(1);
  assert.ok(solo.join("a", "A", "boy"));
  assert.equal(solo.join("b", "B", "girl"), null);
  const big = new RoomCore(999); assert.equal(big.capacity, 50);
  for (let i = 0; i < 50; i++) assert.ok(big.join("u" + i, "U" + i, "boy"));
  assert.equal(big.join("u50", "X", "boy"), null);
  big.leave("u7");
  assert.equal(big.join("new", "N", "girl")!.slot, 7);
});

test("authoritative validation: teleport, speed, stale seq, rate", () => {
  const room = new RoomCore(6);
  room.join("a", "A", "boy", 0, 0, 0, 1000);
  assert.ok(room.applyMove("a", { seq: 1, x: 0, y: 0, z: 0, rot: 0, state: 0 }, 1000).ok);
  // Legit sprint step: 9 u/s * 50ms = 0.45
  assert.ok(room.applyMove("a", { seq: 2, x: 0.45, y: 0, z: 0, rot: 0, state: 2 }, 1050).ok);
  // Teleport cheat: +100 in 50ms -> rejected with correction, state kept
  const cheat = room.applyMove("a", { seq: 3, x: 100, y: 0, z: 0, rot: 0, state: 0 }, 1100);
  assert.equal(cheat.ok, false);
  if (!cheat.ok) { assert.equal(cheat.reason, "teleport_or_speed");
    assert.ok(Math.abs(cheat.correction!.x - 0.45) < 1e-9); }
  assert.equal(room.members.get("a")!.x, 0.45);
  // Stale/replay sequence rejected
  assert.equal(room.applyMove("a", { seq: 2, x: 0.5, y: 0, z: 0, rot: 0, state: 0 }, 1150).ok, false);
  // Unknown player cannot move (identity bound server-side)
  assert.equal(room.applyMove("ghost", { seq: 1, x: 0, y: 0, z: 0, rot: 0, state: 0 }, 1200).ok, false);
  // Flood: >40 packets/sec rate-limited
  let limited = false;
  for (let i = 0; i < 60; i++) {
    const r = room.applyMove("a", { seq: 10 + i, x: 0.45, y: 0, z: 0, rot: 0, state: 0 }, 2000 + i);
    if (!r.ok && r.reason === "rate_limited") limited = true;
  }
  assert.ok(limited);
});

test("interest management tiers reduce far updates", () => {
  assert.equal(interestEvery(10), 1);
  assert.equal(interestEvery(50), 3);
  assert.equal(interestEvery(100), 10);
  assert.equal(interestEvery(500), 20);
  const room = new RoomCore(50);
  room.join("me", "Me", "boy", 0, 0, 0);
  room.join("near", "N", "girl", 5, 0, 0);
  room.join("far", "F", "boy", 500, 0, 0);
  room.advanceTick();
  let snap = decodeSnapshot(room.snapshotFor("me")!)!;
  assert.equal(snap.players.length, 3); // self ack + near + far (first)
  room.advanceTick();
  snap = decodeSnapshot(room.snapshotFor("me")!)!;
  assert.equal(snap.players.length, 2); // far filtered this tick
});

test("chat validation + rate limit", () => {
  const room = new RoomCore(6); room.join("a", "A", "boy");
  assert.deepEqual(room.validateChat("a", " hello\u0007 ", 1000), { ok: true, text: "hello" });
  assert.equal(room.validateChat("a", "spam", 1100).ok, false);
  assert.equal(room.validateChat("ghost", "hi", 2000).ok, false);
});

function loadSim(n: number) {
  const room = new RoomCore(50);
  for (let i = 0; i < n; i++)
    room.join("u" + i, "U" + i, i % 2 ? "girl" : "boy", (i % 10) * 8, 0, Math.floor(i / 10) * 8, 0);
  const seconds = 5, hz = 20;
  let bytesOut = 0;
  for (let t = 0; t < seconds * hz; t++) {
    const now = t * 50;
    for (let i = 0; i < n; i++) {
      const m = room.members.get("u" + i)!;
      room.applyMove("u" + i, { seq: t + 1, x: m.x + 0.2, y: 0, z: m.z, rot: 0, state: 1 }, now);
    }
    room.advanceTick();
    for (let i = 0; i < n; i++) bytesOut += room.snapshotFor("u" + i)!.byteLength;
  }
  return { n, accepted: room.stats.movesAccepted, rejected: room.stats.movesRejected,
    kbPerPlayerSec: Math.round(bytesOut / n / seconds / 102.4) / 10 };
}
test("load simulation 2/10/25/50 clients (in-process, not device)", () => {
  const results = [2, 10, 25, 50].map(loadSim);
  for (const r of results) {
    assert.equal(r.rejected, 0, JSON.stringify(r));
    assert.equal(r.accepted, r.n * 100);
    console.log(`LOAD_SIM n=${r.n} down=${r.kbPerPlayerSec}KB/s/player up=${MOVE_BYTES * 20 / 1024}KB/s`);
  }
  // Interest management keeps 50-player downstream bounded.
  assert.ok(results[3].kbPerPlayerSec < 40, JSON.stringify(results[3]));
});
