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
 *   - One big grass ground platform, top y=0, with dirt paths on top
 *     (flush platforms, top y=0.02, so they never block walking).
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
  // Main meadow: 96 x 72, top y=0.
  { x: 0, y: -1, z: 0, w: 96, d: 72, h: 1, color: "#4ade80", texture: "grass" },
  // Slightly darker grass aprons under the buildings/field for variety.
  { x: -30, y: -0.99, z: -22, w: 18, d: 14, h: 1, color: "#22c55e", texture: "grass" },
  { x: -32, y: -0.99, z: 16, w: 20, d: 15, h: 1, color: "#22c55e", texture: "grass" },
  { x: 0, y: -0.99, z: 0, w: 36, d: 28, h: 1, color: "#65a30d", texture: "grass" },
  // Dirt paths (brown checker/wood), top y=0.02: walkable, no step-up.
  { x: 0, y: -0.98, z: -14, w: 76, d: 4, h: 1, color: "#a16207", texture: "checker" }, // house <-> shop
  { x: 0, y: -0.98, z: 10, w: 76, d: 4, h: 1, color: "#a16207", texture: "checker" },  // barn <-> market
  { x: 0, y: -0.98, z: -2, w: 4, d: 28, h: 1, color: "#92400e", texture: "wood" },     // north <-> south, through field gap
  { x: 30, y: -0.98, z: -2, w: 4, d: 28, h: 1, color: "#92400e", texture: "wood" },    // shop <-> market (east side)
  { x: -31, y: -0.98, z: -2, w: 4, d: 28, h: 1, color: "#92400e", texture: "wood" },   // house <-> barn (west side)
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
add({ id: "shop", type: "shop", x: 30, y: 2.5, z: -20, sx: 8, sy: 5, sz: 7,
  color: "#0ea5e9", texture: "wood", solid: true,
  logic: msg("Seed Shop — buy seeds here with Farm Coins.") });
add({ id: "market", type: "market", x: 32, y: 2.5, z: 16, sx: 9, sy: 5, sz: 7,
  color: "#f59e0b", texture: "wood", solid: true,
  logic: msg("Farmers Market — sell your harvested crops here for Farm Coins.") });

// Interaction points: on the path in front of each building (reachable,
// never inside the solid building box).
const SHOP_POINT = { x: 30, y: 0, z: -14 };
const MARKET_POINT = { x: 32, y: 0, z: 10 };
const SPAWN = { x: -30, y: 0, z: -14 };

// 12 crop plots: 4 columns x 3 rows in the fenced centre field.
const plots = [];
for (let row = 0; row < 3; row++) {
  for (let col = 0; col < 4; col++) {
    const n = row * 4 + col + 1;
    const x = -12 + col * 8, z = -8 + row * 8;
    plots.push({ id: `plot-${n}`, x, y: 0, z });
    add({ id: `plot-${n}`, type: "plot", x, y: 0.15, z, sx: 4, sy: 0.3, sz: 4,
      color: "#78350f", texture: "checker", solid: false });
  }
}

// Fence around the field (x -16..16, z -13..13) with gaps where the
// north-south path (x=0) and the middle row (z=0) cross it.
const fence = (id, x, z, sx, sz) => add({ id, type: "box", x, y: 0.5, z,
  sx, sy: 1, sz, color: "#92400e", texture: "wood", solid: true });
fence("fence-n1", -9, -13, 14, 0.3); fence("fence-n2", 9, -13, 14, 0.3);
fence("fence-s1", -9, 13, 14, 0.3);  fence("fence-s2", 9, 13, 14, 0.3);
fence("fence-w1", -16, -7.5, 0.3, 11); fence("fence-w2", -16, 7.5, 0.3, 11);
fence("fence-e1", 16, -7.5, 0.3, 11);  fence("fence-e2", 16, 7.5, 0.3, 11);
// Fence posts at the corners and gap edges.
for (const [i, [x, z]] of [[-16, -13], [16, -13], [-16, 13], [16, 13],
  [-2, -13], [2, -13], [-2, 13], [2, 13]].entries()) {
  add({ id: `fence-post-${i + 1}`, type: "box", x, y: 0.65, z,
    sx: 0.45, sy: 1.3, sz: 0.45, color: "#78350f", texture: "wood", solid: true });
}

// Pond (east, between shop and market paths) with a sandy rim and rocks.
add({ id: "pond-rim", type: "cylinder", x: 39, y: 0.06, z: -2, sx: 13, sy: 0.12, sz: 13,
  color: "#fde68a", texture: "checker", solid: false });
add({ id: "pond", type: "cylinder", x: 39, y: 0.14, z: -2, sx: 11, sy: 0.16, sz: 11,
  color: "#38bdf8", texture: "water", solid: false,
  logic: msg("A clear little pond. The crops love this water!") });
for (const [i, [x, z, s]] of [[33.5, -7.5, 1.4], [44, 3.5, 1.8], [35, 4, 1.1]].entries()) {
  add({ id: `pond-rock-${i + 1}`, type: "rock", x, y: s / 2, z, sx: s, sy: s, sz: s,
    color: "#94a3b8", texture: "stone", solid: true });
}

// Hills in the corners (half-buried spheres/cones, walk-through scenery
// at the very edge so they never block a route).
for (const [i, [x, z, s, c]] of [[-44, -31, 16, "#16a34a"], [44, -31, 18, "#15803d"],
  [-44, 31, 18, "#15803d"], [45, 30, 15, "#16a34a"], [0, -33, 14, "#22c55e"]].entries()) {
  add({ id: `hill-${i + 1}`, type: i % 2 ? "cone" : "sphere", x, y: -s / 4, z,
    sx: s, sy: s, sz: s, color: c, texture: "grass", solid: false });
}

// Trees around the edges and near the buildings (solid trunks).
const TREES = [[-40, -16], [-40, 2], [-40, 26], [-20, -28], [-14, -24], [-20, 24],
  [-14, 28], [18, -26], [22, -28], [40, -26], [20, 26], [24, 24], [42, 24],
  [-24, -6], [20, -6], [-24, 6], [20, 4], [8, -28], [-6, 28], [12, 28]];
TREES.forEach(([x, z], i) => {
  const s = 2.2 + (i % 3) * 0.5;
  add({ id: `tree-${i + 1}`, type: "tree", x, y: 2.5, z, sx: s, sy: 5, sz: s,
    rotY: (i * 37) % 360, color: i % 4 === 3 ? "#65a30d" : "#15803d",
    texture: "grass", solid: true });
});

// Hay bales by the barn, crates by the shop/market.
for (const [i, [x, z]] of [[-24, 18], [-23, 14.5], [-25.5, 21]].entries()) {
  add({ id: `hay-${i + 1}`, type: "cylinder", x, y: 0.8, z, sx: 1.6, sy: 1.6, sz: 1.6,
    rotY: i * 40, color: "#facc15", texture: "checker", solid: true });
}
for (const [i, [x, z]] of [[25, -16.5], [35, -16.5], [26.5, 13], [37.5, 13]].entries()) {
  add({ id: `crate-${i + 1}`, type: "box", x, y: 0.6, z, sx: 1.2, sy: 1.2, sz: 1.2,
    rotY: i * 25, color: "#b45309", texture: "wood", solid: true });
}

// Signs + farmer NPC.
add({ id: "sign-welcome", type: "sign", x: -26, y: 1, z: -12, sx: 2, sy: 2, sz: 0.3,
  color: "#92400e", texture: "wood", solid: true,
  logic: msg("FarmVerse — 1) Buy seeds at the blue shop. 2) Plant in the field. 3) Harvest and sell at the market!") });
add({ id: "sign-shop", type: "sign", x: 26.5, y: 1, z: -14, sx: 2, sy: 2, sz: 0.3,
  color: "#0369a1", texture: "wood", solid: true, logic: msg("Seed Shop ->") });
add({ id: "sign-market", type: "sign", x: 27, y: 1, z: 10, sx: 2, sy: 2, sz: 0.3,
  color: "#b45309", texture: "wood", solid: true, logic: msg("Farmers Market ->") });
add({ id: "sign-field", type: "sign", x: 3.5, y: 1, z: -12, sx: 2, sy: 2, sz: 0.3,
  color: "#166534", texture: "wood", solid: true,
  logic: msg("Your field: 12 plots. Walk up to a plot to plant, water and harvest.") });
add({ id: "farmer", type: "npc", x: -24, y: 0.9, z: 10, sx: 0.9, sy: 1.8, sz: 0.9,
  color: "#16a34a", texture: "none", solid: true,
  animation: { kind: "bounce", axis: "y", distance: 0.12, speed: 2 },
  logic: msg("Howdy! Start with carrots — they grow in 3 minutes. Sell well and you will unlock new crops as you level up!") });

// Sun + clouds (high scenery, never collides).
add({ id: "sun", type: "sphere", x: 34, y: 30, z: -34, sx: 6, sy: 6, sz: 6,
  color: "#fde047", texture: "none", solid: false });
for (const [i, [x, y, z, s]] of [[-28, 24, -26, 10], [6, 27, -30, 12],
  [30, 23, 18, 9], [-34, 26, 22, 11], [0, 29, 28, 10]].entries()) {
  add({ id: `cloud-${i + 1}`, type: "sphere", x, y, z, sx: s, sy: s * 0.32, sz: s * 0.6,
    color: "#ffffff", texture: "none", solid: false,
    animation: { kind: "move", axis: "x", distance: 3, speed: 0.4 } });
}

// Flowers: seeded scatter, kept off plots/paths/buildings/pond.
const FLOWER_COLORS = ["#ec4899", "#f43f5e", "#a855f7", "#facc15", "#ffffff", "#fb923c"];
const blocked = (x, z) =>
  plots.some((p) => Math.abs(x - p.x) < 3.2 && Math.abs(z - p.z) < 3.2)
  || Math.abs(z + 14) < 3 || Math.abs(z - 10) < 3
  || Math.abs(x) < 3 || Math.abs(x - 30) < 3 || Math.abs(x + 31) < 3
  || Math.hypot(x - 39, z + 2) < 8
  || objects.some((o) => o.solid && o.y < 4
    && Math.abs(x - o.x) < o.sx / 2 + 1 && Math.abs(z - o.z) < o.sz / 2 + 1);
let flowers = 0, guard = 0;
while (flowers < 48 && guard++ < 4000) {
  const x = r2(-45 + rand() * 90), z = r2(-33 + rand() * 66);
  if (blocked(x, z)) continue;
  flowers++;
  add({ id: `flower-${flowers}`, type: flowers % 2 ? "star" : "cone",
    x, y: 0.35, z, sx: 0.55, sy: 0.7, sz: 0.55, rotY: Math.floor(rand() * 360),
    color: FLOWER_COLORS[flowers % FLOWER_COLORS.length], texture: "none",
    solid: false,
    animation: { kind: "bob", axis: "y", distance: 0.08, speed: 1.5 } });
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
  voidY: -10,
  sky: { color: "#87ceeb", fog: 170 },
  objects,
  triggers: [
    { x: SPAWN.x, y: 1, z: SPAWN.z, r: 5, action: "message",
      message: "Welcome to FarmVerse! You have 500 Farm Coins. The seed shop is east along the path." },
  ],
  rules: { lives: 99 },
  farming: {
    enabled: true,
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
  sceneJsonBytesCompact: Buffer.byteLength(JSON.stringify(scene)),
}, null, 2));
