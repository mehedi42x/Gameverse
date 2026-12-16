import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import worker, { validateScene, SCENE_OBJECT_TYPES } from "../src/index.ts";
import { hashToken } from "../src/auth.ts";

// FarmVerse part A: scene v4 + scene.farming contract. The backend
// validates the farming block (plots/shop/market/crops) and the new
// plot/shop/market/barn object types; protected Boy/Girl and
// engine-control keys stay rejected anywhere, including inside farming.

// Minimal in-memory D1 fake covering exactly the deploy/publish/scene SQL
// (same pattern as scene-v4.test.ts).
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
  db.games.set("g1", { id: "g1", developer_id: "u1", title: "FarmVerse",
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
  id: "plot-1", type: "plot", x: -12, y: 0.15, z: -8, sx: 4, sy: 0.3, sz: 4,
  rotY: 0, color: "#78350f", texture: "checker", solid: false,
  animation: { kind: "none", axis: "y", distance: 0, speed: 0 },
  logic: { onTouch: "none", amount: 0, message: "", target: "" },
  ...extra,
});

const crop = (extra: Record<string, unknown> = {}) => ({
  id: "carrot", name: "Carrot", seedPrice: 10, sellPrice: 18,
  growthSec: 180, yield: 3, color: "#f97316", unlockLevel: 1, ...extra,
});

const farming = (extra: Record<string, unknown> = {}) => ({
  enabled: true,
  currencyName: "Farm Coins",
  startingCoins: 500,
  plots: [{ id: "plot-1", x: -12, y: 0, z: -8 },
    { id: "plot-2", x: -4, y: 0, z: -8 }],
  shop: { x: 30, y: 0, z: -14 },
  market: { x: 32, y: 0, z: 10 },
  crops: [crop(), crop({ id: "watermelon", name: "Watermelon",
    seedPrice: 150, sellPrice: 400, growthSec: 960, yield: 2,
    color: "#16a34a", unlockLevel: 10 })],
  ...extra,
});

// A farming scene: v4, no finish gate, new object types.
const farmScene = {
  format: "3d",
  version: 4,
  name: "FarmVerse",
  spawn: { x: -30, y: 0, z: -14 },
  platforms: [
    { x: 0, y: -1, z: 0, w: 96, d: 72, h: 1, color: "#4ade80", texture: "grass" },
  ],
  checkpoints: [],
  voidY: -10,
  sky: { color: "#87ceeb", fog: 170 },
  objects: [
    obj(),
    obj({ id: "plot-2", x: -4 }),
    obj({ id: "shop", type: "shop", x: 30, y: 2.5, z: -20, sx: 8, sy: 5, sz: 7,
      color: "#0ea5e9", texture: "wood", solid: true }),
    obj({ id: "market", type: "market", x: 32, y: 2.5, z: 16, sx: 9, sy: 5, sz: 7,
      color: "#f59e0b", texture: "wood", solid: true }),
    obj({ id: "barn", type: "barn", x: -32, y: 3.5, z: 16, sx: 12, sy: 7, sz: 9,
      color: "#b91c1c", texture: "wood", solid: true }),
    obj({ id: "farmhouse", type: "house", x: -30, y: 3, z: -22, sx: 10, sy: 6, sz: 8,
      color: "#fef3c7", texture: "brick", solid: true }),
  ],
  rules: { lives: 99 },
  farming: farming(),
};

test("farming: valid scene + new plot/shop/market/barn types accepted", () => {
  for (const t of ["plot", "shop", "market", "barn"]) {
    assert.ok((SCENE_OBJECT_TYPES as readonly string[]).includes(t), t);
  }
  assert.equal(validateScene(farmScene), null);
  // Each new type on its own, and boundary values.
  for (const type of ["plot", "shop", "market", "barn"]) {
    assert.equal(validateScene({ ...farmScene,
      objects: [obj({ id: `o-${type}`, type })] }), null, type);
  }
  assert.equal(validateScene({ ...farmScene, farming: farming({
    startingCoins: 0, currencyName: "x".repeat(32),
    crops: [crop({ seedPrice: 0, sellPrice: 0, growthSec: 1, yield: 1,
      unlockLevel: 1, color: "#abc" }),
      crop({ id: "c2", growthSec: 86400, yield: 100, unlockLevel: 99 })],
  }) }), null);
  assert.equal(validateScene({ ...farmScene,
    farming: farming({ startingCoins: 100000, enabled: false }) }), null);
  // Count limits: 200 plots / 50 crops pass.
  assert.equal(validateScene({ ...farmScene, farming: farming({
    plots: Array.from({ length: 200 }, (_, i) => ({ id: `p-${i}`, x: i, y: 0, z: 0 })),
    crops: Array.from({ length: 50 }, (_, i) => crop({ id: `c-${i}` })),
  }) }), null);
  // Scenes without farming are unchanged.
  const { farming: _f, ...noFarming } = farmScene as any;
  assert.equal(validateScene(noFarming), null);
});

test("farming: invalid crop/plot/shop/market/currency rejected", () => {
  const withFarming = (f: unknown) => validateScene({ ...farmScene, farming: f });
  const bad: [string, unknown, RegExp][] = [
    ["farming not object", "yes", /farming must be an object/],
    ["enabled not bool", farming({ enabled: "yes" }), /farming\.enabled must be a boolean/],
    ["currencyName empty", farming({ currencyName: "" }), /currencyName/],
    ["currencyName too long", farming({ currencyName: "x".repeat(33) }), /currencyName/],
    ["startingCoins -1", farming({ startingCoins: -1 }), /startingCoins/],
    ["startingCoins too big", farming({ startingCoins: 100001 }), /startingCoins/],
    ["startingCoins fractional", farming({ startingCoins: 1.5 }), /startingCoins/],
    ["plots empty", farming({ plots: [] }), /farming\.plots must be an array of 1-1000/],
    ["plots too many", farming({ plots: Array.from({ length: 1001 },
      (_, i) => ({ id: `p-${i}`, x: 0, y: 0, z: 0 })) }), /farming\.plots/],
    ["plot duplicate id", farming({ plots: [
      { id: "plot-1", x: 0, y: 0, z: 0 }, { id: "plot-1", x: 4, y: 0, z: 0 }] }),
      /plots\[1\]\.id "plot-1" is duplicated/],
    ["plot missing id", farming({ plots: [{ x: 0, y: 0, z: 0 }] }), /plots\[0\]\.id/],
    ["plot coord NaN", farming({ plots: [{ id: "p", x: NaN, y: 0, z: 0 }] }),
      /plots\[0\]\.x/],
    ["plot coord huge", farming({ plots: [{ id: "p", x: 0, y: 0, z: 2e6 }] }),
      /plots\[0\]\.z/],
    ["shop missing coord", farming({ shop: { x: 1, y: 0 } }), /farming\.shop\.z/],
    ["market not object", farming({ market: null }), /farming\.market must be an object/],
    ["crops empty", farming({ crops: [] }), /farming\.crops must be an array of 1-50/],
    ["crops too many", farming({ crops: Array.from({ length: 51 },
      (_, i) => crop({ id: `c-${i}` })) }), /farming\.crops/],
    ["crop duplicate id", farming({ crops: [crop(), crop()] }),
      /crops\[1\]\.id "carrot" is duplicated/],
    ["crop name empty", farming({ crops: [crop({ name: "" })] }), /crops\[0\]\.name/],
    ["seedPrice negative", farming({ crops: [crop({ seedPrice: -1 })] }),
      /crops\[0\]\.seedPrice/],
    ["sellPrice fractional", farming({ crops: [crop({ sellPrice: 2.5 })] }),
      /crops\[0\]\.sellPrice/],
    ["growthSec 0", farming({ crops: [crop({ growthSec: 0 })] }), /growthSec/],
    ["growthSec too big", farming({ crops: [crop({ growthSec: 604801 })] }), /growthSec/],
    ["yield 0", farming({ crops: [crop({ yield: 0 })] }), /crops\[0\]\.yield/],
    ["yield 101", farming({ crops: [crop({ yield: 101 })] }), /crops\[0\]\.yield/],
    ["yield fractional", farming({ crops: [crop({ yield: 1.5 })] }), /crops\[0\]\.yield/],
    ["unlockLevel 0", farming({ crops: [crop({ unlockLevel: 0 })] }), /unlockLevel/],
    ["unlockLevel 100", farming({ crops: [crop({ unlockLevel: 100 })] }), /unlockLevel/],
    ["color named", farming({ crops: [crop({ color: "orange" })] }),
      /crops\[0\]\.color must be a hex/],
  ];
  for (const [label, f, re] of bad) {
    assert.match(withFarming(f)!, re, label);
  }
});

test("farming: protected/control keys still rejected inside farming", () => {
  const attempts: [string, unknown][] = [
    ["crops[0].speed", farming({ crops: [crop({ speed: 99 })] })],
    ["crops[0].jumpPower", farming({ crops: [crop({ jumpPower: 9 })] })],
    ["crops[0].gravity", farming({ crops: [crop({ gravity: -5 })] })],
    ["crops[0].character", farming({ crops: [crop({ character: "robot" })] })],
    ["farming.controls", farming({ controls: { joystick: false } })],
    ["farming.hud", farming({ hud: { chat: false } })],
    ["plots[0].joystick", farming({ plots: [{ id: "p", x: 0, y: 0, z: 0, joystick: false }] })],
    ["shop.input", farming({ shop: { x: 1, y: 0, z: 1, input: {} } })],
  ];
  for (const [label, f] of attempts) {
    assert.match(validateScene({ ...farmScene, farming: f })!,
      /protected|engine-controlled/, label);
  }
});

test("generated games/farmverse/scene.json is a valid farming scene", () => {
  const scene = JSON.parse(readFileSync(
    new URL("../../../games/farmverse/scene.json", import.meta.url), "utf8"));
  assert.equal(validateScene(scene), null);
  assert.equal(scene.version, 4);
  assert.equal(scene.farming.enabled, true);
  assert.equal(scene.farming.currencyName, "Farm Coins");
  assert.equal(scene.farming.startingCoins, 500);
  assert.equal(scene.farming.plots.length, 600);
  assert.equal(scene.farming.crops.length, 28);
  assert.deepEqual(scene.farming.crops.map((c: any) => c.id),
    ["carrot", "potato", "tomato", "wheat", "corn", "cabbage",
      "strawberry", "pumpkin", "sunflower", "watermelon",
      "pineapple", "grape", "mango", "dragonfruit", "coffee", "saffron",
      "goldenapple", "crystalberry", "starfruit", "moonmelon",
      "dragonpepper", "rainbowcorn", "phoenixflower", "emeraldgrape",
      "royalsaffron", "diamondrose", "cosmicpumpkin", "auroraberry"]);
  for (const c of scene.farming.crops) {
    assert.ok(c.growthSec >= 180 && c.growthSec <= 259200, c.id);
    assert.ok(c.yield >= 1 && c.yield <= 5, c.id);
    assert.ok(c.unlockLevel >= 1 && c.unlockLevel <= 28, c.id);
  }
  // Every farming plot matches a plot object; shop/market/barn exist.
  const byId = new Map(scene.objects.map((o: any) => [o.id, o]));
  for (const p of scene.farming.plots) {
    const o = byId.get(p.id) as any;
    assert.ok(o && o.type === "plot" && o.x === p.x && o.z === p.z, p.id);
  }
  assert.equal((byId.get("shop") as any).type, "shop");
  assert.equal((byId.get("market") as any).type, "market");
  assert.equal(byId.get("barn"), undefined);
  // v2.1: one small house per land, vine fence, tall solid shops.
  assert.equal(scene.objects.filter((o: any) => o.type === "house").length, 6);
  assert.ok(scene.objects.filter((o: any) => o.id.includes("-vine-")).length >= 120);
  assert.ok((byId.get("shop") as any).sy >= 5);
  assert.ok((byId.get("market") as any).sy >= 5);
  assert.equal(scene.finish, undefined);
  assert.equal(scene.rules.lives, undefined); // no health bar
  assert.equal(scene.voidY, -25);
  assert.deepEqual(scene.bounds,
    { minX: -40.6, maxX: 40.6, minZ: -60.6, maxZ: 60.6 });
  assert.equal(scene.farming.ownerName, "Mehedi");
  // v2.8: default only group 0 (first 10, one side) open; every
  // other group fully locked, unlock 10 same side only.
  assert.equal(scene.farming.multiplayer.enabled, true);
  assert.equal(scene.farming.multiplayer.maxPlayers, 6);
  assert.equal(scene.farming.multiplayer.plotsPerLand, 100);
  assert.equal(scene.farming.plots.filter((p: any) => !p.locked).length, 60);
  for (let slot = 0; slot < 6; slot++) {
    assert.equal(scene.farming.plots.filter((p: any) => p.land === slot).length, 100);
    for (const g of [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]) {
      const gp = scene.farming.plots.filter(
        (p: any) => p.land === slot && p.group === g);
      assert.equal(gp.length, 10);
      // One side of the small road only: all z on one side of land centre.
      const landZ = scene.farming.plots.filter((q: any) => q.land === slot)
        .map((q: any) => q.z);
      const centreZ = (Math.min(...landZ) + Math.max(...landZ)) / 2;
      assert.equal(new Set(gp.map((p: any) =>
        Math.sign(p.z - centreZ))).size, 1);
      const lockedCount = gp.filter((p: any) => p.locked).length;
      assert.equal(lockedCount, g === 0 ? 0 : 10);
    }
    assert.equal((byId.get(`board-land-${slot}`) as any).type, "sign");
  }
  assert.equal(scene.farming.crops.filter((c: any) => c.premium).length, 18);
  for (const t of ["rare", "epic", "legendary", "mythic"])
    assert.equal(scene.farming.crops.filter((c: any) => c.tier === t).length, 3, t);
  assert.equal((byId.get("shop") as any).solid, true);
  assert.equal((byId.get("market") as any).solid, true);
  // Owner name is rendered on the land board in 3D, not in messages.
  for (const o of scene.objects) {
    assert.ok(!o.logic?.message?.includes("Mehedi"), o.id);
  }
  assert.equal((byId.get("shopkeeper") as any).type, "npc");
  assert.equal((byId.get("marketkeeper") as any).type, "npc");
  // Nothing floats or bobs: every object base sits on the ground.
  for (const o of scene.objects) {
    if (o.id.includes("-vine-")) continue; // vines grow on the fence
    assert.ok(Math.abs(o.y - o.sy / 2) <= 0.31, `${o.id} floats`);
    assert.equal(o.animation.kind, "none", `${o.id} animates in air`);
  }
  // Ground top is y=0 and spawn stands on it.
  assert.equal(scene.platforms[0].y + scene.platforms[0].h, 0);
  assert.equal(scene.spawn.y, 0);
});

test("farming deploy + publish + scene fetch end to end", async () => {
  const { call } = await setup();
  const badCrop = await call("POST", "/api/developer/games/g1/versions",
    { version: "1.0.0", scene: { ...farmScene,
      farming: farming({ crops: [crop({ seedPrice: -5 })] }) } });
  assert.equal(badCrop.status, 400);
  assert.match(badCrop.data.error, /farming\.crops\[0\]\.seedPrice/);
  const badPlot = await call("POST", "/api/developer/games/g1/versions",
    { version: "1.0.0", scene: { ...farmScene,
      farming: farming({ plots: [{ id: "p", x: 0, y: 0, z: 0 },
        { id: "p", x: 4, y: 0, z: 0 }] }) } });
  assert.equal(badPlot.status, 400);
  assert.match(badPlot.data.error, /duplicated/);
  const badProtected = await call("POST", "/api/developer/games/g1/versions",
    { version: "1.0.0", scene: { ...farmScene,
      farming: farming({ crops: [crop({ speed: 99 })] }) } });
  assert.equal(badProtected.status, 400);
  assert.match(badProtected.data.error, /protected/);

  const ok = await call("POST", "/api/developer/games/g1/versions",
    { version: "1.0.0", scene: farmScene });
  assert.equal(ok.status, 201);
  assert.equal((await call("GET", "/api/games/g1/scene")).status, 404);
  const pub = await call("POST", "/api/developer/games/g1/publish",
    { versionId: ok.data.version.id });
  assert.equal(pub.status, 200);
  const scene = await call("GET", "/api/games/g1/scene");
  assert.equal(scene.status, 200);
  assert.equal(scene.data.scene.version, 4);
  assert.equal(scene.data.scene.farming.currencyName, "Farm Coins");
  assert.equal(scene.data.scene.farming.startingCoins, 500);
  assert.equal(scene.data.scene.farming.plots.length, 2);
  assert.equal(scene.data.scene.farming.crops[0].id, "carrot");
  assert.equal(scene.data.scene.farming.shop.x, 30);
  assert.equal(scene.data.scene.farming.market.z, 10);
  assert.deepEqual(scene.data.scene.objects.map((o: any) => o.type),
    ["plot", "plot", "shop", "market", "barn", "house"]);
  assert.equal(scene.data.manifest.characterSystem.protected, true);
});

test("scene.bounds invisible-wall validation", () => {
  const base = JSON.parse(readFileSync(
    new URL("../../../games/farmverse/scene.json", import.meta.url), "utf8"));
  assert.equal(validateScene(base), null);
  const noBounds = { ...base }; delete noBounds.bounds;
  assert.equal(validateScene(noBounds), null); // optional, backward compatible
  assert.match(validateScene({ ...base, bounds: "wall" })!, /bounds must be an object/);
  assert.match(validateScene({ ...base,
    bounds: { minX: 10, maxX: -10, minZ: -5, maxZ: 5 } })!, /maxX > minX/);
  assert.match(validateScene({ ...base,
    bounds: { minX: -5, maxX: 5, minZ: 5, maxZ: 5 } })!, /maxZ > minZ/);
  assert.match(validateScene({ ...base,
    bounds: { minX: -5, maxX: "x", minZ: -5, maxZ: 5 } })!, /bounds\.maxX/);
  assert.match(validateScene({ ...base,
    bounds: { minX: -200000, maxX: 200000, minZ: -5, maxZ: 5 } })!, /span/);
  assert.match(validateScene({ ...base,
    farming: { ...base.farming, ownerName: "" } })!, /ownerName/);
  assert.match(validateScene({ ...base,
    farming: { ...base.farming, ownerName: 42 } })!, /ownerName/);
});

test("farming locked plot price + crop shape/premium validation", () => {
  const base = JSON.parse(readFileSync(
    new URL("../../../games/farmverse/scene.json", import.meta.url), "utf8"));
  assert.equal(validateScene(base), null);
  const badPrice = structuredClone(base);
  badPrice.farming.plots[0].price = -1;
  assert.match(validateScene(badPrice)!, /plots\[0\]\.price/);
  const badLocked = structuredClone(base);
  badLocked.farming.plots[0].locked = "yes";
  assert.match(validateScene(badLocked)!, /plots\[0\]\.locked/);
  const badShape = structuredClone(base);
  badShape.farming.crops[0].shape = "square";
  assert.match(validateScene(badShape)!, /crops\[0\]\.shape/);
  const badTier = structuredClone(base);
  badTier.farming.crops[0].tier = "godlike";
  assert.match(validateScene(badTier)!, /crops\[0\]\.tier/);
  const badPremium = structuredClone(base);
  badPremium.farming.crops[0].premium = 1;
  assert.match(validateScene(badPremium)!, /crops\[0\]\.premium/);
});

test("plant-id-fix: idField validates, locked-plot crop transplants", async () => {
  const { migrateFarmStatePlots, extractFarmConfig, initialFarmState } =
    await import("../src/farm-authority.ts");
  const scene = JSON.parse(readFileSync(
    new URL("../../../games/farmverse/scene.json", import.meta.url), "utf8"));
  assert.equal(scene.interactions.interactables[0].idField, "localId");
  assert.equal(validateScene(scene), null);
  const bad = structuredClone(scene);
  bad.interactions.interactables[0].idField = "x;evil";
  assert.match(validateScene(bad)!, /idField/);
  const ex = extractFarmConfig(scene);
  assert.equal(ex.ok, true);
  if (!ex.ok) return;
  const cfg = ex.extracted.config;
  const st = initialFarmState(cfg);
  // Old both-sides starter crop on now-locked north plot.
  (st.plots as Record<string, unknown>)["land0-plot-2"] = {
    status: "growing", cropId: "mango",
    plantedAtMs: 1000, readyAtMs: 2000, wateredAtMs: 1000 };
  (st.plots as Record<string, unknown>)["land0-plot-3"] =
    { status: "empty" };
  const mig = migrateFarmStatePlots(st, cfg);
  assert.equal(mig.plots["land0-plot-2"], undefined);
  assert.equal(mig.plots["land0-plot-3"], undefined);
  const homes = Object.entries(mig.plots)
    .filter(([, p]) => p.status === "growing");
  assert.equal(homes.length, 1);
  assert.ok(cfg.plotIds.includes(homes[0][0]), "crop on starter plot");
  assert.equal((homes[0][1] as { readyAtMs: number }).readyAtMs, 2000);
});
