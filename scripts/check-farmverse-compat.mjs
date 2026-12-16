#!/usr/bin/env node
/**
 * FarmVerse compatibility check (Phase 14-16 QA increment).
 *
 * Verifies that the shipped FarmVerse package (games/farmverse/, game
 * version 2.7.0 C++20, scene format v4) still agrees with:
 *   - its own manifest (plots/lands/crops/economy numbers),
 *   - the backend scene validator limits (backend/api-worker/src/index.ts),
 *   - the Android runtime save keys/shape (apps/android/www/index.html),
 *   - the economy-service defaults (backend/economy-service/src/economy.ts).
 *
 * Read-only: never writes, never touches production. Exit 1 on any FAIL.
 * WARN = honest gap that cannot be proven from the repo (e.g. live
 * economy config), not a pass.
 *
 * Usage: node scripts/check-farmverse-compat.mjs [--json]
 *        [--scene <path>] [--manifest <path>]   (for negative tests)
 */
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? resolve(args[i + 1]) : dflt;
};
const scenePath = opt("--scene", join(root, "games/farmverse/scene.json"));
const manifestPath = opt("--manifest", join(root, "games/farmverse/manifest.json"));
const asJson = args.includes("--json");

const results = [];
const check = (name, ok, detail = "") =>
  results.push({ name, status: ok ? "PASS" : "FAIL", detail });
const warn = (name, detail) => results.push({ name, status: "WARN", detail });

const scene = JSON.parse(readFileSync(scenePath, "utf8"));
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
const backend = readFileSync(join(root, "backend/api-worker/src/index.ts"), "utf8");
const runtime = readFileSync(join(root, "apps/android/www/index.html"), "utf8");
const economy = readFileSync(join(root, "backend/economy-service/src/economy.ts"), "utf8");

const constNum = (src, name) => {
  const m = new RegExp(`${name}\\s*=\\s*([0-9_ *]+);`).exec(src);
  return m ? Function(`"use strict";return (${m[1].replace(/_/g, "")})`)() : null;
};

// ---- Package identity: game v2.6.0 on scene format v4 -------------------
check("manifest version is 2.7.0", manifest.version === "2.7.0", `version=${manifest.version}`);
check("manifest sceneVersion is 4", manifest.sceneVersion === 4, `sceneVersion=${manifest.sceneVersion}`);
check("scene format/version/name", scene.format === "3d" && scene.version === 4 && scene.name === "FarmVerse",
  `${scene.format}/v${scene.version}/${scene.name}`);
check("manifest entryScene is scene.json", manifest.entryScene === "scene.json");
check("protected Boy/Girl, platform-controlled",
  manifest.characterSystem?.protected === true &&
  JSON.stringify(manifest.characterSystem?.characters) === '["boy","girl"]' &&
  manifest.characterSystem?.movement === "platform-controlled" &&
  manifest.characterSystem?.animation === "platform-controlled");

// ---- Farming block vs manifest -------------------------------------------
const f = scene.farming ?? {};
const mf = manifest.farming ?? {};
check("farming enabled", f.enabled === true);
check("multiplayer: 6 players / 6 lands / 100 plots per land",
  f.multiplayer?.enabled === true && f.multiplayer?.maxPlayers === 6 &&
  f.multiplayer?.lands === 6 && f.multiplayer?.plotsPerLand === 100 &&
  manifest.maxPlayers === 6 && mf.maxPlayers === 6 && mf.lands === 6 && mf.plotsPerLand === 100,
  JSON.stringify(f.multiplayer));
check("lands array: 6 slots 0-5 with boardIds",
  Array.isArray(f.lands) && f.lands.length === 6 &&
  f.lands.every((l, i) => l.slot === i && l.boardId === `board-land-${i}`));

const plots = Array.isArray(f.plots) ? f.plots : [];
const crops = Array.isArray(f.crops) ? f.crops : [];
check("600 plots total, manifest agrees", plots.length === 600 && mf.plots === 600, `plots=${plots.length}`);
check("28 crops, manifest agrees", crops.length === 28 && mf.crops === 28, `crops=${crops.length}`);
check("plot ids unique", new Set(plots.map((p) => p.id)).size === plots.length);
check("crop ids unique", new Set(crops.map((c) => c.id)).size === crops.length);

for (let land = 0; land < 6; land++) {
  const lp = plots.filter((p) => p.land === land);
  const groups = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((g) => lp.filter((p) => p.group === g));
  const prices = groups.map((g) => [...new Set(g.map((p) => p.groupPrice))]);
  check(`land ${land}: 100 plots, localId plot-1..100`,
    lp.length === 100 &&
    new Set(lp.map((p) => p.localId)).size === 100 &&
    lp.every((p) => p.id === `land${land}-${p.localId}`));
  const cz = [-32, -32, 0, 0, 32, 32][land];
  check(`land ${land}: 10 one-side unlock groups of 10, starter line open`,
    groups.every((g) => g.length === 10) &&
    groups.every((g, gi) => g.every((p) => (gi % 2 === 0) === (p.z > cz))) &&
    groups.every((g) => new Set(g.map((p) => Math.abs(p.x))).size === 2) &&
    groups[0].filter((p) => !p.locked).length === 5 &&
    groups[1].filter((p) => !p.locked).length === 5 &&
    groups.slice(2).every((g) => g.every((p) => p.locked)));
  check(`land ${land}: group prices single-valued and rising`,
    prices.every((p) => p.length === 1) &&
    prices.every((p, i) => i === 0 || p[0] > prices[i - 1][0]),
    `groupPrices=${prices.map((p) => p[0]).join("/")}`);
}
check("manifest unlockedPlots=10 matches scene starter line",
  mf.unlockedPlots === 10 &&
  plots.filter((p) => p.land === 0 && !p.locked).length === 10);

// ---- Scene objects mirror the farming block ------------------------------
const objects = Array.isArray(scene.objects) ? scene.objects : [];
const byId = new Map(objects.map((o) => [o.id, o]));
check("object ids unique", byId.size === objects.length, `objects=${objects.length}`);
check("every farming plot has a plot object and vice versa",
  plots.every((p) => byId.get(p.id)?.type === "plot") &&
  objects.filter((o) => o.type === "plot").length === plots.length);
check("land boards, shop, market objects present",
  (f.lands ?? []).every((l) => byId.get(l.boardId)?.type === "sign") &&
  byId.get("shop")?.type === "shop" && byId.get("market")?.type === "market");
const b = scene.bounds ?? {};
const inBounds = (p) => p.x >= b.minX && p.x <= b.maxX && p.z >= b.minZ && p.z <= b.maxZ;
check("spawn, plots, shop, market inside bounds",
  inBounds(scene.spawn) && plots.every(inBounds) && inBounds(f.shop) && inBounds(f.market),
  JSON.stringify(b));

// ---- Crops / in-scene economy config --------------------------------------
check("currency: Farm Coins, 500 starting, manifest agrees",
  f.currencyName === "Farm Coins" && mf.currencyName === "Farm Coins" &&
  f.startingCoins === 500 && mf.startingCoins === 500);
check("crops: positive prices/growth/yield, harvest value > seed cost",
  crops.every((c) => c.seedPrice > 0 && c.sellPrice > 0 && c.growthSec > 0 &&
    c.yield >= 1 && c.sellPrice * c.yield > c.seedPrice));
check("crops: unlockLevel 1..28 in order, tiers in allowed set",
  crops.every((c, i) => c.unlockLevel === i + 1) &&
  crops.every((c) => c.tier === undefined ||
    ["rare", "epic", "legendary", "mythic"].includes(c.tier)));
// Farm Coins are save-based game-local currency: no GV conversion may be
// baked into the scene/manifest (that lives in the economy service).
const pkgText = JSON.stringify({ scene: f, manifest });
check("no GV/exchange-rate fields baked into scene or manifest",
  !/"(exchangeRate|gvCoin|gCoin|conversionRate)"/i.test(pkgText));

// ---- Backend validator limits (parsed, not copied) ------------------------
const maxPlots = constNum(backend, "MAX_FARMING_PLOTS");
const maxCrops = constNum(backend, "MAX_FARMING_CROPS");
const maxSave = constNum(backend, "MAX_SAVE_BYTES");
check("backend limits parsed", maxPlots !== null && maxCrops !== null && maxSave !== null,
  `MAX_FARMING_PLOTS=${maxPlots} MAX_FARMING_CROPS=${maxCrops} MAX_SAVE_BYTES=${maxSave}`);
check("scene within backend farming limits",
  plots.length <= maxPlots && crops.length <= maxCrops &&
  f.startingCoins >= 0 && f.startingCoins <= 100000);

// ---- Save keys / shape (Android runtime) ----------------------------------
for (const needle of ['"gv_save_" + gameId', '"gv_save_queue"',
  '"/api/player/games/" + encodeURIComponent(gameId) + "/save"',
  "farm:farmState", "gameVersion:", "cloudVersion:"]) {
  check(`runtime save wiring contains ${needle}`, runtime.includes(needle));
}
const farmStateKeys = ["coins", "seeds", "cropsInv", "plots", "xp", "level",
  "starterGranted", "tutorialStep", "equip", "held", "unlockedPlots", "mutInv"];
check("farmNormState save keys present in runtime",
  farmStateKeys.every((k) => runtime.includes(k)) &&
  runtime.includes("function farmNormState") && runtime.includes("function farmSave"));

// Worst-case save: own land fully planted, every group on every land in
// unlockedPlots, full inventories. Must stay under the backend cap.
const worstPlots = {};
for (let i = 1; i <= 100; i++) worstPlots[`land0-plot-${i}`] = {
  state: "planted", cropId: "auroraberry", plantedAt: 1797322668000,
  watered: true, wateredAt: 1797322668000, mutation: "diamond" };
const inv = Object.fromEntries(crops.map((c) => [c.id, 9999]));
const worstSave = { checkpoint: -1, time: 0, falls: 0, gameVersion: manifest.version,
  farm: { coins: 999999999, seeds: inv, cropsInv: inv, plots: worstPlots,
    xp: 999999, level: 99, starterGranted: true, tutorialStep: 5,
    equip: [{ kind: "seed", cropId: "auroraberry" }, { kind: "tool", tool: "basket" }],
    held: 0, unlockedPlots: plots.map((p) => p.id),
    mutInv: { golden: inv, diamond: inv } },
  updatedAt: new Date(0).toISOString(), cloudVersion: 999 };
const worstBytes = Buffer.byteLength(JSON.stringify(worstSave));
check("worst-case farm save under backend cap", worstBytes < maxSave,
  `${worstBytes} bytes vs cap ${maxSave}`);

// ---- Economy service defaults (repo side only) ----------------------------
check("economy defaults: G Coin off, exchange_rate 100 until developer sets it",
  /g_coin_enabled:\s*0/.test(economy) && /exchange_rate:\s*100/.test(economy));
warn("live FarmVerse economy config (enabled/rate in production D1)",
  "not in repo and not checked here; no production access in this QA pass");

const failed = results.filter((r) => r.status === "FAIL");
if (asJson) {
  console.log(JSON.stringify({ results, worstSaveBytes: worstBytes,
    sceneBytes: Buffer.byteLength(JSON.stringify(scene)) }, null, 1));
} else {
  for (const r of results)
    console.log(`${r.status.padEnd(4)} ${r.name}${r.detail ? ` — ${r.detail}` : ""}`);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed` +
    ` (${results.filter((r) => r.status === "WARN").length} warn), ` +
    `scene=${Buffer.byteLength(JSON.stringify(scene))}B worstSave=${worstBytes}B`);
}
process.exit(failed.length ? 1 : 0);
