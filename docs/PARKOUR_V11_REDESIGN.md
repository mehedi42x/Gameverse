# Parkour Adventure v1.1 — premium redesign (2026-12-17)

Mehedi: "Parkur game ta aro sundor design koro r aita ki bacchader
game banaico aro sundor koro samne samne block dia rakco r abar
block nai majhkan theke sore giyace sob fix r aro sundor r aro
kothin koro prothom theke e"

## Audit — why it looked childish / blocks "missing/shifted"
1. Candy pastel palette + checker texture + pink/yellow accents,
   balloon/house dressing, plain square pads with an overhanging
   island cone in front of the player.
2. Timed (cycle) platforms vanished completely when off and
   blinked out in the warning phase — literally "block nai".
3. Moving platforms travelled with no visible track, so the block
   looked "sore geche" (shifted from the middle).
4. Narrow-beam entry gap inflated on diagonal headings (true AABB
   gap 3.74 vs intended 0.9) — a real shifted-block bug, caught by
   the generator validator.
5. Stage 1 diff 0.0: wide pads, tiny gaps, no hazards — baby steps.

## Redesign
- Mature mineral palette per stage (emerald, sapphire, copper,
  walnut, granite, obsidian, basalt/ember, amethyst, neon city,
  gold castle), stone/metal/wood/brick textures, no checker,
  no balloon/house dressing (monument arches instead), deeper sky.
- Layered pads: dark rim slab + raised inset top; island visual
  inset (no front overhang) with two rock strata + tip (engine).
- Monument gates: segmented pillars, capitals, double lintel,
  crystal keystone (engine).
- Ghost frame (engine, APK stamp `2026-12-17 parkour-v11`): a
  timed platform that is gone keeps its glowing edge frame so the
  return spot is always visible; warning phase overlays a red
  frame instead of blinking the block away. No collision change.
- Guide rails under every moving platform (48 rail objects) show
  the full travel path; broken-bridge gap edges are burnt-orange.
- Harder from stage 1 (diff 0.20 → 1.0): smaller pads, wider gaps,
  stronger zigzag, steeper stairs, narrower bridges/beams, spinner
  + hammer + timed pads already in stage 1, spring target higher.
  Long-gap rise capped so every jump stays feasible.

## Measured (generator validator, runtime physics)
- 1,802 platforms, 1,944 objects, 1,162 surfaces, 10 checkpoints,
  260 coins, 102 kill hazards, scene 515,190 bytes.
- 284 sprint-required jumps (v1.0: 111), worst walk gap 80% of max,
  worst sprint gap 76% — 0 impossible transitions.
- Estimated clean run ~33.1 min, first run ~40.4 min (model only;
  phone run is the real measure).

## Ship
APK required (engine ghost frame + island/gate draw), stamp
`parkour-v11`. Publish Parkour Adventure **v1.1.0** in Studio
(import scene.json), update thumbnail. Phone test: stage 1 look +
difficulty, timed block ghost frame, moving block rails, FPS.
