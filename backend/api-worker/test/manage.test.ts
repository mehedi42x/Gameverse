import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.ts";
import { hashToken } from "../src/auth.ts";

// Minimal in-memory D1 fake covering exactly the SQL the manage routes use.
function fakeDb() {
  const users = new Map<string, any>();
  const sessions = new Map<string, string>();
  const games = new Map<string, any>();
  const versions = new Map<string, any>();
  let economyRows = 0; // simulated ledger/history rows blocking delete
  const stmt = (sql: string) => ({
    args: [] as any[],
    bind(...a: any[]) { this.args = a; return this; },
    async first() {
      const a = this.args;
      if (sql.includes("FROM sessions")) {
        const uid = sessions.get(a[0] as string);
        return uid ? { ...users.get(uid), avatar_url: null } : null;
      }
      if (sql.includes("AS current_version")) {
        const g = games.get(a[0]);
        if (!g) return null;
        const v = g.current_version_id ? versions.get(g.current_version_id) : null;
        return { ...g, current_version: v?.version ?? null };
      }
      if (sql.includes("SELECT * FROM games WHERE id")) return games.get(a[0]) ?? null;
      if (sql.includes("FROM game_versions WHERE id")) return versions.get(a[0]) ?? null;
      if (sql.includes("game_coin_ledger")) return { n: economyRows };
      throw new Error("unhandled first: " + sql);
    },
    async all() { throw new Error("unhandled all: " + sql); },
    async run() {
      const a = this.args;
      if (sql.startsWith("UPDATE games SET") && sql.includes("status = 'draft'")) {
        games.get(a[0]).status = "draft";
      } else if (sql.startsWith("UPDATE games SET status = 'published'")) {
        if (sql.includes("current_version_id")) {
          const g = games.get(a[2]); g.status = "published";
          g.current_version_id = a[0];
          if (a[1] !== null && a[1] !== undefined) g.max_players = a[1];
        } else games.get(a[0]).status = "published";
      } else if (sql.startsWith("UPDATE games SET")) {
        // PATCH: parse "col = ?" assignments in order.
        const g = games.get(a[a.length - 1]);
        const cols = [...sql.matchAll(/(\w+) = \?/g)].map((m) => m[1]);
        cols.forEach((c, i) => { g[c] = a[i]; });
      } else if (sql.includes("status = 'superseded'")) {
        for (const v of versions.values()) {
          if (v.game_id === a[0] && v.status === "published" && v.id !== a[1]) v.status = "superseded";
        }
      } else if (sql.includes("SET status = 'published', published_at")) {
        versions.get(a[0]).status = "published";
      } else if (sql.startsWith("DELETE FROM game_versions")) {
        for (const [id, v] of versions) if (v.game_id === a[0]) versions.delete(id);
      } else if (sql.startsWith("DELETE FROM games")) {
        games.delete(a[0]);
      } else {
        throw new Error("unhandled run: " + sql);
      }
      return { success: true };
    },
  });
  return {
    users, sessions, games, versions,
    setEconomyRows(n: number) { economyRows = n; },
    prepare: (sql: string) => stmt(sql),
    batch: async (stmts: any[]) => { for (const s of stmts) await s.run(); },
  };
}

async function setup() {
  const db = fakeDb();
  const mkUser = async (id: string, username: string) => {
    db.users.set(id, { id, email: `${username}@x.com`, username, password_hash: "x",
      character_type: "boy", developer_enabled: 1, is_admin: 0,
      suspended_at: null, created_at: "now" });
    const token = `token-${id}`;
    db.sessions.set(await hashToken(token), id);
    return token;
  };
  const owner = await mkUser("u1", "owner");
  const other = await mkUser("u2", "other");
  db.versions.set("v1", { id: "v1", game_id: "g1", version: "3.0.0", status: "published" });
  db.games.set("g1", { id: "g1", developer_id: "u1", title: "Sky Parkour",
    description: "old", category: "obby", thumbnail_url: null, status: "published",
    current_version_id: "v1", max_players: 50, play_count: 7 });
  db.games.set("g2", { id: "g2", developer_id: "u1", title: "Fresh Draft",
    description: "", category: "adventure", thumbnail_url: null, status: "draft",
    current_version_id: null, max_players: 20, play_count: 0 });
  const env = { DB: db as any, ALLOWED_ORIGIN: "https://example.com" };
  const call = async (method: string, path: string, token?: string, body?: unknown) => {
    const res = await worker.fetch(new Request(`https://api.test${path}`, {
      method,
      headers: { "content-type": "application/json",
        ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    }), env);
    return { status: res.status, data: await res.json() as any };
  };
  return { db, owner, other, call };
}

test("patch: owner edits, non-owner/anon rejected, validation enforced", async () => {
  const { db, owner, other, call } = await setup();
  assert.equal((await call("PATCH", "/api/developer/games/g1", undefined,
    { title: "New Title" })).status, 401);
  assert.equal((await call("PATCH", "/api/developer/games/g1", other,
    { title: "New Title" })).status, 403);
  assert.equal((await call("PATCH", "/api/developer/games/nope", owner,
    { title: "New Title" })).status, 404);
  for (const bad of [{ title: "ab" }, { title: "x".repeat(81) },
    { description: "x".repeat(2001) }, { category: "shooter" },
    { maxPlayers: 0 }, { maxPlayers: 51 }, { maxPlayers: 2.5 },
    { thumbnailUrl: "http://x.com/a.png" }, { thumbnailUrl: "javascript:alert(1)" },
    {}]) {
    assert.equal((await call("PATCH", "/api/developer/games/g1", owner, bad)).status,
      400, JSON.stringify(bad));
  }
  const ok = await call("PATCH", "/api/developer/games/g1", owner, {
    title: "Sky Parkour Deluxe", description: "new desc", category: "sports",
    maxPlayers: 25, thumbnailUrl: "https://example.com/thumb.png",
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.game.title, "Sky Parkour Deluxe");
  assert.equal(ok.data.game.current_version, "3.0.0");
  assert.equal(db.games.get("g1").max_players, 25);
  const cleared = await call("PATCH", "/api/developer/games/g1", owner,
    { thumbnailUrl: "" });
  assert.equal(cleared.data.game.thumbnail_url, null);
});

test("unpublish keeps version, republish restores; draft without version 409", async () => {
  const { db, owner, other, call } = await setup();
  assert.equal((await call("POST", "/api/developer/games/g1/unpublish", other, {})).status, 403);
  const un = await call("POST", "/api/developer/games/g1/unpublish", owner, {});
  assert.equal(un.status, 200);
  assert.equal(un.data.game.status, "draft");
  assert.equal(db.games.get("g1").current_version_id, "v1");
  const re = await call("POST", "/api/developer/games/g1/republish", owner, {});
  assert.equal(re.status, 200);
  assert.equal(re.data.game.status, "published");
  assert.equal(db.versions.get("v1").status, "published");
  // Never-published draft cannot republish.
  const no = await call("POST", "/api/developer/games/g2/republish", owner, {});
  assert.equal(no.status, 409);
  assert.match(no.data.error, /deploy a version/i);
});

test("delete: owner only, removes game+versions; economy history blocks with 409", async () => {
  const { db, owner, other, call } = await setup();
  assert.equal((await call("DELETE", "/api/developer/games/g1", other)).status, 403);
  db.setEconomyRows(3);
  const blocked = await call("DELETE", "/api/developer/games/g1", owner);
  assert.equal(blocked.status, 409);
  assert.match(blocked.data.error, /[Uu]npublish/);
  assert.ok(db.games.has("g1")); // nothing deleted
  db.setEconomyRows(0);
  const ok = await call("DELETE", "/api/developer/games/g1", owner);
  assert.equal(ok.status, 200);
  assert.equal(ok.data.deleted, "g1");
  assert.ok(!db.games.has("g1"));
  assert.ok(!db.versions.has("v1"));
});
