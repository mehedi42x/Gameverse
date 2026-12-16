import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  extractFarmConfig, farmActionFingerprint, initialFarmState,
  validateFarmConfig, validateFarmState, applyFarmAction,
  buyPlotGroup, ownedPlotIds, publicPlotGroups, publicFarmState,
  farmLevelForXp, farmXp, farmLevel,
  publicRemoteFarmState, buildRemoteFarmSync,
  MAX_REMOTE_FARM_MEMBERS, type FarmState,
} from "../src/farm-authority.ts";
import {
  resolvePushConfig, pushStatus, validatePushSubscription,
  validatePushMessage, buildPushSendRequest, sendPush,
  publicPushSubscription, MAX_PUSH_SUBSCRIPTIONS_PER_USER,
  type PushFetchLike,
} from "../src/push.ts";
import { hashToken } from "../src/auth.ts";
import worker from "../src/index.ts";

// ---------------------------------------------------------------------------
// Plot groups: extraction from the published scene
// ---------------------------------------------------------------------------

const farmScene = {
  format: "3d", version: 4,
  farming: {
    enabled: true, currencyName: "Farm Coins", startingCoins: 500,
    multiplayer: { enabled: true, maxPlayers: 6, lands: 2, plotsPerLand: 6 },
    shop: { x: 0, y: 0, z: 0 }, market: { x: 1, y: 0, z: 0 },
    plots: [
      { id: "land0-plot-1", localId: "plot-1", land: 0, x: 0, y: 0, z: 0,
        locked: false, group: 0, groupPrice: 0 },
      { id: "land0-plot-2", localId: "plot-2", land: 0, x: 1, y: 0, z: 0,
        locked: false, group: 0, groupPrice: 0 },
      { id: "land0-plot-3", localId: "plot-3", land: 0, x: 2, y: 0, z: 0,
        locked: true, group: 1, groupPrice: 300, price: 300 },
      { id: "land0-plot-4", localId: "plot-4", land: 0, x: 3, y: 0, z: 0,
        locked: true, group: 1, groupPrice: 300, price: 300 },
      { id: "land0-plot-5", localId: "plot-5", land: 0, x: 4, y: 0, z: 0,
        locked: true, group: 2, price: 1000 },
      { id: "land0-plot-6", localId: "plot-6", land: 0, x: 5, y: 0, z: 0,
        locked: true, group: 2, price: 1000 },
      // Other land's copy: never part of the template config.
      { id: "land1-plot-1", localId: "plot-1", land: 1, x: 6, y: 0, z: 0,
        locked: false, group: 0, groupPrice: 0 },
      { id: "land1-plot-3", localId: "plot-3", land: 1, x: 7, y: 0, z: 0,
        locked: true, group: 1, groupPrice: 300 },
    ],
    crops: [
      { id: "carrot", name: "Carrot", seedPrice: 10, sellPrice: 18,
        growthSec: 180, yield: 3, color: "#f97316", unlockLevel: 1 },
    ],
  },
};

function extractedConfig() {
  const r = extractFarmConfig(farmScene);
  assert.equal(r.ok, true);
  if (!r.ok) throw new Error("farm config extraction failed");
  return r.extracted.config;
}

test("plot groups: extraction keeps starter plots, groups/prices from scene", () => {
  const config = extractedConfig();
  // Starter API preserved: plotIds are the unlocked plots only.
  assert.deepEqual(config.plotIds, ["land0-plot-1", "land0-plot-2"]);
  assert.deepEqual(config.plotGroups, [
    { group: 1, price: 300, plotIds: ["land0-plot-3", "land0-plot-4"] },
    // groupPrice absent -> repeated per-plot price is the group price.
    { group: 2, price: 1000, plotIds: ["land0-plot-5", "land0-plot-6"] },
  ]);
  assert.deepEqual(validateFarmConfig(config), []);

  // Locked plot without a group becomes a one-plot group at its
  // scene price; inconsistent group prices are never sold at a
  // guessed price.
  const messy = structuredClone(farmScene) as typeof farmScene & {
    farming: { plots: Record<string, unknown>[] };
  };
  messy.farming.plots.push(
    { id: "land0-plot-7", land: 0, x: 8, y: 0, z: 0, locked: true,
      price: 50 },
    { id: "land0-plot-8", land: 0, x: 9, y: 0, z: 0, locked: true,
      group: 3, groupPrice: 100 },
    { id: "land0-plot-9", land: 0, x: 10, y: 0, z: 0, locked: true,
      group: 3, groupPrice: 200 },
  );
  const r = extractFarmConfig(messy);
  assert.equal(r.ok, true);
  if (r.ok) {
    // Group 3 (conflicting groupPrice 100 vs 200) is excluded; the
    // groupless priced plot is modelled as implicit group 3 @ 50.
    assert.deepEqual(r.extracted.config.plotGroups?.map(
      (g) => [g.group, g.price]), [[1, 300], [2, 1000], [3, 50]]);
  }

  // Config validation: overlap, duplicate group, price cap.
  assert.ok(validateFarmConfig({ ...config, plotGroups: [
    { group: 1, price: 1, plotIds: ["land0-plot-1"] }] }).length > 0);
  assert.ok(validateFarmConfig({ ...config, plotGroups: [
    { group: 1, price: 1, plotIds: ["a"] },
    { group: 1, price: 1, plotIds: ["b"] }] }).length > 0);
  assert.ok(validateFarmConfig({ ...config, plotGroups: [
    { group: 1, price: 2_000_000_000, plotIds: ["a"] }] }).length > 0);
});

test("plot groups: one-side paired lines, starter line stays server plots", () => {
  // FarmVerse v2.7.0 shape: starter line open both sides, group 0 =
  // south lines 0-1 (5 open + 5 locked @0), group 1 = north lines
  // 0-1 (5 open + 5 locked @1500). Server starter plotIds must stay
  // the 10 open plots so existing server crops are never overwritten.
  const plots: Record<string, unknown>[] = [];
  for (let line = 0; line < 2; line++) {
    for (const side of ["north", "south"]) {
      for (let row = 0; row < 5; row++) {
        const n = line * 10 + (side === "north" ? row + 1 : row + 6);
        const group = side === "south" ? 0 : 1;
        plots.push({ id: `land0-plot-${n}`, localId: `plot-${n}`,
          land: 0, x: line, y: 0, z: side === "south" ? row + 1 : -row - 1,
          locked: line > 0, group,
          groupPrice: group === 0 ? 0 : 1500,
          price: group === 0 ? 0 : 1500 });
      }
    }
  }
  const r = extractFarmConfig({ format: "3d", version: 4, farming: {
    enabled: true, currencyName: "Farm Coins", startingCoins: 500,
    plots, crops: farmScene.farming.crops } });
  assert.equal(r.ok, true);
  if (!r.ok) return;
  const config = r.extracted.config;
  assert.equal(config.plotIds.length, 10);
  assert.deepEqual(config.plotGroups?.map((g) =>
    [g.group, g.price, g.plotIds.length]), [[0, 0, 5], [1, 1500, 5]]);
  const state = initialFarmState(config);
  const bought = buyPlotGroup(state, config,
    { type: "buy_plot_group", group: 0, idempotencyKey: "buy-south0" },
    1000);
  assert.equal(bought.ok, true);
  if (bought.ok) {
    assert.equal(bought.state.balance, 500); // free group, no charge
    assert.deepEqual(bought.state.unlockedGroups, [0]);
    assert.equal(ownedPlotIds(bought.state, config).length, 15);
  }
});

test("buy_plot_group: scene price, any order, idempotent, never negative", () => {
  const config = extractedConfig();
  let state = initialFarmState(config); // 500 coins
  assert.deepEqual(ownedPlotIds(state, config), config.plotIds);
  // Any unowned group is purchasable; affordable tracks SERVER balance.
  assert.deepEqual(publicPlotGroups(state, config).map(
    (g) => [g.group, g.owned, g.purchasable, g.affordable]),
  [[1, false, true, true], [2, false, true, false]]);

  // Locked plot is not plantable before purchase; unknown stays unknown.
  const lockedPlant = applyFarmAction(state, config,
    { type: "plant", plotId: "land0-plot-3", cropId: "carrot",
      idempotencyKey: "plant-lock1" }, 1000);
  assert.deepEqual([lockedPlant.ok, !lockedPlant.ok && lockedPlant.code],
    [false, "plot_locked"]);
  const unknownPlant = applyFarmAction(state, config,
    { type: "plant", plotId: "nope", cropId: "carrot",
      idempotencyKey: "plant-lock2" }, 1000);
  assert.deepEqual([unknownPlant.ok, !unknownPlant.ok && unknownPlant.code],
    [false, "unknown_plot"]);

  // Later group first is allowed (matches client save flow); it
  // fails here only on price: 1000 > 500 server balance.
  const skip = buyPlotGroup(state, config,
    { type: "buy_plot_group", group: 2, price: 0,
      idempotencyKey: "buy-group2a" }, 1000);
  assert.deepEqual([skip.ok, !skip.ok && skip.code],
    [false, "insufficient_balance"]);
  // With enough server coins the later group buys first, and the
  // earlier group remains purchasable afterwards.
  const rich = { ...initialFarmState(config), balance: 2000 };
  const laterFirst = buyPlotGroup(rich, config,
    { type: "buy_plot_group", group: "2",
      idempotencyKey: "buy-group2rich" }, 1000);
  assert.equal(laterFirst.ok, true);
  if (laterFirst.ok) {
    assert.deepEqual([laterFirst.state.balance,
      laterFirst.state.unlockedGroups], [1000, [2]]);
    assert.deepEqual(validateFarmState(laterFirst.state, config), []);
    const earlier = buyPlotGroup(laterFirst.state, config,
      { type: "buy_plot_group", group: 1,
        idempotencyKey: "buy-group1rich" }, 1000);
    assert.equal(earlier.ok, true);
    if (earlier.ok) {
      assert.deepEqual([earlier.state.balance,
        earlier.state.unlockedGroups], [700, [1, 2]]);
    }
  }
  const unknown = buyPlotGroup(state, config,
    { type: "buy_plot_group", group: 9, idempotencyKey: "buy-group9a" },
    1000);
  assert.deepEqual([unknown.ok, !unknown.ok && unknown.code],
    [false, "unknown_plot_group"]);
  // Numeric-string group is the same intent as the number (and the
  // fingerprint normalises it), but a non-numeric group is invalid.
  assert.equal(
    farmActionFingerprint({ type: "buy_plot_group", group: "1" }),
    farmActionFingerprint({ type: "buy_plot_group", group: 1 }));
  assert.equal(buyPlotGroup(state, config,
    { type: "buy_plot_group", group: "x", idempotencyKey: "buy-group1x" },
    1000).ok, false);

  // Client price 0 is ignored; the scene price 300 is charged.
  const bought = buyPlotGroup(state, config,
    { type: "buy_plot_group", group: 1, price: 0, balance: 999999,
      idempotencyKey: "buy-group1a" }, 1000);
  assert.equal(bought.ok, true);
  if (!bought.ok) return;
  assert.deepEqual([bought.delta, bought.balanceAfter,
    bought.event.action, bought.event.quantity],
  [-300, 200, "buy_plot_group", 2]);
  state = bought.state;
  assert.deepEqual(state.unlockedGroups, [1]);
  assert.deepEqual(validateFarmState(state, config), []);
  assert.ok(ownedPlotIds(state, config).includes("land0-plot-3"));

  // Replay: no double charge. Same key, different group: conflict.
  const replay = buyPlotGroup(state, config,
    { type: "buy_plot_group", group: 1, idempotencyKey: "buy-group1a" },
    2000);
  assert.deepEqual([replay.ok, replay.ok && replay.replayed,
    replay.ok && replay.state.balance], [true, true, 200]);
  const conflict = buyPlotGroup(state, config,
    { type: "buy_plot_group", group: 2, idempotencyKey: "buy-group1a" },
    2000);
  assert.deepEqual([conflict.ok, !conflict.ok && conflict.code],
    [false, "idempotency_conflict"]);
  // Fingerprint binds only the honoured intent (group), not the price.
  assert.equal(
    farmActionFingerprint({ type: "buy_plot_group", group: 1, price: 0 }),
    farmActionFingerprint({ type: "buy_plot_group", group: 1 }));

  // Owned group under a new key (retry after a lost response; the
  // client mints a fresh key per tap): no-charge success, never
  // re-charged, never a spurious failure.
  const again = buyPlotGroup(state, config,
    { type: "buy_plot_group", group: 1, idempotencyKey: "buy-group1b" },
    2000);
  assert.equal(again.ok, true);
  if (again.ok) {
    assert.deepEqual([again.delta, again.state.balance,
      again.state.unlockedGroups], [0, 200, [1]]);
    state = again.state;
  }

  // Next group costs 1000 > 200: rejected, balance untouched.
  const poor = buyPlotGroup(state, config,
    { type: "buy_plot_group", group: 2, idempotencyKey: "buy-group2b" },
    2000);
  assert.deepEqual([poor.ok, !poor.ok && poor.code],
    [false, "insufficient_balance"]);
  assert.equal(state.balance, 200);

  // Purchased plot is plantable at the scene seed price.
  const planted = applyFarmAction(state, config,
    { type: "plant", plotId: "land0-plot-3", cropId: "carrot",
      idempotencyKey: "plant-new01" }, 3000);
  assert.equal(planted.ok, true);
  if (planted.ok) assert.equal(planted.state.balance, 190);
});

test("plot groups: any-order/unknown unlockedGroups kept, tampering invalid", () => {
  const config = extractedConfig();
  const base = initialFarmState(config);
  // Buying group 2 before group 1 is valid state (any order).
  const skipped: FarmState = { ...base, unlockedGroups: [2],
    plots: { ...base.plots, "land0-plot-5": { status: "empty" },
      "land0-plot-6": { status: "empty" } } };
  assert.deepEqual(validateFarmState(skipped, config), []);
  // Crop on an unpurchased group's plot, no unlockedGroups at all.
  const freeCrop: FarmState = { ...base, plots: { ...base.plots,
    "land0-plot-3": { status: "growing", cropId: "carrot",
      plantedAtMs: 0, readyAtMs: 1000, wateredAtMs: null } } };
  assert.ok(validateFarmState(freeCrop, config).length > 0);
  // Duplicates are corrupt; a group absent from the current scene
  // (layout renumbering) is preserved, not fatal.
  assert.ok(validateFarmState(
    { ...base, unlockedGroups: [1, 1] }, config).length > 0);
  assert.deepEqual(validateFarmState(
    { ...base, unlockedGroups: [7] }, config), []);
  // Pre-plot-group state_json (no unlockedGroups) still validates.
  assert.deepEqual(validateFarmState(base, config), []);
});

test("xp/level: server grants XP, level derives, seeds unlock by level", () => {
  assert.deepEqual([0, 99, 100, 250].map(farmLevelForXp), [1, 1, 2, 3]);
  const config = {
    startingCoins: 500, plotIds: ["p1", "p2"],
    crops: [
      { id: "carrot", seedPrice: 10, sellPrice: 18, growthSec: 60,
        yield: 3, unlockLevel: 1 },
      { id: "potato", seedPrice: 15, sellPrice: 28, growthSec: 60,
        yield: 3, unlockLevel: 2 },
    ],
  };
  let state = initialFarmState(config);
  assert.deepEqual([state.xp, state.level], [0, 1]);
  // unlockLevel 2 is locked at server level 1...
  const locked = applyFarmAction(state, config,
    { type: "plant", plotId: "p1", cropId: "potato",
      idempotencyKey: "xp-locked1" }, 0);
  assert.deepEqual([locked.ok, !locked.ok && locked.code],
    [false, "crop_locked"]);
  // ...until server XP reaches 100 (plant +2, harvest +10, sell +1ea).
  state = { ...state, xp: 88, inventory: { carrot: 5 } };
  const sold = applyFarmAction(state, config,
    { type: "sell", cropId: "carrot", quantity: 5,
      idempotencyKey: "xp-sell001" }, 0);
  assert.equal(sold.ok, true);
  if (!sold.ok) return;
  assert.deepEqual([sold.xp, sold.level, sold.state.xp, sold.state.level],
    [93, 1, 93, 1]);
  state = sold.state;
  const planted = applyFarmAction(state, config,
    { type: "plant", plotId: "p1", cropId: "carrot",
      idempotencyKey: "xp-plant01" }, 0);
  assert.equal(planted.ok, true);
  if (!planted.ok) return;
  assert.deepEqual([planted.xp, planted.level], [95, 1]);
  const watered = applyFarmAction(planted.state, config,
    { type: "water", plotId: "p1", idempotencyKey: "xp-water01" }, 0);
  assert.equal(watered.ok, true);
  if (!watered.ok) return;
  assert.equal(watered.xp, 95); // watering grants no XP
  const harvested = applyFarmAction(watered.state, config,
    { type: "harvest", plotId: "p1", idempotencyKey: "xp-harv001" },
    61_000);
  assert.equal(harvested.ok, true);
  if (!harvested.ok) return;
  assert.deepEqual([harvested.xp, harvested.level], [105, 2]);
  // Now the level-2 seed plants on a server plot.
  const potato = applyFarmAction(harvested.state, config,
    { type: "plant", plotId: "p2", cropId: "potato",
      idempotencyKey: "xp-plant02" }, 62_000);
  assert.equal(potato.ok, true);
  // Public state exposes xp+level; replay does not double-grant.
  const view = publicFarmState(harvested.state, config, 62_000);
  assert.deepEqual([view.xp, view.level], [105, 2]);
  const replay = applyFarmAction(harvested.state, config,
    { type: "harvest", plotId: "p1", idempotencyKey: "xp-harv001" },
    63_000);
  assert.deepEqual([replay.ok, replay.ok && replay.xp], [true, 105]);
  // Legacy level-only state keeps its level (xp seeded, no demotion),
  // and a stale stored level never overrides higher xp.
  const legacy: FarmState = { ...initialFarmState(config), level: 3 };
  delete legacy.xp;
  assert.deepEqual([farmXp(legacy), farmLevel(legacy)], [200, 3]);
  assert.deepEqual(validateFarmState(legacy, config), []);
  const legacyPlant = applyFarmAction(legacy, config,
    { type: "plant", plotId: "p1", cropId: "potato",
      idempotencyKey: "xp-legacy1" }, 0);
  assert.equal(legacyPlant.ok, true);
  if (legacyPlant.ok) {
    assert.deepEqual([legacyPlant.xp, legacyPlant.level], [202, 3]);
  }
});

test("plot groups: 100 plots/land in groups of 10, generic scene prices", () => {
  // New layout shape: 10 starter + 9 locked groups x 10 = 100/land,
  // replicated over 6 lands. groupPrice repeated on only the first
  // plot of each group; prices escalate per group from the scene.
  const plots: Record<string, unknown>[] = [];
  for (let land = 0; land < 6; land++) {
    for (let i = 0; i < 100; i++) {
      const group = Math.floor(i / 10);
      plots.push({
        id: `land${land}-plot-${i + 1}`, localId: `plot-${i + 1}`,
        land, x: i, y: 0, z: land,
        locked: group > 0, group,
        ...(group > 0 && i % 10 === 0
          ? { groupPrice: group * 1000 } : {}),
      });
    }
  }
  const scene = { farming: {
    enabled: true, currencyName: "Farm Coins", startingCoins: 5000,
    multiplayer: { enabled: true, lands: 6, plotsPerLand: 100 },
    shop: { x: 0, y: 0, z: 0 }, market: { x: 1, y: 0, z: 0 },
    plots,
    crops: [{ id: "carrot", name: "Carrot", seedPrice: 10,
      sellPrice: 18, growthSec: 60, yield: 3, unlockLevel: 1 }],
  } };
  const r = extractFarmConfig(scene);
  assert.equal(r.ok, true);
  if (!r.ok) return;
  const config = r.extracted.config;
  assert.equal(config.plotIds.length, 10);
  assert.deepEqual(config.plotGroups?.map(
    (g) => [g.group, g.price, g.plotIds.length]),
  [1, 2, 3, 4, 5, 6, 7, 8, 9].map((g) => [g, g * 1000, 10]));
  // Buy a later group first with sufficient server coins.
  let state = initialFarmState(config); // 5000
  const bought = buyPlotGroup(state, config,
    { type: "buy_plot_group", group: 3, idempotencyKey: "buy-100g03" },
    1000);
  assert.equal(bought.ok, true);
  if (!bought.ok) return;
  state = bought.state;
  assert.deepEqual([state.balance, state.unlockedGroups], [2000, [3]]);
  assert.equal(ownedPlotIds(state, config).length, 20);
  const planted = applyFarmAction(state, config,
    { type: "plant", plotId: "land0-plot-31", cropId: "carrot",
      idempotencyKey: "plant-100a" }, 2000);
  assert.equal(planted.ok, true);
  // Same layout without `land` fields (localId replication only)
  // extracts the same 100-plot template instead of overflowing.
  const noLand = structuredClone(scene) as typeof scene;
  for (const p of noLand.farming.plots) delete p.land;
  const r2 = extractFarmConfig(noLand);
  assert.equal(r2.ok, true);
  if (r2.ok) {
    assert.equal(r2.extracted.config.plotIds.length, 10);
    assert.equal(r2.extracted.config.plotGroups?.length, 9);
  }
  // Price variants: catalog price, groupPrice 0 + repeated price,
  // and differing per-plot prices summed.
  const variants = extractFarmConfig({ farming: {
    enabled: true, startingCoins: 0,
    shop: { x: 0, y: 0, z: 0 }, market: { x: 1, y: 0, z: 0 },
    plotGroups: [{ group: 1, price: 700 }],
    plots: [
      { id: "s1", x: 0, y: 0, z: 0, locked: false },
      { id: "a1", x: 1, y: 0, z: 0, locked: true, group: 1 },
      { id: "a2", x: 2, y: 0, z: 0, locked: true, group: 1 },
      { id: "b1", x: 3, y: 0, z: 0, locked: true, group: 2,
        groupPrice: 0, price: 300 },
      { id: "b2", x: 4, y: 0, z: 0, locked: true, group: 2,
        groupPrice: 0, price: 300 },
      { id: "c1", x: 5, y: 0, z: 0, locked: true, group: 3, price: 100 },
      { id: "c2", x: 6, y: 0, z: 0, locked: true, group: 3, price: 250 },
    ],
    crops: [{ id: "carrot", name: "Carrot", seedPrice: 10,
      sellPrice: 18, growthSec: 60, yield: 3, unlockLevel: 1 }],
  } });
  assert.equal(variants.ok, true);
  if (variants.ok) {
    assert.deepEqual(variants.extracted.config.plotGroups?.map(
      (g) => [g.group, g.price]), [[1, 700], [2, 300], [3, 350]]);
  }
});

// ---------------------------------------------------------------------------
// Remote crop/decor sync (pure view + member selection)
// ---------------------------------------------------------------------------

function richState(): FarmState {
  const config = extractedConfig();
  const state = initialFarmState(config);
  state.balance = 777;
  state.level = 3;
  state.inventory = { carrot: 9 };
  state.processed = { "secret-key-1": "fingerprint" };
  state.daily = { date: "2026-12-15", planted: { carrot: 2 },
    watered: 1, harvested: {}, sold: {}, claimed: [] };
  state.unlockedGroups = [1];
  state.plots["land0-plot-3"] = { status: "empty" };
  state.plots["land0-plot-4"] = { status: "empty" };
  state.plots["land0-plot-1"] = { status: "growing", cropId: "carrot",
    plantedAtMs: 1000, readyAtMs: 181_000, wateredAtMs: 2000 };
  state.decorations = { owned: { "lamp-post": 2 }, placed: [
    { instanceId: "lamp-1", decorationId: "lamp-post", x: 3, y: 4,
      rotation: 90 }] };
  return state;
}

test("remote view: crops/decor only, no private farm data", () => {
  const config = extractedConfig();
  const view = publicRemoteFarmState(richState(), config, 61_000);
  assert.equal(view.level, 3);
  assert.deepEqual(view.unlockedGroups, [1]);
  assert.deepEqual(view.plots["land0-plot-1"], {
    status: "growing", cropId: "carrot", readyAtMs: 181_000,
    remainingMs: 120_000, needsWater: false });
  assert.deepEqual(view.plots["land0-plot-3"], {
    status: "empty", cropId: null, readyAtMs: null,
    remainingMs: 0, needsWater: false });
  // Unpurchased group plots are not exposed as owned.
  assert.equal("land0-plot-5" in view.plots, false);
  assert.deepEqual(view.decorations.placed, [
    { instanceId: "lamp-1", decorationId: "lamp-post", x: 3, y: 4,
      rotation: 90 }]);
  const json = JSON.stringify(view);
  for (const secret of ["777", "balance", "inventory", "processed",
    "secret-key-1", "daily", "owned"]) {
    assert.ok(!json.includes(secret), `remote view leaks ${secret}`);
  }
});

test("remote sync: own excluded, deduped, slot order, capped, honest gaps", () => {
  const config = extractedConfig();
  const members = [
    { userId: "me", username: "Me", slot: 0, state: richState(),
      version: 1 },
    { userId: "u2", username: "Two", slot: 2, state: richState(),
      version: 7 },
    { userId: "u2", username: "Two", slot: 5, state: null, version: null },
    { userId: "u3", username: "Three", slot: 1, state: null,
      version: null },
    { userId: "u4", username: "Four", slot: 3,
      state: { balance: -1 }, version: 2 },
  ];
  const sync = buildRemoteFarmSync(members, config, 61_000, "me");
  assert.deepEqual(sync.map((m) => m.userId), ["u3", "u2", "u4"]);
  assert.deepEqual(sync.map((m) => m.available), [false, true, false]);
  assert.equal(sync[1].farmVersion, 7);
  assert.equal(sync[0].farm, null);
  assert.equal(sync[2].farm, null);

  const many = Array.from({ length: 80 }, (_, i) => ({
    userId: `user-${i}`, username: `U${i}`, slot: i,
    state: richState(), version: 1 }));
  const capped = buildRemoteFarmSync(
    [{ userId: "me", username: "Me", slot: 0, state: richState(),
      version: 1 }, ...many], config, 61_000, "me", 1000);
  assert.equal(capped.length, MAX_REMOTE_FARM_MEMBERS);
  assert.ok(capped.every((m) => m.userId !== "me"));
});

// ---------------------------------------------------------------------------
// Push: disabled by default, validation, no fake send
// ---------------------------------------------------------------------------

const pushEnv = {
  PUSH_ENABLED: "true", PUSH_PROVIDER: "owner-provider",
  PUSH_API_KEY: "test-push-key", PUSH_API_URL: "https://push.example/send",
};

test("push config: only exact 'true' + provider/key/https enables", () => {
  assert.equal(resolvePushConfig({}).enabled, false);
  assert.equal(resolvePushConfig({ ...pushEnv, PUSH_ENABLED: "1" }).enabled,
    false);
  assert.equal(resolvePushConfig({ ...pushEnv, PUSH_ENABLED: "TRUE" })
    .enabled, false);
  assert.equal(resolvePushConfig({ ...pushEnv, PUSH_API_KEY: undefined })
    .enabled, false);
  assert.equal(resolvePushConfig({ ...pushEnv, PUSH_PROVIDER: undefined })
    .enabled, false);
  assert.equal(resolvePushConfig(
    { ...pushEnv, PUSH_API_URL: "http://push.example/send" }).enabled,
    false);
  assert.equal(resolvePushConfig(pushEnv).enabled, true);
  assert.deepEqual(pushStatus(pushEnv),
    { enabled: true, provider: "owner-provider" });
  assert.deepEqual(pushStatus({}), { enabled: false, provider: null });
  assert.ok(!JSON.stringify(pushStatus(pushEnv)).includes("test-push-key"));
});

test("push subscriptions: platform validation, token never in public view", () => {
  const android = validatePushSubscription({
    platform: "android", token: "fcm-token_ABC:1234567890",
    deviceLabel: " Mehedi's M12 " });
  assert.equal(android.ok, true);
  if (android.ok) {
    assert.equal(android.subscription.deviceLabel, "Mehedi's M12");
    assert.equal(android.subscription.keysJson, null);
  }
  assert.equal(validatePushSubscription({
    platform: "ios", token: "a".repeat(64) }).ok, true);
  const web = validatePushSubscription({
    platform: "web", token: "https://push.example/sub/abc123",
    keys: { p256dh: "B".repeat(40), auth: "c".repeat(16) } });
  assert.equal(web.ok, true);
  if (web.ok) assert.ok(web.subscription.keysJson?.includes("p256dh"));

  for (const bad of [
    { platform: "windows", token: "x".repeat(32) },
    { platform: "android", token: "short" },
    { platform: "android", token: "has space in token value" },
    { platform: "android", token: "line\nbreak-token-value" },
    { platform: "web", token: "http://push.example/sub/abc123",
      keys: { p256dh: "B".repeat(40), auth: "c".repeat(16) } },
    { platform: "web", token: "https://push.example/sub/abc123" },
    { platform: "android", token: "fcm-token_ABC:1234567890",
      deviceLabel: "x".repeat(65) },
    null, "token",
  ]) {
    assert.equal(validatePushSubscription(bad).ok, false, JSON.stringify(bad));
  }

  // Extra row fields must not leak through the mapper.
  const row = {
    id: "s1", user_id: "u1", platform: "android", device_label: "M12",
    created_at: "2026-12-15", updated_at: "2026-12-15",
    last_seen_at: null, token: "secret-token", token_hash: "abc",
    keys_json: "{}",
  };
  const view = publicPushSubscription(row);
  assert.deepEqual(Object.keys(view).sort(),
    ["createdAt", "deviceLabel", "id", "lastSeenAt", "platform",
     "updatedAt"]);
  assert.ok(!JSON.stringify(view).includes("secret-token"));
});

test("sendPush: disabled is a no-network no-op; enabled never fakes ok", async () => {
  const sub = { platform: "android" as const,
    token: "fcm-token_ABC:1234567890", keysJson: null, deviceLabel: "" };
  const message = { title: "Crop ready", body: "Carrots are ready",
    data: { gameId: "game-1" } };
  let calls = 0;
  const okFetch: PushFetchLike = async (url, init) => {
    calls++;
    assert.equal(url, "https://push.example/send");
    assert.equal(init.headers.authorization, "Bearer test-push-key");
    const body = JSON.parse(init.body);
    assert.deepEqual([body.provider, body.platform, body.token,
      body.notification.title],
    ["owner-provider", "android", sub.token, "Crop ready"]);
    return { ok: true, status: 202, json: async () => ({}) };
  };

  const disabled = await sendPush({}, sub, message, okFetch);
  assert.deepEqual([disabled.ok, !disabled.ok && disabled.disabled],
    [false, true]);
  assert.equal(calls, 0);
  assert.equal(buildPushSendRequest({}, sub, validatePushMessage(message)!),
    null);

  assert.deepEqual(await sendPush(pushEnv, sub, message, okFetch),
    { ok: true, provider: "owner-provider", status: 202 });
  assert.equal(calls, 1);

  const failing: PushFetchLike = async () =>
    ({ ok: false, status: 410, json: async () => ({}) });
  const failed = await sendPush(pushEnv, sub, message, failing);
  assert.deepEqual([failed.ok, !failed.ok && failed.disabled,
    !failed.ok && "status" in failed && failed.status],
  [false, false, 410]);

  const down: PushFetchLike = async () => { throw new Error("down"); };
  assert.equal((await sendPush(pushEnv, sub, message, down)).ok, false);

  // Invalid message is rejected before any call.
  const invalid = await sendPush(pushEnv, sub, { title: " " }, okFetch);
  assert.equal(invalid.ok, false);
  assert.equal(calls, 1);
  assert.equal(validatePushMessage({ title: "x".repeat(121) }), null);
  assert.equal(validatePushMessage(
    { title: "Hi", data: { blob: "x".repeat(2000) } }), null);
});

test("migration 0019: push subscriptions + buy_plot_group ledger action", () => {
  const sql = readFileSync(new URL(
    "../../../database/migrations/0019_push_farm_plot_groups.sql",
    import.meta.url), "utf8");
  assert.match(sql, /CREATE TABLE IF NOT EXISTS push_subscriptions/);
  assert.match(sql, /token_hash TEXT NOT NULL UNIQUE/);
  assert.match(sql, /CHECK \(platform IN \('android', 'ios', 'web'\)\)/);
  assert.match(sql, /'buy_plot_group'/);
  assert.match(sql, /INSERT OR IGNORE INTO farm_ledger_new/);
});

// ---------------------------------------------------------------------------
// Endpoints (fake D1)
// ---------------------------------------------------------------------------

async function fakeEnv(opts: {
  pushEnabled?: boolean;
  missingPushTable?: boolean;
  ledgerRejectsBuyGroup?: boolean;
} = {}) {
  const users: Record<string, Record<string, unknown>> = {};
  const tokens: Record<string, string> = {};
  for (const [id, username] of [["user-1", "Mehedi"], ["user-2", "Two"],
    ["user-3", "Three"], ["user-4", "Four"], ["user-9", "Outsider"]]) {
    users[id] = { id, email: `${id}@example.com`, username,
      password_hash: "x", character_type: "boy", developer_enabled: 1,
      is_admin: 0, suspended_at: null, created_at: "2026-12-15",
      avatar_url: null, display_name: null, bio: null,
      profile_display_name: null, profile_bio: null };
    tokens[id] = `session-token-${id}-0123456789`;
  }
  const byHash = new Map<string, Record<string, unknown>>();
  for (const [id, token] of Object.entries(tokens)) {
    byHash.set(await hashToken(token), users[id]);
  }
  const sceneJson = JSON.stringify(farmScene);
  const farmState = new Map<string, Record<string, any>>();
  const farmLedger: Record<string, any>[] = [];
  const pushSubs: Record<string, any>[] = [];
  const now = Date.now();
  const lobbyMembers: Record<string, any>[] = [
    { game_id: "game-1", lobby_id: "lobby-1", user_id: "user-1",
      slot: 0, username: "Mehedi", last_seen: now },
    { game_id: "game-1", lobby_id: "lobby-1", user_id: "user-2",
      slot: 1, username: "Two", last_seen: now },
    // Stale presence: excluded from remote sync.
    { game_id: "game-1", lobby_id: "lobby-1", user_id: "user-3",
      slot: 2, username: "Three", last_seen: now - 60_000 },
    // Different lobby: never visible to lobby-1.
    { game_id: "game-1", lobby_id: "lobby-2", user_id: "user-4",
      slot: 0, username: "Four", last_seen: now },
  ];
  // user-2 has a rich farm; user-3/user-4 too (must not be exposed).
  for (const id of ["user-2", "user-3", "user-4"]) {
    farmState.set(`${id}:game-1`, { balance: 777, level: 3,
      state_json: JSON.stringify(richState()), version: 7 });
  }
  const missingPush = () => {
    if (opts.missingPushTable) {
      throw new Error("no such table: push_subscriptions");
    }
  };

  const stmt = (sql: string) => ({
    args: [] as unknown[],
    bind(...a: unknown[]) { this.args = a; return this; },
    async first() {
      const a = this.args as any[];
      if (sql.includes("FROM sessions")) return byHash.get(a[0]) ?? null;
      if (sql.includes("JOIN game_versions")) {
        return a[0] === "game-1"
          ? { id: "game-1", scene_json: sceneJson } : null;
      }
      if (sql.includes("FROM push_subscriptions")
        && sql.includes("COUNT")) {
        missingPush();
        return { n: pushSubs.filter((r) => r.user_id === a[0]).length };
      }
      if (sql.includes("FROM push_subscriptions")) {
        missingPush();
        return pushSubs.find((r) => r.token_hash === a[0]) ?? null;
      }
      if (sql.includes("FROM lobby_members")) {
        const me = lobbyMembers.find((m) => m.game_id === a[0]
          && m.user_id === a[1] && m.last_seen >= a[2]);
        return me ? { lobby_id: me.lobby_id, slot: me.slot } : null;
      }
      if (sql.includes("FROM farm_ledger")) {
        return farmLedger.find((r) => r.user_id === a[0]
          && r.game_id === a[1] && r.idempotency_key === a[2]) ?? null;
      }
      if (sql.includes("FROM farm_state")) {
        return farmState.get(`${a[0]}:${a[1]}`) ?? null;
      }
      throw new Error("unhandled first: " + sql);
    },
    async run() {
      const a = this.args as any[];
      let changes = 1;
      if (sql.includes("INSERT INTO farm_state")) {
        const key = `${a[0]}:${a[1]}`;
        if (farmState.has(key)) changes = 0;
        else farmState.set(key, { balance: a[2], level: a[3],
          state_json: a[4], version: 1 });
      } else if (sql.includes("UPDATE farm_state")) {
        const row = farmState.get(`${a[4]}:${a[5]}`);
        if (!row || row.version !== a[6]) changes = 0;
        else Object.assign(row, { balance: a[0], level: a[1],
          state_json: a[2], version: a[3] });
      } else if (sql.includes("INSERT INTO farm_ledger")) {
        if (opts.ledgerRejectsBuyGroup && a[4] === "buy_plot_group") {
          throw new Error("CHECK constraint failed: farm_ledger");
        }
        const row = farmState.get(`${a[11]}:${a[12]}`);
        if (!row || row.version !== a[13] || row.state_json !== a[14]) {
          changes = 0;
        } else if (farmLedger.some((r) => r.user_id === a[1]
          && r.game_id === a[2] && r.idempotency_key === a[3])) {
          throw new Error("UNIQUE constraint failed");
        } else {
          farmLedger.push({ id: a[0], user_id: a[1], game_id: a[2],
            idempotency_key: a[3], action: a[4], plot_id: a[5],
            crop_id: a[6], quantity: a[7], delta: a[8],
            balance_after: a[9], fingerprint: a[10] });
        }
      } else if (sql.includes("INSERT INTO push_subscriptions")) {
        missingPush();
        const existing = pushSubs.find((r) => r.token_hash === a[4]);
        if (existing) {
          Object.assign(existing, { user_id: a[1], platform: a[2],
            token: a[3], keys_json: a[5], device_label: a[6],
            last_seen_at: "now" });
        } else {
          pushSubs.push({ id: a[0], user_id: a[1], platform: a[2],
            token: a[3], token_hash: a[4], keys_json: a[5],
            device_label: a[6], created_at: "2026-12-15 11:00:00",
            updated_at: "2026-12-15 11:00:00", last_seen_at: "now" });
        }
      } else if (sql.includes("DELETE FROM push_subscriptions")) {
        missingPush();
        const i = pushSubs.findIndex(
          (r) => r.id === a[0] && r.user_id === a[1]);
        if (i === -1) changes = 0;
        else pushSubs.splice(i, 1);
      } else {
        throw new Error("unhandled run: " + sql);
      }
      return { success: true, meta: { changes } };
    },
    async all() {
      const a = this.args as any[];
      if (sql.includes("FROM lobby_members")) {
        return { results: lobbyMembers
          .filter((m) => m.game_id === a[0] && m.lobby_id === a[1]
            && m.user_id !== a[2] && m.last_seen >= a[3])
          .sort((x, y) => x.slot - y.slot)
          .slice(0, a[4])
          .map((m) => ({ user_id: m.user_id, username: m.username,
            slot: m.slot })) };
      }
      if (sql.includes("FROM farm_state")) {
        const ids = a.slice(1) as string[];
        return { results: ids
          .map((id) => {
            const row = farmState.get(`${id}:${a[0]}`);
            return row ? { user_id: id, state_json: row.state_json,
              version: row.version } : null;
          })
          .filter(Boolean) };
      }
      if (sql.includes("FROM push_subscriptions")) {
        missingPush();
        return { results: pushSubs
          .filter((r) => r.user_id === a[0]).slice(0, a[1]) };
      }
      throw new Error("unhandled all: " + sql);
    },
  });
  const env = {
    DB: {
      prepare: stmt,
      // Transactional like D1 batch: roll back on any failure.
      batch: async (stmts: { run: () => Promise<unknown> }[]) => {
        const stateSnapshot = structuredClone([...farmState.entries()]);
        const ledgerLength = farmLedger.length;
        try {
          const out = [];
          for (const s of stmts) out.push(await s.run());
          return out;
        } catch (e) {
          farmState.clear();
          for (const [k, v] of stateSnapshot) farmState.set(k, v);
          farmLedger.length = ledgerLength;
          throw e;
        }
      },
    },
    ...(opts.pushEnabled ? pushEnv : {}),
  } as never;
  const call = async (method: string, path: string,
    callOpts: { user?: string; body?: unknown } = {}) => {
    const res = await worker.fetch(new Request(`https://api.example${path}`, {
      method,
      headers: {
        "content-type": "application/json",
        ...(callOpts.user
          ? { authorization: `Bearer ${tokens[callOpts.user]}` } : {}),
      },
      ...(callOpts.body !== undefined
        ? { body: JSON.stringify(callOpts.body) } : {}),
    }), env);
    return { status: res.status,
      data: await res.json() as Record<string, any> };
  };
  return { env, call, tokens, farmState, farmLedger, pushSubs,
    lobbyMembers };
}

test("endpoints: buy_plot_group through farm action route + ledger", async () => {
  const { call, farmLedger } = await fakeEnv();
  const init = await call("GET", "/api/player/games/game-1/farm/state",
    { user: "user-1" });
  assert.equal(init.status, 200);
  assert.equal(init.data.state.balance, 500);
  assert.deepEqual(init.data.config.plotGroups.map(
    (g: any) => [g.group, g.price]), [[1, 300], [2, 1000]]);
  assert.deepEqual(init.data.state.plotGroups.map(
    (g: any) => [g.group, g.owned, g.purchasable, g.affordable]),
  [[1, false, true, true], [2, false, true, false]]);
  assert.deepEqual([init.data.state.xp, init.data.state.level], [0, 1]);
  assert.deepEqual(init.data.state.unlockedGroups, []);

  const lockedPlant = await call("POST",
    "/api/player/games/game-1/farm/action",
    { user: "user-1", body: { type: "plant", plotId: "land0-plot-3",
      cropId: "carrot", idempotencyKey: "plant-lock1" } });
  assert.deepEqual([lockedPlant.status, lockedPlant.data.code],
    [409, "plot_locked"]);

  const buy = { type: "buy_plot_group", group: 1, price: 0,
    idempotencyKey: "buy-group1a" };
  const bought = await call("POST", "/api/player/games/game-1/farm/action",
    { user: "user-1", body: buy });
  assert.deepEqual([bought.status, bought.data.delta,
    bought.data.state.balance, bought.data.state.unlockedGroups],
  [200, -300, 200, [1]]);
  assert.ok("land0-plot-3" in bought.data.state.plots);
  assert.deepEqual(farmLedger.map((r) => [r.action, r.quantity, r.delta,
    r.balance_after]), [["buy_plot_group", 2, -300, 200]]);

  const replay = await call("POST", "/api/player/games/game-1/farm/action",
    { user: "user-1", body: buy });
  assert.deepEqual([replay.status, replay.data.replayed,
    replay.data.state.balance], [200, true, 200]);
  assert.equal(farmLedger.length, 1);

  // Fresh-key retry for the owned group: 200, delta 0, no re-charge.
  const again = await call("POST", "/api/player/games/game-1/farm/action",
    { user: "user-1", body: { type: "buy_plot_group", group: 1,
      idempotencyKey: "buy-group1b" } });
  assert.deepEqual([again.status, again.data.delta,
    again.data.state.balance, again.data.state.unlockedGroups],
  [200, 0, 200, [1]]);

  const poor = await call("POST", "/api/player/games/game-1/farm/action",
    { user: "user-1", body: { type: "buy_plot_group", group: 2,
      idempotencyKey: "buy-group2a" } });
  assert.deepEqual([poor.status, poor.data.code],
    [409, "insufficient_balance"]);

  const planted = await call("POST", "/api/player/games/game-1/farm/action",
    { user: "user-1", body: { type: "plant", plotId: "land0-plot-3",
      cropId: "carrot", idempotencyKey: "plant-new01" } });
  assert.deepEqual([planted.status, planted.data.state.balance],
    [200, 190]);
  assert.deepEqual(farmLedger.map((r) => r.action),
    ["buy_plot_group", "buy_plot_group", "plant"]);
});

test("endpoints: pre-0019 ledger rejects buy_plot_group with 503, no charge", async () => {
  const { call, farmLedger } = await fakeEnv(
    { ledgerRejectsBuyGroup: true });
  const bought = await call("POST", "/api/player/games/game-1/farm/action",
    { user: "user-1", body: { type: "buy_plot_group", group: 1,
      idempotencyKey: "buy-group1a" } });
  assert.equal(bought.status, 503);
  assert.match(bought.data.error, /migration 0019/);
  assert.equal(farmLedger.length, 0);
  const state = await call("GET", "/api/player/games/game-1/farm/state",
    { user: "user-1" });
  assert.deepEqual([state.data.state.balance,
    state.data.state.unlockedGroups], [500, []]);
});

test("endpoints: remote sync is lobby-only, own-excluded, private-safe", async () => {
  const { call, farmState } = await fakeEnv();
  assert.equal((await call("GET",
    "/api/player/games/game-1/farm/remote")).status, 401);
  // Signed in but not in any lobby for this game.
  assert.equal((await call("GET", "/api/player/games/game-1/farm/remote",
    { user: "user-9" })).status, 403);

  const remote = await call("GET", "/api/player/games/game-1/farm/remote",
    { user: "user-1" });
  assert.equal(remote.status, 200);
  assert.equal(remote.data.lobbyId, "lobby-1");
  assert.equal(remote.data.memberCap, MAX_REMOTE_FARM_MEMBERS);
  // Only the fresh same-lobby member: own, stale and other-lobby
  // members are all excluded.
  assert.deepEqual(remote.data.members.map((m: any) => m.userId),
    ["user-2"]);
  const member = remote.data.members[0];
  assert.deepEqual([member.username, member.slot, member.available,
    member.farmVersion], ["Two", 1, true, 7]);
  assert.equal(member.farm.plots["land0-plot-1"].cropId, "carrot");
  assert.equal(member.farm.decorations.placed[0].decorationId, "lamp-post");
  const json = JSON.stringify(remote.data);
  for (const secret of ["777", "balance", "inventory", "processed",
    "secret-key-1", "daily"]) {
    assert.ok(!json.includes(secret), `remote endpoint leaks ${secret}`);
  }
  // Read-only: the caller's farm row was not created by the read.
  assert.equal(farmState.has("user-1:game-1"), false);

  // POST is not a remote-sync verb.
  assert.equal((await call("POST", "/api/player/games/game-1/farm/remote",
    { user: "user-1", body: {} })).status, 404);
});

test("endpoints: push disabled by default (503, stores nothing)", async () => {
  const { call, pushSubs } = await fakeEnv();
  const status = await call("GET", "/api/push/status");
  assert.deepEqual([status.status, status.data.enabled,
    status.data.provider], [200, false, null]);

  assert.equal((await call("POST", "/api/push/subscriptions",
    { body: { platform: "android",
      token: "fcm-token_ABC:1234567890" } })).status, 401);
  const register = await call("POST", "/api/push/subscriptions",
    { user: "user-1", body: { platform: "android",
      token: "fcm-token_ABC:1234567890" } });
  assert.deepEqual([register.status, register.data.disabled,
    register.data.code], [503, true, "push_disabled"]);
  assert.equal(pushSubs.length, 0);

  const list = await call("GET", "/api/push/subscriptions",
    { user: "user-1" });
  assert.deepEqual([list.status, list.data.enabled,
    list.data.subscriptions], [200, false, []]);
  assert.equal((await call("DELETE", "/api/push/subscriptions/nope",
    { user: "user-1" })).status, 404);
});

test("endpoints: push enabled stores, dedupes, caps, owner-only delete", async () => {
  const { call, pushSubs } = await fakeEnv({ pushEnabled: true });
  const token = "fcm-token_ABC:1234567890";
  const created = await call("POST", "/api/push/subscriptions",
    { user: "user-1", body: { platform: "android", token,
      deviceLabel: "M12" } });
  assert.deepEqual([created.status, created.data.created,
    created.data.subscription.platform,
    created.data.subscription.deviceLabel], [201, true, "android", "M12"]);
  assert.ok(!JSON.stringify(created.data).includes(token));
  const subId = created.data.subscription.id;

  // Same device again: idempotent, still one row.
  const again = await call("POST", "/api/push/subscriptions",
    { user: "user-1", body: { platform: "android", token } });
  assert.deepEqual([again.status, again.data.created], [200, false]);
  assert.equal(pushSubs.length, 1);

  // Invalid registration is a 400 and stores nothing.
  assert.equal((await call("POST", "/api/push/subscriptions",
    { user: "user-1", body: { platform: "android",
      token: "bad token" } })).status, 400);
  assert.equal(pushSubs.length, 1);

  // Another account cannot delete (or probe) it.
  assert.equal((await call("DELETE", `/api/push/subscriptions/${subId}`,
    { user: "user-2" })).status, 404);
  const list = await call("GET", "/api/push/subscriptions",
    { user: "user-1" });
  assert.equal(list.data.subscriptions.length, 1);
  assert.ok(!JSON.stringify(list.data).includes(token));

  // Re-registering the device under another account moves it.
  const moved = await call("POST", "/api/push/subscriptions",
    { user: "user-2", body: { platform: "android", token } });
  assert.equal(moved.status, 200);
  assert.equal((await call("GET", "/api/push/subscriptions",
    { user: "user-1" })).data.subscriptions.length, 0);
  assert.equal((await call("DELETE", `/api/push/subscriptions/${subId}`,
    { user: "user-2" })).status, 200);
  assert.equal(pushSubs.length, 0);

  // Per-account cap.
  for (let i = 0; i < MAX_PUSH_SUBSCRIPTIONS_PER_USER; i++) {
    const r = await call("POST", "/api/push/subscriptions",
      { user: "user-1", body: { platform: "android",
        token: `fcm-token-device-${i}-0123456789` } });
    assert.equal(r.status, 201);
  }
  const over = await call("POST", "/api/push/subscriptions",
    { user: "user-1", body: { platform: "android",
      token: "fcm-token-device-over-012345" } });
  assert.deepEqual([over.status, over.data.code],
    [409, "subscription_limit"]);
});

test("endpoints: push pre-0019 degrades honestly", async () => {
  const { call } = await fakeEnv(
    { pushEnabled: true, missingPushTable: true });
  const register = await call("POST", "/api/push/subscriptions",
    { user: "user-1", body: { platform: "android",
      token: "fcm-token_ABC:1234567890" } });
  assert.equal(register.status, 503);
  assert.match(register.data.error, /migration 0019/);
  const list = await call("GET", "/api/push/subscriptions",
    { user: "user-1" });
  assert.deepEqual([list.status, list.data.subscriptions,
    list.data.unavailable], [200, [], true]);
  assert.equal((await call("DELETE", "/api/push/subscriptions/x",
    { user: "user-1" })).status, 503);
});
