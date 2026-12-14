import { test } from "node:test";
import assert from "node:assert/strict";
import {
  encodeMessage, decodeMessage, ProtocolError,
  encodeInputBinary, decodeInputBinary,
  encodeStateDeltaBinary, decodeStateDeltaBinary,
  INPUT_FRAME_BYTES, STATE_HEADER_BYTES, STATE_PLAYER_BYTES,
  isNewerSeq, SequenceTracker, applyInputMovement,
  ClientPredictor, InterpolationBuffer, type InputIntent,
} from "../src/index.ts";

const input = (patch: Partial<InputIntent> = {}): InputIntent => ({
  seq: 7, moveX: 0.5, moveZ: 1, yaw: 0.25, run: true, jump: false, crouch: false, dtMs: 50, ...patch,
});

test("JSON codec round-trips every message type", () => {
  const player = {
    userId: "u1", slot: 1, username: "Mehedi", characterType: "boy" as const,
    position: { x: 1, y: 0, z: -2 }, yaw: 0.5, state: "run" as const, lastSeq: 7,
  };
  const messages = [
    { type: "join", ticket: "abc.def" },
    { type: "input", input: input() },
    { type: "chat", text: "hello room" },
    { type: "ping", clientTime: 123 },
    { type: "leave" },
    { type: "welcome", roomId: "g1:main", serverTime: 1000, tickRate: 20, self: player, players: [player] },
    { type: "state", tick: 42, serverTime: 1000, ackSeq: 7, players: [player] },
    { type: "player_joined", player },
    { type: "player_left", userId: "u1" },
    { type: "chat_message", userId: "u1", username: "Mehedi", characterType: "boy", text: "hi", at: 1000 },
    { type: "pong", clientTime: 123, serverTime: 1000 },
    { type: "error", code: "room_full", message: "Room is full" },
  ] as const;
  for (const m of messages) {
    assert.deepEqual(decodeMessage(encodeMessage(m as never)), m);
  }
});

test("JSON codec rejects unknown/invalid messages", () => {
  const bad: unknown[] = [
    "not json",
    JSON.stringify({ type: "teleport_me", x: 999 }),
    JSON.stringify({ type: "input", input: input({ moveX: 5 }) }),
    JSON.stringify({ type: "input", input: input({ seq: -1 }) }),
    JSON.stringify({ type: "input", input: { ...input(), run: "yes" } }),
    JSON.stringify({ type: "chat", text: "x".repeat(301) }),
    JSON.stringify({ type: "chat", text: "   " }),
    JSON.stringify({ type: "state", tick: 1, serverTime: 1, ackSeq: 0, players: [{ userId: "u" }] }),
    JSON.stringify({ type: "player_joined", player: { userId: "u1", slot: 99, username: "x", characterType: "robot", position: { x: 0, y: 0, z: 0 }, yaw: 0, state: "idle", lastSeq: 0 } }),
    JSON.stringify([1, 2, 3]),
    JSON.stringify(null),
  ];
  for (const b of bad) {
    assert.throws(() => decodeMessage(b as string), ProtocolError, String(b).slice(0, 60));
  }
});

test("binary input codec round-trips and is compact", () => {
  const frame = encodeInputBinary(input());
  assert.equal(frame.byteLength, INPUT_FRAME_BYTES);
  const back = decodeInputBinary(frame);
  assert.equal(back.seq, 7);
  assert.equal(back.run, true);
  assert.equal(back.jump, false);
  assert.ok(Math.abs(back.moveX - 0.5) < 0.01);
  assert.ok(Math.abs(back.moveZ - 1) < 0.01);
  assert.ok(Math.abs(back.yaw - 0.25) < 0.0001);
  assert.throws(() => decodeInputBinary(new Uint8Array(4)), ProtocolError);
  const wrongKind = encodeStateDeltaBinary({ tick: 1, ackSeq: 0, players: [] });
  assert.throws(() => decodeInputBinary(wrongKind), ProtocolError);
});

test("binary state delta round-trips 50 players compactly", () => {
  const players = Array.from({ length: 50 }, (_, i) => ({
    slot: i + 1,
    state: "run" as const,
    lastSeq: 100 + i,
    position: { x: i * 1.5, y: 0, z: -i },
    yaw: i / 10,
  }));
  const frame = encodeStateDeltaBinary({ tick: 999, ackSeq: 123, players });
  assert.equal(frame.byteLength, STATE_HEADER_BYTES + 50 * STATE_PLAYER_BYTES);
  const back = decodeStateDeltaBinary(frame);
  assert.equal(back.tick, 999);
  assert.equal(back.ackSeq, 123);
  assert.equal(back.players.length, 50);
  assert.equal(back.players[49].slot, 50);
  assert.ok(Math.abs(back.players[10].position.x - 15) < 0.001);
  assert.throws(() => decodeStateDeltaBinary(frame.subarray(0, frame.length - 1)), ProtocolError);
});

test("sequence numbers handle wraparound and replays", () => {
  assert.equal(isNewerSeq(2, 1), true);
  assert.equal(isNewerSeq(1, 1), false);
  assert.equal(isNewerSeq(0, 0xffffffff), true);
  assert.equal(isNewerSeq(0xfffffffe, 0xffffffff), false);
  const tracker = new SequenceTracker();
  assert.equal(tracker.accept(10), true);
  assert.equal(tracker.accept(10), false); // replay
  assert.equal(tracker.accept(9), false); // stale
  assert.equal(tracker.accept(11), true);
  assert.equal(tracker.lastSeq, 11);
});

test("movement integration respects protected speeds and yaw", () => {
  const start = { x: 0, y: 0, z: 0 };
  // Forward at yaw 0 is -Z, walk speed 5 => 0.5 units in 100ms.
  const walked = applyInputMovement(start, input({ moveX: 0, moveZ: 1, yaw: 0, run: false }), 0.1);
  assert.ok(Math.abs(walked.z + 0.5) < 1e-9);
  assert.equal(walked.x, 0);
  // Diagonal run cannot exceed run speed 9.
  const diag = applyInputMovement(start, input({ moveX: 1, moveZ: 1, yaw: 0, run: true }), 1);
  assert.ok(Math.hypot(diag.x, diag.z) <= 9 * 0.25 + 1e-9); // dt clamped to 250ms
  // Crouch is slower than walk.
  const crouched = applyInputMovement(start, input({ moveX: 0, moveZ: 1, yaw: 0, run: true, crouch: true }), 0.1);
  assert.ok(Math.abs(crouched.z + 0.25) < 1e-9);
});

test("prediction + reconciliation replays unacked inputs", () => {
  const predictor = new ClientPredictor({ x: 0, y: 0, z: 0 });
  const fwd = (seq: number) => input({ seq, moveX: 0, moveZ: 1, yaw: 0, run: false });
  predictor.applyLocal(fwd(1), 0.1);
  predictor.applyLocal(fwd(2), 0.1);
  predictor.applyLocal(fwd(3), 0.1);
  assert.ok(Math.abs(predictor.position.z + 1.5) < 1e-9);
  // Server only acked seq 1 and says we were actually at z=-0.4 (slight correction).
  const corrected = predictor.reconcile({ x: 0, y: 0, z: -0.4 }, 1);
  assert.equal(predictor.pendingCount, 2);
  assert.ok(Math.abs(corrected.z + 1.4) < 1e-9);
  // Full ack clears pending.
  predictor.reconcile({ x: 0, y: 0, z: -1.4 }, 3);
  assert.equal(predictor.pendingCount, 0);
});

test("interpolation samples between snapshots and holds the last", () => {
  const buf = new InterpolationBuffer();
  buf.push("u1", { position: { x: 0, y: 0, z: 0 }, yaw: 0, state: "walk" }, 1000);
  buf.push("u1", { position: { x: 10, y: 0, z: 0 }, yaw: Math.PI / 2, state: "run" }, 2000);
  const mid = buf.sample("u1", 1500);
  assert.ok(mid);
  assert.equal(mid.position.x, 5);
  assert.ok(Math.abs(mid.yaw - Math.PI / 4) < 1e-9);
  assert.equal(mid.state, "run");
  assert.equal(buf.sample("u1", 500)?.position.x, 0);
  assert.equal(buf.sample("u1", 9999)?.position.x, 10); // hold, no extrapolation
  assert.equal(buf.sample("nobody", 1500), null);
  // Stale snapshot ignored.
  buf.push("u1", { position: { x: -99, y: 0, z: 0 }, yaw: 0, state: "idle" }, 1500);
  assert.equal(buf.sample("u1", 9999)?.position.x, 10);
});
