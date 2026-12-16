// Game-declared focus/actions: app generic engine, FarmVerse scene declares.
import { readFileSync } from "node:fs";
const html = readFileSync(new URL("../apps/android/www/index.html", import.meta.url), "utf8");
const scene = JSON.parse(readFileSync(new URL("../games/farmverse/scene.json", import.meta.url), "utf8"));
const assert = (c, m) => { if (!c) throw new Error(m); };
// App has no farm-specific focus concept: no hardcoded radii/store list.
for (const gone of ["d <= 2.8", "pd <= 3.2", '["shop", farmCfg.shop]',
  "near.kind === \"shop\"", "STORE - buy seeds", "Prepare soil\" };"])
  assert(!html.includes(gone), `app still hardcodes focus: ${gone}`);
assert(html.includes("boy-rigged"), "build stamp");
// Scene declares everything.
const ix = scene.interactions;
assert(ix?.version === 1 && ix.focus.mode === "nearest", "interactions v1");
const byId = Object.fromEntries(ix.interactables.map(d => [d.id, d]));
assert(byId["farm-plot"].source === "farming.plots" && byId["farm-plot"].radius === 2.8
  && byId["farm-plot"].ownLandOnly, "plot declaration");
assert(byId["seed-store"].radius === 3.2 && byId["seed-store"].action === "farm.openShop", "store decl");
assert(byId["sell-store"].action === "farm.openMarket", "sell decl");
assert(byId["decor-store"].action === "farm.openDecor", "decor decl");
const acts = byId["farm-plot"].states.map(s => s.action);
for (const a of ["farm.unlock","farm.prepare","farm.plant","farm.water","farm.harvest"])
  assert(acts.includes(a), `state action ${a}`);
// Run shipped generic engine against shipped scene.
const code = html.split("/*interactions-start*/")[1].split("/*interactions-end*/")[0];
const api = new Function(code + "; return {gvFocusTarget, gvResolveAction, gvFillTemplate};")();
const plot = scene.farming.plots.find(p => p.land === 0 && !p.locked);
let hit = api.gvFocusTarget(scene, {x:plot.x, y:0, z:plot.z+1}, 0);
assert(hit?.id === plot.localId && hit.kind === "plot", "nearest own plot local id");
assert(api.gvFocusTarget(scene, {x:plot.x, y:0, z:plot.z+1}, 1)?.point?.land !== 0,
  "other land plot not focused");
hit = api.gvFocusTarget(scene, {x:-10, y:0, z:-47.5}, 0);
assert(hit?.decl.action === "farm.openShop", "store focus from declaration");
assert(api.gvFocusTarget(scene, {x:0, y:0, z:50}, 0) === null, "empty ground no action");
// Changing game declaration changes behavior with zero app change:
const mod = structuredClone(scene);
mod.interactables = undefined;
mod.interactions.interactables = mod.interactions.interactables
  .filter(d => d.id !== "seed-store");
assert(api.gvFocusTarget(mod, {x:-10, y:0, z:-47.5}, 0)?.decl.id !== "seed-store",
  "removing declaration removes focus");
const rule = api.gvResolveAction(byId["farm-plot"], {locked:true});
assert(rule.action === "farm.unlock" && rule.icon === "coin", "state rule resolve");
assert(api.gvFillTemplate(rule.label, {count:10, price:1500})
  === "Unlock 10 plots for 1500", "template fill");
console.log("plant-id-fix: scene-declared focus/action, generic app engine OK");

assert(scene.interactions.interactables[0].states.findIndex(x=>x.when==="ready")<scene.interactions.interactables[0].states.findIndex(x=>x.when==="planted.unwatered.server"),"ready before water");
