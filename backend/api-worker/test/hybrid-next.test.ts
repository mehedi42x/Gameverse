import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import worker, { parseRange, packageR2Key } from "../src/index.ts";
import { hashToken } from "../src/auth.ts";

// Fake D1 + fake R2 covering package download (range/R2/fallback),
// deploy+publish R2 writes, and cloud saves.
function fakeEnv(withR2 = true) {
  const users = new Map<string, any>();
  const sessions = new Map<string, string>();
  const games = new Map<string, any>();
  const versions = new Map<string, any>();
  const saves = new Map<string, any>();
  const r2 = new Map<string, string>();
  const r2Calls: string[] = [];
  const stmt = (sql: string) => ({
    args: [] as any[],
    bind(...a: any[]) { this.args = a; return this; },
    async first() {
      const a = this.args;
      if (sql.includes("FROM sessions")) {
        const uid = sessions.get(a[0] as string);
        return uid ? { ...users.get(uid), avatar_url: null } : null;
      }
      if (sql.includes("FROM player_game_saves")) return saves.get(`${a[0]}|${a[1]}`) ?? null;
      if (sql.includes("SELECT id FROM games")) {
        const g = games.get(a[0]); return g ? { id: g.id } : null;
      }
      if (sql.includes("SELECT * FROM games WHERE id")) return games.get(a[0]) ?? null;
      if (sql.includes("FROM game_versions WHERE id")) return versions.get(a[0]) ?? null;
      throw new Error("unhandled first: " + sql);
    },
    async all() { throw new Error("unhandled all: " + sql); },
    async run() {
      const a = this.args;
      if (sql.startsWith("INSERT INTO game_versions")) {
        versions.set(a[0], { id: a[0], game_id: a[1], version: a[2],
          manifest_json: a[3], scene_json: a[4], status: "in_review",
          content_hash: a[5], package_size: a[6], engine_version: a[7],
          min_runtime_version: a[8], offline_supported: a[9],
          release_notes: a[10], created_at: "now", published_at: null });
      } else if (sql.startsWith("UPDATE game_versions SET content_hash")) {
        const v = versions.get(a[2]); v.content_hash = a[0]; v.package_size = a[1];
      } else if (sql.includes("status = 'superseded'")) {
        for (const v of versions.values()) {
          if (v.game_id === a[0] && v.status === "published" && v.id !== a[1]) v.status = "superseded";
        }
      } else if (sql.includes("SET status = 'published', published_at")) {
        versions.get(a[0]).status = "published";
      } else if (sql.startsWith("UPDATE games SET status = 'published'")) {
        const g = games.get(a[2]); g.status = "published";
        g.current_version_id = a[0];
        if (a[1] !== null && a[1] !== undefined) g.max_players = a[1];
      } else if (sql.startsWith("INSERT INTO player_game_saves")) {
        saves.set(`${a[0]}|${a[1]}`, { user_id: a[0], game_id: a[1],
          save_json: a[2], version: a[3], updated_at: "now" });
      } else {
        throw new Error("unhandled run: " + sql);
      }
      return { success: true };
    },
  });
  const DB = {
    prepare: (sql: string) => stmt(sql),
    batch: async (stmts: any[]) => { for (const s of stmts) await s.run(); },
  };
  const PACKAGES = {
    async put(key: string, value: string) { r2Calls.push("put:" + key); r2.set(key, value); },
    async get(key: string, opts?: any) {
      r2Calls.push("get:" + key);
      const v = r2.get(key);
      if (v === undefined) return null;
      const bytes = new TextEncoder().encode(v);
      const slice = opts?.range
        ? bytes.slice(opts.range.offset, opts.range.offset + opts.range.length)
        : bytes;
      return { body: slice, size: bytes.length };
    },
  };
  return { env: withR2 ? { DB, PACKAGES } : { DB },
    users, sessions, games, versions, saves, r2, r2Calls };
}

const sceneObj = {
  format: "3d", spawn: { x: 0, y: 1, z: 0 },
  platforms: [{ x: 0, y: 0, z: 0, w: 10, d: 10, h: 1 }],
  checkpoints: [{ x: 0, y: 1, z: 5 }],
  finish: { x: 0, y: 1, z: 20, w: 4, d: 4, h: 4 }, voidY: -50,
};
const sceneJson = JSON.stringify(sceneObj);

async function seed(f: ReturnType<typeof fakeEnv>, published = true) {
  f.users.set("dev1", { id: "dev1", email: "d@x.io", username: "dev",
    password_hash: "x", character_type: "boy", developer_enabled: 1,
    is_admin: 0, suspended_at: null, created_at: "now" });
  f.users.set("p1", { id: "p1", email: "p@x.io", username: "player",
    password_hash: "x", character_type: "girl", developer_enabled: 0,
    is_admin: 0, suspended_at: null, created_at: "now" });
  f.sessions.set(await hashToken("dev-token"), "dev1");
  f.sessions.set(await hashToken("player-token"), "p1");
  f.games.set("g1", { id: "g1", developer_id: "dev1", title: "Sky Parkour",
    status: published ? "published" : "draft",
    current_version_id: published ? "v1" : null, max_players: 20 });
  f.versions.set("v1", { id: "v1", game_id: "g1", version: "3.0.0",
    status: published ? "published" : "in_review", scene_json: sceneJson,
    content_hash: createHash("sha256").update(sceneJson).digest("hex"),
    package_size: new TextEncoder().encode(sceneJson).length,
    engine_version: "1.0.0", min_runtime_version: "1.0.0",
    offline_supported: 1, published_at: "now" });
}
const req = (path: string, opts: any = {}) => new Request("https://api.test" + path, {
  method: opts.method ?? "GET",
  headers: { "content-type": "application/json",
    ...(opts.token ? { authorization: "Bearer " + opts.token } : {}),
    ...(opts.headers ?? {}) },
  body: opts.body ? JSON.stringify(opts.body) : undefined,
});

test("parseRange: start-end, open, suffix, invalid", () => {
  assert.deepEqual(parseRange("bytes=2-5", 10), { start: 2, end: 5 });
  assert.deepEqual(parseRange("bytes=8-", 10), { start: 8, end: 9 });
  assert.deepEqual(parseRange("bytes=-3", 10), { start: 7, end: 9 });
  assert.deepEqual(parseRange("bytes=0-999", 10), { start: 0, end: 9 });
  assert.equal(parseRange("bytes=10-", 10), "invalid");
  assert.equal(parseRange("bytes=5-2", 10), "invalid");
  assert.equal(parseRange("items=0-1", 10), "invalid");
  assert.equal(parseRange(null, 10), null);
});

test("download without R2 binding: D1 payload + Range 206 + 416", async () => {
  const f = fakeEnv(false); await seed(f);
  const full = await worker.fetch(req("/api/games/g1/package/download"), f.env as any);
  assert.equal(full.status, 200);
  assert.equal(await full.text(), sceneJson);
  assert.equal(full.headers.get("accept-ranges"), "bytes");
  const part = await worker.fetch(req("/api/games/g1/package/download",
    { headers: { range: "bytes=10-19" } }), f.env as any);
  assert.equal(part.status, 206);
  assert.equal(part.headers.get("content-range"),
    `bytes 10-19/${sceneJson.length}`);
  assert.equal(await part.text(), sceneJson.slice(10, 20));
  const bad = await worker.fetch(req("/api/games/g1/package/download",
    { headers: { range: `bytes=${sceneJson.length + 5}-` } }), f.env as any);
  assert.equal(bad.status, 416);
  assert.equal(bad.headers.get("content-range"), `bytes */${sceneJson.length}`);
});

test("download with R2: miss backfills, then serves from R2 with range", async () => {
  const f = fakeEnv(true); await seed(f);
  const key = packageR2Key("g1", "3.0.0");
  assert.equal(key, "games/g1/3.0.0/package.json");
  const first = await worker.fetch(req("/api/games/g1/package/download"), f.env as any);
  assert.equal(first.status, 200);
  assert.equal(await first.text(), sceneJson); // D1 fallback bytes
  assert.equal(f.r2.get(key), sceneJson);      // lazy backfill happened
  // Corrupt D1 copy to prove the next read really comes from R2.
  f.versions.get("v1").scene_json = sceneJson.replace("3d", "3x");
  const part = await worker.fetch(req("/api/games/g1/package/download",
    { headers: { range: "bytes=0-9" } }), f.env as any);
  assert.equal(part.status, 206);
  assert.equal(await part.text(), sceneJson.slice(0, 10));
});

test("deploy and publish write package to R2; missing binding never breaks", async () => {
  const f = fakeEnv(true); await seed(f, false);
  const deploy = await worker.fetch(req("/api/developer/games/g1/versions",
    { method: "POST", token: "dev-token",
      body: { version: "3.1.0", scene: sceneObj } }), f.env as any);
  assert.equal(deploy.status, 201);
  const { version } = await deploy.json() as any;
  assert.equal(f.r2.get(packageR2Key("g1", "3.1.0")), sceneJson);
  f.r2.clear();
  const pub = await worker.fetch(req("/api/developer/games/g1/publish",
    { method: "POST", token: "dev-token", body: { versionId: version.id } }), f.env as any);
  assert.equal(pub.status, 200);
  assert.equal(f.r2.get(packageR2Key("g1", "3.1.0")), sceneJson);

  const g = fakeEnv(false); await seed(g, false);
  const deploy2 = await worker.fetch(req("/api/developer/games/g1/versions",
    { method: "POST", token: "dev-token",
      body: { version: "3.1.0", scene: sceneObj } }), g.env as any);
  assert.equal(deploy2.status, 201);
});

test("cloud saves: auth, create, update, conflict 409, size limit", async () => {
  const f = fakeEnv(true); await seed(f);
  const anon = await worker.fetch(req("/api/player/games/g1/save"), f.env as any);
  assert.equal(anon.status, 401);
  const empty = await worker.fetch(req("/api/player/games/g1/save",
    { token: "player-token" }), f.env as any);
  assert.deepEqual(await empty.json(),
    { ok: true, save: null, version: 0, updatedAt: null });
  const put1 = await worker.fetch(req("/api/player/games/g1/save",
    { method: "PUT", token: "player-token",
      body: { save: { checkpoint: 3, time: 42.5, falls: 2 }, baseVersion: 0 } }),
    f.env as any);
  assert.equal(put1.status, 200);
  assert.equal((await put1.json() as any).version, 1);
  // Stale baseVersion -> 409 with currentVersion.
  const stale = await worker.fetch(req("/api/player/games/g1/save",
    { method: "PUT", token: "player-token",
      body: { save: { checkpoint: 1 }, baseVersion: 0 } }), f.env as any);
  assert.equal(stale.status, 409);
  assert.equal((await stale.json() as any).currentVersion, 1);
  const put2 = await worker.fetch(req("/api/player/games/g1/save",
    { method: "PUT", token: "player-token",
      body: { save: { checkpoint: 5, time: 60, falls: 2 }, baseVersion: 1 } }),
    f.env as any);
  assert.equal((await put2.json() as any).version, 2);
  const got = await worker.fetch(req("/api/player/games/g1/save",
    { token: "player-token" }), f.env as any);
  const gotBody = await got.json() as any;
  assert.equal(gotBody.save.checkpoint, 5);
  assert.equal(gotBody.version, 2);
  // Other player has an independent (empty) save.
  const other = await worker.fetch(req("/api/player/games/g1/save",
    { token: "dev-token" }), f.env as any);
  assert.equal((await other.json() as any).save, null);
  // Oversize + bad shape + unknown game.
  const big = await worker.fetch(req("/api/player/games/g1/save",
    { method: "PUT", token: "player-token",
      body: { save: { blob: "x".repeat(70 * 1024) }, baseVersion: 2 } }), f.env as any);
  assert.equal(big.status, 413);
  const badShape = await worker.fetch(req("/api/player/games/g1/save",
    { method: "PUT", token: "player-token", body: { save: [1, 2] } }), f.env as any);
  assert.equal(badShape.status, 400);
  const noGame = await worker.fetch(req("/api/player/games/nope/save",
    { token: "player-token" }), f.env as any);
  assert.equal(noGame.status, 404);
});
