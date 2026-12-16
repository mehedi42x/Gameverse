#!/usr/bin/env node
/**
 * Generates games/parkour-adventure/scene.json — "Parkour Adventure",
 * Mehedi's 10-stage, ~30-minute colorful low-poly floating-island
 * parkour (docs/PARKOUR_ADVENTURE_SPEC.md). Deterministic (seeded).
 *
 * Scene format v4 (generic runtime mechanics, nothing hardcoded):
 * platforms + objects (island/spike/hammer/crystal/cloud/ladder/
 * spring/gate/balloon), animation move/spin/bob/swing with phase,
 * cycle {period,on,phase} timed platforms, crumble, climb,
 * logic collect/kill/spring, stages metadata, sky, bounds.
 *
 * Physics (apps/android/www/index.html): walk 4.2, sprint 6,
 * gravity 18, jump 6.57 (max rise 1.20), player half 0.35, h 1.8.
 * Every surface-to-surface transition is validated below:
 * normal jumps at WALK speed with margin (long-jump modules are
 * sprint-validated and counted), moving-platform boarding/alighting
 * at nearest approach, spring launches ballistically, ladders by
 * climb adjacency, bridges by contiguous planks. Throws on any
 * impossible transition.
 */
import { writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const WALK = 4.2, SPRINT = 6, GRAV = 18, JUMP = 6.57;
const MAX_RISE = (JUMP * JUMP) / (2 * GRAV); // 1.199

let seed = 0x51ab3c9d;
const rand = () => {
  seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const between = (a, b) => a + rand() * (b - a);
const pick = (arr) => arr[Math.floor(rand() * arr.length)];
const r2 = (v) => Math.round(v * 100) / 100;

const STAGES = [
  { name: "Green Starter Island", diff: 0.0,
    tops: ["#4ade80", "#22c55e", "#86efac", "#a3e635"], under: "#8a5a33",
    accent: "#facc15", accent2: "#f472b6", tex: "grass" },
  { name: "Floating Sky World", diff: 0.12,
    tops: ["#38bdf8", "#60a5fa", "#7dd3fc", "#a5b4fc"], under: "#64748b",
    accent: "#fde047", accent2: "#fb7185", tex: "checker" },
  { name: "Rotating Machine Island", diff: 0.25,
    tops: ["#ef4444", "#f97316", "#f43f5e", "#fbbf24"], under: "#44403c",
    accent: "#fde047", accent2: "#38bdf8", tex: "metal" },
  { name: "Narrow Bridge Valley", diff: 0.35,
    tops: ["#d97706", "#b45309", "#84cc16", "#65a30d"], under: "#57534e",
    accent: "#38bdf8", accent2: "#facc15", tex: "wood" },
  { name: "Climbing Mountain", diff: 0.45,
    tops: ["#65a30d", "#16a34a", "#a8a29e", "#78716c"], under: "#57534e",
    accent: "#facc15", accent2: "#fb923c", tex: "stone" },
  { name: "Spike and Trap Island", diff: 0.58,
    tops: ["#7c3aed", "#581c87", "#475569", "#be185d"], under: "#1e293b",
    accent: "#f43f5e", accent2: "#facc15", tex: "checker" },
  { name: "Lava Volcano World", diff: 0.68,
    tops: ["#f97316", "#ea580c", "#78716c", "#57534e"], under: "#292524",
    accent: "#fde047", accent2: "#ef4444", tex: "stone" },
  { name: "Extreme Jump World", diff: 0.8,
    tops: ["#a855f7", "#8b5cf6", "#ec4899", "#6366f1"], under: "#4c1d95",
    accent: "#67e8f9", accent2: "#fde047", tex: "checker" },
  { name: "Advanced Parkour City", diff: 0.9,
    tops: ["#06b6d4", "#3b82f6", "#8b5cf6", "#ec4899"], under: "#334155",
    accent: "#fde047", accent2: "#4ade80", tex: "metal" },
  { name: "Final Extreme Castle", diff: 1.0,
    tops: ["#facc15", "#f59e0b", "#fde68a", "#fb923c"], under: "#92400e",
    accent: "#dc2626", accent2: "#a855f7", tex: "brick" },
];

const platforms = [], objects = [], checkpoints = [], surfaces = [];
let oid = 0;
function obj(type, x, y, z, sx, sy, sz, o = {}) {
  const it = { id: "o" + (oid++), type, x: r2(x), y: r2(y), z: r2(z),
    sx: r2(sx), sy: r2(sy), sz: r2(sz) };
  if (o.rotY) it.rotY = r2(o.rotY);
  if (o.color) it.color = o.color;
  if (o.color2) it.color2 = o.color2;
  if (o.texture && o.texture !== "none") it.texture = o.texture;
  if (o.solid !== undefined) it.solid = o.solid;
  if (o.animation) it.animation = o.animation;
  if (o.logic) it.logic = o.logic;
  if (o.cycle) it.cycle = o.cycle;
  if (o.crumble) it.crumble = true;
  if (o.climb) it.climb = true;
  objects.push(it);
  return it;
}
function plat(x, top, z, w, d, color, tex, h = 1.0) {
  const p = { x: r2(x), y: r2(top - h), z: r2(z), w: r2(w), d: r2(d),
    h: r2(h), color };
  if (tex && tex !== "none") p.texture = tex;
  platforms.push(p);
  return p;
}

/* Cursor: current landing surface + heading (radians, dir=sin/cos). */
let cur = null, heading = 0, stageIdx = 0, pathLen = 0;
const dir = () => [Math.sin(heading), Math.cos(heading)];
const perp = () => [Math.cos(heading), -Math.sin(heading)];
const extent = (w, d) => {
  const [dx, dz] = dir();
  return (w * Math.abs(dx) + d * Math.abs(dz)) / 2;
};
function surface(x, z, top, w, d, kind, extra = {}) {
  const s = { x, z, top, w, d, kind, stage: stageIdx, wait: 0, ...extra };
  if (cur) pathLen += Math.hypot(x - cur.x, z - cur.z);
  surfaces.push(s);
  cur = s;
  return s;
}
function islandAt(x, z, top, w, d, st, color) {
  obj("island", x, top - 1.26, z, w + 0.35, 2.6, d + 0.35,
    { color, color2: st.under, texture: st.tex, solid: false });
}
/** A landing pad: platform + floating-island visual. */
function padAt(x, z, top, w, d, kind = "pad", extra = {}) {
  const st = STAGES[stageIdx];
  const color = extra.color || pick(st.tops);
  plat(x, top, z, w, d, color, st.tex);
  if (!extra.noIsland) islandAt(x, z, top, w, d, st, color);
  return surface(x, z, top, w, d, kind, extra);
}
/** Next pad ahead: gap = edge-to-edge along heading, lat = sideways. */
function nextPad(gap, dy, w, d, lat = 0, kind = "pad", extra = {}) {
  const [dx, dz] = dir(), [px, pz] = perp();
  let step = extent(cur.w, cur.d) + gap + extent(w, d);
  let x = cur.x + dx * step + px * lat;
  let z = cur.z + dz * step + pz * lat;
  /* Diagonal headings + lateral offset inflate the true AABB gap
     past the intended gap; pull the pad back until it matches. */
  const gapOf = (cx, cz) => Math.hypot(
    Math.max(0, Math.abs(cx - cur.x) - (cur.w + w) / 2),
    Math.max(0, Math.abs(cz - cur.z) - (cur.d + d) / 2));
  let guard = 0;
  while (gapOf(x, z) > gap + 0.12 && guard++ < 60) {
    step -= 0.12;
    x = cur.x + dx * step + px * lat;
    z = cur.z + dz * step + pz * lat;
  }
  heading += between(-0.055, 0.055) * (1 + STAGES[stageIdx].diff);
  return padAt(x, z, cur.top + dy, w, d, kind, extra);
}
function coinArc(x, y, z, n = 3) {
  const [dx, dz] = dir();
  for (let i = 0; i < n; i++)
    obj("coin", x + dx * (i - (n - 1) / 2) * 1.1,
      y + Math.sin((i + 0.5) / n * Math.PI) * 0.7,
      z + dz * (i - (n - 1) / 2) * 1.1, 0.85, 0.85, 0.2,
      { color: "#fbbf24", solid: false,
        animation: { kind: "spin", speed: 140, phase: i * 0.4 },
        logic: { onTouch: "collect", amount: 10 } });
}
function dressSide(st, big = false) {
  /* Off-path floating dressing island: tree/rock/crystal/cloud/house. */
  const [px, pz] = perp();
  const side = rand() < 0.5 ? -1 : 1;
  const dist = between(11, 22);
  const x = cur.x + px * side * dist + between(-4, 4);
  const z = cur.z + pz * side * dist + between(-4, 4);
  const top = cur.top + between(-3.5, 2.5);
  const w = big ? between(7, 10) : between(3.5, 6);
  const color = pick(st.tops);
  plat(x, top, z, w, w, color, st.tex, 0.9);
  islandAt(x, z, top, w, w, st, color);
  const kind = pick(["tree", "tree", "rock", "crystal", "house", "balloon"]);
  if (kind === "tree")
    obj("tree", x, top + 1.7, z, 2.6, 3.6, 2.6,
      { color: pick(["#22c55e", "#16a34a", st.accent2]), solid: false });
  else if (kind === "rock")
    obj("rock", x, top + 0.6, z, 2.2, 1.5, 2.2,
      { color: "#94a3b8", solid: false });
  else if (kind === "crystal")
    obj("crystal", x, top + 1.1, z, 1.3, 2.4, 1.3,
      { color: st.accent, solid: false,
        animation: { kind: "bob", distance: 0.25, speed: 0.7,
          phase: between(0, 6) } });
  else if (kind === "house")
    obj("house", x, top + 1.6, z, 4.2, 3.4, 4.2,
      { color: pick(["#fef3c7", "#fce7f3", "#dbeafe", st.accent2]),
        rotY: between(0, 360), solid: false });
  else
    obj("balloon", x, top + 3.4, z, 2.2, 3.2, 2.2,
      { color: st.accent2, color2: "#ffffff", solid: false,
        animation: { kind: "bob", distance: 0.5, speed: 0.55,
          phase: between(0, 6) } });
  if (rand() < 0.4)
    obj("cloud", x + between(-9, 9), top - between(4, 8), z + between(-9, 9),
      between(4, 7), 1.4, between(2.5, 4),
      { color: "#ffffff", solid: false,
        animation: { kind: "move", axis: "x", distance: 2.2, speed: 0.5,
          phase: between(0, 9) } });
}

/* ---- Obstacle modules. Each advances the cursor and records
   surfaces for validation. diff 0..1 scales gap/size/speed. ---- */
function mJumps(n, opt = {}) {
  const st = STAGES[stageIdx], d = st.diff;
  for (let i = 0; i < n; i++) {
    const size = opt.size || between(3.6 - d * 1.1, 4.8 - d * 1.2);
    const gap = opt.gap || between(1.4 + d * 0.8, 1.9 + d * 1.0);
    const dy = opt.dy !== undefined ? opt.dy : between(-0.5, 0.5) * (0.7 + d * 0.5);
    const lat = opt.lat ? (i % 2 ? opt.lat : -opt.lat) : between(-0.7, 0.7) * (0.4 + d);
    const prev = cur;
    nextPad(gap, dy, size, size, lat);
    if (i % 5 === 2) coinArc((prev.x + cur.x) / 2, Math.max(prev.top, cur.top) + 1.1,
      (prev.z + cur.z) / 2, 2);
  }
}
function mStairs(n, up = true) {
  for (let i = 0; i < n; i++)
    nextPad(between(0.7, 1.1), (up ? 1 : -1) * between(0.38, 0.55),
      between(3, 3.8), between(3, 3.8), between(-0.4, 0.4));
}
function mBridge(planks, width, broken = false, rails = true) {
  const st = STAGES[stageIdx];
  const [dx, dz] = dir(), [px, pz] = perp();
  const start = cur;
  let cx = cur.x, cz = cur.z;
  const stepLen = 1.55;
  for (let i = 0; i < planks; i++) {
    const gapHere = broken && i > 0 && i % 4 === 3;
    const adv = extent(cur.w, cur.d) + (gapHere ? 1.15 : 0.22) + stepLen / 2;
    cx = cur.x + dx * adv; cz = cur.z + dz * adv;
    const sway = Math.sin(i * 0.9) * 0.18;
    const top = start.top + Math.sin(i / Math.max(1, planks - 1) * Math.PI) * 0.35;
    plat(cx, top, cz, width, stepLen, pick(["#b45309", "#d97706", "#92400e"]),
      "wood", 0.32);
    surface(cx, cz, top, width, stepLen, "bridge",
      { wait: i === 0 ? 0.4 : 0 });
    if (rails && i % 3 === 0) {
      for (const sd of [-1, 1])
        obj("cylinder", cx + px * sd * (width / 2 - 0.08), top + 0.45,
          cz + pz * sd * (width / 2 - 0.08), 0.14, 0.9, 0.14,
          { color: "#7c4a21", solid: false });
    }
    if (i % 5 === 2) coinArc(cx, top + 1.2, cz, 1);
  }
  /* support island under bridge middle */
  islandAt((start.x + cx) / 2, (start.z + cz) / 2, start.top - 0.4,
    4.5, 4.5, st, pick(st.tops));
  nextPad(1.2, 0, 4.6, 4.6, 0);
}
function mMoving(vertical = false, perpMove = false) {
  const st = STAGES[stageIdx];
  const amp = vertical ? between(1.1, 1.6) : between(2.2, 3.0);
  const size = 3.4;
  const gap = vertical ? 1.5 : 2.6;
  const [dx, dz] = dir();
  const step = extent(cur.w, cur.d) + gap + amp + size / 2;
  const x = cur.x + dx * step, z = cur.z + dz * step;
  const top = cur.top + (vertical ? 0.4 : 0);
  const axis = vertical ? "y" : (Math.abs(dx) > Math.abs(dz) ? "x" : "z");
  const speed = 1.5 + st.diff * 0.9;
  obj("box", x, top - 0.3, z, size, 0.6, size,
    { color: st.accent, color2: st.under, texture: st.tex, solid: true,
      animation: { kind: "move", axis, distance: r2(amp),
        speed: r2(speed), phase: between(0, 4) } });
  obj("crystal", x, top + 0.75, z, 0.55, 1.0, 0.55,
    { color: st.accent2, solid: false,
      animation: { kind: "move", axis, distance: r2(amp),
        speed: r2(speed), phase: 0 } });
  /* NOTE crystal phase differs from platform phase only visually;
     keep them synced by copying below. */
  objects[objects.length - 1].animation.phase =
    objects[objects.length - 2].animation.phase;
  surface(x, z, top, size, size, "moving",
    { amp: vertical ? 0 : amp, ampY: vertical ? amp : 0, wait: 1.1 });
  nextPad(vertical ? 1.5 : 2.4, vertical ? 0.9 : 0, 4.4, 4.4, 0);
}
function mRotDisc() {
  const st = STAGES[stageIdx];
  const [dx, dz] = dir();
  const step = extent(cur.w, cur.d) + 1.7 + 1.9;
  const x = cur.x + dx * step, z = cur.z + dz * step;
  const top = cur.top + 0.15;
  obj("cylinder", x, top - 0.3, z, 3.8, 0.6, 3.8,
    { color: st.accent, texture: st.tex, solid: true,
      animation: { kind: "spin", speed: 42 + st.diff * 36,
        phase: between(0, 4) } });
  obj("cylinder", x, top + 0.55, z, 0.5, 1.1, 0.5,
    { color: st.under, solid: true });
  surface(x, z, top, 3.4, 3.4, "disc", { wait: 0.7 });
  nextPad(1.7, 0, 4.4, 4.4, 0);
}
function mDisappear(n, crumble = false) {
  const st = STAGES[stageIdx];
  for (let i = 0; i < n; i++) {
    const size = 3.1 - st.diff * 0.5;
    const gap = between(1.5, 2.0 + st.diff * 0.5);
    const [dx, dz] = dir();
    const step = extent(cur.w, cur.d) + gap + size / 2;
    const x = cur.x + dx * step, z = cur.z + dz * step;
    const top = cur.top + between(-0.3, 0.3);
    const period = 3.6 - st.diff * 0.7;
    obj("box", x, top - 0.28, z, size, 0.56, size,
      { color: pick(st.tops), texture: "checker", solid: true,
        ...(crumble ? { crumble: true }
          : { cycle: { period: r2(period), on: r2(period * 0.58),
              phase: r2(i * period / n) } }) });
    surface(x, z, top, size, size, crumble ? "crumble" : "timed",
      { wait: crumble ? 0.25 : 0.8 });
  }
  nextPad(1.5, 0, 4.6, 4.6, 0);
}
function hazardPad(kind) {
  /* Big pad with a timed hazard crossing it; jump over / time it. */
  const st = STAGES[stageIdx];
  const s = nextPad(1.5, 0, 6.4, 6.4, 0, "hazard", { wait: 0.9 });
  const [dx, dz] = dir();
  const headingDeg = heading * 180 / Math.PI;
  if (kind === "spinner") {
    obj("cylinder", s.x, s.top + 0.55, s.z, 0.55, 1.1, 0.55,
      { color: st.under, solid: true });
    obj("box", s.x, s.top + 0.55, s.z, 5.6, 0.5, 0.55,
      { color: "#ef4444", color2: "#facc15", solid: false,
        animation: { kind: "spin", speed: 55 + st.diff * 45,
          phase: between(0, 4) },
        logic: { onTouch: "kill", message: "Spinning bar!" } });
  } else if (kind === "hammer") {
    const arm = 3.6;
    obj("hammer", s.x, s.top + arm, s.z, 1.7, 1.5, 1.7,
      { color: "#dc2626", color2: "#facc15", rotY: headingDeg,
        solid: false,
        animation: { kind: "swing", distance: arm,
          speed: 2.6 + st.diff * 1.1, amplitude: 0.92,
          phase: between(0, 4) },
        logic: { onTouch: "kill", message: "Hammer hit!" } });
    /* support arch over the pad */
    const [px, pz] = perp();
    for (const sd of [-1, 1])
      obj("box", s.x + px * sd * 3.1, s.top + 2.2, s.z + pz * sd * 3.1,
        0.45, 4.4, 0.45, { color: st.under, solid: false });
    obj("box", s.x, s.top + 4.55, s.z, 6.8, 0.45, 0.45,
      { color: st.under, rotY: headingDeg + 90, solid: false });
  } else if (kind === "ball") {
    const [px, pz] = perp();
    const axis = Math.abs(px) > Math.abs(pz) ? "x" : "z";
    obj("sphere", s.x, s.top + 1.0, s.z, 1.7, 1.7, 1.7,
      { color: "#334155", texture: "metal", solid: false,
        animation: { kind: "move", axis, distance: 2.3,
          speed: 2.4 + st.diff * 1.2, phase: between(0, 4) },
        logic: { onTouch: "kill", message: "Swinging ball!" } });
    obj("cone", s.x, s.top + 2.6, s.z, 0.5, 1.2, 0.5,
      { color: "#94a3b8", solid: false });
  } else if (kind === "crusher") {
    obj("box", s.x, s.top + 2.5, s.z, 3.4, 1.6, 3.4,
      { color: "#475569", color2: "#ef4444", texture: "metal",
        solid: false,
        animation: { kind: "move", axis: "y", distance: 1.55,
          speed: 2.0 + st.diff * 0.9, phase: between(0, 4) },
        logic: { onTouch: "kill", message: "Crushed!" } });
    obj("spike", s.x, s.top + 1.55, s.z, 3.0, 0.7, 3.0,
      { color: "#e2e8f0", color2: "#334155", solid: false,
        animation: { kind: "move", axis: "y", distance: 1.55,
          speed: 2.0 + st.diff * 0.9, phase: 0 } });
    objects[objects.length - 1].animation.phase =
      objects[objects.length - 2].animation.phase;
  } else if (kind === "spikes") {
    obj("spike", s.x, s.top + 0.4, s.z, 5.6, 0.8, 1.5,
      { color: "#e2e8f0", color2: "#334155", rotY: headingDeg,
        solid: false,
        logic: { onTouch: "kill", message: "Spikes!" } });
  }
  return s;
}
function mLavaStones(n) {
  const st = STAGES[stageIdx];
  const start = cur;
  const [dx, dz] = dir();
  /* lava pool below the stones */
  const poolLen = n * 4.6 + 6;
  const px = start.x + dx * (poolLen / 2), pz = start.z + dz * (poolLen / 2);
  plat(px, start.top - 1.5, pz, 13, poolLen, "#f97316", "lava", 0.5);
  obj("box", px, start.top - 1.28, pz, 12.6, 0.45, poolLen - 0.4,
    { color: "#ea580c", texture: "lava", solid: false,
      logic: { onTouch: "kill", message: "Lava!" } });
  for (let i = 0; i < n; i++) {
    const size = between(2.5, 3.2) - st.diff * 0.3;
    nextPad(between(1.6, 2.2), between(-0.25, 0.35), size, size,
      between(-0.9, 0.9), "lava-stone", { color: pick(["#57534e", "#78716c", "#44403c"]) });
    if (i % 3 === 1) coinArc(cur.x, cur.top + 1.3, cur.z, 1);
  }
  nextPad(1.6, 0.3, 5.2, 5.2, 0);
}
function mSpring() {
  const st = STAGES[stageIdx];
  const s = nextPad(1.4, 0, 3.6, 3.6, 0, "spring-pad", { wait: 0.5 });
  obj("spring", s.x, s.top + 0.26, s.z, 1.5, 0.52, 1.5,
    { color: "#f43f5e", solid: false,
      logic: { onTouch: "spring", amount: 11.5 } });
  /* launch target: rise 2.6, gap 4.2 — ballistic-validated */
  nextPad(4.2, 2.6, 4.6, 4.6, 0, "spring-target", { via: "spring" });
  coinArc((s.x + cur.x) / 2, cur.top + 0.6, (s.z + cur.z) / 2, 3);
}
function mLadder(height = 4.2) {
  const st = STAGES[stageIdx];
  const base = nextPad(1.3, 0, 4.4, 4.4, 0, "ladder-base", { wait: 0.4 });
  const [dx, dz] = dir();
  const topX = base.x + dx * 3.4, topZ = base.z + dz * 3.4;
  const topY = base.top + height;
  /* cliff wall + top ledge */
  plat(topX, topY, topZ, 5.2, 5.2, pick(st.tops), st.tex, height + 1.2);
  islandAt(topX, topZ, topY, 5.2, 5.2, st, pick(st.tops));
  const ladX = base.x + dx * 1.55, ladZ = base.z + dz * 1.55;
  obj("ladder", ladX, base.top + height / 2, ladZ, 1.3, height + 0.6, 0.4,
    { color: "#b45309", color2: "#f59e0b",
      rotY: heading * 180 / Math.PI, solid: false, climb: true });
  surface(topX, topZ, topY, 5.2, 5.2, "ladder-top",
    { via: "climb", climbH: height, wait: height / 2.9 });
}
function mBeam(len = 9) {
  const st = STAGES[stageIdx];
  const [dx, dz] = dir();
  const step = extent(cur.w, cur.d) + 0.9 + len / 2;
  const x = cur.x + dx * step, z = cur.z + dz * step;
  const top = cur.top + 0.1;
  const w = Math.abs(dx) > Math.abs(dz) ? len : 0.85;
  const d = Math.abs(dx) > Math.abs(dz) ? 0.85 : len;
  plat(x, top, z, w, d, pick(st.tops), st.tex, 0.5);
  surface(x, z, top, w, d, "beam", { wait: 0.8 });
  nextPad(1.2, 0, 4.4, 4.4, 0);
}
function mTimedGate() {
  const st = STAGES[stageIdx];
  const s = nextPad(1.4, 0, 5.6, 5.6, 0, "gate-pad", { wait: 1.0 });
  const [dx, dz] = dir();
  const gx = s.x + dx * 2.2, gz = s.z + dz * 2.2;
  obj("door", gx, s.top + 1.5, gz, 3.4, 3.0, 0.4,
    { color: st.accent, rotY: heading * 180 / Math.PI, solid: true,
      cycle: { period: 4.2, on: 2.2, phase: between(0, 3) } });
  nextPad(1.6, 0, 4.6, 4.6, 0);
}
function checkpointIsland(label) {
  const st = STAGES[stageIdx];
  const s = nextPad(1.6, 0.2, 9.5, 9.5, 0, "checkpoint",
    { color: "#22c55e" });
  checkpoints.push({ x: r2(s.x), y: r2(s.top), z: r2(s.z) });
  const [dx, dz] = dir(), [px, pz] = perp();
  obj("gate", s.x - dx * 3.4, s.top + 2.3, s.z - dz * 3.4, 5.6, 4.6, 0.6,
    { color: st.accent, color2: st.accent2,
      rotY: heading * 180 / Math.PI, solid: false });
  for (const sd of [-1, 1]) {
    obj("tree", s.x + px * sd * 3.6, s.top + 1.6, s.z + pz * sd * 3.6,
      2.4, 3.4, 2.4, { color: "#22c55e", solid: false });
    obj("crystal", s.x + px * sd * 2.4 - dx * 2.4, s.top + 0.9,
      s.z + pz * sd * 2.4 - dz * 2.4, 0.9, 1.7, 0.9,
      { color: st.accent, solid: false,
        animation: { kind: "bob", distance: 0.22, speed: 0.8,
          phase: sd } });
  }
  obj("sign", s.x + px * 3.4 + dx * 2.6, s.top + 0.9,
    s.z + pz * 3.4 + dz * 2.6, 1.8, 1.8, 0.25,
    { color: "#b45309", rotY: heading * 180 / Math.PI, solid: false,
      logic: { onTouch: "message", message: label } });
  coinArc(s.x + dx * 2.8, s.top + 1.3, s.z + dz * 2.8, 3);
  return s;
}

/* ---- Assemble the 10 stages ---- */
const stageStats = [];
let lastDressAt = 0;
function maybeDress(st) {
  if (surfaces.length - lastDressAt >= 11) {
    lastDressAt = surfaces.length;
    dressSide(st, rand() < 0.3);
  }
}
function runModules(st, modules, targetSurfaces) {
  const startCount = surfaces.length;
  let i = 0, guard = 0;
  while (surfaces.length - startCount < targetSurfaces && guard++ < 80) {
    const [fn, ...args] = modules[i % modules.length];
    fn(...args);
    maybeDress(st);
    i++;
  }
}

/* Spawn island (stage 1 start) */
stageIdx = 0;
{
  const st = STAGES[0];
  const s = padAt(0, 0, 12, 11, 11, "spawn", { color: "#4ade80" });
  obj("gate", 0, s.top + 2.5, -3.6, 6.4, 5.0, 0.6,
    { color: "#facc15", color2: "#22c55e", solid: false });
  obj("sign", 3.6, s.top + 0.9, 1.5, 1.9, 1.9, 0.25,
    { color: "#b45309", solid: false,
      logic: { onTouch: "message",
        message: "Parkour Adventure! Reach the castle. Coins = score." } });
  for (const sd of [-1, 1]) {
    obj("tree", sd * 4.0, s.top + 1.7, -2.5, 2.7, 3.7, 2.7,
      { color: "#22c55e", solid: false });
    obj("crystal", sd * 3.2, s.top + 0.9, 3.4, 0.9, 1.7, 0.9,
      { color: "#38bdf8", solid: false,
        animation: { kind: "bob", distance: 0.22, speed: 0.8, phase: sd } });
  }
  dressSide(st, true);
}
const spawn = { x: 0, y: 12, z: -1.5 };

const PLANS = [
  /* 1 Green Starter: small jumps, zigzag, bridge, moving, rotating */
  [[mJumps, 7], [mBridge, 8, 2.6], [mJumps, 6, { lat: 1.5 }],
   [mMoving], [mJumps, 6], [mRotDisc], [mStairs, 5, true],
   [mBridge, 7, 2.4, true], [mJumps, 7], [mMoving, true]],
  /* 2 Sky: moving h/v, disappearing, rotating, narrow, timed */
  [[mJumps, 6], [mMoving], [mDisappear, 4], [mRotDisc],
   [mJumps, 6, { size: 2.9 }], [mMoving, true], [mDisappear, 4],
   [mBeam, 8], [mJumps, 6], [mMoving]],
  /* 3 Machine: hammers, spinning bars, swinging balls, discs, gates */
  [[mJumps, 5], [hazardPad, "spinner"], [mJumps, 5],
   [hazardPad, "hammer"], [mRotDisc], [hazardPad, "ball"],
   [mTimedGate], [mJumps, 5], [hazardPad, "spinner"],
   [mMoving], [hazardPad, "hammer"]],
  /* 4 Bridge Valley: narrow/broken/swinging bridges, falling blocks */
  [[mBridge, 14, 2.2], [mJumps, 5], [mBridge, 13, 1.9, true],
   [mDisappear, 4, true], [mBeam, 10], [mBridge, 14, 2.0],
   [mJumps, 5], [mMoving], [mBridge, 12, 1.8, true]],
  /* 5 Mountain: ladders, ledges, vertical movers, high gaps */
  [[mStairs, 6, true], [mLadder, 4.2], [mJumps, 5],
   [mMoving, true], [mBeam, 9], [mLadder, 5.0], [mJumps, 6],
   [mStairs, 5, false], [mDisappear, 4], [mLadder, 4.6]],
  /* 6 Trap: spikes, balls, crushers, spike walls, timed doors */
  [[hazardPad, "spikes"], [mJumps, 5], [hazardPad, "crusher"],
   [hazardPad, "ball"], [mTimedGate], [mDisappear, 4, true],
   [hazardPad, "spinner"], [mJumps, 5], [hazardPad, "crusher"],
   [hazardPad, "spikes"]],
  /* 7 Lava: lava stones, moving lava blocks, fire bars, crumbling */
  [[mLavaStones, 6], [mJumps, 5], [hazardPad, "spinner"],
   [mDisappear, 4, true], [mLavaStones, 7], [mMoving],
   [hazardPad, "hammer"], [mBeam, 9], [mLavaStones, 6]],
  /* 8 Extreme Jump: springs, tiny pads, disappearing, towers */
  [[mSpring], [mJumps, 6, { size: 2.6, gap: 2.5 }], [mDisappear, 5],
   [mSpring], [mMoving], [mJumps, 6, { size: 2.4, gap: 2.7 }],
   [mRotDisc], [mSpring], [mDisappear, 4], [mStairs, 6, true]],
  /* 9 City: combos, hammer bridge, wall jumps, stairs, spike bridge */
  [[mMoving], [hazardPad, "hammer"], [mJumps, 6, { lat: 1.7 }],
   [mStairs, 6, true], [hazardPad, "spikes"], [mDisappear, 4],
   [mSpring], [mTimedGate], [mJumps, 5], [hazardPad, "crusher"]],
  /* 10 Castle: giant hammers, lava, moving bridges, spike wheels */
  [[hazardPad, "hammer"], [mLavaStones, 6], [mBridge, 9, 2.0, true],
   [hazardPad, "spinner"], [mJumps, 6, { size: 2.7, gap: 2.6 }],
   [mLadder, 5.2], [mDisappear, 4, true], [hazardPad, "crusher"],
   [mSpring], [mBeam, 10]],
];
const TARGETS = [126, 104, 102, 152, 106, 102, 106, 104, 102, 108];
for (let si = 0; si < 10; si++) {
  stageIdx = si;
  const st = STAGES[si];
  const startSurf = surfaces.length, startPlat = platforms.length,
    startObj = objects.length, startPath = pathLen;
  if (si === 9) {
    runModules(st, PLANS[si], Math.floor(TARGETS[si] / 2));
    checkpointIsland("Final Castle — halfway! Keep going!");
    runModules(st, PLANS[si], Math.ceil(TARGETS[si] / 2));
  } else {
    runModules(st, PLANS[si], TARGETS[si]);
    checkpointIsland("Stage " + (si + 2) + ": " + STAGES[si + 1].name);
  }
  stageStats.push({ stage: si + 1, name: st.name,
    surfaces: surfaces.length - startSurf,
    platforms: platforms.length - startPlat,
    objects: objects.length - startObj,
    path: Math.round(pathLen - startPath) });
}

/* Finish: golden castle island */
stageIdx = 9;
const fin = nextPad(2.0, 0.3, 13, 13, 0, "finish", { color: "#fde68a" });
{
  const [dx, dz] = dir(), [px, pz] = perp();
  obj("gate", fin.x, fin.top + 2.8, fin.z, 7.2, 5.6, 0.7,
    { color: "#facc15", color2: "#dc2626",
      rotY: heading * 180 / Math.PI, solid: false });
  for (const sd of [-1, 1]) {
    const tx = fin.x + px * sd * 5.2 + dx * 3.4;
    const tz = fin.z + pz * sd * 5.2 + dz * 3.4;
    obj("cylinder", tx, fin.top + 2.6, tz, 2.6, 5.2, 2.6,
      { color: "#fde68a", texture: "brick", solid: false });
    obj("cone", tx, fin.top + 6.3, tz, 2.0, 2.4, 2.0,
      { color: "#dc2626", solid: false });
    obj("crystal", fin.x + px * sd * 3.4 - dx * 3.6, fin.top + 1.1,
      fin.z + pz * sd * 3.4 - dz * 3.6, 1.1, 2.1, 1.1,
      { color: "#facc15", solid: false,
        animation: { kind: "bob", distance: 0.25, speed: 0.9, phase: sd } });
  }
  obj("house", fin.x + dx * 4.6, fin.top + 1.9, fin.z + dz * 4.6,
    5.4, 4.0, 5.0, { color: "#fef3c7", rotY: heading * 180 / Math.PI + 180,
      solid: false });
  obj("star", fin.x, fin.top + 2.2, fin.z, 1.6, 1.6, 0.5,
    { color: "#facc15", solid: false,
      animation: { kind: "spin", speed: 90 },
      logic: { onTouch: "collect", amount: 100 } });
  coinArc(fin.x - dx * 4.4, fin.top + 1.4, fin.z - dz * 4.4, 5);
}

/* ---- Validation: every transition makeable ---- */
function maxJumpDistance(rise, speed) {
  const disc = JUMP * JUMP - 2 * GRAV * rise;
  if (disc < 0) return 0;
  return speed * ((JUMP + Math.sqrt(disc)) / GRAV);
}
function aabbGap(a, b) {
  const dx = Math.max(0, Math.abs(b.x - a.x) - (a.w + b.w) / 2);
  const dz = Math.max(0, Math.abs(b.z - a.z) - (a.d + b.d) / 2);
  return Math.hypot(dx, dz);
}
let sprintRequired = 0, worstWalkRatio = 0, worstSprintRatio = 0;
let estSec = 0;
const stageSec = new Array(10).fill(0);
for (let i = 1; i < surfaces.length; i++) {
  const a = surfaces[i - 1], b = surfaces[i];
  const rise = b.top - a.top;
  const gap = aabbGap(a, b);
  const centerDist = Math.hypot(b.x - a.x, b.z - a.z);
  let t;
  if (b.via === "spring") {
    const vy = 11.5;
    const disc = vy * vy - 2 * GRAV * rise;
    if (disc < 0 || rise > 0.8 * vy * vy / (2 * GRAV))
      throw new Error(`surface ${i} spring rise ${rise.toFixed(2)} too high`);
    const air = (vy + Math.sqrt(disc)) / GRAV;
    if (gap > 0.78 * SPRINT * air)
      throw new Error(`surface ${i} spring gap ${gap.toFixed(2)} > 78% of launch range ${(SPRINT * air).toFixed(2)}`);
    t = 1.6;
  } else if (b.via === "climb") {
    if (centerDist > 6.5 || b.climbH > 6)
      throw new Error(`surface ${i} climb unreachable dist ${centerDist.toFixed(2)} h ${b.climbH}`);
    t = 1.2 + b.climbH / 2.9;
  } else {
    const effGap = Math.max(0, gap - (a.amp || 0) - (b.amp || 0));
    const effRise = rise - (a.ampY || 0) - (b.ampY || 0);
    if (effRise > 0.85 * MAX_RISE)
      throw new Error(`surface ${i} (${a.kind}->${b.kind}) rise ${effRise.toFixed(2)} > 85% max jump`);
    const walkMax = maxJumpDistance(effRise, WALK);
    const sprintMax = maxJumpDistance(effRise, SPRINT);
    if (effGap <= 0.80 * walkMax) {
      worstWalkRatio = Math.max(worstWalkRatio, effGap / walkMax);
    } else if (effGap <= 0.82 * sprintMax) {
      sprintRequired++;
      worstSprintRatio = Math.max(worstSprintRatio, effGap / sprintMax);
    } else {
      throw new Error(`surface ${i} (${a.kind}->${b.kind} stage ${b.stage + 1}) gap ${effGap.toFixed(2)} rise ${effRise.toFixed(2)} impossible (walk max ${walkMax.toFixed(2)}, sprint max ${sprintMax.toFixed(2)})`);
    }
    t = b.kind === "bridge" ? Math.max(0.48, centerDist / 3.4)
      : Math.max(0.95, centerDist / 4.9);
  }
  t += b.wait || 0;
  estSec += t;
  stageSec[b.stage] += t;
}
for (const cp of checkpoints) {
  const onPad = platforms.some((p) =>
    Math.abs(cp.x - p.x) <= p.w / 2 && Math.abs(cp.z - p.z) <= p.d / 2
    && Math.abs(cp.y - (p.y + p.h)) < 0.05);
  if (!onPad) throw new Error(`checkpoint ${cp.x},${cp.z} not on a platform`);
}
if (checkpoints.length !== 10)
  throw new Error("expected 10 checkpoints, got " + checkpoints.length);
if (objects.length > 1950) throw new Error("objects " + objects.length + " > 1950");
if (platforms.length > 4900) throw new Error("platforms " + platforms.length + " > 4900");

const minTop = Math.min(...surfaces.map((s) => s.top));
const xs = platforms.map((p) => p.x), zs = platforms.map((p) => p.z);
const scene = {
  format: "3d",
  version: 4,
  name: "Parkour Adventure",
  spawn,
  finish: { x: r2(fin.x), y: r2(fin.top), z: r2(fin.z), w: 5, d: 5, h: 4.5 },
  voidY: r2(minTop - 26),
  sky: { color: "#79c7f2", fogColor: "#cdeffd", fog: 265 },
  bounds: {
    minX: r2(Math.min(...xs) - 45), maxX: r2(Math.max(...xs) + 45),
    minZ: r2(Math.min(...zs) - 45), maxZ: r2(Math.max(...zs) + 45),
  },
  rules: { winCondition: "finish" },
  stages: STAGES.map((s, i) => ({ name: s.name, fromCheckpoint: i - 1 })),
  platforms,
  objects,
  checkpoints,
};
const compact = JSON.stringify(scene);
if (Buffer.byteLength(compact) > 1900000)
  throw new Error("scene too big: " + Buffer.byteLength(compact));
const outDir = join(dirname(fileURLToPath(import.meta.url)), "..",
  "games", "parkour-adventure");
mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, "scene.json"), compact + "\n");
const coins = objects.filter((o) => o.type === "coin").length;
const hazards = objects.filter((o) => o.logic?.onTouch === "kill").length;
console.log(JSON.stringify({
  platforms: platforms.length,
  objects: objects.length,
  surfaces: surfaces.length,
  checkpoints: checkpoints.length,
  coins, hazards,
  sceneBytes: Buffer.byteLength(compact),
  pathUnits: Math.round(pathLen),
  sprintRequiredJumps: sprintRequired,
  worstWalkGapPct: Math.round(worstWalkRatio * 100),
  worstSprintGapPct: Math.round(worstSprintRatio * 100),
  estCleanMinutes: +(estSec * 1.18 / 60).toFixed(1),
  estFirstRunMinutes: +(estSec * 1.18 * 1.22 / 60).toFixed(1),
  stageMinutes: stageSec.map((s) => +(s * 1.18 / 60).toFixed(2)),
  stages: stageStats,
}, null, 2));
