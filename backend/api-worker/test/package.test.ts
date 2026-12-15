import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import worker from "../src/index.ts";
import { hashToken } from "../src/auth.ts";

// Minimal in-memory D1 fake covering exactly the SQL the package routes
// (plus deploy/publish, for the deploy-time hash check) use.
function fakeDb() {
  const users = new Map<string, any>();
  const sessions = new Map<string, string>(); // token_hash -> user_id
  const games = new Map<string, any>();
  const versions = new Map<string, any>();
  const downloadSessions: any[] = [];
  const installed = new Map<string, any>(); // `${user_id}|${game_id}` -> row
  const logs: any[] = [];
  const queries: string[] = [];
  let tick = 0;
  const stmt = (sql: string) => ({
    args: [] as any[],
    bind(...a: any[]) { this.args = a; return this; },
    async first() {
      const a = this.args;
      queries.push(sql);
      if (sql.includes("FROM sessions")) {
        const uid = sessions.get(a[0] as string);
        return uid ? { ...users.get(uid), avatar_url: null } : null;
      }
      if (sql.includes("SELECT * FROM games WHERE id")) return games.get(a[0]) ?? null;
      if (sql.includes("FROM game_versions WHERE game_id = ? AND version = ?")) {
        return [...versions.values()]
          .find((v) => v.game_id === a[0] && v.version === a[1]) ?? null;
      }
      if (sql.includes("FROM game_versions WHERE id")) return versions.get(a[0]) ?? null;
      throw new Error("unhandled first: " + sql);
    },
    async all() {
      const a = this.args;
      queries.push(sql);
      if (sql.includes("FROM player_installed_games")) {
        const rows = [...installed.values()]
          .filter((r) => r.user_id === a[0])
          .map((r) => {
            const g = games.get(r.game_id);
            const cur = g?.current_version_id ? versions.get(g.current_version_id) : null;
            return { game_id: r.game_id, version: r.version,
              package_size: r.package_size, installed_at: r.installed_at,
              last_played_at: r.last_played_at, title: g?.title,
              game_status: g?.status, current_version: cur?.version ?? null };
          });
        return { results: rows };
      }
      if (sql.includes("FROM game_versions")) {
        let rows = [...versions.values()].filter((v) => v.game_id === a[0]);
        if (sql.includes("status IN ('published', 'superseded')")) {
          rows = rows.filter((v) => v.status === "published" || v.status === "superseded");
        }
        return { results: rows };
      }
      throw new Error("unhandled all: " + sql);
    },
    async run() {
      const a = this.args;
      queries.push(sql);
      if (sql.startsWith("INSERT INTO game_versions")) {
        for (const v of versions.values()) {
          if (v.game_id === a[1] && v.version === a[2]) {
            throw new Error("UNIQUE constraint failed: game_versions.game_id, game_versions.version");
          }
        }
        versions.set(a[0], { id: a[0], game_id: a[1], version: a[2],
          manifest_json: a[3], scene_json: a[4], status: "in_review",
          content_hash: a[5], package_size: a[6], engine_version: a[7],
          min_runtime_version: a[8], offline_supported: a[9],
          release_notes: a[10], created_at: "now", published_at: null });
      } else if (sql.startsWith("UPDATE game_versions SET content_hash")) {
        const v = versions.get(a[2]);
        v.content_hash = a[0]; v.package_size = a[1];
      } else if (sql.includes("status = 'superseded'")) {
        for (const v of versions.values()) {
          if (v.game_id === a[0] && v.status === "published" && v.id !== a[1]) {
            v.status = "superseded";
          }
        }
      } else if (sql.includes("SET status = 'published', published_at")) {
        versions.get(a[0]).status = "published";
      } else if (sql.startsWith("UPDATE games SET status = 'published'")) {
        const g = games.get(a[2]); g.status = "published";
        g.current_version_id = a[0];
        if (a[1] !== null && a[1] !== undefined) g.max_players = a[1];
      } else if (sql.startsWith("INSERT INTO game_download_sessions")) {
        downloadSessions.push({ id: a[0], user_id: a[1], game_id: a[2],
          version_id: a[3], status: "created", expires_at: a[4] });
      } else if (sql.startsWith("INSERT INTO player_installed_games")) {
        const key = `${a[0]}|${a[1]}`;
        const prev = installed.get(key);
        installed.set(key, { user_id: a[0], game_id: a[1], version: a[2],
          package_size: a[3],
          installed_at: prev?.installed_at ?? `t${++tick}`,
          last_played_at: `t${++tick}` });
      } else if (sql.startsWith("DELETE FROM player_installed_games")) {
        installed.delete(`${a[0]}|${a[1]}`);
      } else if (sql.startsWith("INSERT INTO package_validation_logs")) {
        logs.push({ id: a[0], game_id: a[1], version_id: a[2],
          result: "rollback", detail: a[3] });
      } else {
        throw new Error("unhandled run: " + sql);
      }
      return { success: true };
    },
  });
  return {
    users, sessions, games, versions, downloadSessions, installed, logs, queries,
    prepare: (sql: string) => stmt(sql),
    batch: async (stmts: any[]) => { for (const s of stmts) await s.run(); },
  };
}

const scene = (n: number) => JSON.stringify({
  spawn: { x: 60, y: 360 },
  platforms: Array.from({ length: n }, (_, i) => ({ x: i * 100, y: 420, w: 80, h: 24 })),
  checkpoints: [{ x: 40, y: 360 }],
  finish: { x: 400, y: 300, w: 80, h: 120 },
  voidY: 700,
});
const sha256 = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");

async function setup() {
  const db = fakeDb();
  const mkUser = async (id: string, username: string, dev: number) => {
    db.users.set(id, { id, email: `${username}@x.com`, username, password_hash: "x",
      character_type: "boy", developer_enabled: dev, is_admin: 0,
      suspended_at: null, created_at: "now" });
    const token = `token-${id}`;
    db.sessions.set(await hashToken(token), id);
    return token;
  };
  const owner = await mkUser("u1", "owner", 1);
  const other = await mkUser("u2", "other", 1);
  const player = await mkUser("u3", "player", 0);

  // g1: published, current v2 (1.1.0); v1 superseded, v3 in_review, v4 rejected.
  // content_hash/package_size start NULL (pre-0006 rows) to exercise backfill.
  const vrow = (id: string, game_id: string, version: string, status: string,
    sceneJson: string, extra: any = {}) => db.versions.set(id, {
      id, game_id, version, status, scene_json: sceneJson, manifest_json: "{}",
      content_hash: null, package_size: null, engine_version: "1.0.0",
      min_runtime_version: "1.0.0", offline_supported: 1,
      created_at: "2026-12-01", published_at: "2026-12-10", ...extra });
  vrow("v1", "g1", "1.0.0", "superseded", scene(2), { offline_supported: 0 });
  vrow("v2", "g1", "1.1.0", "published", scene(3));
  vrow("v3", "g1", "1.2.0", "in_review", scene(4), { published_at: null });
  vrow("v4", "g1", "1.3.0", "rejected", scene(5), { published_at: null });
  db.games.set("g1", { id: "g1", developer_id: "u1", title: "Sky Parkour",
    status: "published", current_version_id: "v2", max_players: 50 });
  // g2: draft game whose current version row says published -> still hidden.
  vrow("v5", "g2", "1.0.0", "published", scene(2));
  db.games.set("g2", { id: "g2", developer_id: "u1", title: "Secret Draft",
    status: "draft", current_version_id: "v5", max_players: 20 });
  // g3: published game but current version only in_review -> hidden.
  vrow("v6", "g3", "1.0.0", "in_review", scene(2), { published_at: null });
  db.games.set("g3", { id: "g3", developer_id: "u1", title: "Not Live Yet",
    status: "published", current_version_id: "v6", max_players: 20 });

  const env = { DB: db as any, ALLOWED_ORIGIN: "https://example.com" };
  const call = async (method: string, path: string, token?: string, body?: unknown) => {
    const res = await worker.fetch(new Request(`https://api.test${path}`, {
      method,
      headers: { "content-type": "application/json",
        ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    }), env);
    const text = await res.text();
    let data: any = null;
    try { data = JSON.parse(text); } catch { /* raw payload */ }
    return { status: res.status, data, text, headers: res.headers };
  };
  return { db, owner, other, player, call };
}

test("manifest/latest: published package metadata, hash+size backfilled", async () => {
  const { db, call } = await setup();
  const sceneJson = db.versions.get("v2").scene_json;
  for (const suffix of ["latest", "manifest"]) {
    const r = await call("GET", `/api/games/g1/package/${suffix}`);
    assert.equal(r.status, 200, suffix);
    const m = r.data.manifest;
    assert.equal(m.gameId, "g1");
    assert.equal(m.name, "Sky Parkour");
    assert.equal(m.developerId, "u1");
    assert.equal(m.packageVersion, "1.1.0");
    assert.equal(m.engineVersion, "1.0.0");
    assert.equal(m.minimumRuntimeVersion, "1.0.0");
    assert.equal(m.entryScene, "scenes/main.scene");
    assert.deepEqual(m.assets, []);
    assert.deepEqual(m.scripts, []);
    assert.deepEqual(m.permissions, []);
    assert.equal(m.contentHash, sha256(sceneJson));
    assert.equal(m.packageSize, Buffer.byteLength(sceneJson, "utf8"));
    assert.equal(m.publishedAt, "2026-12-10");
    assert.equal(m.offlineSupported, true);
    assert.equal(m.downloadUrl, "/api/games/g1/package/download");
  }
  // Backfill was persisted, not just computed for the response.
  assert.equal(db.versions.get("v2").content_hash, sha256(sceneJson));
  assert.equal(db.versions.get("v2").package_size, Buffer.byteLength(sceneJson, "utf8"));
});

test("download: raw scene bytes with hash/version/length headers", async () => {
  const { db, call } = await setup();
  const sceneJson = db.versions.get("v2").scene_json;
  const r = await call("GET", "/api/games/g1/package/download");
  assert.equal(r.status, 200);
  assert.equal(r.text, sceneJson); // exact bytes the hash covers
  assert.equal(r.headers.get("content-type"), "application/json");
  assert.equal(r.headers.get("x-content-sha256"), sha256(sceneJson));
  assert.equal(r.headers.get("x-package-version"), "1.1.0");
  assert.equal(r.headers.get("content-length"),
    String(Buffer.byteLength(sceneJson, "utf8")));
});

test("unpublished games are 404 for every public package endpoint", async () => {
  const { player, call } = await setup();
  for (const gameId of ["g2", "g3", "nope"]) {
    for (const path of [
      `/api/games/${gameId}/package/latest`,
      `/api/games/${gameId}/package/manifest`,
      `/api/games/${gameId}/package/download`,
      `/api/games/${gameId}/package/versions`,
      `/api/games/${gameId}/updates?installedVersion=1.0.0`,
    ]) {
      assert.equal((await call("GET", path)).status, 404, path);
    }
    assert.equal((await call("POST", `/api/games/${gameId}/download-session`,
      player, {})).status, 404, gameId);
  }
});

test("package versions: published/superseded only, never in_review/rejected", async () => {
  const { call } = await setup();
  const r = await call("GET", "/api/games/g1/package/versions");
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.versions.map((v: any) => v.version).sort(),
    ["1.0.0", "1.1.0"]);
  const v1 = r.data.versions.find((v: any) => v.version === "1.0.0");
  assert.equal(v1.status, "superseded");
  assert.equal(v1.offlineSupported, false);
  assert.equal(v1.contentHash, sha256(scene(2)));
  assert.equal(v1.packageSize, Buffer.byteLength(scene(2), "utf8"));
  assert.equal(v1.publishedAt, "2026-12-10");
});

test("download-session: auth required, creates expiring session row", async () => {
  const { db, player, call } = await setup();
  assert.equal((await call("POST", "/api/games/g1/download-session", undefined, {}))
    .status, 401);
  assert.equal(db.downloadSessions.length, 0);
  const r = await call("POST", "/api/games/g1/download-session", player, {});
  assert.equal(r.status, 201);
  assert.ok(r.data.downloadId);
  assert.equal(r.data.downloadUrl, "/api/games/g1/package/download");
  assert.equal(r.data.manifest.packageVersion, "1.1.0");
  assert.ok(Date.parse(r.data.expiresAt) > Date.now());
  assert.ok(Date.parse(r.data.expiresAt) <= Date.now() + 3600_000 + 5000);
  assert.equal(db.downloadSessions.length, 1);
  const row = db.downloadSessions[0];
  assert.equal(row.id, r.data.downloadId);
  assert.equal(row.user_id, "u3");
  assert.equal(row.game_id, "g1");
  assert.equal(row.version_id, "v2");
  assert.equal(row.status, "created");
});

test("install-record: upsert, superseded allowed, bad/in_review version 400", async () => {
  const { db, player, call } = await setup();
  assert.equal((await call("POST", "/api/games/g1/install-record", undefined,
    { version: "1.1.0" })).status, 401);
  for (const version of ["9.9.9", "1.2.0", "1.3.0"]) { // unknown/in_review/rejected
    assert.equal((await call("POST", "/api/games/g1/install-record", player,
      { version })).status, 400, version);
  }
  assert.equal((await call("POST", "/api/games/nope/install-record", player,
    { version: "1.0.0" })).status, 404);
  assert.equal((await call("POST", "/api/games/g1/install-record", player,
    { version: "1.1.0", packageSize: -1 })).status, 400);

  const first = await call("POST", "/api/games/g1/install-record", player,
    { version: "1.0.0" }); // superseded version the player still has
  assert.equal(first.status, 200);
  assert.equal(first.data.installed.packageSize, Buffer.byteLength(scene(2), "utf8"));
  const installedAt = db.installed.get("u3|g1").installed_at;

  const second = await call("POST", "/api/games/g1/install-record", player,
    { version: "1.1.0", packageSize: 12345 });
  assert.equal(second.status, 200);
  assert.equal(db.installed.size, 1); // upsert, not a second row
  const row = db.installed.get("u3|g1");
  assert.equal(row.version, "1.1.0");
  assert.equal(row.package_size, 12345);
  assert.equal(row.installed_at, installedAt); // preserved across updates
  assert.ok(row.last_played_at > installedAt);
});

test("installed-games: list with update flag, delete removes (idempotent)", async () => {
  const { player, other, call } = await setup();
  assert.equal((await call("GET", "/api/player/installed-games")).status, 401);
  assert.equal((await call("DELETE", "/api/player/installed-games/g1")).status, 401);
  await call("POST", "/api/games/g1/install-record", player, { version: "1.0.0" });

  const list = await call("GET", "/api/player/installed-games", player);
  assert.equal(list.status, 200);
  assert.equal(list.data.installedGames.length, 1);
  const g = list.data.installedGames[0];
  assert.equal(g.gameId, "g1");
  assert.equal(g.title, "Sky Parkour");
  assert.equal(g.gameStatus, "published");
  assert.equal(g.version, "1.0.0");
  assert.equal(g.currentVersion, "1.1.0");
  assert.equal(g.updateAvailable, true);
  // Another player's list is empty — installs are per-user.
  assert.equal((await call("GET", "/api/player/installed-games", other))
    .data.installedGames.length, 0);

  const del = await call("DELETE", "/api/player/installed-games/g1", player);
  assert.equal(del.status, 200);
  assert.equal(del.data.deleted, "g1");
  assert.equal((await call("GET", "/api/player/installed-games", player))
    .data.installedGames.length, 0);
  assert.equal((await call("DELETE", "/api/player/installed-games/g1", player))
    .status, 200);
});

test("updates: available when installed differs from latest", async () => {
  const { call } = await setup();
  const old = await call("GET", "/api/games/g1/updates?installedVersion=1.0.0");
  assert.equal(old.status, 200);
  assert.equal(old.data.updateAvailable, true);
  assert.equal(old.data.installedVersion, "1.0.0");
  assert.equal(old.data.latestVersion, "1.1.0");
  assert.equal(old.data.manifest.packageVersion, "1.1.0");

  const current = await call("GET", "/api/games/g1/updates?installedVersion=1.1.0");
  assert.equal(current.data.updateAvailable, false);

  const none = await call("GET", "/api/games/g1/updates");
  assert.equal(none.data.installedVersion, null);
  assert.equal(none.data.updateAvailable, true);
});

test("rollback: owner restores superseded version; guards enforced", async () => {
  const { db, owner, other, call } = await setup();
  assert.equal((await call("POST", "/api/developer/games/g1/rollback", undefined,
    { versionId: "v1" })).status, 401);
  assert.equal((await call("POST", "/api/developer/games/g1/rollback", other,
    { versionId: "v1" })).status, 403);
  assert.equal((await call("POST", "/api/developer/games/g1/rollback", owner,
    {})).status, 400);
  assert.equal((await call("POST", "/api/developer/games/g1/rollback", owner,
    { versionId: "v5" })).status, 404); // version of another game
  for (const versionId of ["v3", "v4"]) { // in_review / rejected
    assert.equal((await call("POST", "/api/developer/games/g1/rollback", owner,
      { versionId })).status, 409, versionId);
  }
  assert.equal(db.versions.get("v2").status, "published"); // unchanged by failures

  const r = await call("POST", "/api/developer/games/g1/rollback", owner,
    { versionId: "v1" });
  assert.equal(r.status, 200);
  assert.equal(r.data.game.status, "published");
  assert.equal(r.data.game.currentVersionId, "v1");
  assert.equal(r.data.version.version, "1.0.0");
  assert.equal(db.versions.get("v1").status, "published");
  assert.equal(db.versions.get("v2").status, "superseded");
  assert.equal(db.games.get("g1").current_version_id, "v1");
  assert.equal(db.games.get("g1").status, "published");
  assert.equal(db.logs.length, 1);
  assert.equal(db.logs[0].result, "rollback");
  assert.equal(db.logs[0].version_id, "v1");
  // Manifest now serves the rolled-back version.
  const m = await call("GET", "/api/games/g1/package/manifest");
  assert.equal(m.data.manifest.packageVersion, "1.0.0");
  assert.equal(m.data.manifest.offlineSupported, false);
});

test("deploy stores content hash/size/offline flag; developer list exposes them", async () => {
  const { db, owner, call } = await setup();
  const sceneObj = JSON.parse(scene(2));
  const sceneJson = JSON.stringify(sceneObj);

  const bad = await call("POST", "/api/developer/games/g1/versions", owner,
    { version: "2.0.0", scene: sceneObj, manifest: { offlineSupported: "yes" } });
  assert.equal(bad.status, 400);

  const ok = await call("POST", "/api/developer/games/g1/versions", owner, {
    version: "2.0.0", scene: sceneObj,
    manifest: { title: "Sky Parkour", offlineSupported: false, releaseNotes: "Big update" },
  });
  assert.equal(ok.status, 201);
  assert.equal(ok.data.version.contentHash, sha256(sceneJson));
  assert.equal(ok.data.version.packageSize, Buffer.byteLength(sceneJson, "utf8"));
  assert.equal(ok.data.version.offlineSupported, false);
  const row = db.versions.get(ok.data.version.id);
  assert.equal(row.content_hash, sha256(sceneJson));
  assert.equal(row.package_size, Buffer.byteLength(sceneJson, "utf8"));
  assert.equal(row.engine_version, "1.0.0");
  assert.equal(row.min_runtime_version, "1.0.0");
  assert.equal(row.offline_supported, 0);
  assert.equal(row.release_notes, "Big update");

  // offlineSupported defaults to true when the manifest omits it.
  const ok2 = await call("POST", "/api/developer/games/g1/versions", owner,
    { version: "2.0.1", scene: sceneObj });
  assert.equal(ok2.status, 201);
  assert.equal(db.versions.get(ok2.data.version.id).offline_supported, 1);

  const list = await call("GET", "/api/developer/games/g1/versions", owner);
  assert.equal(list.status, 200);
  const listed = list.data.versions.find((v: any) => v.version === "2.0.0");
  assert.equal(listed.content_hash, sha256(sceneJson));
  assert.equal(listed.package_size, Buffer.byteLength(sceneJson, "utf8"));
  assert.equal(listed.offline_supported, 0);
  assert.equal(listed.engine_version, "1.0.0");
  // The real SELECT (not just the fake's rows) carries the package columns.
  const select = db.queries.find((q) => q.includes("FROM game_versions WHERE game_id")
    && q.includes("ORDER BY created_at DESC"));
  for (const col of ["content_hash", "package_size", "offline_supported", "engine_version"]) {
    assert.ok(select?.includes(col), `developer versions SELECT missing ${col}`);
  }
});
