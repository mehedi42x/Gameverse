import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.ts";
import { hashToken } from "../src/auth.ts";

// Multiplayer lobbies: lobby size is developer-controlled (1-50),
// read from scene farming.multiplayer.maxPlayers, else manifest
// maxPlayers, else games.max_players. FarmVerse setting = 6:
// fullest-first join (20 => 6/6/6/2), merge/rebalance when players
// leave (4+2 -> 6), expiry frees slot. Also capacity 1 / 12 / 50.

function fakeDb() {
  const users = new Map<string, any>();
  const sessions = new Map<string, string>();
  const games = new Map<string, any>();
  const lobbies: any[] = [];
  const members = new Map<string, any>(); // game|user -> row
  const stmt = (sql: string) => ({
    args: [] as any[],
    bind(...a: any[]) { this.args = a; return this; },
    async first() {
      const a = this.args;
      if (sql.includes("FROM sessions")) {
        const uid = sessions.get(a[0] as string);
        return uid ? { ...users.get(uid), avatar_url: null } : null;
      }
      if (sql.includes("g.max_players")) {
        const g = games.get(a[0]);
        return g ? { id: g.id, status: g.status,
          max_players: g.max_players ?? 20,
          scene_json: g.scene_json ?? null,
          manifest_json: g.manifest_json ?? null } : null;
      }
      if (sql.includes("SELECT id, status FROM games")) return games.get(a[0]) ?? null;
      throw new Error("unhandled first: " + sql);
    },
    async all() {
      const a = this.args;
      if (sql.includes("FROM room_invites")) return { results: [] };
      if (sql.includes("FROM lobby_members")) {
        return { results: [...members.values()]
          .filter((m) => m.game_id === a[0])
          .sort((x, y) => x.lobby_id.localeCompare(y.lobby_id) || x.slot - y.slot)
          .map((m) => ({ ...m })) };
      }
      if (sql.includes("FROM game_lobbies")) {
        return { results: lobbies.filter((l) => l.game_id === a[0])
          .map((l) => ({ id: l.id })) };
      }
      throw new Error("unhandled all: " + sql);
    },
    async run() {
      const a = this.args;
      if (sql.startsWith("DELETE FROM lobby_members WHERE game_id = ? AND last_seen")) {
        for (const [k, m] of members) {
          if (m.game_id === a[0] && m.last_seen < (a[1] as number)) members.delete(k);
        }
      } else if (sql.startsWith("DELETE FROM lobby_members")) {
        members.delete(`${a[0]}|${a[1]}`);
      } else if (sql.startsWith("INSERT INTO game_lobbies")) {
        lobbies.push({ id: a[0], game_id: a[1] });
      } else if (sql.startsWith("INSERT INTO lobby_members")) {
        members.set(`${a[0]}|${a[2]}`, {
          game_id: a[0], lobby_id: a[1], user_id: a[2], slot: a[3],
          username: a[4], character: a[5], x: a[6], y: a[7], z: a[8],
          rot: a[9], last_seen: a[10],
        });
      } else if (sql.includes("UPDATE lobby_members SET lobby_id")) {
        const m = members.get(`${a[2]}|${a[3]}`);
        if (m) { m.lobby_id = a[0]; m.slot = a[1]; }
      } else if (sql.includes("UPDATE lobby_members SET x")) {
        const m = members.get(`${a[a.length - 2]}|${a[a.length - 1]}`);
        if (m) {
          m.x = a[0]; m.y = a[1]; m.z = a[2]; m.rot = a[3];
          m.character = a[4];
          m.last_seen = sql.includes("username") ? a[6] : a[5];
          if (sql.includes("username")) m.username = a[5];
        }
      } else {
        throw new Error("unhandled run: " + sql);
      }
      return { success: true };
    },
  });
  return {
    users, sessions, games, lobbies, members,
    prepare: (sql: string) => stmt(sql),
    batch: async (stmts: any[]) => { for (const s of stmts) await s.run(); },
  };
}

async function setup(n = 20, gameOver: Record<string, unknown> = {}) {
  const db = fakeDb();
  for (let i = 1; i <= n; i++) {
    const id = `u${i}`;
    db.users.set(id, { id, email: `${id}@x.com`, username: `Player${i}`,
      password_hash: "x", character_type: i % 2 ? "boy" : "girl",
      developer_enabled: 0, is_admin: 0, suspended_at: null, created_at: "now" });
    db.sessions.set(await hashToken(`token-${id}`), id);
  }
  // Developer setting for g1 defaults to 6 (like FarmVerse's 6 lands).
  db.games.set("g1", { id: "g1", status: "published", max_players: 6,
    ...gameOver });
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
  const join = (who: string) =>
    call(who, "POST", "/api/games/g1/lobby/join", { x: 1, y: 0, z: 2, rot: 0.5 });
  const sizes = () => {
    const by = new Map<string, number>();
    for (const m of db.members.values()) by.set(m.lobby_id, (by.get(m.lobby_id) ?? 0) + 1);
    return [...by.values()].sort((a, b) => b - a);
  };
  return { db, call, join, sizes };
}

test("lobby requires auth + published game; heartbeat before join 409", async () => {
  const { call } = await setup(2);
  assert.equal((await call(null, "POST", "/api/games/g1/lobby/join", {})).status, 401);
  assert.equal((await call("u1", "POST", "/api/games/g2/lobby/join", {})).status, 404);
  assert.equal((await call("u1", "POST", "/api/games/g1/lobby/heartbeat", {})).status, 409);
  assert.equal((await call("u1", "GET", "/api/games/g1/lobby/members")).status, 404);
});

test("20 players fill lobbies 6/6/6/2 with slots 0-5", async () => {
  const { db, join, sizes } = await setup(20);
  let last: any;
  for (let i = 1; i <= 20; i++) {
    const r = await join(`u${i}`);
    assert.equal(r.status, 200);
    assert.equal(r.data.capacity, 6);
    assert.ok(r.data.slot >= 0 && r.data.slot <= 5);
    last = r.data;
  }
  assert.deepEqual(sizes(), [6, 6, 6, 2]);
  assert.equal(last.members.length, 2);
  // No duplicate slot inside a lobby.
  const seen = new Set<string>();
  for (const m of db.members.values()) {
    const k = `${m.lobby_id}|${m.slot}`;
    assert.ok(!seen.has(k), k);
    seen.add(k);
  }
  // Rejoin is idempotent (same lobby/slot, no extra member).
  const again = await join("u1");
  assert.equal(db.members.size, 20);
  assert.equal(again.data.members.length, 6);
});

test("two leaving a full lobby are refilled from the small lobby (4+2 -> 6)", async () => {
  const { db, call, join, sizes } = await setup(20);
  for (let i = 1; i <= 20; i++) await join(`u${i}`);
  assert.deepEqual(sizes(), [6, 6, 6, 2]);
  const smallLobbyMembers = [...db.members.values()]
    .filter((m) => [...db.members.values()]
      .filter((x) => x.lobby_id === m.lobby_id).length === 2)
    .map((m) => m.user_id);
  // Two players leave a full (6) lobby.
  await call("u1", "POST", "/api/games/g1/lobby/leave", {});
  await call("u2", "POST", "/api/games/g1/lobby/leave", {});
  assert.deepEqual(sizes(), [6, 6, 6]);
  // The two from the small lobby moved in, keeping identity/land save.
  const movedLobby = db.members.get(`g1|${smallLobbyMembers[0]}`).lobby_id;
  assert.equal(db.members.get(`g1|${smallLobbyMembers[1]}`).lobby_id, movedLobby);
  const st = await call(smallLobbyMembers[0], "GET", "/api/games/g1/lobby/members");
  assert.equal(st.data.members.length, 6);
});

test("new player joins the lobby with space directly; expiry frees slot", async () => {
  const { db, call, join, sizes } = await setup(8);
  for (let i = 1; i <= 7; i++) await join(`u${i}`);
  assert.deepEqual(sizes(), [6, 1]);
  await call("u1", "POST", "/api/games/g1/lobby/leave", {});
  // 5+1 merges to 6 on leave-rebalance.
  assert.deepEqual(sizes(), [6]);
  const r = await join("u8");
  assert.equal(r.data.members.length, 1); // new lobby (full one untouched)
  // Expire u8's presence: next join cleans it and reuses space.
  db.members.get("g1|u8").last_seen = Date.now() - 60_000;
  const hb = await call("u2", "POST", "/api/games/g1/lobby/heartbeat",
    { x: 9, y: 0, z: 9, rot: 1 });
  assert.equal(hb.status, 200);
  assert.ok(!db.members.has("g1|u8"));
  assert.equal(hb.data.members.find((m: any) => m.userId === "u2").x, 9);
});

test("developer capacity 1: solo lobbies, slot always 0", async () => {
  const { join, sizes } = await setup(3, { max_players: 1 });
  for (let i = 1; i <= 3; i++) {
    const r = await join(`u${i}`);
    assert.equal(r.data.capacity, 1);
    assert.equal(r.data.slot, 0);
    assert.equal(r.data.members.length, 1);
  }
  assert.deepEqual(sizes(), [1, 1, 1]);
});

test("developer capacity 12: 20 players => 12/8, merge refills", async () => {
  const { call, join, sizes } = await setup(20, { max_players: 12 });
  let last: any;
  for (let i = 1; i <= 20; i++) { last = (await join(`u${i}`)).data; }
  assert.equal(last.capacity, 12);
  assert.ok(last.slot >= 0 && last.slot <= 11);
  assert.deepEqual(sizes(), [12, 8]);
  // Each leave from the full lobby is refilled from the smaller
  // lobby: 12/8 -> 12/7 -> ... -> 12/4 after 4 leaves.
  for (const u of ["u1", "u2", "u3", "u4"])
    await call(u, "POST", "/api/games/g1/lobby/leave", {});
  assert.deepEqual(sizes(), [12, 4]);
});

test("developer capacity 12 merge: 11+1 -> 12 when one leaves", async () => {
  const { call, join, sizes } = await setup(13, { max_players: 12 });
  for (let i = 1; i <= 13; i++) await join(`u${i}`);
  assert.deepEqual(sizes(), [12, 1]);
  await call("u1", "POST", "/api/games/g1/lobby/leave", {});
  assert.deepEqual(sizes(), [12]);
});

test("developer capacity 50: 55 players => 50/5, slots 0-49", async () => {
  const { db, join, sizes } = await setup(55, { max_players: 50 });
  let last: any;
  for (let i = 1; i <= 55; i++) { last = (await join(`u${i}`)).data; }
  assert.equal(last.capacity, 50);
  assert.deepEqual(sizes(), [50, 5]);
  const slots = [...db.members.values()].map((m) => m.slot);
  assert.equal(Math.max(...slots), 49);
});

test("scene declaration wins over games.max_players (FarmVerse 6)", async () => {
  const scene = JSON.stringify({ farming: { multiplayer:
    { enabled: true, maxPlayers: 6, lands: 6 } } });
  const { join, sizes } = await setup(8,
    { max_players: 20, scene_json: scene });
  const r = await join("u1");
  assert.equal(r.data.capacity, 6);
  for (let i = 2; i <= 8; i++) await join(`u${i}`);
  assert.deepEqual(sizes(), [6, 2]);
});

test("manifest maxPlayers wins over games; oversize clamps to 50", async () => {
  const a = await setup(2, { max_players: 20,
    manifest_json: JSON.stringify({ maxPlayers: 12 }) });
  assert.equal((await a.join("u1")).data.capacity, 12);
  const b = await setup(2, { max_players: 999 });
  assert.equal((await b.join("u1")).data.capacity, 50);
  const c = await setup(2, { max_players: 0 });
  assert.equal((await c.join("u1")).data.capacity, 1);
});
