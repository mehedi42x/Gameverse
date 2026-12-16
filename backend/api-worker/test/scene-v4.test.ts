import { test } from "node:test";
import assert from "node:assert/strict";
import worker, { validateScene, validateDeployManifest } from "../src/index.ts";
import { hashToken } from "../src/auth.ts";

// Scene format v4: any game (parkour / collect / adventure / obby), not
// only parkour. Backward compatible with v3; protected Boy/Girl fields
// (model/rig/movement/animation/speed/jump/gravity) are always rejected.

// Minimal in-memory D1 fake covering exactly the deploy/publish/scene SQL.
function fakeDb() {
  const users = new Map<string, any>();
  const sessions = new Map<string, string>();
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
    async all() { return { results: [] }; },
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
  db.users.set("u1", { id: "u1", email: "owner@x.com", username: "owner",
    password_hash: "x", character_type: "boy", developer_enabled: 1,
    is_admin: 0, suspended_at: null, created_at: "now" });
  db.sessions.set(await hashToken("token-u1"), "u1");
  db.games.set("g1", { id: "g1", developer_id: "u1", title: "Coin Valley",
    status: "draft", current_version_id: null, max_players: 50 });
  const env = { DB: db as any, ALLOWED_ORIGIN: "https://example.com" };
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await worker.fetch(new Request(`https://api.test${path}`, {
      method,
      headers: { "content-type": "application/json",
        authorization: "Bearer token-u1" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }), env);
    return { status: res.status, data: await res.json() as any };
  };
  return { db, call };
}

const obj = (extra: Record<string, unknown> = {}) => ({
  id: "coin-1", type: "coin", x: 0, y: 11, z: 6, sx: 1, sy: 1, sz: 1,
  rotY: 45, color: "#f59e0b", texture: "none", solid: false,
  animation: { kind: "spin", axis: "y", distance: 0, speed: 90 },
  logic: { onTouch: "collect", amount: 1, message: "", target: "" },
  ...extra,
});

// A collect-all adventure scene: no finish gate (optional in v4).
const goodSceneV4 = {
  format: "3d",
  version: 4,
  spawn: { x: 0, y: 11, z: -2 },
  platforms: [
    { x: 0, y: 9.4, z: 0, w: 30, d: 40, h: 1.2, color: "#16a34a" },
    { x: 8, y: 10.4, z: 14, w: 6, d: 6, h: 1.2, color: "#2563eb" },
  ],
  checkpoints: [{ x: 0, y: 11, z: 10 }],
  voidY: -20,
  sky: { color: "#87ceeb", fog: 120 },
  objects: [
    obj(),
    obj({ id: "coin-2", x: 3, z: 9 }),
    obj({ id: "tree-1", type: "tree", x: -6, y: 10, z: 4, sx: 2, sy: 4, sz: 2,
      rotY: 0, color: "#15803d", texture: "grass", solid: true,
      animation: { kind: "none", axis: "y", distance: 0, speed: 0 },
      logic: { onTouch: "none", amount: 0, message: "", target: "" } }),
    obj({ id: "house-1", type: "house", x: -9, y: 12, z: 16, sx: 6, sy: 5, sz: 6,
      color: "#b45309", texture: "brick", solid: true,
      animation: { kind: "none", axis: "y", distance: 0, speed: 0 },
      logic: { onTouch: "message", amount: 0, message: "Welcome home!", target: "" } }),
    obj({ id: "lava-1", type: "box", x: 6, y: 10.1, z: 2, sx: 4, sy: 0.4, sz: 4,
      color: "#ef4444", texture: "lava", solid: false,
      animation: { kind: "bob", axis: "y", distance: 0.3, speed: 1 },
      logic: { onTouch: "damage", amount: 1, message: "Hot!", target: "" } }),
    obj({ id: "door-1", type: "door", x: 0, y: 11.5, z: 20, sx: 2, sy: 3, sz: 0.4,
      color: "#7c3aed", texture: "wood", solid: false,
      animation: { kind: "none", axis: "y", distance: 0, speed: 0 },
      logic: { onTouch: "teleport", amount: 0, message: "", target: "coin-1" } }),
    obj({ id: "enemy-1", type: "enemy", x: 5, y: 11, z: 12,
      color: "#dc2626", texture: "checker", solid: false,
      animation: { kind: "move", axis: "x", distance: 4, speed: 1.5 },
      logic: { onTouch: "damage", amount: 1, message: "", target: "" } }),
    obj({ id: "npc-1", type: "npc", x: -3, y: 11, z: 8,
      color: "#0ea5e9", texture: "none", solid: true,
      animation: { kind: "bounce", axis: "y", distance: 0.2, speed: 2 },
      logic: { onTouch: "message", amount: 0, message: "Collect every coin!", target: "" } }),
  ],
  triggers: [
    { x: 0, y: 11, z: 16, r: 5, action: "message", message: "Almost there" },
  ],
  rules: { winCondition: "collect_all", lives: 3, timerSec: 300 },
};

const goodSceneV3 = {
  format: "3d",
  spawn: { x: 0, y: 10, z: -2 },
  platforms: [{ x: 0, y: 8.8, z: 0, w: 9, d: 9, h: 1.2, color: "#7c5cff" }],
  checkpoints: [{ x: 1, y: 10.6, z: 9 }],
  finish: { x: 1, y: 10.6, z: 9, w: 5, d: 5, h: 4 },
  voidY: -20,
};

test("v4: valid collect scene (no finish) and finish scene accepted", () => {
  assert.equal(validateScene(goodSceneV4), null);
  assert.equal(validateScene({ ...goodSceneV4,
    finish: { x: 0, y: 11, z: 24, w: 5, d: 5, h: 4, color: "#f59e0b" },
    rules: { winCondition: "finish", lives: 1, timerSec: 0 } }), null);
  assert.equal(validateScene({ ...goodSceneV4,
    rules: { winCondition: "reach_score", lives: 99, timerSec: 86400,
      scoreTarget: 500 } }), null);
  // Minimal v4: only the v3 core fields, version bumped.
  const { sky, objects, triggers, rules, ...core } = goodSceneV4 as any;
  assert.equal(validateScene({ ...core,
    finish: { x: 0, y: 11, z: 24, w: 5, d: 5, h: 4 } }), null);
  // Every allowlisted type/texture/animation/logic value is accepted.
  const types = ["box", "sphere", "cylinder", "cone", "tree", "house", "rock",
    "coin", "star", "npc", "enemy", "door", "sign"];
  assert.equal(validateScene({ ...goodSceneV4,
    objects: types.map((type, i) => obj({ id: `o-${i}`, type })) }), null);
});

test("v3 and legacy scenes still work unchanged", () => {
  assert.equal(validateScene(goodSceneV3), null); // no version field
  assert.equal(validateScene({ ...goodSceneV3, version: 3 }), null);
  assert.equal(validateScene({ // legacy 2D
    spawn: { x: 60, y: 360 },
    platforms: [{ x: 0, y: 420, w: 260, h: 24 }],
    checkpoints: [{ x: 40, y: 360 }],
    finish: { x: 400, y: 300, w: 80, h: 120 }, voidY: 700,
  }), null);
  // finish stays required outside v4.
  const { finish, ...noFinish } = goodSceneV3 as any;
  assert.match(validateScene(noFinish)!, /finish/);
  assert.match(validateScene({ ...noFinish, version: 3 })!, /finish/);
  // Bad versions are rejected, never guessed.
  assert.match(validateScene({ ...goodSceneV4, version: 5 })!, /version must be 3 or 4/);
  assert.match(validateScene({ ...goodSceneV4, version: "4" })!, /version must be 3 or 4/);
  assert.match(validateScene({ ...goodSceneV4, format: "2d" })!, /require scene\.format "3d"/);
  const { format, ...noFormat } = goodSceneV4 as any;
  assert.match(validateScene(noFormat)!, /require scene\.format "3d"/);
});

test("v4: invalid type/texture/animation/logic/rules/sky rejected", () => {
  const withObj = (o: unknown) => validateScene({ ...goodSceneV4, objects: [o] });
  assert.match(withObj(obj({ type: "dragon" }))!, /objects\[0\]\.type must be one of/);
  assert.match(withObj(obj({ texture: "diamond" }))!, /objects\[0\]\.texture must be one of/);
  assert.match(withObj(obj({ animation: { kind: "fly", axis: "y", distance: 1, speed: 1 } }))!,
    /animation\.kind must be one of/);
  assert.match(withObj(obj({ animation: { kind: "move", axis: "w", distance: 1, speed: 1 } }))!,
    /animation\.axis must be one of/);
  assert.match(withObj(obj({ logic: { onTouch: "explode", amount: 1 } }))!,
    /logic\.onTouch must be one of/);
  assert.match(validateScene({ ...goodSceneV4,
    rules: { winCondition: "survive", lives: 3, timerSec: 0 } })!,
    /rules\.winCondition must be one of/);
  assert.match(validateScene({ ...goodSceneV4, sky: { color: "skyblue", fog: 10 } })!,
    /sky\.color must be a hex/);
  assert.match(validateScene({ ...goodSceneV4, sky: { color: "#87ceeb", fog: -1 } })!,
    /sky\.fog/);
  assert.match(validateScene({ ...goodSceneV4, sky: { color: "#87ceeb", fog: 100001 } })!,
    /sky\.fog/);
  assert.match(validateScene({ ...goodSceneV4, sky: "#87ceeb" })!, /sky must be an object/);
});

test("v4: parkour mechanics (island/hammer/spring/cycle/climb/stages)", () => {
  const objs = [
    obj({ id: "i1", type: "island", color: "#4ade80", color2: "#8a5a33" }),
    obj({ id: "h1", type: "hammer",
      animation: { kind: "swing", distance: 3.6, speed: 3, phase: 1, amplitude: 0.92 },
      logic: { onTouch: "kill", message: "Hammer!" } }),
    obj({ id: "s1", type: "spring", logic: { onTouch: "spring", amount: 11.5 } }),
    obj({ id: "sp1", type: "spike", logic: { onTouch: "kill" } }),
    obj({ id: "l1", type: "ladder", climb: true }),
    obj({ id: "c1", type: "crystal", cycle: { period: 4, on: 2.4, phase: 0.5 } }),
    obj({ id: "b1", type: "box", crumble: true, solid: true }),
    obj({ id: "g1", type: "gate" }), obj({ id: "cl1", type: "cloud" }),
    obj({ id: "ba1", type: "balloon" }),
  ];
  assert.equal(validateScene({ ...goodSceneV4, objects: objs,
    stages: [{ name: "Stage 1", fromCheckpoint: -1 },
      { name: "Stage 2", fromCheckpoint: 0 }] }), null);
  const withObj = (o: unknown) => validateScene({ ...goodSceneV4, objects: [o] });
  assert.match(withObj(obj({ type: "box", cycle: { period: 2, on: 2 } }))!,
    /cycle\.on/);
  assert.match(withObj(obj({ type: "box", cycle: { period: 0.1, on: 0.05 } }))!,
    /cycle\.period/);
  assert.match(withObj(obj({ type: "box", crumble: "yes" }))!, /crumble/);
  assert.match(withObj(obj({ type: "ladder", climb: 1 }))!, /climb/);
  assert.match(withObj(obj({ type: "hammer",
    animation: { kind: "swing", distance: 3, speed: 2, amplitude: 9 } }))!,
    /amplitude/);
  assert.match(validateScene({ ...goodSceneV4,
    stages: [{ name: "", fromCheckpoint: 0 }] })!, /stages\[0\]\.name/);
  assert.match(validateScene({ ...goodSceneV4,
    stages: [{ name: "X", fromCheckpoint: 999 }] })!, /fromCheckpoint/);
});

test("v4: numeric bounds, string limits, solid, duplicate ids", () => {
  const withObj = (o: unknown) => validateScene({ ...goodSceneV4, objects: [o] });
  assert.match(withObj(obj({ x: Infinity }))!, /objects\[0\]\.x/);
  assert.match(withObj(obj({ z: 2e6 }))!, /objects\[0\]\.z/);
  assert.match(withObj(obj({ sx: 0 }))!, /objects\[0\]\.sx/);
  assert.match(withObj(obj({ sy: 10001 }))!, /objects\[0\]\.sy/);
  assert.match(withObj(obj({ rotY: NaN }))!, /objects\[0\]\.rotY/);
  assert.match(withObj(obj({ solid: "yes" }))!, /objects\[0\]\.solid must be a boolean/);
  assert.match(withObj(obj({ animation: { kind: "move", axis: "x", distance: 1e9, speed: 1 } }))!,
    /animation\.distance/);
  assert.match(withObj(obj({ animation: { kind: "spin", axis: "y", distance: 0, speed: 1e9 } }))!,
    /animation\.speed/);
  assert.match(withObj(obj({ logic: { onTouch: "collect", amount: 1e9 } }))!, /logic\.amount/);
  assert.match(withObj(obj({ logic: { onTouch: "message", message: "x".repeat(501) } }))!,
    /logic\.message/);
  assert.match(withObj(obj({ logic: { onTouch: "teleport", target: "x".repeat(129) } }))!,
    /logic\.target/);
  assert.match(validateScene({ ...goodSceneV4,
    objects: [obj(), obj({ x: 5 })] })!, /duplicated/); // same id "coin-1"
  // Rules bounds.
  for (const rules of [
    { winCondition: "finish", lives: 0, timerSec: 0 },
    { winCondition: "finish", lives: 100, timerSec: 0 },
    { winCondition: "finish", lives: 1.5, timerSec: 0 },
    { winCondition: "finish", lives: 3, timerSec: -1 },
    { winCondition: "finish", lives: 3, timerSec: 86401 },
    { winCondition: "reach_score", lives: 3, timerSec: 0, scoreTarget: 0 },
    { winCondition: "reach_score", lives: 3, timerSec: 0, scoreTarget: -5 },
  ]) {
    assert.match(validateScene({ ...goodSceneV4, rules })!, /scene\.rules\./,
      JSON.stringify(rules));
  }
  // Trigger bounds.
  assert.match(validateScene({ ...goodSceneV4,
    triggers: [{ x: 0, y: 0, z: 0, r: 0, action: "message", message: "" }] })!,
    /triggers\[0\]\.r/);
  assert.match(validateScene({ ...goodSceneV4,
    triggers: [{ x: 0, y: 0, z: 0, r: 10001, action: "message", message: "" }] })!,
    /triggers\[0\]\.r/);
  assert.match(validateScene({ ...goodSceneV4,
    triggers: [{ x: 0, y: 0, r: 5, action: "message", message: "" }] })!,
    /triggers\[0\]\.z/);
});

test("v4: object and trigger count limits", () => {
  const many = (n: number) => Array.from({ length: n },
    (_, i) => obj({ id: `o-${i}` }));
  assert.equal(validateScene({ ...goodSceneV4, objects: many(2000) }), null);
  assert.match(validateScene({ ...goodSceneV4, objects: many(2001) })!,
    /objects must be an array of at most 2000/);
  const trig = (n: number) => Array.from({ length: n },
    () => ({ x: 0, y: 11, z: 0, r: 3, action: "message", message: "hi" }));
  assert.equal(validateScene({ ...goodSceneV4, triggers: trig(200) }), null);
  assert.match(validateScene({ ...goodSceneV4, triggers: trig(201) })!,
    /triggers must be an array of at most 200/);
});

test("protected Boy/Girl fields are rejected anywhere in the scene", () => {
  const attempts: [string, unknown][] = [
    ["rules.speed", { ...goodSceneV4, rules: { ...goodSceneV4.rules, speed: 20 } }],
    ["rules.jumpPower", { ...goodSceneV4, rules: { ...goodSceneV4.rules, jumpPower: 30 } }],
    ["rules.gravity", { ...goodSceneV4, rules: { ...goodSceneV4.rules, gravity: -5 } }],
    ["rules.walk_speed", { ...goodSceneV4, rules: { ...goodSceneV4.rules, walk_speed: 20 } }],
    ["scene.gravity", { ...goodSceneV4, gravity: -5 }],
    ["scene.speed", { ...goodSceneV4, speed: 20 }],
    ["scene.character", { ...goodSceneV4, character: "robot" }],
    ["scene.model", { ...goodSceneV4, model: "custom.glb" }],
    ["scene.movement", { ...goodSceneV4, movement: "custom" }],
    ["scene.animation", { ...goodSceneV4, animation: "custom" }],
    ["scene.rig", { ...goodSceneV4, rig: "custom" }],
    ["objects[0].speed", { ...goodSceneV4, objects: [obj({ speed: 99 })] }],
    ["objects[0].logic.speed", { ...goodSceneV4,
      objects: [obj({ logic: { onTouch: "collect", amount: 1, speed: 99 } })] }],
    ["characterSystem override", { ...goodSceneV4,
      characterSystem: { protected: false } }],
    ["characterSystem movement", { ...goodSceneV4,
      characterSystem: { protected: true, movement: "custom" } }],
    // Even a v3 scene cannot smuggle protected fields in.
    ["v3 rules.speed", { ...goodSceneV3, rules: { speed: 20 } }],
  ];
  for (const [label, scene] of attempts) {
    assert.match(validateScene(scene)!, /protected/, label);
  }
  // An object's own animation speed is legitimate and stays allowed,
  // as is a characterSystem block that only restates platform control.
  assert.equal(validateScene({ ...goodSceneV4,
    objects: [obj({ animation: { kind: "spin", axis: "y", distance: 0, speed: 180 } })] }), null);
  assert.equal(validateScene({ ...goodSceneV4, characterSystem: {
    protected: true, characters: ["boy", "girl"],
    movement: "platform-controlled", animation: "platform-controlled",
  } }), null);
  // Manifest protected checks are kept and extended to movement fields.
  assert.match(validateDeployManifest({ speed: 20 }, "Coin Valley")!, /protected/);
  assert.match(validateDeployManifest({ rules: { jumpPower: 30 } }, "Coin Valley")!,
    /protected/);
  assert.match(validateDeployManifest({ character: "robot" }, "Coin Valley")!, /protected/);
  assert.equal(validateDeployManifest({ title: "Coin Valley", characterSystem: {
    protected: true, characters: ["boy", "girl"],
    movement: "platform-controlled", animation: "platform-controlled",
  } }, "Coin Valley"), null);
});

test("engine-controlled controls/HUD/input overrides are rejected", () => {
  // Joystick, jump, camera, chat/settings buttons and all HUD controls are
  // completely engine-controlled — no scene field may change/remove/replace
  // them, at the top level or nested in rules / object logic / manifest.
  const attempts: [string, unknown][] = [
    ["scene.controls", { ...goodSceneV4, controls: { joystick: false } }],
    ["scene.hud", { ...goodSceneV4, hud: { chat: false } }],
    ["scene.joystick", { ...goodSceneV4, joystick: "custom" }],
    ["scene.buttons", { ...goodSceneV4, buttons: [] }],
    ["scene.input", { ...goodSceneV4, input: { jump: "KeyF" } }],
    ["rules.controls", { ...goodSceneV4, rules: { ...goodSceneV4.rules, controls: {} } }],
    ["rules.hud", { ...goodSceneV4, rules: { ...goodSceneV4.rules, hud: {} } }],
    ["rules.input", { ...goodSceneV4, rules: { ...goodSceneV4.rules, input: {} } }],
    ["objects[0].logic.controls", { ...goodSceneV4,
      objects: [obj({ logic: { onTouch: "message", message: "hi", controls: {} } })] }],
    ["objects[0].joystick", { ...goodSceneV4, objects: [obj({ joystick: false })] }],
    ["objects[0].logic.hud", { ...goodSceneV4,
      objects: [obj({ logic: { onTouch: "message", message: "hi", hud: {} } })] }],
    ["jumpButton", { ...goodSceneV4, jumpButton: { visible: false } }],
    ["chat_button", { ...goodSceneV4, chat_button: { visible: false } }],
    ["settingsButton", { ...goodSceneV4, settingsButton: null }],
    ["v3 scene.controls", { ...goodSceneV3, controls: {} }],
  ];
  for (const [label, scene] of attempts) {
    assert.match(validateScene(scene)!, /engine-controlled/, label);
  }
  // Same via the package manifest.
  assert.match(validateDeployManifest({ controls: {} }, "Coin Valley")!,
    /engine-controlled/);
  assert.match(validateDeployManifest({ hud: { joystick: false } }, "Coin Valley")!,
    /engine-controlled/);
  // A sign/message merely mentioning controls is fine — only keys are blocked.
  assert.equal(validateScene({ ...goodSceneV4, objects: [
    obj({ id: "sign-1", type: "sign",
      logic: { onTouch: "message", message: "Use the joystick and jump button!" } }),
  ] }), null);
});

test("v4 deploy + publish + scene fetch end to end; v3 still deploys", async () => {
  const { call } = await setup();
  const badType = await call("POST", "/api/developer/games/g1/versions",
    { version: "4.0.0", scene: { ...goodSceneV4, objects: [obj({ type: "dragon" })] } });
  assert.equal(badType.status, 400);
  assert.match(badType.data.error, /objects\[0\]\.type/);
  const badProtected = await call("POST", "/api/developer/games/g1/versions",
    { version: "4.0.0",
      scene: { ...goodSceneV4, rules: { ...goodSceneV4.rules, jumpPower: 30 } } });
  assert.equal(badProtected.status, 400);
  assert.match(badProtected.data.error, /protected/);
  const badControls = await call("POST", "/api/developer/games/g1/versions",
    { version: "4.0.0", scene: { ...goodSceneV4, hud: { joystick: false } } });
  assert.equal(badControls.status, 400);
  assert.match(badControls.data.error, /engine-controlled/);

  const ok = await call("POST", "/api/developer/games/g1/versions",
    { version: "4.0.0", scene: goodSceneV4 });
  assert.equal(ok.status, 201);
  // Not published yet: players cannot fetch it.
  assert.equal((await call("GET", "/api/games/g1/scene")).status, 404);
  const pub = await call("POST", "/api/developer/games/g1/publish",
    { versionId: ok.data.version.id });
  assert.equal(pub.status, 200);
  const scene = await call("GET", "/api/games/g1/scene");
  assert.equal(scene.status, 200);
  assert.equal(scene.data.scene.version, 4);
  assert.equal(scene.data.scene.objects.length, goodSceneV4.objects.length);
  assert.equal(scene.data.scene.objects[0].logic.onTouch, "collect");
  assert.equal(scene.data.scene.rules.winCondition, "collect_all");
  assert.equal(scene.data.scene.sky.color, "#87ceeb");
  assert.equal(scene.data.scene.triggers[0].r, 5);
  assert.equal(scene.data.manifest.characterSystem.protected, true);

  // A v3 version of the same game still deploys and publishes after v4.
  const v3 = await call("POST", "/api/developer/games/g1/versions",
    { version: "4.0.1", scene: goodSceneV3 });
  assert.equal(v3.status, 201);
  await call("POST", "/api/developer/games/g1/publish",
    { versionId: v3.data.version.id });
  const scene3 = await call("GET", "/api/games/g1/scene");
  assert.equal(scene3.status, 200);
  assert.equal(scene3.data.scene.format, "3d");
  assert.equal(scene3.data.scene.finish.w, 5);
});
