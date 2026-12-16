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
  "store-copy"])
  assert(html.includes(needle), `blueprint needle ${needle}`);
assert(html.includes("Run button click = auto-run lock"), "run auto-forward");
assert(html.includes('if (keys.sprintBtn && mag <= 0.05'), "joystick overrides auto-run");
// Centre-dot blueprint: dot exact screen middle, ghost on its ray,
// character slightly left only during blueprint, seed = dot over plot.
for (const needle of ["#blueprintDot{position:fixed;left:50%;top:50%",
  "transform:translate(-50%,-50%)", "farmBlueprintTarget",
  "GV_BLUEPRINT_RIGHT_OFF = 0.8", "var t = (game.y - cam.y) / dy",
  "Math.abs(pl.x - bp.x) > 0.85", "farmBlueprintActive()",
  "bpLook ? bpLook.x : game.x", "blueprintDot"])
  assert(html.includes(needle), `centre-dot needle ${needle}`);
assert(!html.includes("Math.round(bp.x * 4) / 4"), "decor ghost no grid snap, exact dot");
// Center dot is an APP function: default ON persisted, both settings
// surfaces, visible in ALL games/gameplay when ON (not blueprint-only);
// game blueprint uses same dot, ring colour only during blueprint.
for (const needle of ["centerDot:true", "gameSettings.centerDot !== false",
  'id="centerDotToggle"', "Center dot", "data-center-dot",
  "centerDotToggleRow()", "function gvSyncCenterDot()",
  'var open = inGame && gvCenterDotOn()',
  'state.currentScreen === "gameScreen"',
  "Small dot at screen middle in all games",
  "gvSyncCenterDot();\n    if (farmCfg) farmUpdatePrompt();"])
  assert(html.includes(needle), `center-dot app needle ${needle}`);
assert(!html.includes("var dotOpen = placeOpen"),
  "dot not gated by blueprint place bar anymore");
{
  const on = (v) => v !== false; // mirrors gvCenterDotOn default
  assert(on(undefined) && on(true) && !on(false), "center dot default on, off respected");
  const open = (screen, setting) => screen === "gameScreen" && on(setting);
  assert(open("gameScreen", undefined), "dot on in any game by default");
  assert(open("gameScreen", true), "dot on in gameplay, no blueprint needed");
  assert(!open("gameScreen", false), "setting off hides dot in game");
  assert(!open("homeScreen", true), "dot not on app menu screens");
}
assert(!html.includes("d < 3.6"), "seed ghost no nearest-plot snap");
// Math proof (mirrors shipped formulas): yaw 0, pitch 0.32, cam dist 5.
{
  const yaw = 0, pitch = 0.32, camDist = 5;
  const dist = Math.max(1.7, Math.min(6.5, 3.4 - (pitch - 0.32) * 2.8));
  const fx = Math.sin(yaw), fz = Math.cos(yaw);
  const rx = -Math.cos(yaw), rz = Math.sin(yaw);
  const ghost = [fx * dist + rx * 0.8, 0, fz * dist + rz * 0.8];
  const camPos = [-fx * Math.cos(pitch) * camDist,
    2.2 + Math.sin(pitch) * camDist, -fz * Math.cos(pitch) * camDist];
  // Ray through centre dot = camPos -> ghost; ground hit = ghost xz.
  const dy = ghost[1] - camPos[1], t = (0 - camPos[1]) / dy;
  const hitX = camPos[0] + (ghost[0] - camPos[0]) * t;
  const hitZ = camPos[2] + (ghost[2] - camPos[2]) * t;
  assert(Math.abs(hitX - ghost[0]) < 0.001 && Math.abs(hitZ - ghost[2]) < 0.001,
    "centre ray ground hit at ghost");
  // Project character chest: must be left of centre, but subtle.
  const fwd = ghost.map((v, i) => v - camPos[i]);
  const fl = Math.hypot(...fwd), f = fwd.map((v) => v / fl);
  let r = [-f[2], 0, f[0]]; // camera-right basis
  const rl = Math.hypot(...r); r = r.map((v) => v / rl);
  const chest = [0, 1.2, 0];
  const rel = chest.map((v, i) => v - camPos[i]);
  const depth = rel[0] * f[0] + rel[1] * f[1] + rel[2] * f[2];
  const side = rel[0] * r[0] + rel[1] * r[1] + rel[2] * r[2];
  const aspect = 844 / 390, tanH = Math.tan(1.15 / 2) * aspect;
  const ndcX = (side / depth) / tanH; // -1..1, negative = left
  assert(ndcX < -0.02 && ndcX > -0.22,
    `character slightly left, subtle (ndcX=${ndcX.toFixed(3)})`);
  console.log(`centre-dot math: ghost dist ${dist.toFixed(2)}m, character ndcX ${ndcX.toFixed(3)} (slight left)`);
}

// ALL farm actions target the centre dot (harvest/prepare/plant/
// water/unlock/store), not proximity-nearest. Extract the shipped
// farmDotTarget and run it against fake scenes.
for (const needle of ["function farmDotTarget()", "farmNearTarget(){ return farmDotTarget(); }",
  "drawFarmDotHighlight", "#blueprintDot.target",
  "(farmBlueprintActive() || farmCfg)) ? farmBlueprintTarget()"])
  assert(html.includes(needle), `dot-action needle ${needle}`);
{
  const code = html.split("/*dot-target-start*/")[1].split("/*dot-target-end*/")[0];
  const mk = (cfg, game, bp, plots) => new Function(
    "farmCfg", "game", "farmBlueprintPoint", "farmOwnPlotsCached",
    code + "; return farmDotTarget();")(
    cfg, game, () => bp, () => plots);
  const cfg = { shop:{x:-10,y:0,z:-20}, market:{x:10,y:0,z:-20},
    decorStore:{x:0,y:0,z:-20} };
  const plots = [{id:"near",x:0,y:0,z:1},{id:"aimed",x:0,y:0,z:4},
    {id:"far",x:0,y:0,z:12}];
  const g = {x:0,y:0,z:0};
  // Dot on aimed plot wins over nearer plot beside player.
  assert(mk(cfg,g,{x:0.2,z:4.1},plots).id === "aimed", "dot plot beats nearest");
  // Dot on empty ground: no action, even with plot beside player.
  assert(mk(cfg,g,{x:3,z:3},plots) === null, "dot off plot = no action");
  // Dot on far plot beyond 7.5m range: no remote harvest.
  assert(mk(cfg,g,{x:0,z:12},plots) === null, "dot range cap");
  // Dot on store front -> shop; dot between stores -> decor priority by closeness.
  assert(mk(cfg,{x:-10,y:0,z:-14},{x:-10,z:-18.5},[]).kind === "shop", "dot store");
  assert(mk(cfg,{x:0,y:0,z:-14},{x:0.5,z:-18},[]).kind === "decor", "dot decor store");
  assert(mk(cfg,{x:10,y:0,z:-14},{x:9,z:-18.2},[]).kind === "market", "dot sell store");
  // Plot under dot beats store also in range.
  assert(mk(cfg,{x:-10,y:0,z:-16},{x:-10,z:-19},
    [{id:"p",x:-10,y:0,z:-19}]).kind === "plot", "plot priority over store");
  console.log("dot-target actions: plot/store/priority/range OK");
}
// Auto-run cancel rules: camera/jump keep, any other action stops.
for (const needle of ["function gvCancelAutoRun()",
  'e.target.closest("#btnSprint,#btnJump")',
  '"button,input,select,textarea,a,#farmHotbar,#bagGrid,.gamePopup"',
  "gvCancelAutoRun(); farmInteract()"])
  assert(html.includes(needle), `run-cancel needle ${needle}`);
console.log("auto-run cancel: jump/camera keep, other actions stop OK");

// Camera zoom remap: old 150% position = new default 100% (3.33m),
// slider scale /1.5 preserving relative range, saved values migrate.
for (const needle of ['id="zoomRange" min="33" max="133" step="1"',
  "zoomPct:100, zoomV:2", "_gs.zoomV !== 2",
  "gameSettings.zoomPct = Number(_gs.zoomPct) / 1.5",
  "return (5 / 1.5) * 100 / gvZoomPct(pct)"])
  assert(html.includes(needle), `zoom remap needle ${needle}`);
{
  const fn = html.match(/function gvZoomPct[\s\S]*?function gvZoom\(v\)[^\n]*/)[0];
  const { gvZoomPct, gvCamDist } = new Function(fn +
    "\n; return { gvZoomPct, gvCamDist };")();
  const oldDist = (pct) => 5 * 100 / pct;
  assert.equal(gvZoomPct(100), 100, "new default label 100");
  assert(Math.abs(gvCamDist(100) - oldDist(150)) < 1e-9,
    "new 100% distance = old 150% distance");
  assert(Math.abs(gvCamDist(100) - 10 / 3) < 1e-9, "default 3.33m");
  // Migrated saved values keep (nearly) the same distance.
  for (const old of [50, 75, 100, 125, 150, 175, 200]) {
    const migrated = gvZoomPct(old / 1.5);
    assert(Math.abs(gvCamDist(migrated) - oldDist(old)) / oldDist(old) < 0.02,
      `saved old ${old}% migrates to ${migrated}% same distance`);
  }
  assert.equal(gvZoomPct(150 / 1.5), 100, "old 150 saved -> new 100 exact");
  assert.equal(gvZoomPct(1), 33, "slider min = old 50/1.5");
  assert.equal(gvZoomPct(999), 133, "slider max = old 200/1.5");
  assert(gvCamDist(33) > gvCamDist(100) && gvCamDist(100) > gvCamDist(133),
    "less percent = farther, more = closer");
  console.log(`zoom remap: 100%=${gvCamDist(100).toFixed(2)}m (old 150%), range 33-133%`);
}
console.log("farm plant/unlock/jump/blueprint/run/zoom: all regression checks pass");

// Camera sensitivity slider + airborne camera steering.
for (const needle of ['id="sensRange" min="20" max="300" step="5"',
  "Camera sensitivity", "function cameraSensRow()", "data-sens-range",
  "gameSettings.sens = gvCamSens(el.value)",
  "gameSettings.sens = gvCamSens(this.value)",
  "var _sens = gvCamSens()",
  "cam.yaw -= (e.clientX - lastX) * 0.0055 * _sens * inv",
  "not gated on game.grounded",
  "var _airSteer = !game.grounded && cam.dragging && mag <= 0.05",
  "gvAirSteerVelocity(game.vx, game.vz, cam.yaw, dt)",
  'GV_BUILD = "2026-12-16 store-copy"'])
  assert(html.includes(needle), `cam-sens needle ${needle}`);
{
  const code = html.split("/*cam-sens-start*/")[1].split("/*cam-sens-end*/")[0];
  const { gvSensPct, gvCamSens, gvAirSteerVelocity } =
    new Function(code + "; return { gvSensPct, gvCamSens, gvAirSteerVelocity };")();
  assert.equal(gvSensPct(100), 100, "default sensitivity 100%");
  assert.equal(gvSensPct(1), 20, "sensitivity min 20%");
  assert.equal(gvSensPct(999), 300, "sensitivity max 300%");
  assert.equal(gvSensPct("x"), 100, "bad sensitivity -> default");
  assert.equal(gvCamSens(100), 1, "100% = old drag speed");
  assert.equal(gvCamSens(200), 2, "200% = double drag speed");
  assert.equal(gvCamSens(50), 0.5, "50% = half drag speed");
  // Drag math: same finger travel, sensitivity scales yaw linearly.
  const yawDelta = (px, pct) => px * 0.0055 * gvCamSens(pct);
  assert(Math.abs(yawDelta(100, 200) - 2 * yawDelta(100, 100)) < 1e-12,
    "sensitivity scales camera yaw");
  // Air steer: momentum turns toward camera forward, speed preserved.
  let vx = 0, vz = 6; // running +z, camera turned to +x (yaw PI/2)
  for (let i = 0; i < 60; i++) [vx, vz] = gvAirSteerVelocity(vx, vz, Math.PI / 2, 1 / 60);
  assert(Math.abs(Math.hypot(vx, vz) - 6) < 1e-9, "air steer preserves speed");
  assert(vx > 5.9 && Math.abs(vz) < 0.5, `jump steered to other side vx=${vx.toFixed(2)} vz=${vz.toFixed(2)}`);
  // Opposite direction reachable too (turn the long way is wrapped).
  let ax = 0, az = 6;
  for (let i = 0; i < 120; i++) [ax, az] = gvAirSteerVelocity(ax, az, Math.PI, 1 / 60);
  assert(az < -5.9, "jump can steer fully opposite");
  // No momentum = no propulsion from camera drag alone.
  assert.deepEqual(gvAirSteerVelocity(0, 0, 1, 1 / 60), [0, 0],
    "standing jump: camera orbits, no fake propulsion");
  console.log("camera sensitivity 20-300% + air steer OK");
}
console.log("store-copy: all regression checks pass");
