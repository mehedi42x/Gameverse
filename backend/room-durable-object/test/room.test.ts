import { test } from "node:test";
import assert from "node:assert/strict";
import { Room, type RoomConnection, type VerifiedIdentity } from "../src/index.ts";
import { decodeMessage, type InputIntent, type ServerMessage } from "../../../engine/networking/src/index.ts";

interface FakeConn extends RoomConnection {
  sent: ServerMessage[];
  closedWith: Array<{ code?: number; reason?: string }>;
}

let connSeq = 0;
function fakeConn(): FakeConn {
  const sent: ServerMessage[] = [];
  const closedWith: FakeConn["closedWith"] = [];
  return {
    id: `conn-${++connSeq}`,
    sent,
    closedWith,
    send(data: string) {
      sent.push(decodeMessage(data) as ServerMessage);
    },
    close(code?: number, reason?: string) {
      closedWith.push({ code, reason });
    },
  };
}

const identity = (n: number): VerifiedIdentity => ({
  userId: `user-${n}`,
  username: `Player${n}`,
  characterType: n % 2 === 0 ? "girl" : "boy",
});

const inputMsg = (patch: Partial<InputIntent> = {}) =>
  JSON.stringify({
    type: "input",
    input: {
      seq: 1, moveX: 0, moveZ: 1, yaw: 0, run: false, jump: false, crouch: false, ...patch,
    },
  });

function makeRoom(options = {}) {
  return new Room({ roomId: "game-1:main", gameId: "game-1", ...options });
}

test("join sends welcome, broadcasts player_joined, identity is server-side", () => {
  const room = makeRoom();
  const a = fakeConn();
  const b = fakeConn();
  const r1 = room.join(identity(1), a, 1000);
  assert.equal(r1.ok, true);
  assert.equal(a.sent[0].type, "welcome");
  room.join(identity(2), b, 1000);
  assert.equal(room.playerCount, 2);
  assert.ok(a.sent.some((m) => m.type === "player_joined"));
  const welcome = b.sent.find((m) => m.type === "welcome");
  assert.ok(welcome && welcome.type === "welcome" && welcome.players.length === 2);
  // Invalid identity rejected.
  const bad = fakeConn();
  const r = room.join({ userId: "", username: "x", characterType: "boy" }, bad, 1000);
  assert.equal(r.ok, false);
  assert.equal(bad.closedWith.length, 1);
});

test("50 players fit, the 51st is rejected as room_full", () => {
  const room = makeRoom();
  for (let i = 1; i <= 50; i++) {
    assert.equal(room.join(identity(i), fakeConn(), 1000).ok, true, `player ${i}`);
  }
  assert.equal(room.playerCount, 50);
  const extra = fakeConn();
  const result = room.join(identity(51), extra, 1000);
  assert.deepEqual(result, { ok: false, reason: "room_full" });
  assert.ok(extra.sent.some((m) => m.type === "error" && m.code === "room_full"));
  assert.equal(extra.closedWith.length, 1);
  // Slots are unique 1..50.
  const slots = room.snapshots().map((p) => p.slot).sort((x, y) => x - y);
  assert.deepEqual(slots, Array.from({ length: 50 }, (_, i) => i + 1));
});

test("server integrates movement at protected speeds; state delta only has changed players", () => {
  const room = makeRoom();
  const a = fakeConn();
  const b = fakeConn();
  room.join(identity(1), a, 0);
  room.join(identity(2), b, 0);
  room.tick(0); // clear the join delta so later deltas show movement only
  const startA = room.getPlayer("user-1")!.position;
  // Walk forward (-Z) for 10 inputs x 100ms = 1s at walk speed 5.
  for (let seq = 1; seq <= 10; seq++) {
    room.handleMessage(a.id, inputMsg({ seq }), seq * 100);
  }
  const after = room.getPlayer("user-1")!;
  assert.ok(Math.abs((startA.z - after.position.z) - 5) < 0.3, `moved ${startA.z - after.position.z}`);
  assert.equal(after.state, "walk");
  // Run is capped at 9 u/s of *server* time even though the client claims
  // dtMs=200 on every 10ms input (within violation tolerance, still clamped).
  const startRun = room.getPlayer("user-1")!.position;
  for (let seq = 11; seq <= 20; seq++) {
    room.handleMessage(a.id, inputMsg({ seq, run: true, dtMs: 200 }), 1000 + (seq - 10) * 10);
  }
  const runDist = Math.abs(room.getPlayer("user-1")!.position.z - startRun.z);
  assert.ok(runDist <= 9 * 0.1 + 0.5, `run moved ${runDist} in 100ms of server time`);

  a.sent.length = 0;
  b.sent.length = 0;
  const { broadcastPlayers } = room.tick(2000);
  assert.equal(broadcastPlayers, 1); // only player 1 changed since the join delta
  const stateForB = b.sent.find((m) => m.type === "state");
  assert.ok(stateForB && stateForB.type === "state");
  assert.equal(stateForB.players.length, 1);
  assert.equal(stateForB.players[0].userId, "user-1");
  // Second tick with no movement broadcasts nothing.
  b.sent.length = 0;
  assert.equal(room.tick(2100).broadcastPlayers, 0);
  assert.equal(b.sent.length, 0);
});

test("teleport claims and bad messages count violations and kick at threshold", () => {
  const room = makeRoom({ violationKickThreshold: 3 });
  const a = fakeConn();
  const b = fakeConn();
  room.join(identity(1), a, 0);
  room.join(identity(2), b, 0);
  for (let seq = 1; seq <= 3; seq++) {
    room.handleMessage(a.id, inputMsg({
      seq, claimedPosition: { x: 500, y: 0, z: 500 },
    }), seq * 100);
  }
  // Kicked: removed, socket closed, peer notified, position never teleported.
  assert.equal(room.getPlayer("user-1"), null);
  assert.equal(a.closedWith.length, 1);
  assert.ok(b.sent.some((m) => m.type === "player_left" && m.userId === "user-1"));

  // Malformed JSON also counts.
  const c = fakeConn();
  room.join(identity(3), c, 0);
  room.handleMessage(c.id, "garbage{", 100);
  room.handleMessage(c.id, JSON.stringify({ type: "state", tick: 1, serverTime: 1, ackSeq: 0, players: [] }), 200);
  assert.equal(room.violationsOf("user-3"), 2);
  assert.ok(c.sent.some((m) => m.type === "error"));
});

test("chat relay, length validation and rate limit", () => {
  const room = makeRoom();
  const a = fakeConn();
  const b = fakeConn();
  room.join(identity(1), a, 0);
  room.join(identity(2), b, 0);
  for (let i = 0; i < 5; i++) {
    room.handleMessage(a.id, JSON.stringify({ type: "chat", text: `msg ${i}` }), 1000 + i * 100);
  }
  const received = b.sent.filter((m) => m.type === "chat_message");
  assert.equal(received.length, 5);
  assert.ok(received[0].type === "chat_message" && received[0].username === "Player1");
  // 6th within 5s is rate limited, not relayed.
  room.handleMessage(a.id, JSON.stringify({ type: "chat", text: "spam" }), 1600);
  assert.equal(b.sent.filter((m) => m.type === "chat_message").length, 5);
  assert.ok(a.sent.some((m) => m.type === "error" && m.code === "chat_rate_limited"));
  // After the window, chat works again.
  room.handleMessage(a.id, JSON.stringify({ type: "chat", text: "later" }), 7000);
  assert.equal(b.sent.filter((m) => m.type === "chat_message").length, 6);
});

test("reconnect with same userId replaces old session and keeps position", () => {
  const room = makeRoom();
  const first = fakeConn();
  room.join(identity(1), first, 0);
  room.handleMessage(first.id, inputMsg({ seq: 1 }), 100);
  const posBefore = room.getPlayer("user-1")!.position;
  const second = fakeConn();
  const result = room.join(identity(1), second, 200);
  assert.equal(result.ok, true);
  assert.ok(result.ok && result.replaced);
  assert.equal(room.playerCount, 1);
  assert.equal(first.closedWith.length, 1);
  assert.deepEqual(room.getPlayer("user-1")!.position, posBefore);
  assert.ok(second.sent.some((m) => m.type === "welcome"));
});

test("heartbeat timeout removes dead connections; empty room closes", () => {
  let emptied = "";
  const room = makeRoom({ heartbeatTimeoutMs: 1000, onEmpty: (id: string) => { emptied = id; } });
  const a = fakeConn();
  const b = fakeConn();
  room.join(identity(1), a, 0);
  room.join(identity(2), b, 0);
  room.handleMessage(b.id, JSON.stringify({ type: "ping", clientTime: 5 }), 900);
  assert.ok(b.sent.some((m) => m.type === "pong"));
  const { removed } = room.tick(1500);
  assert.deepEqual(removed, ["user-1"]);
  assert.equal(a.closedWith.length, 1);
  assert.ok(b.sent.some((m) => m.type === "player_left" && m.userId === "user-1"));
  room.leave(b.id);
  assert.equal(room.playerCount, 0);
  assert.equal(room.closed, true);
  assert.equal(emptied, "game-1:main");
});

test("voice peer diff uses server positions with hysteresis", () => {
  const room = makeRoom();
  room.join(identity(1), fakeConn(), 0);
  room.join(identity(2), fakeConn(), 0);
  // Spawns are ~within a few units: should subscribe.
  const diff = room.voicePeerDiff("user-1", new Set());
  assert.deepEqual(diff.subscribe, ["user-2"]);
  assert.deepEqual(diff.unsubscribe, []);
  // Already subscribed and still near: no change.
  const diff2 = room.voicePeerDiff("user-1", new Set(["user-2", "ghost"]));
  assert.deepEqual(diff2.subscribe, []);
  assert.deepEqual(diff2.unsubscribe, ["ghost"]);
});
