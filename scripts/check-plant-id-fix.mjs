// Regression: focus id must be localId, world-key saves repair,
// locked north crops transplant to one-side plots, growth finishes.
import { readFileSync } from "node:fs";
const html = readFileSync(new URL("../apps/android/www/index.html", import.meta.url), "utf8");
const scene = JSON.parse(readFileSync(new URL("../games/farmverse/scene.json", import.meta.url), "utf8"));
const assert = (c, m) => { if (!c) throw new Error(m); };
assert(html.includes('GV_BUILD = "2026-12-17 parkour-adventure"'), "stamp");
assert(scene.interactions.interactables[0].idField === "localId", "scene idField");
// Run shipped generic engine: hit id is local, not world.
const code = html.split("/*interactions-start*/")[1].split("/*interactions-end*/")[0];
const api = new Function(code + "; return {gvFocusTarget};")();
const plot = scene.farming.plots.find(p => p.land === 0 && p.localId === "plot-6");
const hit = api.gvFocusTarget(scene, {x:plot.x, y:0, z:plot.z+1}, 0);
assert(hit.id === "plot-6", `focus id local, got ${hit.id}`);
// Run shipped farm pure functions with owner-state save.
const pure = html.split("/* FARM-PURE-START */")[1].split("/* FARM-PURE-END */")[0];
const gvNum = (v, d) => isFinite(Number(v)) ? Number(v) : d;
const F = new Function("gvNum", pure + `; return {farmNormConfig, farmNormState,
  farmPlotUnlocked, farmReady, farmProgress, farmHarvest, farmWater};`)(gvNum);
const cfg = F.farmNormConfig(scene.farming, scene.objects);
cfg.plots.forEach(p => { p.id = p.land === 0 ? p.localId : p.worldId; });
const now = Date.now();
const raw = { coins: 5404, starterGranted: true, unlockV28: true,
  unlockedPlots: ["plot-1","plot-2","plot-3","plot-4","plot-5",
    "plot-6","plot-7","plot-8","plot-9","plot-10","land0-plot-16"],
  plots: {
    // old mango on locked north starter, ready long ago
    "plot-2": { state:"planted", cropId:"mango", plantedAt: now-7200e3,
      watered:true, wateredAt: now-7200e3 },
    // new plant saved under world key (invisible bug)
    "land0-plot-7": { state:"planted", cropId:"carrot",
      plantedAt: now-1000, watered:false, wateredAt:null },
  } };
const st = F.farmNormState(raw, cfg);
assert(!st.plots["land0-plot-7"], "world key merged away");
assert(st.plots["plot-7"]?.cropId === "carrot", "new plant visible at local key");
assert(st.plots["plot-2"].state === "empty", "locked north plot emptied by transplant");
const mangoHome = Object.keys(st.plots).find(id => st.plots[id].cropId === "mango");
assert(mangoHome && ["plot-6","plot-8","plot-9","plot-10",
  "plot-16","plot-17","plot-18","plot-19","plot-20"].includes(mangoHome),
  `mango transplanted one-side, got ${mangoHome}`);
assert(!F.farmPlotUnlocked(st, cfg, "plot-2"), "north starter locked again");
assert(F.farmPlotUnlocked(st, cfg, mangoHome), "mango home unlocked");
const mango = cfg.crops.find(c => c.id === "mango");
assert(F.farmReady(st.plots[mangoHome], mango, now), "old plant finishes (ready)");
assert(F.farmHarvest(st, cfg, mangoHome, now).ok, "old plant harvests");
console.log("plant-id-fix: focus localId, world-key repair, transplant, harvest OK");
