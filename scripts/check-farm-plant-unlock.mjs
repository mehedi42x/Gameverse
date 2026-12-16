#!/usr/bin/env node
// Regression: planted crop invisible + locked/unlocked unclear +
// unlock grouping + run animation while jumping (owner 2026-12-16).
import fs from "node:fs";
import assert from "node:assert";

const root = new URL("../", import.meta.url);
const html = fs.readFileSync(new URL("apps/android/www/index.html", root), "utf8");
const scene = JSON.parse(fs.readFileSync(
  new URL("games/farmverse/scene.json", root), "utf8"));
const cpp = fs.readFileSync(new URL("games/farmverse/farmverse.cpp", root), "utf8");

// Root cause: farm chunk job must not reset every frame.
assert(/scene !== scene\) \{\n    \/\* Pooled/.test(html),
  "farmChunkBuildStep job-init block has braces");
assert(!/scene !== scene\)\n    \/\* Pooled/.test(html),
  "farm chunk job does not reset idx every frame");

// Locked = grass texture, unlocked = soil; seedling visible.
assert(html.includes('curTex = 1; // grass'), "locked plot grass texture");
assert(html.includes('hexCol("#57b34c", 1)'), "locked plot grass green");
assert(!html.includes('hexCol("#a8a29e", 1)'), "no pale locked soil");
assert(html.includes("stage === 0 ? 0.22"), "seedling minimum height");

// Next unlock group is the FIRST purchasable, not the last.
assert(html.includes("if (purchasable || !g.purchasable || g.owned) return;"),
  "next group = first purchasable");

// Jump: no run/walk cycle airborne (Girl rig + remote state).
const girlAir = html.slice(html.indexOf("if (!grounded) {"),
  html.indexOf("} else {", html.indexOf("if (!grounded) {")));
assert(girlAir.includes('"idle"') && girlAir.includes('"sit"'),
  "girl jump pose blend");
assert(!girlAir.includes('"run"') && !girlAir.includes('"walk"'),
  "girl no run/walk animation while airborne");
assert(html.includes("r.airborne = st === 3"), "remote airborne state");
assert(html.includes("remote ? !remote.airborne : game.grounded"),
  "remote jump pose wired");
assert(html.includes("var moving = _speed > 0.18 && _grounded;"),
  "boy gait only when grounded");

// Scene groups: 10 per group, one side only, two adjacent lines 5+5,
// south pair before north pair, default group 0 only (first 10 one side).
const plots = scene.farming.plots;
const czByLand = [-32, -32, 0, 0, 32, 32];
for (let land = 0; land < 6; land++) {
  const lp = plots.filter((p) => p.land === land);
  assert.equal(lp.length, 100);
  assert.equal(lp.filter((p) => !p.locked).length, 10,
    `land ${land} starter plots`);
  for (let g = 0; g < 10; g++) {
    const gp = lp.filter((p) => p.group === g);
    assert.equal(gp.length, 10, `land ${land} group ${g} size`);
    assert(gp.every((p) => (g % 2 === 0) === (p.z > czByLand[land])),
      `land ${land} group ${g} one side only`);
    const xs = [...new Set(gp.map((p) => Math.abs(p.x)))];
    assert.equal(xs.length, 2, `land ${land} group ${g} two lines`);
    assert(xs.every((x) =>
      gp.filter((p) => Math.abs(p.x) === x).length === 5),
      `land ${land} group ${g} 5+5`);
  }
  // Default first 10 ONE side: group 0 south lines 0-1 only.
  const openIds = lp.filter((p) => !p.locked)
    .map((p) => p.localId).sort((a, b) =>
      Number(a.slice(5)) - Number(b.slice(5)));
  assert.deepEqual(openIds,
    [6,7,8,9,10,16,17,18,19,20].map((n) => `plot-${n}`));
  assert(lp.filter((p) => !p.locked).every((p) => p.group === 0 && p.z > czByLand[land]));
}
// Locked static plot objects are grass-green too.
const plotObjs = scene.objects.filter((o) => o.type === "plot");
assert(plotObjs.filter((o) => o.texture === "grass").length === 540,
  "locked plot objects grass");
assert(cpp.includes("int side = within < 5 ? 1 : 0"),
  "cpp one-side group formula");

// Run button: slightly up-right default, click toggles sprint lock only
// (hold/release never unlocks), joystick full-push sprint kept.
assert(html.includes("left:calc(34px + env(safe-area-inset-left));bottom:calc(118px"),
  "Run button default moved slightly up-right (34px/118px)");
assert(html.includes("delete gvBtnLayout.btnSprint"),
  "saved Run position migrated once so marked spot shows");
assert(html.includes("keys.sprintBtn = !keys.sprintBtn; /* click = toggle sprint lock */"),
  "Run click toggles sprint lock");
assert(!html.includes("sprintDownAt") && !html.includes("it was a hold"),
  "Run hold-to-sprint removed (lock only)");
assert(html.includes("var sprint = keys.sprint || keys.sprintBtn || mag > 0.92;"),
  "joystick full-hold sprint unchanged");

// v2.8 blueprint: camera moves ghost, seed+decor, move/destroy 50%.
for (const needle of ["farmBlueprintPoint", "Math.sin(cam.yaw",
  "farmSeedGhost", "farmSeedStartPlace", "farmDecorStartMove",
  "farmDecorDestroy", "Math.floor(def.price / 2)", "unlockV28",
  "blueprint-camera"])
  assert(html.includes(needle), `blueprint needle ${needle}`);
assert(html.includes("Run button click = auto-run lock"), "run auto-forward");
assert(html.includes('if (keys.sprintBtn && mag <= 0.05'), "joystick overrides auto-run");
console.log("farm plant/unlock/jump/blueprint/run: all regression checks pass");
