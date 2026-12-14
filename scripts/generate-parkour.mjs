#!/usr/bin/env node
/**
 * Generates games/parkour/scene.json — a very long parkour course
 * (~30+ minutes for a typical player) deployable from a developer account.
 * Deterministic (seeded PRNG). Every consecutive jump is asserted makeable
 * against the Android runtime physics (apps/android/www/index.html):
 *   SPEED = 330 u/s, GRAV = 1700 u/s^2, JUMP = 720 u/s, player 30x46.
 * Max jump height = 720^2/(2*1700) = 152.5u.
 * Airtime to land `rise` units higher: t = (720 + sqrt(720^2 - 2*1700*rise))/1700.
 * Safety margins: gap <= 80% of max horizontal distance at that rise,
 * rise <= 80% of max jump height (<= 122u).
 */
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SPEED = 330, GRAV = 1700, JUMP = 720;
const MAX_RISE = (JUMP * JUMP) / (2 * GRAV); // 152.5
const TOTAL = 1400;               // platforms (incl. start + finish pads)
const CHECKPOINT_EVERY = 50;      // platforms between checkpoints
const Y_MIN = 190, Y_MAX = 430;   // keep course inside fixed camera band

// Deterministic PRNG (mulberry32)
let seed = 0x9e3779b9;
const rand = () => {
  seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const between = (a, b) => a + rand() * (b - a);
const pick = (arr) => arr[Math.floor(rand() * arr.length)];

function maxJumpDistance(rise) {
  const disc = JUMP * JUMP - 2 * GRAV * rise;
  if (disc < 0) return 0;
  return SPEED * ((JUMP + Math.sqrt(disc)) / GRAV);
}

// 10 sections of 140 platforms, difficulty ramps up.
const SECTIONS = [
  { name: "Warm-up flats",    gap: [45, 75],   width: [130, 180], dy: [-25, 25] },
  { name: "First gaps",       gap: [60, 95],   width: [110, 150], dy: [-40, 40] },
  { name: "Rolling hills",    gap: [70, 105],  width: [100, 140], dy: [-60, 60] },
  { name: "Stair climbs",     gap: [60, 90],   width: [90, 130],  dy: "stairs" },
  { name: "Narrow ledges",    gap: [80, 115],  width: [65, 95],   dy: [-55, 55] },
  { name: "High drops",       gap: [85, 125],  width: [80, 115],  dy: [-95, 45] },
  { name: "Long jumps",       gap: [115, 150], width: [80, 120],  dy: [-35, 35] },
  { name: "Precision steps",  gap: [85, 120],  width: [60, 85],   dy: [-70, 70] },
  { name: "Sky stairs",       gap: [75, 110],  width: [70, 105],  dy: "stairs-hard" },
  { name: "Final gauntlet",   gap: [95, 135],  width: [65, 100],   dy: [-80, 80] },
];
const PER_SECTION = TOTAL / SECTIONS.length;

const platforms = [];
const checkpoints = [];
let x = 0, y = 420;
platforms.push({ x: 0, y, w: 280, h: 24 }); // start pad
x = 280;
let stairDir = -1, stairRun = 0;

for (let i = 1; i < TOTAL; i++) {
  const section = SECTIONS[Math.min(SECTIONS.length - 1, Math.floor(i / PER_SECTION))];
  const isCheckpoint = i % CHECKPOINT_EVERY === 0;
  const isFinish = i === TOTAL - 1;

  // Vertical delta (positive dy = next platform lower; rise = -dy)
  let dy;
  if (section.dy === "stairs" || section.dy === "stairs-hard") {
    if (stairRun <= 0) { stairDir = pick([-1, 1]); stairRun = 6 + Math.floor(rand() * 6); }
    stairRun--;
    dy = stairDir * between(section.dy === "stairs" ? 22 : 34, section.dy === "stairs" ? 38 : 55);
  } else {
    dy = between(section.dy[0], section.dy[1]);
  }
  let nextY = Math.round(Math.min(Y_MAX, Math.max(Y_MIN, y + dy)));
  const rise = y - nextY;
  if (rise > 0.8 * MAX_RISE) nextY = Math.round(y - 0.8 * MAX_RISE);

  const width = isFinish ? 320 : isCheckpoint ? 170
    : Math.round(between(section.width[0], section.width[1]));
  const maxGap = 0.8 * maxJumpDistance(y - nextY);
  let gap = between(section.gap[0], section.gap[1]);
  gap = Math.round(Math.min(gap, maxGap));
  if (gap < 35) gap = 35;

  const p = { x: Math.round(x + gap), y: nextY, w: width, h: 24 };
  platforms.push(p);
  if (isCheckpoint && !isFinish) {
    checkpoints.push({ x: p.x + 24, y: p.y - 46 }); // respawn standing on pad
  }
  x = p.x + p.w;
  y = p.y;
}

const finishPad = platforms[platforms.length - 1];
const scene = {
  name: "Sky Parkour — The Long Run",
  version: "2.0.0",
  spawn: { x: 60, y: platforms[0].y - 46 },
  finish: { x: finishPad.x + 170, y: finishPad.y - 140, w: 90, h: 140 },
  voidY: 640,
  platforms,
  checkpoints,
};

// ---- Validate every consecutive jump ----
let worstGapRatio = 0, worstRiseRatio = 0, totalPitch = 0;
for (let i = 1; i < platforms.length; i++) {
  const a = platforms[i - 1], b = platforms[i];
  const gap = b.x - (a.x + a.w);
  const rise = a.y - b.y;
  const maxDist = maxJumpDistance(rise);
  if (!(gap > 0)) throw new Error(`platform ${i}: non-positive gap ${gap}`);
  if (gap > 0.8 * maxDist) throw new Error(`platform ${i}: gap ${gap} > 80% of max ${maxDist.toFixed(1)} (rise ${rise})`);
  if (rise > 0.8 * MAX_RISE) throw new Error(`platform ${i}: rise ${rise} too high`);
  if (b.w < 48) throw new Error(`platform ${i}: width ${b.w} too narrow for 30-wide player`);
  worstGapRatio = Math.max(worstGapRatio, gap / maxDist);
  worstRiseRatio = Math.max(worstRiseRatio, Math.max(0, rise) / MAX_RISE);
  totalPitch += b.x - a.x;
}
for (const cp of checkpoints) {
  const onPad = platforms.some((p) => cp.x >= p.x && cp.x + 30 <= p.x + p.w && cp.y + 46 === p.y);
  if (!onPad) throw new Error(`checkpoint at ${cp.x} not standing on a platform`);
}

const courseLength = finishPad.x + finishPad.w;
const pureRunSec = courseLength / SPEED;
// Typical mobile player: aim/land/turn per platform ~1.3s average
// (vs 0.55s/platform at full speed), before fall retries.
const typicalSec = platforms.length * 1.3;
const bytes = Buffer.byteLength(JSON.stringify(scene));

const out = join(dirname(fileURLToPath(import.meta.url)), "..", "games", "parkour", "scene.json");
writeFileSync(out, JSON.stringify(scene, null, 1) + "\n");
console.log(JSON.stringify({
  platforms: platforms.length,
  checkpoints: checkpoints.length,
  courseLengthUnits: courseLength,
  sceneJsonBytesCompact: bytes,
  worstGapPctOfMax: Math.round(worstGapRatio * 100),
  worstRisePctOfMax: Math.round(worstRiseRatio * 100),
  pureRunMinutesAtMaxSpeed: +(pureRunSec / 60).toFixed(1),
  typicalMinutesAt1_3sPerPlatform: +(typicalSec / 60).toFixed(1),
  sections: SECTIONS.map((s) => s.name),
}, null, 2));
