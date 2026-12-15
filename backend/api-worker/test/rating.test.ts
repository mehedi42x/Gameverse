import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.ts";
import { hashToken } from "../src/auth.ts";

// Star ratings: auth, published-only, 1-5 validation, upsert, aggregate.

function fakeDb() {
  const users = new Map<string, any>();
  const sessions = new Map<string, string>();
  const games = new Map<string, any>();
  const ratings = new Map<string, any>(); // game|user -> row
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
      if (sql.includes("FROM game_ratings WHERE game_id = ?") && sql.includes("AVG")) {
        const rows = [...ratings.values()].filter((r) => r.game_id === a[0]);
        return {
          rating_avg: rows.length
            ? Math.round((rows.reduce((s, r) => s + r.stars, 0) / rows.length) * 10) / 10
            : null,
          rating_count: rows.length,
        };
      }
      if (sql.includes("SELECT stars FROM game_ratings")) {
        return ratings.get(`${a[0]}|${a[1]}`) ?? null;
      }
      throw new Error("unhandled first: " + sql);
    },
    async all() { return { results: [] }; },
    async run() {
      const a = this.args;
      if (sql.startsWith("INSERT INTO game_ratings")) {
        ratings.set(`${a[0]}|${a[1]}`, { game_id: a[0], user_id: a[1], stars: a[2] });
      } else {
        throw new Error("unhandled run: " + sql);
      }
      return { success: true };
    },
  });
  return {
    users, sessions, games, ratings,
    prepare: (sql: string) => stmt(sql),
    batch: async (stmts: any[]) => { for (const s of stmts) await s.run(); },
  };
}

async function setup() {
  const db = fakeDb();
  for (const id of ["u1", "u2"]) {
    db.users.set(id, { id, email: `${id}@x.com`, username: id,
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

test("rating requires auth, published game, integer 1-5", async () => {
  const { call } = await setup();
  assert.equal((await call(null, "POST", "/api/games/g1/rating", { stars: 5 })).status, 401);
  assert.equal((await call("u1", "POST", "/api/games/g2/rating", { stars: 5 })).status, 404);
  assert.equal((await call("u1", "POST", "/api/games/nope/rating", { stars: 5 })).status, 404);
  for (const stars of [0, 6, 3.5, "5", null]) {
    assert.equal((await call("u1", "POST", "/api/games/g1/rating", { stars })).status, 400);
  }
});

test("rating upserts and aggregate avg/count are correct", async () => {
  const { call, db } = await setup();
  let r = await call("u1", "POST", "/api/games/g1/rating", { stars: 5 });
  assert.equal(r.status, 200);
  assert.deepEqual([r.data.rating_avg, r.data.rating_count, r.data.my_rating], [5, 1, 5]);
  r = await call("u2", "POST", "/api/games/g1/rating", { stars: 4 });
  assert.deepEqual([r.data.rating_avg, r.data.rating_count], [4.5, 2]);
  // Re-rate replaces, does not add a row.
  r = await call("u1", "POST", "/api/games/g1/rating", { stars: 2 });
  assert.deepEqual([r.data.rating_avg, r.data.rating_count, r.data.my_rating], [3, 2, 2]);
  assert.equal(db.ratings.size, 2);
  const g = await call("u1", "GET", "/api/games/g1/rating");
  assert.deepEqual([g.data.rating_avg, g.data.rating_count, g.data.my_rating], [3, 2, 2]);
  const anon = await call(null, "GET", "/api/games/g1/rating");
  assert.deepEqual([anon.data.rating_avg, anon.data.my_rating], [3, null]);
});
