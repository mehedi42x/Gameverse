#!/usr/bin/env node
/**
 * Generates games/farmverse/scene.json — FarmVerse, a cozy 3D farming
 * game scene (scene format v4 + scene.farming), deployable from a
 * developer account. Deterministic (seeded PRNG for flowers only;
 * everything else is fixed layout). NO level data is built into the app.
 *
 * Layout (units ~metres, ground top is y = 0 everywhere, so the player
 * simply walks; platform y is the box base, top = y + h, object x/y/z
 * is the box centre):
 *   - One big grass ground platform, top y=0, with warm dirt roads on
 *     top (top y=0.04, segmented so roads never overlap each other).
 *   - Hedge border + scene.bounds invisible wall around the whole map.
 *   - Every object is grounded (base y=0); nothing floats or bobs;
 *     AABB overlap + grounded checks are asserted below.
 *   - Farmhouse (house) north-west, spawn on the path in front of it.
 *   - Barn (barn) south-west, seed shop (shop) north-east, produce
 *     market (market) south-east. scene.farming.shop / .market are the
 *     walkable interaction points in front of those buildings.
 *   - 12 crop plots (plot objects) in a fenced field in the centre;
 *     scene.farming.plots matches them 1:1 (same ids, x/z, y = 0).
 *   - Pond, hills, trees, fences, flowers, signs, a farmer NPC, sun
 *     and clouds for scenery. Solid scenery never covers the spawn,
 *     plots, shop or market points (asserted below).
 *   - No finish gate and no timer: farming is open-ended. lives 99.
 *
 * Farming contract (validated by the API, see validateSceneFarming):
 *   farming: { enabled, currencyName, startingCoins,
 *              plots: [{id,x,y,z}], shop: {x,y,z}, market: {x,y,z},
 *              crops: [{id,name,seedPrice,sellPrice,growthSec,yield,
 *                       color,unlockLevel}] }
 * "Farm Coins" are this game's own in-game currency only — not GV Coin
 * and not real money.
 */
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

let seed = 0x5eedfa12;
const rand = () => {
  seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const r2 = (v) => Math.round(v * 100) / 100;

// --- Crops: growth 3-16 minutes, unlock levels 1-10 ---------------------
const CROPS = [
  { id: "carrot",     name: "Carrot",     seedPrice: 10,  sellPrice: 18,  growthSec: 180, yield: 3, color: "#f97316", unlockLevel: 1, shape: "long" },
  { id: "potato",     name: "Potato",     seedPrice: 15,  sellPrice: 28,  growthSec: 240, yield: 3, color: "#b45309", unlockLevel: 2, shape: "round" },
  { id: "tomato",     name: "Tomato",     seedPrice: 25,  sellPrice: 48,  growthSec: 300, yield: 4, color: "#dc2626", unlockLevel: 3, shape: "round" },
  { id: "wheat",      name: "Wheat",      seedPrice: 20,  sellPrice: 42,  growthSec: 360, yield: 5, color: "#eab308", unlockLevel: 4, shape: "tall" },
  { id: "corn",       name: "Corn",       seedPrice: 35,  sellPrice: 70,  growthSec: 420, yield: 3, color: "#facc15", unlockLevel: 5, shape: "tall" },
  { id: "cabbage",    name: "Cabbage",    seedPrice: 45,  sellPrice: 95,  growthSec: 480, yield: 2, color: "#22c55e", unlockLevel: 6, shape: "leafy" },
  { id: "strawberry", name: "Strawberry", seedPrice: 60,  sellPrice: 140, growthSec: 600, yield: 4, color: "#ec4899", unlockLevel: 7, shape: "round" },
  { id: "pumpkin",    name: "Pumpkin",    seedPrice: 90,  sellPrice: 220, growthSec: 720, yield: 2, color: "#ea580c", unlockLevel: 8, shape: "round" },
  { id: "sunflower",  name: "Sunflower",  seedPrice: 110, sellPrice: 280, growthSec: 840, yield: 3, color: "#f59e0b", unlockLevel: 9, shape: "tall" },
  { id: "watermelon", name: "Watermelon", seedPrice: 150, sellPrice: 400, growthSec: 960, yield: 2, color: "#16a34a", unlockLevel: 10, shape: "round" },
  // Premium plants: expensive, slow, high sell, level-locked.
  { id: "pineapple",  name: "Pineapple",  seedPrice: 400,  sellPrice: 1100,  growthSec: 1800,  yield: 2, color: "#eab308", unlockLevel: 11, shape: "spiky", premium: true },
  { id: "grape",      name: "Grape",      seedPrice: 600,  sellPrice: 1700,  growthSec: 2400,  yield: 4, color: "#7c3aed", unlockLevel: 12, shape: "bunch", premium: true },
  { id: "mango",      name: "Mango",      seedPrice: 900,  sellPrice: 2600,  growthSec: 3600,  yield: 3, color: "#f59e0b", unlockLevel: 13, shape: "round", premium: true },
  { id: "dragonfruit",name: "Dragon Fruit",seedPrice: 1400, sellPrice: 4200, growthSec: 5400,  yield: 2, color: "#db2777", unlockLevel: 14, shape: "spiky", premium: true },
  { id: "coffee",     name: "Coffee",     seedPrice: 2000, sellPrice: 6500,  growthSec: 7200,  yield: 5, color: "#92400e", unlockLevel: 15, shape: "bunch", premium: true },
  { id: "saffron",    name: "Saffron",    seedPrice: 3500, sellPrice: 12000, growthSec: 10800, yield: 2, color: "#a855f7", unlockLevel: 16, shape: "leafy", premium: true },
  // Rare / Epic / Legendary / Mythic tiers: very expensive, slow,
  // huge sell price, high level, glowing distinct models in-engine.
  { id: "goldenapple", name: "Golden Apple", seedPrice: 5000, sellPrice: 18000, growthSec: 14400, yield: 2, color: "#fbbf24", unlockLevel: 17, shape: "round", premium: true, tier: "rare" },
  { id: "crystalberry", name: "Crystal Berry", seedPrice: 7000, sellPrice: 26000, growthSec: 18000, yield: 3, color: "#67e8f9", unlockLevel: 18, shape: "bunch", premium: true, tier: "rare" },
  { id: "starfruit", name: "Star Fruit", seedPrice: 9000, sellPrice: 34000, growthSec: 21600, yield: 3, color: "#facc15", unlockLevel: 19, shape: "spiky", premium: true, tier: "rare" },
  { id: "moonmelon", name: "Moon Melon", seedPrice: 12000, sellPrice: 48000, growthSec: 28800, yield: 2, color: "#e0e7ff", unlockLevel: 20, shape: "round", premium: true, tier: "epic" },
  { id: "dragonpepper", name: "Dragon Pepper", seedPrice: 16000, sellPrice: 65000, growthSec: 36000, yield: 3, color: "#dc2626", unlockLevel: 21, shape: "long", premium: true, tier: "epic" },
  { id: "rainbowcorn", name: "Rainbow Corn", seedPrice: 20000, sellPrice: 85000, growthSec: 43200, yield: 3, color: "#e879f9", unlockLevel: 22, shape: "tall", premium: true, tier: "epic" },
  { id: "phoenixflower", name: "Phoenix Flower", seedPrice: 30000, sellPrice: 130000, growthSec: 57600, yield: 2, color: "#f97316", unlockLevel: 23, shape: "leafy", premium: true, tier: "legendary" },
  { id: "emeraldgrape", name: "Emerald Grape", seedPrice: 40000, sellPrice: 180000, growthSec: 72000, yield: 4, color: "#10b981", unlockLevel: 24, shape: "bunch", premium: true, tier: "legendary" },
  { id: "royalsaffron", name: "Royal Saffron", seedPrice: 55000, sellPrice: 250000, growthSec: 86400, yield: 2, color: "#c026d3", unlockLevel: 25, shape: "leafy", premium: true, tier: "legendary" },
  { id: "diamondrose", name: "Diamond Rose", seedPrice: 80000, sellPrice: 380000, growthSec: 129600, yield: 2, color: "#a5f3fc", unlockLevel: 26, shape: "leafy", premium: true, tier: "mythic" },
  { id: "cosmicpumpkin", name: "Cosmic Pumpkin", seedPrice: 110000, sellPrice: 550000, growthSec: 172800, yield: 1, color: "#7c3aed", unlockLevel: 27, shape: "round", premium: true, tier: "mythic" },
  { id: "auroraberry", name: "Aurora Berry", seedPrice: 150000, sellPrice: 800000, growthSec: 259200, yield: 3, color: "#34d399", unlockLevel: 28, shape: "bunch", premium: true, tier: "mythic" },
];

// --- Ground + dirt paths (platform tops at y=0 / y=0.02) -----------------
const platforms = [
  // Main meadow: 96 x 72, top y=0. Soft-patch grass texture (no stripes).
  { x: 0, y: -1, z: 0, w: 96, d: 72, h: 1, color: "#57b34c", texture: "grass" },
  // Warm speckled dirt roads, top y=0.04. Horizontal roads run full
  // width; vertical roads are segmented between them so no two road
  // platforms overlap (overlap = coplanar tops = flicker/stripes).
  { x: 0, y: -0.96, z: -14, w: 84, d: 4, h: 1, color: "#b08968", texture: "checker" }, // house <-> store
  { x: 0, y: -0.96, z: 10, w: 84, d: 4, h: 1, color: "#b08968", texture: "checker" },  // barn <-> market
  { x: 0, y: -0.96, z: -10.5, w: 4, d: 3, h: 1, color: "#a97c50", texture: "checker" }, // to field gate, z -12..-9
  { x: 0, y: -0.96, z: 7, w: 4, d: 2, h: 1, color: "#a97c50", texture: "checker" },   // field gate to road, z 6..8
  { x: 30, y: -0.96, z: -2, w: 4, d: 20, h: 1, color: "#a97c50", texture: "checker" }, // store <-> market
  { x: -31, y: -0.96, z: -2, w: 4, d: 20, h: 1, color: "#a97c50", texture: "checker" },// house <-> barn
];

// --- Objects --------------------------------------------------------------
const objects = [];
const NONE_ANIM = { kind: "none", axis: "y", distance: 0, speed: 0 };
const NONE_LOGIC = { onTouch: "none", amount: 0, message: "", target: "" };
const add = (o) => objects.push({
  rotY: 0, texture: "none", solid: false,
  animation: { ...NONE_ANIM }, logic: { ...NONE_LOGIC }, ...o,
});
const msg = (message) => ({ onTouch: "message", amount: 0, message, target: "" });

// Buildings. Object y is the centre, so y = sy/2 sits on the ground (y=0).
add({ id: "farmhouse", type: "house", x: -30, y: 3, z: -22, sx: 10, sy: 6, sz: 8,
  color: "#fef3c7", texture: "brick", solid: true,
  logic: msg("Welcome! Buy seeds at STORE, sell at SELL STORE.") });
add({ id: "barn", type: "barn", x: -32, y: 3.5, z: 17.5, sx: 12, sy: 7, sz: 9,
  color: "#b91c1c", texture: "wood", solid: true,
  logic: msg("The old red barn. Hay bales and tools live here.") });
// STORE: open storefront building (engine draws counter/awning/
// shelves/sign). Solid AABB: player buys from the front counter,
// keeper bot stands behind it. Board text is short: "STORE".
add({ id: "shop", type: "shop", x: 30, y: 2.5, z: -20, sx: 8, sy: 5, sz: 7,
  color: "#fde68a", texture: "wood", solid: true,
  logic: msg("STORE") });
add({ id: "shopkeeper", type: "npc", x: 30, y: 0.9, z: -18.6, sx: 0.9, sy: 1.8, sz: 0.9,
  color: "#0284c7", texture: "none", solid: true,
  logic: msg("STORE") });
// SELL STORE: market stall, solid, keeper behind the counter.
add({ id: "market", type: "market", x: 32, y: 2.5, z: 16, sx: 9, sy: 5, sz: 7,
  color: "#f59e0b", texture: "wood", solid: true,
  logic: msg("SELL STORE") });
add({ id: "marketkeeper", type: "npc", x: 32, y: 0.9, z: 14.6, sx: 0.9, sy: 1.8, sz: 0.9,
  color: "#d97706", texture: "none", solid: true,
  logic: msg("SELL STORE") });

// Interaction points: on the path in front of each building (reachable,
// never inside the solid building box).
const SHOP_POINT = { x: 30, y: 0, z: -15.6 }; // in front of the STORE counter
const MARKET_POINT = { x: 32, y: 0, z: 11.6 }; // in front of SELL STORE
const SPAWN = { x: -30, y: 0, z: -14 };

// 24 SMALL plots (1.6 x 1.6) in a dense 6x4 grid with walkways
// between rows/columns. Left half (12) is the unlocked starting
// field; right half (12) is adjacent expansion land bought with
// Farm Coins at increasing prices.
const plots = [];
let lockIdx = 0;
for (let row = 0; row < 4; row++) {
  for (let col = 0; col < 6; col++) {
    const n = row * 6 + col + 1;
    const x = -5.5 + col * 2.2, z = -3.3 + row * 2.2;
    const locked = col >= 3;
    plots.push({ id: `plot-${n}`, x, y: 0, z, locked,
      price: locked ? 200 + (lockIdx++) * 125 : 0 });
    add({ id: `plot-${n}`, type: "plot", x, y: 0.15, z, sx: 1.6, sy: 0.3, sz: 1.6,
      color: "#7a4a21", texture: "none", solid: false });
  }
}

// Fence around the compact field (x -8..8, z -5.5..5.5) with
// north/south gate gaps at the centre path (x=0).
const fence = (id, x, z, sx, sz) => add({ id, type: "box", x, y: 0.5, z,
  sx, sy: 1, sz, color: "#92400e", texture: "wood", solid: true });
fence("fence-n1", -4.6, -5.5, 6.35, 0.3); fence("fence-n2", 4.6, -5.5, 6.35, 0.3);
fence("fence-s1", -4.6, 5.5, 6.35, 0.3);  fence("fence-s2", 4.6, 5.5, 6.35, 0.3);
fence("fence-w", -8, 0, 0.3, 10.55);
fence("fence-e", 8, 0, 0.3, 10.55);
for (const [i, [x, z]] of [[-8, -5.5], [8, -5.5], [-8, 5.5], [8, 5.5],
  [-1.2, -5.5], [1.2, -5.5], [-1.2, 5.5], [1.2, 5.5]].entries()) {
  add({ id: `fence-post-${i + 1}`, type: "box", x, y: 0.65, z,
    sx: 0.45, sy: 1.3, sz: 0.45, color: "#78350f", texture: "wood", solid: true });
}

// Pond (east, between shop and market paths) with a sandy rim and rocks.
add({ id: "pond-rim", type: "cylinder", x: 39, y: 0.06, z: -2, sx: 13, sy: 0.12, sz: 13,
  color: "#e7c98a", texture: "none", solid: false });
add({ id: "pond", type: "cylinder", x: 39, y: 0.14, z: -2, sx: 11, sy: 0.16, sz: 11,
  color: "#38bdf8", texture: "water", solid: false,
  logic: msg("A clear little pond. The crops love this water!") });
for (const [i, [x, z, s]] of [[33.2, -9.4, 1.4], [44.6, 6.2, 1.8], [33.4, 5.4, 1.1]].entries()) {
  add({ id: `pond-rock-${i + 1}`, type: "rock", x, y: s / 2, z, sx: s, sy: s, sz: s,
    color: "#94a3b8", texture: "stone", solid: true });
}

// Grounded grass mounds in the corners (cone base sits on y=0,
// inside the hedge, clear of buildings/roads). Not floating.
for (const [i, [x, z, s2, c]] of [[-40.5, -29, 8, "#3f9e4d"], [40.5, -29, 8, "#359145"],
  [-40.5, 29, 8, "#359145"], [40.5, 29, 8, "#3f9e4d"]].entries()) {
  add({ id: `mound-${i + 1}`, type: "cone", x, y: 1.8, z,
    sx: s2, sy: 3.6, sz: s2, color: c, texture: "grass", solid: false });
}

// Hedge border around the whole map (visible edge of the invisible
// wall in scene.bounds). Long grounded boxes, corners butt-jointed.
add({ id: "hedge-n", type: "box", x: 0, y: 0.6, z: -34.5, sx: 94, sy: 1.2, sz: 1,
  color: "#2f7d32", texture: "grass", solid: true });
add({ id: "hedge-s", type: "box", x: 0, y: 0.6, z: 34.5, sx: 94, sy: 1.2, sz: 1,
  color: "#2f7d32", texture: "grass", solid: true });
add({ id: "hedge-w", type: "box", x: -46.5, y: 0.6, z: 0, sx: 1, sy: 1.2, sz: 68,
  color: "#2f7d32", texture: "grass", solid: true });
add({ id: "hedge-e", type: "box", x: 46.5, y: 0.6, z: 0, sx: 1, sy: 1.2, sz: 68,
  color: "#2f7d32", texture: "grass", solid: true });

// Trees around the edges and near the buildings (solid trunks).
const TREES = [[-40, -18], [-40, 2], [-40, 21.5], [-19, -28], [-13, -25], [-19, 25],
  [-13, 29], [18, -27], [22, -29], [38, -21], [19, 27], [24, 25], [42, 22],
  [-24, -6], [20, -6], [-24, 5], [20, 4], [7, -28], [-6, 28], [11, 28]];
TREES.forEach(([x, z], i) => {
  const s = 2.2 + (i % 3) * 0.5;
  add({ id: `tree-${i + 1}`, type: "tree", x, y: 2.5, z, sx: s, sy: 5, sz: s,
    rotY: 0, color: i % 4 === 3 ? "#65a30d" : "#15803d",
    texture: "grass", solid: true });
});

// Hay bales by the barn, crates by the shop/market.
for (const [i, [x, z]] of [[-24, 18], [-23, 14.5], [-24.2, 21.8]].entries()) {
  add({ id: `hay-${i + 1}`, type: "cylinder", x, y: 0.8, z, sx: 1.6, sy: 1.6, sz: 1.6,
    rotY: 0, color: "#eab308", texture: "none", solid: true });
}
for (const [i, [x, z]] of [[24.6, -18], [35.6, -18], [26.2, 15], [37.8, 15]].entries()) {
  add({ id: `crate-${i + 1}`, type: "box", x, y: 0.6, z, sx: 1.2, sy: 1.2, sz: 1.2,
    rotY: 0, color: "#b45309", texture: "wood", solid: true });
}

// Signs: owner name ONLY on the board in front of the house;
// STORE / SELL STORE boards are short-form, no owner name elsewhere.
add({ id: "sign-owner", type: "sign", x: -23.8, y: 1.4, z: -16.8, sx: 3.4, sy: 2.8, sz: 0.35,
  color: "#166534", texture: "wood", solid: true,
  logic: msg("Mehedi") });
add({ id: "sign-store", type: "sign", x: 24.8, y: 1.5, z: -11, sx: 3.6, sy: 3, sz: 0.35,
  color: "#0369a1", texture: "wood", solid: true,
  logic: msg("STORE") });
add({ id: "sign-market", type: "sign", x: 25.2, y: 1.5, z: 12.9, sx: 3.4, sy: 3, sz: 0.35,
  color: "#b45309", texture: "wood", solid: true,
  logic: msg("SELL STORE") });
add({ id: "sign-field", type: "sign", x: 3.5, y: 1, z: -7.2, sx: 2, sy: 2, sz: 0.3,
  color: "#166534", texture: "wood", solid: true,
  logic: msg("12 plots free. Buy 🔒 plots to expand.") });
add({ id: "farmer", type: "npc", x: -21.8, y: 0.9, z: 7, sx: 0.9, sy: 1.8, sz: 0.9,
  color: "#16a34a", texture: "none", solid: true,
  logic: msg("Howdy! Start with carrots — they grow in 3 minutes. Sell well and you will unlock new crops as you level up!") });

// Flowers: seeded scatter, grounded cones (no bobbing/floating),
// spaced apart, kept off plots/roads/buildings/pond/hedge.
const FLOWER_COLORS = ["#ec4899", "#f43f5e", "#a855f7", "#facc15", "#ffffff", "#fb923c"];
const flowerPts = [];
const blocked = (x, z) =>
  Math.abs(x) > 44 || Math.abs(z) > 32
  || (Math.abs(x) < 9 && Math.abs(z) < 6.5)
  || Math.abs(z + 14) < 3 || Math.abs(z - 10) < 3
  || Math.abs(x) < 3 || Math.abs(x - 30) < 3 || Math.abs(x + 31) < 3
  || Math.hypot(x - 39, z + 2) < 8.5
  || flowerPts.some((q) => Math.hypot(x - q[0], z - q[1]) < 1.4)
  || objects.some((o) => o.y - o.sy / 2 < 2
    && Math.abs(x - o.x) < o.sx / 2 + 0.8 && Math.abs(z - o.z) < o.sz / 2 + 0.8);
let flowers = 0, guard = 0;
while (flowers < 48 && guard++ < 8000) {
  const x = r2(-44 + rand() * 88), z = r2(-32 + rand() * 64);
  if (blocked(x, z)) continue;
  flowers++; flowerPts.push([x, z]);
  add({ id: `flower-${flowers}`, type: "cone",
    x, y: 0.3, z, sx: 0.55, sy: 0.6, sz: 0.55,
    color: FLOWER_COLORS[flowers % FLOWER_COLORS.length], texture: "none",
    solid: false });
}

// --- Scene ------------------------------------------------------------------
const scene = {
  format: "3d",
  version: 4,
  name: "FarmVerse",
  spawn: SPAWN,
  platforms,
  checkpoints: [],
  // No finish gate: farming is open-ended.
  voidY: -25,
  bounds: { minX: -45.6, maxX: 45.6, minZ: -33.6, maxZ: 33.6 },
  sky: { color: "#87ceeb", fog: 170 },
  objects,
  triggers: [
    { x: SPAWN.x, y: 1, z: SPAWN.z, r: 5, action: "message",
      message: "🌱 Walk east to STORE to buy seeds." },
  ],
  rules: {}, // no lives/health bar in farming
  farming: {
    enabled: true,
    ownerName: "Mehedi",
    currencyName: "Farm Coins",
    startingCoins: 500,
    plots,
    shop: SHOP_POINT,
    market: MARKET_POINT,
    crops: CROPS,
  },
};

// --- Assertions: walkable + contract sanity ---------------------------------
const solidAt = (x, z) => objects.filter((o) => o.solid && o.y - o.sy / 2 < 1.8
  && Math.abs(x - o.x) < o.sx / 2 + 0.35 && Math.abs(z - o.z) < o.sz / 2 + 0.35);
for (const [label, p] of [["spawn", SPAWN], ["shop", SHOP_POINT],
  ["market", MARKET_POINT], ...plots.map((p) => [p.id, p])]) {
  const hit = solidAt(p.x, p.z);
  if (hit.length) throw new Error(`${label} at ${p.x},${p.z} is inside solid ${hit[0].id}`);
}
if (plots.length !== 24) throw new Error(`expected 24 plots, got ${plots.length}`);
for (const p of plots) {
  const o = objects.find((o) => o.id === p.id);
  if (!o || o.type !== "plot" || o.x !== p.x || o.z !== p.z) {
    throw new Error(`farming plot ${p.id} has no matching plot object`);
  }
}
if (new Set(objects.map((o) => o.id)).size !== objects.length) {
  throw new Error("duplicate object ids");
}
if (CROPS.length !== 28 || new Set(CROPS.map((c) => c.id)).size !== 28) {
  throw new Error("expected 28 unique crops");
}
for (const c of CROPS) {
  if (c.growthSec < 180 || c.growthSec > 259200 || c.sellPrice <= c.seedPrice
    || c.yield < 1 || c.yield > 5 || c.unlockLevel < 1 || c.unlockLevel > 28) {
    throw new Error(`crop ${c.id} out of design range`);
  }
}
if (CROPS.filter((c) => c.premium).length !== 18)
  throw new Error("expected 18 premium crops");
for (const t of ["rare", "epic", "legendary", "mythic"])
  if (CROPS.filter((c) => c.tier === t).length !== 3)
    throw new Error(`expected 3 ${t} crops`);
const unlockedPlots = plots.filter((p) => !p.locked);
if (unlockedPlots.length !== 12) throw new Error("start field must be 12 plots");
const lockedPrices = plots.filter((p) => p.locked).map((p) => p.price);
if (lockedPrices.length !== 12 || lockedPrices.some((v, i) =>
    i > 0 && v <= lockedPrices[i - 1]))
  throw new Error("locked plot prices must increase");
const ground = platforms[0];
if (ground.y + ground.h !== 0) throw new Error("ground top must be y=0");
// No floating / moving scenery: every object base sits on the ground
// (y - sy/2 ~= 0) and nothing bobs/moves/bounces in the air.
for (const o of objects) {
  if (Math.abs(o.y - o.sy / 2) > 0.31)
    throw new Error(`${o.id} floats: base y=${o.y - o.sy / 2}`);
  if (o.animation && o.animation.kind !== "none")
    throw new Error(`${o.id} has floating animation ${o.animation.kind}`);
}
// AABB overlap report: zero unintended overlaps. Allowed = layered
// pond rim/water and the open shop/market structure pieces that are
// part of the building visual itself.
const ALLOWED_OVERLAP = new Set([
  "pond|pond-rim", "shop|shopkeeper", "market|marketkeeper",
]);
const overlaps = [];
for (let i = 0; i < objects.length; i++) for (let j = i + 1; j < objects.length; j++) {
  const a = objects[i], b = objects[j];
  const ox = Math.min(a.x + a.sx / 2, b.x + b.sx / 2) - Math.max(a.x - a.sx / 2, b.x - b.sx / 2);
  const oy = Math.min(a.y + a.sy / 2, b.y + b.sy / 2) - Math.max(a.y - a.sy / 2, b.y - b.sy / 2);
  const oz = Math.min(a.z + a.sz / 2, b.z + b.sz / 2) - Math.max(a.z - a.sz / 2, b.z - b.sz / 2);
  if (ox > 0.02 && oy > 0.02 && oz > 0.02) {
    const key = [a.id, b.id].sort().join("|");
    if (!ALLOWED_OVERLAP.has(key)) overlaps.push(key);
  }
}
if (overlaps.length) throw new Error("unintended overlaps: " + overlaps.join(", "));
// Roads never overlap each other; bounds inside the hedge.
for (let i = 1; i < platforms.length; i++) for (let j = i + 1; j < platforms.length; j++) {
  const a = platforms[i], b = platforms[j];
  if (Math.abs(a.x - b.x) < (a.w + b.w) / 2 - 0.01
      && Math.abs(a.z - b.z) < (a.d + b.d) / 2 - 0.01)
    throw new Error(`road platforms ${i}/${j} overlap`);
}
if (!(scene.bounds.minX > -46 && scene.bounds.maxX < 46
    && scene.bounds.minZ > -34 && scene.bounds.maxZ < 34))
  throw new Error("bounds must sit inside the hedge");
for (const id of ["shopkeeper", "marketkeeper", "sign-store", "sign-owner"]) {
  if (!objects.some((o) => o.id === id)) throw new Error(`missing ${id}`);
}
if (scene.farming.ownerName !== "Mehedi") throw new Error("ownerName missing");
// Owner name appears ONLY on the house-front board message.
for (const o of objects) {
  const m = o.logic && o.logic.message;
  if (m && m.includes("Mehedi") && o.id !== "sign-owner")
    throw new Error(`owner name outside house board: ${o.id}`);
}
for (const t of scene.triggers)
  if (t.message && t.message.includes("Mehedi"))
    throw new Error("owner name in trigger");

const out = join(dirname(fileURLToPath(import.meta.url)), "..",
  "games", "farmverse", "scene.json");
writeFileSync(out, JSON.stringify(scene, null, 1) + "\n");
console.log(JSON.stringify({
  game: "FarmVerse",
  sceneVersion: 4,
  platforms: platforms.length,
  objects: objects.length,
  plots: plots.length,
  crops: CROPS.length,
  flowers,
  spawn: SPAWN, shop: SHOP_POINT, market: MARKET_POINT,
  bounds: scene.bounds, ownerName: scene.farming.ownerName,
  unintendedOverlaps: overlaps.length,
  sceneJsonBytesCompact: Buffer.byteLength(JSON.stringify(scene)),
}, null, 2));
