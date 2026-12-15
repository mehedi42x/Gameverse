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
  { id: "carrot",     name: "Carrot",     seedPrice: 10,  sellPrice: 18,  growthSec: 180, yield: 3, color: "#f97316", unlockLevel: 1 },
  { id: "potato",     name: "Potato",     seedPrice: 15,  sellPrice: 28,  growthSec: 240, yield: 3, color: "#b45309", unlockLevel: 2 },
  { id: "tomato",     name: "Tomato",     seedPrice: 25,  sellPrice: 48,  growthSec: 300, yield: 4, color: "#dc2626", unlockLevel: 3 },
  { id: "wheat",      name: "Wheat",      seedPrice: 20,  sellPrice: 42,  growthSec: 360, yield: 5, color: "#eab308", unlockLevel: 4 },
  { id: "corn",       name: "Corn",       seedPrice: 35,  sellPrice: 70,  growthSec: 420, yield: 3, color: "#facc15", unlockLevel: 5 },
  { id: "cabbage",    name: "Cabbage",    seedPrice: 45,  sellPrice: 95,  growthSec: 480, yield: 2, color: "#22c55e", unlockLevel: 6 },
  { id: "strawberry", name: "Strawberry", seedPrice: 60,  sellPrice: 140, growthSec: 600, yield: 4, color: "#ec4899", unlockLevel: 7 },
  { id: "pumpkin",    name: "Pumpkin",    seedPrice: 90,  sellPrice: 220, growthSec: 720, yield: 2, color: "#ea580c", unlockLevel: 8 },
  { id: "sunflower",  name: "Sunflower",  seedPrice: 110, sellPrice: 280, growthSec: 840, yield: 3, color: "#f59e0b", unlockLevel: 9 },
  { id: "watermelon", name: "Watermelon", seedPrice: 150, sellPrice: 400, growthSec: 960, yield: 2, color: "#16a34a", unlockLevel: 10 },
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
  { x: 0, y: -0.96, z: -2, w: 4, d: 20, h: 1, color: "#a97c50", texture: "checker" },  // field gap, z -12..8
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
  logic: msg("Welcome to FarmVerse! Buy seeds at the shop, plant them in the field, and sell your harvest at the market.") });
add({ id: "barn", type: "barn", x: -32, y: 3.5, z: 16, sx: 12, sy: 7, sz: 9,
  color: "#b91c1c", texture: "wood", solid: true,
  logic: msg("The old red barn. Hay bales and tools live here.") });
// Open-front STORE: visual is non-solid so the player walks in to the
// keeper bot; side/back wall colliders keep them inside the shop area.
add({ id: "shop", type: "shop", x: 30, y: 2.5, z: -20, sx: 8, sy: 5, sz: 7,
  color: "#fde68a", texture: "wood", solid: false,
  logic: msg("🏪 STORE — Owner: Mehedi. Walk in and tap the button to buy seeds.") });
add({ id: "shop-wall-l", type: "box", x: 26.2, y: 1.5, z: -20, sx: 0.5, sy: 3, sz: 7,
  color: "#b45309", texture: "wood", solid: true });
add({ id: "shop-wall-r", type: "box", x: 33.8, y: 1.5, z: -20, sx: 0.5, sy: 3, sz: 7,
  color: "#b45309", texture: "wood", solid: true });
add({ id: "shop-wall-back", type: "box", x: 30, y: 1.5, z: -23.3, sx: 7, sy: 3, sz: 0.5,
  color: "#b45309", texture: "wood", solid: true });
// Keeper bot inside the store, grounded, facing the player (engine).
add({ id: "shopkeeper", type: "npc", x: 30, y: 0.9, z: -19.5, sx: 0.9, sy: 1.8, sz: 0.9,
  color: "#0284c7", texture: "none", solid: true,
  logic: msg("🏪 Welcome to Mehedi's STORE! Tap the button to buy seeds.") });
// Open market stall: counter collider in front, keeper behind it.
add({ id: "market", type: "market", x: 32, y: 2.5, z: 16, sx: 9, sy: 5, sz: 7,
  color: "#f59e0b", texture: "wood", solid: false,
  logic: msg("💰 Market — Owner: Mehedi. Sell your harvested crops here.") });
add({ id: "market-counter", type: "box", x: 32, y: 0.55, z: 13.4, sx: 8, sy: 1.1, sz: 0.8,
  color: "#92400e", texture: "wood", solid: true });
add({ id: "marketkeeper", type: "npc", x: 32, y: 0.9, z: 15.2, sx: 0.9, sy: 1.8, sz: 0.9,
  color: "#d97706", texture: "none", solid: true,
  logic: msg("💰 Welcome to Mehedi's Market! Tap the button to sell crops.") });

// Interaction points: on the path in front of each building (reachable,
// never inside the solid building box).
const SHOP_POINT = { x: 30, y: 0, z: -16.8 }; // just inside the store front
const MARKET_POINT = { x: 32, y: 0, z: 11.4 }; // in front of the counter
const SPAWN = { x: -30, y: 0, z: -14 };

// 12 crop plots: 4 columns x 3 rows in the fenced centre field.
const plots = [];
for (let row = 0; row < 3; row++) {
  for (let col = 0; col < 4; col++) {
    const n = row * 4 + col + 1;
    const x = -12 + col * 8, z = -8 + row * 8;
    plots.push({ id: `plot-${n}`, x, y: 0, z });
    add({ id: `plot-${n}`, type: "plot", x, y: 0.15, z, sx: 4, sy: 0.3, sz: 4,
      color: "#7a4a21", texture: "none", solid: false });
  }
}

// Fence around the field (x -16..16, z -13..13) with gaps where the
// north-south path (x=0) and the middle row (z=0) cross it.
const fence = (id, x, z, sx, sz) => add({ id, type: "box", x, y: 0.5, z,
  sx, sy: 1, sz, color: "#92400e", texture: "wood", solid: true });
fence("fence-n1", -9.35, -13, 12.7, 0.3); fence("fence-n2", 9.35, -13, 12.7, 0.3);
fence("fence-s1", -9.35, 13, 12.7, 0.3);  fence("fence-s2", 9.35, 13, 12.7, 0.3);
fence("fence-w1", -16, -7.55, 0.3, 10.1); fence("fence-w2", -16, 7.55, 0.3, 10.1);
fence("fence-e1", 16, -7.55, 0.3, 10.1);  fence("fence-e2", 16, 7.55, 0.3, 10.1);
// Fence posts at the corners and gap edges.
for (const [i, [x, z]] of [[-16, -13], [16, -13], [-16, 13], [16, 13],
  [-2, -13], [2, -13], [-2, 13], [2, 13]].entries()) {
  add({ id: `fence-post-${i + 1}`, type: "box", x, y: 0.65, z,
    sx: 0.45, sy: 1.3, sz: 0.45, color: "#78350f", texture: "wood", solid: true });
}

// Pond (east, between shop and market paths) with a sandy rim and rocks.
add({ id: "pond-rim", type: "cylinder", x: 39, y: 0.06, z: -2, sx: 13, sy: 0.12, sz: 13,
  color: "#e7c98a", texture: "none", solid: false });
add({ id: "pond", type: "cylinder", x: 39, y: 0.14, z: -2, sx: 11, sy: 0.16, sz: 11,
  color: "#38bdf8", texture: "water", solid: false,
  logic: msg("A clear little pond. The crops love this water!") });
for (const [i, [x, z, s]] of [[31.4, -9.4, 1.4], [44.6, 6.2, 1.8], [33.4, 5.4, 1.1]].entries()) {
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

// Signs + farmer NPC. Big boards: STORE, owner, market.
add({ id: "sign-owner", type: "sign", x: -25.5, y: 1.4, z: -11.2, sx: 3.4, sy: 2.8, sz: 0.35,
  color: "#166534", texture: "wood", solid: true,
  logic: msg("🌾 Farm owner: Mehedi. Welcome to Mehedi's farm!") });
add({ id: "sign-store", type: "sign", x: 24.8, y: 1.5, z: -15.6, sx: 3.6, sy: 3, sz: 0.35,
  color: "#0369a1", texture: "wood", solid: true,
  logic: msg("🏪 STORE — Owner: Mehedi. Walk inside to buy seeds.") });
add({ id: "sign-market", type: "sign", x: 26.2, y: 1.5, z: 10.6, sx: 3.4, sy: 3, sz: 0.35,
  color: "#b45309", texture: "wood", solid: true,
  logic: msg("💰 Market — Owner: Mehedi. Sell harvested crops here.") });
add({ id: "sign-field", type: "sign", x: 3.5, y: 1, z: -11.4, sx: 2, sy: 2, sz: 0.3,
  color: "#166534", texture: "wood", solid: true,
  logic: msg("Your field: 12 plots. Walk up to a plot to plant, water and harvest.") });
add({ id: "farmer", type: "npc", x: -21.8, y: 0.9, z: 7, sx: 0.9, sy: 1.8, sz: 0.9,
  color: "#16a34a", texture: "none", solid: true,
  logic: msg("Howdy! Start with carrots — they grow in 3 minutes. Sell well and you will unlock new crops as you level up!") });

// Flowers: seeded scatter, grounded cones (no bobbing/floating),
// spaced apart, kept off plots/roads/buildings/pond/hedge.
const FLOWER_COLORS = ["#ec4899", "#f43f5e", "#a855f7", "#facc15", "#ffffff", "#fb923c"];
const flowerPts = [];
const blocked = (x, z) =>
  Math.abs(x) > 44 || Math.abs(z) > 32
  || plots.some((p) => Math.abs(x - p.x) < 3.2 && Math.abs(z - p.z) < 3.2)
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
      message: "🌾 Farm owner: Mehedi. You have 500 Farm Coins — walk east to the STORE." },
  ],
  rules: { lives: 99 },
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
if (plots.length !== 12) throw new Error(`expected 12 plots, got ${plots.length}`);
for (const p of plots) {
  const o = objects.find((o) => o.id === p.id);
  if (!o || o.type !== "plot" || o.x !== p.x || o.z !== p.z) {
    throw new Error(`farming plot ${p.id} has no matching plot object`);
  }
}
if (new Set(objects.map((o) => o.id)).size !== objects.length) {
  throw new Error("duplicate object ids");
}
if (CROPS.length !== 10 || new Set(CROPS.map((c) => c.id)).size !== 10) {
  throw new Error("expected 10 unique crops");
}
for (const c of CROPS) {
  if (c.growthSec < 180 || c.growthSec > 960 || c.sellPrice <= c.seedPrice
    || c.yield < 2 || c.yield > 5 || c.unlockLevel < 1 || c.unlockLevel > 10) {
    throw new Error(`crop ${c.id} out of design range`);
  }
}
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
  "pond|pond-rim", "shop|shop-wall-back", "shop|shop-wall-l",
  "shop|shop-wall-r", "shop|shopkeeper", "market|market-counter",
  "market|marketkeeper",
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
