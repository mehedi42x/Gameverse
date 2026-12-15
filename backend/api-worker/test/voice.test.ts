import { test } from "node:test";
import assert from "node:assert/strict";
import worker, { voiceVolumeBand, MAX_VOICE_PAYLOAD_BYTES } from "../src/index.ts";
import { hashToken } from "../src/auth.ts";

// Proximity voice: signaling mailbox + presence. Audio-only WebRTC mesh;
// server relays offer/answer/ice and reports nearby players with
// distance/volume band (hearing 20u, unsubscribe 22u).

function fakeDb() {
  const users = new Map<string, any>();
  const sessions = new Map<string, string>();
  const games = new Map<string, any>();
  const signals: any[] = [];
  const presence = new Map<string, any>();
  const stmt = (sql: string) => ({
    args: [] as any[],
    bind(...a: any[]) { this.args = a; return this; },
    async first() {
      const a = this.args;
      if (sql.includes("FROM sessions")) {
        const uid = sessions.get(a[0] as string);
        return uid ? { ...users.get(uid), avatar_url: null } : null;
      }
      if (sql.includes("SELECT id, status FROM games")) return games.get(a[0]) ?? null;
      if (sql.includes("COUNT(*) AS n FROM voice_signals")) {
        return { n: signals.filter((s) => s.from_user === a[0]).length };
      }
      if (sql.includes("SELECT user_id FROM voice_presence")
          || sql.includes("SELECT x, y, z FROM voice_presence")) {
        return presence.get(`${a[0]}|${a[1]}|${a[2]}`) ?? null;
      }
      throw new Error("unhandled first: " + sql);
    },
    async all() {
      const a = this.args;
      if (sql.includes("FROM voice_signals")) {
        return { results: signals.filter((s) =>
          s.to_user === a[0] && s.game_id === a[1] && s.room_id === a[2]) };
      }
      if (sql.includes("FROM voice_presence p")) {
        return { results: [...presence.values()]
          .filter((p) => p.game_id === a[0] && p.room_id === a[1] && p.user_id !== a[2])
          .map((p) => ({ ...p, username: users.get(p.user_id).username })) };
      }
      return { results: [] };
    },
    async run() {
      const a = this.args;
      if (sql.startsWith("INSERT INTO voice_signals")) {
        signals.push({ id: a[0], game_id: a[1], room_id: a[2], from_user: a[3],
          to_user: a[4], type: a[5], payload: a[6], created_at: "now" });
      } else if (sql.startsWith("DELETE FROM voice_signals WHERE id")) {
        const i = signals.findIndex((s) => s.id === a[0]);
        if (i >= 0) signals.splice(i, 1);
      } else if (sql.includes("DELETE FROM voice_signals WHERE game_id")) {
        for (let i = signals.length - 1; i >= 0; i--) {
          const s = signals[i];
          if (s.game_id === a[0] && s.room_id === a[1]
              && (s.from_user === a[2] || s.to_user === a[3])) signals.splice(i, 1);
        }
      } else if (sql.startsWith("DELETE FROM voice_signals")
          || sql.startsWith("DELETE FROM voice_presence WHERE updated_at")) {
        // expiry cleanup: nothing expired in the fake
      } else if (sql.startsWith("INSERT INTO voice_presence")) {
        presence.set(`${a[0]}|${a[1]}|${a[2]}`, { game_id: a[0], room_id: a[1],
          user_id: a[2], x: a[3], y: a[4], z: a[5], muted: a[6] });
      } else if (sql.startsWith("DELETE FROM voice_presence")) {
        presence.delete(`${a[0]}|${a[1]}|${a[2]}`);
      } else {
        throw new Error("unhandled run: " + sql);
      }
      return { success: true };
    },
  });
  return {
    users, sessions, games, signals, presence,
    prepare: (sql: string) => stmt(sql),
    batch: async (stmts: any[]) => { for (const s of stmts) await s.run(); },
  };
}

async function setup() {
  const db = fakeDb();
  for (const [id, name] of [["u1", "Mehedi"], ["u2", "Rahim"], ["u3", "Far"]] as const) {
    db.users.set(id, { id, email: `${id}@x.com`, username: name,
      password_hash: "x", character_type: "boy", developer_enabled: 0,
      is_admin: 0, suspended_at: null, created_at: "now" });
    db.sessions.set(await hashToken(`token-${id}`), id);
  }
  db.games.set("g1", { id: "g1", status: "published" });
  db.games.set("g2", { id: "g2", status: "draft" });
  const env = { DB: db as any, ALLOWED_ORIGIN: "https://example.com" };
  const call = async (who: string | null, method: string, path: string, body?: unknown) => {
    const res = await worker.fetch(new Request(`https://api.test${path}`, {
      method,
      headers: { "content-type": "application/json",
        ...(who ? { authorization: `Bearer token-${who}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    }), env);
    return { status: res.status, data: await res.json() as any };
  };
  return { db, call };
}

const joinLobby = (call: any, who: string, x = 0) =>
  call(who, "POST", "/api/voice/presence", { gameId: "g1", x, y: 0, z: 0, muted: false });

test("volume bands follow the 20u hearing rule", () => {
  assert.equal(voiceVolumeBand(3), "loud");
  assert.equal(voiceVolumeBand(7), "normal");
  assert.equal(voiceVolumeBand(12), "quiet");
  assert.equal(voiceVolumeBand(18), "very_quiet");
  assert.equal(voiceVolumeBand(21), "silent");
});

test("signal requires auth, published game, valid type and size", async () => {
  const { call } = await setup();
  const offer = { gameId: "g1", roomId: "main", toUser: "u2",
    type: "offer", payload: { sdp: "v=0..." } };
  assert.equal((await call(null, "POST", "/api/voice/signal", offer)).status, 401);
  assert.equal((await call("u1", "POST", "/api/voice/signal",
    { ...offer, gameId: "g2" })).status, 404);
  assert.equal((await call("u1", "POST", "/api/voice/signal",
    { ...offer, type: "video" })).status, 400);
  assert.equal((await call("u1", "POST", "/api/voice/signal",
    { ...offer, toUser: "u1" })).status, 400);
  assert.equal((await call("u1", "POST", "/api/voice/signal",
    { ...offer, payload: { sdp: "x".repeat(MAX_VOICE_PAYLOAD_BYTES) } })).status, 413);
  // Lobby-only: sender/receiver not in lobby yet -> 403.
  assert.equal((await call("u1", "POST", "/api/voice/signal", offer)).status, 403);
  await joinLobby(call, "u1");
  assert.equal((await call("u1", "POST", "/api/voice/signal", offer)).status, 403);
  await joinLobby(call, "u2", 3);
  assert.equal((await call("u1", "POST", "/api/voice/signal", offer)).status, 201);
  // Different room = different lobby.
  assert.equal((await call("u1", "POST", "/api/voice/signal",
    { ...offer, roomId: "other" })).status, 403);
});

test("GET signal delivers once then clears", async () => {
  const { call } = await setup();
  await joinLobby(call, "u1"); await joinLobby(call, "u2", 3);
  await call("u1", "POST", "/api/voice/signal",
    { gameId: "g1", toUser: "u2", type: "offer", payload: { sdp: "a" } });
  await call("u1", "POST", "/api/voice/signal",
    { gameId: "g1", toUser: "u2", type: "ice", payload: { candidate: "c" } });
  const first = await call("u2", "GET", "/api/voice/signal?gameId=g1&roomId=main");
  assert.equal(first.data.signals.length, 2);
  assert.equal(first.data.signals[0].fromUser, "u1");
  assert.equal(first.data.signals[0].payload.sdp, "a");
  const second = await call("u2", "GET", "/api/voice/signal?gameId=g1&roomId=main");
  assert.equal(second.data.signals.length, 0);
});

test("presence nearby: distance, volume, band, 22u cutoff", async () => {
  const { call } = await setup();
  await call("u1", "POST", "/api/voice/presence",
    { gameId: "g1", x: 0, y: 0, z: 0, muted: false });
  await call("u2", "POST", "/api/voice/presence",
    { gameId: "g1", x: 3, y: 0, z: 4, muted: true }); // 5u
  await call("u3", "POST", "/api/voice/presence",
    { gameId: "g1", x: 40, y: 0, z: 0, muted: false }); // out of range
  const r = await call("u1", "GET", "/api/voice/presence?gameId=g1&roomId=main");
  assert.equal(r.data.nearby.length, 1);
  assert.equal(r.data.nearby[0].username, "Rahim");
  assert.equal(r.data.nearby[0].distance, 5);
  assert.equal(r.data.nearby[0].volume, 1);
  assert.equal(r.data.nearby[0].band, "loud");
  assert.equal(r.data.nearby[0].muted, true);
  // No presence yet -> needPresence, empty list (not an error).
  const none = await call("u3", "GET", "/api/voice/presence?gameId=g9&roomId=main");
  assert.equal(none.data.needPresence, true);
});

test("presence validation + leave clears presence and signals", async () => {
  const { db, call } = await setup();
  assert.equal((await call("u1", "POST", "/api/voice/presence",
    { gameId: "g1", x: "a", y: 0, z: 0 })).status, 400);
  await joinLobby(call, "u1"); await joinLobby(call, "u2", 3);
  await call("u1", "POST", "/api/voice/signal",
    { gameId: "g1", toUser: "u2", type: "offer", payload: { sdp: "a" } });
  await call("u1", "DELETE", "/api/voice/presence?gameId=g1&roomId=main");
  assert.equal(db.presence.size, 1); // u2 remains
  assert.equal(db.signals.length, 0);
});
