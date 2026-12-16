# No dot/selection, run-stop rule, single-room stores (2026-12-16)

Build stamp: `2026-12-16 no-dot-store-fix` (app-only, no FarmVerse republish).

## Centre dot / blueprint removed entirely
- Dot element, CSS, app Settings + in-game Settings toggle, persisted
  setting, ghost/place-bar/rotate/cancel UI, dot-target actions and
  dot-aim camera framing are all deleted. The app has no selection
  control; each game determines focus/selection.
- Farm focus is proximity again: nearest own plot (<=2.8m) or store
  front (<=3.2m) to the player drives the contextual action button.
- Seed in bag equips to hand (as before); panel planting uses the
  proximity plot. Decoration Place/Move puts the item 2.4m in front
  of the character facing direction, validated (own land, not on a
  plot, not occupied); count deducts only after validation passes.
  Destroy 50% refund and remove-to-bag kept.

## Auto-run stop rule
Run click toggles auto-run. It stops ONLY on: Run click again,
joystick pull (past deadzone), Sit, or Lie. Camera slide, jump and
every other action (farm action, bag, chat, settings, mic, daily...)
keep it running.

## Store two-room glitch: root cause (deep audit)
Scene evidence: STORE/SELL/DECOR buildings are single objects at
z=-54.2, size 6.4x5.2x6.4, solid. Farming shop/market points are
FRONT interact points at z=-49.7 — 4.5m from building centre.
`drawFarm` had a fallback that draws a store at the farming point
when no scene object is near it, with `hasObjNear` requiring centre
distance < 3m. 4.5m > 3m, so the check missed the real building and
the fallback drew a SECOND room at z=-49.7 in the farm decor chunk.
That fallback room has no collision AABB (only scene objects join
physics), so its front wall was walk-through — exactly the owner's
report. DECOR STORE had no fallback spec, so it stayed single-room,
which is why only buy/sell stores looked doubled.
Fix: any scene object of the store type suppresses the fallback.
All three stores now render one single room (one back wall, two
side walls, open front, counter, keeper) like DECOR STORE; slight
design difference is paint (red/green/pink), sign text and goods
palette (seed greens / sell oranges / decor pinks). Collision is
the solid building AABB: front face z=-51.0, player half-width
0.35, so approach stops at z=-50.65.

## Verified
check-app-undeclared, check-farm-plant-unlock (proximity focus
extracted+run, run-stop needles, removed-system absence),
check-decor-inventory, check-store-copy (4.5m evidence, fallback
suppression, one building/store, single-room geometry, palettes),
check-farmverse-compat 51/51, check-animation-speed,
check-fps-spikes. Device test pending.
