import { test, before } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { compileCpp, runC, MAX_C_SOURCE } from "../src/clogic.ts";

// FarmVerse C++20 conversion (v2.5.0): games/farmverse/farmverse.cpp is the
// Studio C++ source for FarmVerse game logic. It compiles through the same
// safe-subset -> sandboxed bytecode pipeline as every developer game
// (compileCpp), and the app runs gv_on_start once + gv_on_update(dt) every
// physics step (60 Hz) under a 200k step / depth-32 VM limit per call frame.
//
// This test is deliberately generic about helper names: crop-table helpers
// are discovered from the compiled bytecode `functions` record by name
// pattern, then called for every crop and checked against scene.json, which
// stays the source of truth for crop/economy numbers. If a helper exists
// for a field, its values MUST match the scene for all 28 crops; drift
// between farmverse.cpp and scene.json fails here, not on a player's phone.

const CPP_URL = new URL("../../../games/farmverse/farmverse.cpp", import.meta.url);
const SCENE_URL = new URL("../../../games/farmverse/scene.json", import.meta.url);
const MANIFEST_URL = new URL("../../../games/farmverse/manifest.json", import.meta.url);

const scene = JSON.parse(readFileSync(SCENE_URL, "utf8"));
const manifest = JSON.parse(readFileSync(MANIFEST_URL, "utf8"));
const crops: any[] = scene.farming.crops;

let source = "";
let compiled: ReturnType<typeof compileCpp>;

// farmverse.cpp may land in parallel with this test; wait/retry briefly
// instead of failing on a half-written checkout. Override the budget with
// FARMVERSE_CPP_WAIT_MS (0 = fail immediately if absent).
before(async () => {
  const waitMs = Number(process.env.FARMVERSE_CPP_WAIT_MS ?? 20000);
  const deadline = Date.now() + (Number.isFinite(waitMs) ? waitMs : 20000);
  while (!existsSync(CPP_URL) && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 500));
  }
  assert.ok(existsSync(CPP_URL),
    "games/farmverse/farmverse.cpp is missing — the C++20 FarmVerse logic " +
    "source has not landed yet (waited for it; see FARMVERSE_CPP_WAIT_MS)");
  source = readFileSync(CPP_URL, "utf8");
  compiled = compileCpp(source);
});

// Deterministic capability-API stub. Records every gv_* call the logic makes.
// gv_time advances like a real session clock; gv_random is pinned to 0 so
// runs are reproducible (the app returns Math.random()-based values).
function makeApi() {
  const calls: { name: string; args: (number | string)[] }[] = [];
  let time = 0;
  const api = (name: string, args: (number | string)[]) => {
    calls.push({ name, args });
    if (name === "gv_time") return time;
    if (name === "gv_lives") return 99;
    return 0; // score/collected/player pos/random/abs/min/max/... -> 0
  };
  return { api, calls, advance: (dt: number) => { time += dt; },
    count: (n: string) => calls.filter((c) => c.name === n).length };
}

// Smallest per-call-frame step budget that lets `entry` finish, found by
// binary search over runC's limits. runC (like the app VM) counts steps per
// function frame, so this is the worst single frame, not the whole call tree.
function minStepBudget(entry: string, args: number[]): number {
  const program = compiled.program!;
  const fits = (steps: number) => {
    try {
      runC(program, entry, args, makeApi().api, { steps, depth: 32 });
      return true;
    } catch (e: any) {
      if (/step limit/.test(String(e?.message))) return false;
      throw e;
    }
  };
  assert.ok(fits(200000), `${entry} exceeds even the app VM's 200k step limit`);
  let lo = 1, hi = 200000;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (fits(mid)) hi = mid; else lo = mid + 1;
  }
  return lo;
}

const norm = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, "");
const fnNames = () => Object.keys(compiled.program!.functions);
const fnParams = (name: string) => compiled.program!.functions[name].params;
const callFn = (name: string, args: number[]) =>
  runC(compiled.program!, name, args, makeApi().api);

// Try a 1-param helper against expected values for all crops, 0-based index
// first, then 1-based. Returns the index base that matched, or null.
function matchCropHelper(name: string, expected: number[]): 0 | 1 | null {
  for (const base of [0, 1] as const) {
    let ok = true;
    for (let i = 0; i < expected.length; i++) {
      let v: number;
      try { v = callFn(name, [i + base]); } catch { ok = false; break; }
      if (v !== expected[i]) { ok = false; break; }
    }
    if (ok) return base;
  }
  return null;
}

// Fallback shape: one 2-param accessor, e.g. crop_value(crop, fieldCode) or
// crop_value(fieldCode, crop). Discover the field code (0..15) and argument
// order that reproduce the expected column for all crops.
function matchCropAccessor(expected: number[]):
    { name: string; code: number; codeFirst: boolean; base: 0 | 1 } | null {
  for (const name of fnNames()) {
    if (fnParams(name) !== 2 || name.startsWith("gv_on_")) continue;
    for (const codeFirst of [false, true]) {
      for (let code = 0; code <= 15; code++) {
        for (const base of [0, 1] as const) {
          let ok = true;
          for (let i = 0; i < expected.length; i++) {
            const args = codeFirst ? [code, i + base] : [i + base, code];
            let v: number;
            try { v = callFn(name, args); } catch { ok = false; break; }
            if (v !== expected[i]) { ok = false; break; }
          }
          if (ok) return { name, code, codeFirst, base };
        }
      }
    }
  }
  return null;
}

test("farmverse.cpp compiles via compileCpp with no errors or block flags", (t) => {
  assert.ok(source.trim().length > 0, "farmverse.cpp is empty");
  assert.ok(source.length <= MAX_C_SOURCE,
    `source is ${source.length} bytes, over the ${MAX_C_SOURCE} limit`);
  assert.match(source, /#\s*include\s*"gv\/sdk\.hpp"/,
    'farmverse.cpp must include the C++20 SDK header "gv/sdk.hpp"');
  assert.equal(compiled.ok, true,
    "compileCpp failed: errors=" + JSON.stringify(compiled.errors) +
    " flags=" + JSON.stringify(compiled.flags));
  assert.deepEqual(compiled.errors, []);
  assert.deepEqual(compiled.flags.filter((f) => f.severity === "block"), [],
    "block-severity scan flags: " + JSON.stringify(compiled.flags));
  const program = compiled.program!;
  assert.equal(program.format, "gv-c-bytecode");
  assert.equal(program.version, 1);
  assert.ok(compiled.stats.functions >= 2 && compiled.stats.functions <= 64,
    `functions=${compiled.stats.functions}`);
  assert.ok(compiled.stats.instructions > 0);
  for (const [name, fn] of Object.entries(program.functions)) {
    assert.ok(fn.code.length <= 4000, `${name} bytecode too large (${fn.code.length})`);
  }
  // Lifecycle entry points the app actually calls must be exported.
  assert.ok(program.functions.gv_on_start, "gv_on_start not exported in bytecode");
  assert.ok(program.functions.gv_on_update, "gv_on_update not exported in bytecode");
  assert.equal(program.functions.gv_on_start.params, 0);
  assert.equal(program.functions.gv_on_update.params, 1, "gv_on_update takes dt");
  t.diagnostic(`farmverse.cpp: ${compiled.stats.lines} lines, ` +
    `${compiled.stats.functions} functions, ${compiled.stats.instructions} instructions, ` +
    `globals=${program.globals}, functions=[${fnNames().join(", ")}]`);
  if (compiled.flags.length)
    t.diagnostic("non-blocking flags: " + JSON.stringify(compiled.flags));
});

test("compilation is deterministic (same source -> same bytecode)", () => {
  const again = compileCpp(source);
  assert.equal(again.ok, true);
  assert.deepEqual(again.program, compiled.program);
});

test("gv_on_start runs cleanly and never wins/loses the open-ended farm", (t) => {
  for (let i = 0; i < 100; i++) {
    const { api, count } = makeApi();
    runC(compiled.program!, "gv_on_start", [], api);
    assert.equal(count("gv_win"), 0, "gv_on_start must not win FarmVerse");
    assert.equal(count("gv_lose"), 0, "gv_on_start must not lose FarmVerse");
  }
  const steps = minStepBudget("gv_on_start", []);
  t.diagnostic(`gv_on_start worst-frame step budget: ${steps} / 200000`);
  assert.ok(steps <= 50000, `gv_on_start needs ${steps} steps in one frame (>25% of VM cap)`);
});

test("gv_on_update survives many frames within step/time budget", (t) => {
  // NOTE: runC resets globals on every call (the app VM keeps them for the
  // session), so this measures per-call cost and stateless behaviour, not
  // accumulated timers. That is the right unit for a frame budget anyway.
  const { api, advance, count } = makeApi();
  const program = compiled.program!;
  for (let i = 0; i < 60; i++) { runC(program, "gv_on_update", [1 / 60], api); advance(1 / 60); }
  const frames = 3600; // one minute at the app's 60 Hz physics step
  const t0 = performance.now();
  for (let i = 0; i < frames; i++) {
    runC(program, "gv_on_update", [1 / 60], api);
    advance(1 / 60);
  }
  const elapsedMs = performance.now() - t0;
  assert.equal(count("gv_win"), 0, "gv_on_update must not win FarmVerse");
  assert.equal(count("gv_lose"), 0, "gv_on_update must not lose FarmVerse");
  t.diagnostic(`gv_on_update x${frames}: ${elapsedMs.toFixed(1)}ms total, ` +
    `${(elapsedMs * 1000 / frames).toFixed(1)}us/frame (Node harness, incl. runC setup)`);
  // Generous ceiling: catches pathological per-frame work, not CI noise.
  // 3600 frames must stay far inside one real minute of frame time.
  assert.ok(elapsedMs < 3000, `${frames} gv_on_update calls took ${elapsedMs.toFixed(0)}ms`);
  // Odd dt values the app can hand over (hitch, tab-switch, first frame)
  // must not throw or blow the step limit either.
  for (const dt of [0, 1 / 30, 0.25, 1, 5]) {
    for (let i = 0; i < 20; i++) runC(program, "gv_on_update", [dt], makeApi().api);
    const steps = minStepBudget("gv_on_update", [dt]);
    t.diagnostic(`gv_on_update(dt=${dt}) worst-frame step budget: ${steps} / 200000`);
    assert.ok(steps <= 20000,
      `gv_on_update(dt=${dt}) needs ${steps} steps in one frame (>10% of VM cap)`);
  }
});

// Crop-table fields scene.json owns, with the helper-name patterns that may
// expose them. `exclude` keeps e.g. seed_profit / profit_per_hour from being
// mistaken for the plain seed-price column.
const CROP_FIELDS: { field: string; match: (n: string) => boolean }[] = [
  { field: "seedPrice",
    match: (n) => n.includes("seed") && !/sell|sale|growth|grow|yield|unlock|profit|margin|revenue|hour|rate/.test(n) },
  { field: "sellPrice",
    match: (n) => /(sell|sale)/.test(n) && !/seed|growth|grow|yield|unlock|profit|margin|revenue|hour|rate/.test(n) },
  { field: "growthSec",
    match: (n) => /(growth|grow|mature)/.test(n) && !/seed|sell|sale|yield|unlock|profit|stage|percent|rate/.test(n) },
  { field: "yield",
    match: (n) => n.includes("yield") && !/seed|sell|sale|growth|grow|unlock|profit|hour|rate/.test(n) },
  { field: "unlockLevel",
    match: (n) => (n.includes("unlock") || (n.includes("crop") && n.includes("level"))) &&
      !/seed|sell|sale|growth|grow|yield|profit/.test(n) },
];

test("crop helper values match scene.json for all 28 crops", (t) => {
  assert.equal(crops.length, 28, "scene.json must keep 28 crops");
  assert.equal(new Set(crops.map((c) => c.id)).size, 28, "crop ids must be unique");
  let covered = 0;
  for (const { field, match } of CROP_FIELDS) {
    const expected = crops.map((c) => c[field]);
    assert.ok(expected.every((v) => Number.isFinite(v)), `scene crop ${field} values`);
    const candidates = fnNames().filter((name) =>
      !name.startsWith("gv_on_") && fnParams(name) === 1 && match(norm(name)));
    let matched: string | null = null;
    for (const name of candidates) {
      const base = matchCropHelper(name, expected);
      if (base !== null) { matched = `${name} (${base}-based crop index)`; break; }
    }
    if (!matched) {
      const acc = matchCropAccessor(expected);
      if (acc) matched = `${acc.name}(${acc.codeFirst ? `code ${acc.code}, crop` : `crop, code ${acc.code}`}, ${acc.base}-based)`;
    }
    if (matched) {
      covered++;
      t.diagnostic(`crop ${field}: ${matched} matches scene.json for all 28 crops`);
    } else if (candidates.length) {
      // A helper for this field exists but disagrees with the scene: drift.
      const name = candidates[0];
      const got = crops.map((_, i) => {
        try { return callFn(name, [i]); } catch { return NaN; }
      });
      assert.fail(`crop helper(s) [${candidates.join(", ")}] for ${field} do not match ` +
        `scene.json; e.g. ${name}(0..27)=[${got.join(",")}] vs ` +
        `scene [${expected.join(",")}] (also tried 1-based and 2-param accessors)`);
    } else {
      t.diagnostic(`crop ${field}: no helper exported in bytecode (scene.json stays authoritative)`);
    }
  }
  assert.ok(covered >= 3,
    `only ${covered}/5 crop fields are exposed by farmverse.cpp helpers; ` +
    "the C++ crop table should cover at least seed/sell/growth (see docs/FARMVERSE_CPP20.md)");
});

test("matched crop helpers tolerate out-of-range crop indices", () => {
  // Whatever helpers exist, a bad index from future logic must return a
  // finite number inside the step budget, never throw (a throw in the app
  // VM disables the whole logic program with a toast).
  for (const { field, match } of CROP_FIELDS) {
    const expected = crops.map((c) => c[field]);
    for (const name of fnNames()) {
      if (name.startsWith("gv_on_") || fnParams(name) !== 1 || !match(norm(name))) continue;
      if (matchCropHelper(name, expected) === null) continue;
      for (const bad of [-1, 28, 999]) {
        const v = callFn(name, [bad]);
        assert.ok(Number.isFinite(v), `${name}(${bad}) returned ${v}`);
      }
    }
  }
});

test("derived/constant helpers, when exported, agree with scene.json", (t) => {
  const zeroParam = (patterns: RegExp[]) => fnNames().filter((name) =>
    fnParams(name) === 0 && patterns.some((re) => re.test(norm(name))));
  const checkConst = (label: string, names: string[], ok: (v: number) => boolean,
      want: string) => {
    for (const name of names) {
      const v = callFn(name, []);
      assert.ok(ok(v), `${name}()=${v}, expected ${want} from scene.json`);
      t.diagnostic(`${label}: ${name}()=${v}`);
    }
  };
  checkConst("crop count",
    zeroParam([/cropcount/, /numcrops/, /totalcrops/, /cropscount/]),
    (v) => v === crops.length, String(crops.length));
  checkConst("starting coins",
    zeroParam([/startingcoins/, /startcoins/, /initialcoins/, /startingfarmcoins/]),
    (v) => v === scene.farming.startingCoins, String(scene.farming.startingCoins));
  checkConst("plots per land",
    zeroParam([/plotsperland/]),
    (v) => v === scene.farming.multiplayer.plotsPerLand,
    String(scene.farming.multiplayer.plotsPerLand));
  checkConst("plot count",
    zeroParam([/plotcount/, /totalplots/, /numplots/]),
    (v) => v === scene.farming.plots.length ||
      v === scene.farming.multiplayer.plotsPerLand,
    `${scene.farming.plots.length} total or ${scene.farming.multiplayer.plotsPerLand} per land`);
  checkConst("land count",
    zeroParam([/landcount/, /numlands/, /totallands/]),
    (v) => v === scene.farming.multiplayer.lands,
    String(scene.farming.multiplayer.lands));

  // Premium flag helper, if exported, must match the scene per crop.
  for (const name of fnNames()) {
    if (fnParams(name) !== 1 || !norm(name).includes("premium")) continue;
    const expected = crops.map((c) => (c.premium ? 1 : 0));
    assert.ok(matchCropHelper(name, expected) !== null,
      `${name}(crop) does not match scene premium flags [${expected.join(",")}]`);
    t.diagnostic(`premium: ${name}(crop) matches scene.json for all 28 crops`);
  }

  // Tier helper, if exported, uses the documented codes: 0 standard/premium,
  // 1 rare, 2 epic, 3 legendary, 4 mythic (scene tier strings, absent = 0).
  const tierCode: Record<string, number> =
    { rare: 1, epic: 2, legendary: 3, mythic: 4 };
  for (const name of fnNames()) {
    if (fnParams(name) !== 1 || !norm(name).includes("tier")) continue;
    const expected = crops.map((c) => tierCode[c.tier] ?? 0);
    assert.ok(matchCropHelper(name, expected) !== null,
      `${name}(crop) does not match scene tiers [${expected.join(",")}]`);
    t.diagnostic(`tier: ${name}(crop) matches scene.json for all 28 crops`);
  }

  // Profit/margin/revenue helpers, if exported, must be one of the honest
  // derivations from scene numbers (per-unit or per-harvest), for all crops.
  // A 2-param form takes a mutation code as the extra argument; code 0
  // (no mutation) must reproduce the plain scene derivation.
  const derivations: [string, (c: any) => number][] = [
    ["sellPrice*yield-seedPrice", (c) => c.sellPrice * c.yield - c.seedPrice],
    ["sellPrice-seedPrice", (c) => c.sellPrice - c.seedPrice],
    ["sellPrice*yield", (c) => c.sellPrice * c.yield],
  ];
  for (const name of fnNames()) {
    const n = norm(name);
    if (name.startsWith("gv_on_")) continue;
    if (!/(profit|margin|revenue|income)/.test(n)) continue;
    if (/(hour|minute|second|rate|percent|ratio|efficiency)/.test(n)) continue;
    if (fnParams(name) === 1) {
      const hit = derivations.find(([, f]) =>
        matchCropHelper(name, crops.map(f)) !== null);
      assert.ok(hit, `${name}(crop) matches no scene derivation ` +
        `(${derivations.map(([label]) => label).join(" | ")}) for all 28 crops`);
      t.diagnostic(`derived: ${name}(crop) = ${hit![0]} for all 28 crops`);
    } else if (fnParams(name) === 2) {
      const hit = derivations.find(([, f]) =>
        crops.every((c, i) => {
          try { return callFn(name, [i, 0]) === f(c); } catch { return false; }
        }));
      assert.ok(hit, `${name}(crop, 0) matches no scene derivation ` +
        `(${derivations.map(([label]) => label).join(" | ")}) for all 28 crops`);
      t.diagnostic(`derived: ${name}(crop, mutation=0) = ${hit![0]} for all 28 crops`);
    }
  }
});

test("scene/economy contract is preserved by the C++ conversion", () => {
  // The conversion adds logic; it must not quietly change the farm itself.
  assert.equal(scene.version, 4);
  assert.equal(scene.farming.enabled, true);
  assert.equal(scene.farming.currencyName, "Farm Coins");
  assert.equal(scene.farming.startingCoins, 500);
  assert.equal(scene.farming.plots.length, 600);
  assert.equal(scene.farming.multiplayer.enabled, true);
  assert.equal(scene.farming.multiplayer.maxPlayers, 6);
  assert.equal(scene.farming.multiplayer.lands, 6);
  assert.equal(scene.farming.multiplayer.plotsPerLand, 100);
  assert.match(manifest.version, /^\d+\.\d+\.\d+$/);
  const [maj, min] = manifest.version.split(".").map(Number);
  assert.ok(maj > 2 || (maj === 2 && min >= 4),
    `manifest version ${manifest.version} regressed below the published 2.4.0`);
  // If the repo scene already embeds the deployed clogic (publish payload),
  // it must be this exact C++ source, compiled as language "cpp".
  if (scene.clogic !== undefined) {
    assert.equal(scene.clogic.language, "cpp",
      "embedded scene clogic must declare language \"cpp\"");
    assert.equal(String(scene.clogic.source).trim(), source.trim(),
      "embedded scene clogic.source drifted from games/farmverse/farmverse.cpp");
    assert.equal(compileCpp(String(scene.clogic.source)).ok, true);
  }
});
