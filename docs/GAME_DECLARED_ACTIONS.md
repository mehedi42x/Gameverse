# Game-declared focus/actions (FarmVerse v2.9.0, build game-actions)

Owner rule: the app has NO selection/focus/action concept. What to
focus, where buy/seed/etc options appear, radius, priority, icon and
label are declared by the GAME in its package; the app is a generic
engine that reads the declaration.

## Schema: scene.interactions (v1)
{ version:1, focus:{mode:"nearest", maxVertical},
  interactables:[{ id, kind, point{x,y,z} | source:"dotted.scene.path",
    ownLandOnly?, radius, priority?,
    action, icon|glyph, label, badge?            // single-action target
    | states:[{when, action, icon|glyph, label, badge?}] }] }

- source expands a scene array (FarmVerse: farming.plots, 600 items,
  ownLandOnly filters to the player's land slot).
- Engine picks nearest declared target inside its game-declared
  radius; ties break by game-declared priority.
- State rules resolve in declared order against live state tags the
  game runtime supplies (locked / empty / empty.server / prepared /
  planted.unwatered[.server] / ready / growing); {price}/{count}/{pct}
  template values fill label/badge.
- Pressing the engine action button dispatches the declared action
  id (farm.unlock/prepare/plant/water/harvest/openShop/openMarket/
  openDecor/growing) to the platform handler. Economy execution stays
  server/save authority as before; definitions moved, behavior kept.

## FarmVerse v2.9.0 declarations
plot radius 2.8 own-land with 8 state rules; STORE/SELL/DECOR radius
3.2 points. Identical distances/icons/labels to v2.8.0 proximity.

## Support
Backend validateSceneInteractions (allowlist, caps, dotted action ids,
no HTML/control chars); Studio preserves/edits via normalize +
serialize, Farm template declares interactions; generator emits them.

## Evidence
scripts/check-game-actions.mjs runs the shipped generic engine against
the shipped scene, proves removing a declaration removes focus with
zero app change, and asserts no hardcoded farm radii/store list/labels
remain in the app. Old packages without interactions get no focus
button until re-enter Resource loading fetches v2.9.0.
