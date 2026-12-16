import { test } from "node:test";
import assert from "node:assert/strict";
import worker, { validateScene, validateDeployManifest } from "../src/index.ts";
import { hashToken } from "../src/auth.ts";

// Minimal in-memory D1 fake covering exactly the SQL the deploy routes use.
function fakeDb() {
  const users = new Map<string, any>();
  const sessions = new Map<string, string>(); // token_hash -> user_id
  const games = new Map<string, any>();
  const versions = new Map<string, any>();
  const stmt = (sql: string) => ({
    args: [] as any[],
    bind(...a: any[]) { this.args = a; return this; },
    async first() {
      const a = this.args;
      if (sql.includes("FROM sessions")) {
        const uid = sessions.get(a[0] as string);
        return uid ? { ...users.get(uid), avatar_url: null } : null;
      }
      if (sql.includes("SELECT * FROM games WHERE id")) return games.get(a[0]) ?? null;
      if (sql.includes("FROM game_versions WHERE id")) return versions.get(a[0]) ?? null;
      if (sql.includes("JOIN game_versions")) {
        const g = games.get(a[0]);
        if (!g || g.status !== "published") return null;
        const v = versions.get(g.current_version_id);
        if (!v || v.status !== "published") return null;
        return { id: g.id, title: g.title, version: v.version,
          manifest_json: v.manifest_json, scene_json: v.scene_json };
      }
      throw new Error("unhandled first: " + sql);
    },
    async all() {
      if (sql.includes("FROM game_versions WHERE game_id")) {
        return { results: [...versions.values()].filter((v) => v.game_id === this.args[0]) };
      }
      throw new Error("unhandled all: " + sql);
    },
    async run() {
      const a = this.args;
      if (sql.startsWith("INSERT INTO game_versions")) {
        for (const v of versions.values()) {
          if (v.game_id === a[1] && v.version === a[2]) {
            throw new Error("UNIQUE constraint failed: game_versions.game_id, game_versions.version");
          }
        }
        versions.set(a[0], { id: a[0], game_id: a[1], version: a[2],
          manifest_json: a[3], scene_json: a[4], status: "in_review",
          created_at: "now", published_at: null });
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
      } else {
        throw new Error("unhandled run: " + sql);
      }
      return { success: true };
    },
  });
  return {
    users, sessions, games, versions,
    prepare: (sql: string) => stmt(sql),
    batch: async (stmts: any[]) => { for (const s of stmts) await s.run(); },
  };
}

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
  db.games.set("g1", { id: "g1", developer_id: "u1", title: "Sky Parkour",
    status: "draft", current_version_id: null, max_players: 50 });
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

const goodScene = {
  spawn: { x: 60, y: 360 },
  platforms: [{ x: 0, y: 420, w: 260, h: 24 }, { x: 340, y: 420, w: 140, h: 24 }],
  checkpoints: [{ x: 40, y: 360 }],
  finish: { x: 400, y: 300, w: 80, h: 120 },
  voidY: 700,
};

test("scene validation rejects bad shapes, accepts deployable scene", () => {
  assert.equal(validateScene(goodScene), null);
  assert.match(validateScene(null)!, /object/);
  assert.match(validateScene({ ...goodScene, platforms: [] })!, /platforms/);
  assert.match(validateScene({ ...goodScene,
    platforms: [{ x: 0, y: 0, w: 0, h: 10 }] })!, /platforms\[0\]/);
  assert.match(validateScene({ ...goodScene,
    platforms: Array(5001).fill(goodScene.platforms[0]) })!, /5000/);
  assert.equal(validateScene({ ...goodScene,
    platforms: Array(1400).fill(goodScene.platforms[0]),
    checkpoints: Array(27).fill({ x: 0, y: 0 }) }), null); // long parkour course
  assert.match(validateScene({ ...goodScene, finish: { x: 1, y: 2 } })!, /finish/);
  assert.match(validateScene({ ...goodScene,
    checkpoints: Array(201).fill({ x: 0, y: 0 }) })!, /checkpoints/);
  const ix = { version: 1, focus: { mode: "nearest", maxVertical: 4.5 },
    interactables: [{ id: "plot", kind: "plot", source: "farming.plots",
      ownLandOnly: true, radius: 2.8, priority: 0, states: [
        { when: "locked", action: "farm.unlock", icon: "coin",
          label: "Unlock {count} plots for {price}", badge: "{price}" }] },
      { id: "store", kind: "shop", point: { x: 0, y: 0, z: 0 },
        radius: 3.2, action: "farm.openShop", icon: "store",
        label: "STORE - buy seeds" }] };
  assert.equal(validateScene({ ...goodScene, interactions: ix }), null);
  assert.match(validateScene({ ...goodScene, interactions:
    { ...ix, version: 2 } })!, /interactions\.version/);
  assert.match(validateScene({ ...goodScene, interactions:
    { version: 1, interactables: [{ id: "x", kind: "k", radius: 99,
      point: { x: 0, y: 0, z: 0 }, action: "a.b", label: "L" }] } })!,
    /radius/);
  assert.match(validateScene({ ...goodScene, interactions:
    { version: 1, interactables: [{ id: "x", kind: "k", radius: 3,
      point: { x: 0, y: 0, z: 0 }, source: "farming.plots",
      action: "a.b", label: "L" }] } })!, /exactly one/);
  assert.match(validateScene({ ...goodScene, interactions:
    { version: 1, interactables: [{ id: "x", kind: "k", radius: 3,
      point: { x: 0, y: 0, z: 0 }, action: "evil();x", label: "L" }] } })!,
    /action/);
});

test("manifest validation protects Boy/Girl system", () => {
  assert.equal(validateDeployManifest(undefined, "Sky Parkour"), null);
  assert.equal(validateDeployManifest({ title: "Sky Parkour" }, "Sky Parkour"), null);
  assert.match(validateDeployManifest({ title: "Other" }, "Sky Parkour")!, /title/);
  assert.match(validateDeployManifest(
    { characterSystem: { protected: false } }, "Sky Parkour")!, /protected/);
  assert.match(validateDeployManifest(
    { characterSystem: { characters: ["boy", "robot"] } }, "Sky Parkour")!, /boy.*girl/);
  assert.match(validateDeployManifest(
    { assets: ["characters/boy.glb"] }, "Sky Parkour")!, /Protected/);
});

test("deploy: non-owner and anonymous rejected, owner deploys, duplicate 409", async () => {
  const { owner, other, call } = await setup();
  assert.equal((await call("POST", "/api/developer/games/g1/versions", undefined,
    { version: "1.0.0", scene: goodScene })).status, 401);
  const nonOwner = await call("POST", "/api/developer/games/g1/versions", other,
    { version: "1.0.0", scene: goodScene });
  assert.equal(nonOwner.status, 403);
  const bad = await call("POST", "/api/developer/games/g1/versions", owner,
    { version: "1.0.0", scene: { spawn: { x: 0, y: 0 }, platforms: [] } });
  assert.equal(bad.status, 400);
  const ok = await call("POST", "/api/developer/games/g1/versions", owner,
    { version: "1.0.0", scene: goodScene });
  assert.equal(ok.status, 201);
  assert.equal(ok.data.version.status, "in_review");
  const dup = await call("POST", "/api/developer/games/g1/versions", owner,
    { version: "1.0.0", scene: goodScene });
  assert.equal(dup.status, 409);
});

test("scene is served only after publish; republish supersedes old version", async () => {
  const { db, owner, other, call } = await setup();
  const v1 = (await call("POST", "/api/developer/games/g1/versions", owner,
    { version: "1.0.0", scene: goodScene })).data.version;
  // Deployed but not published: players cannot fetch it.
  assert.equal((await call("GET", "/api/games/g1/scene")).status, 404);
  // Non-owner cannot publish.
  assert.equal((await call("POST", "/api/developer/games/g1/publish", other,
    { versionId: v1.id })).status, 403);
  const pub = await call("POST", "/api/developer/games/g1/publish", owner,
    { versionId: v1.id });
  assert.equal(pub.status, 200);
  const scene = await call("GET", "/api/games/g1/scene");
  assert.equal(scene.status, 200);
  assert.equal(scene.data.game.title, "Sky Parkour");
  assert.equal(scene.data.scene.platforms.length, 2);
  assert.equal(scene.data.manifest.characterSystem.protected, true);
  // New version supersedes the old one.
  const v2 = (await call("POST", "/api/developer/games/g1/versions", owner,
    { version: "1.1.0", scene: goodScene })).data.version;
  await call("POST", "/api/developer/games/g1/publish", owner, { versionId: v2.id });
  assert.equal(db.versions.get(v1.id).status, "superseded");
  assert.equal(db.games.get("g1").current_version_id, v2.id);
  const list = await call("GET", "/api/developer/games/g1/versions", owner);
  assert.equal(list.data.versions.length, 2);
});

const goodScene3d = {
  format: "3d",
  spawn: { x: 0, y: 10, z: -2 },
  platforms: [
    { x: 0, y: 8.8, z: 0, w: 9, d: 9, h: 1.2, color: "#7c5cff" },
    { x: 1, y: 9.4, z: 9, w: 4, d: 4, h: 1.2 },
  ],
  checkpoints: [{ x: 1, y: 10.6, z: 9 }],
  finish: { x: 1, y: 10.6, z: 9, w: 5, d: 5, h: 4 },
  voidY: -20,
};

test("3D scene validation: accepts format 3d, rejects invalid 3D shapes", () => {
  assert.equal(validateScene(goodScene3d), null);
  assert.equal(validateScene({ ...goodScene3d,
    platforms: Array(1400).fill(goodScene3d.platforms[0]),
    checkpoints: Array(27).fill({ x: 0, y: 10, z: 0 }) }), null); // long 3D course
  assert.match(validateScene({ ...goodScene3d, format: "4d" })!, /format/);
  assert.match(validateScene({ ...goodScene3d, spawn: { x: 0, y: 10 } })!, /spawn/);
  assert.match(validateScene({ ...goodScene3d,
    platforms: [{ x: 0, y: 0, w: 4, h: 1 }] })!, /platforms\[0\].*z, w, d, h/);
  assert.match(validateScene({ ...goodScene3d,
    platforms: [{ x: 0, y: 0, z: 0, w: 4, d: 0, h: 1 }] })!, /platforms\[0\]/);
  assert.match(validateScene({ ...goodScene3d,
    platforms: [{ x: 0, y: 0, z: 2e6, w: 4, d: 4, h: 1 }] })!, /platforms\[0\]/);
  assert.match(validateScene({ ...goodScene3d,
    checkpoints: [{ x: 0, y: 0 }] })!, /checkpoints\[0\]/);
  assert.match(validateScene({ ...goodScene3d,
    finish: { x: 0, y: 0, w: 5, h: 4 } })!, /finish/);
  // Legacy 2D scenes (no format) still accepted.
  assert.equal(validateScene(goodScene), null);
});

test("deploy + publish a 3D scene end to end", async () => {
  const { owner, call } = await setup();
  const bad = await call("POST", "/api/developer/games/g1/versions", owner,
    { version: "3.0.0", scene: { ...goodScene3d, platforms: [{ x: 0, y: 0, w: 1, h: 1 }] } });
  assert.equal(bad.status, 400);
  const ok = await call("POST", "/api/developer/games/g1/versions", owner,
    { version: "3.0.0", scene: goodScene3d });
  assert.equal(ok.status, 201);
  await call("POST", "/api/developer/games/g1/publish", owner,
    { versionId: ok.data.version.id });
  const scene = await call("GET", "/api/games/g1/scene");
  assert.equal(scene.status, 200);
  assert.equal(scene.data.scene.format, "3d");
  assert.equal(scene.data.scene.platforms[0].d, 9);
});
