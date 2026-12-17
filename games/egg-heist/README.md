# Egg Heist

Original low-poly egg-stealing simulator for GameVerse
(Steal-an-Egg-inspired loop; all names, art and layout original).
Protected Boy/Girl, platform movement/controls, no inbuilt game —
publish from Mehedi's developer account like FarmVerse/Parkour.

Loop: steal an egg from a guarded nest → carry it back (rarer =
slower) while guards chase → reach the Safe Hub → egg incubates →
pet hatches and earns Egg Coins → upgrades, deeper zones, rebirth.
Caught = egg returns to its nest.

## World (along +Z, 56 m wide)

| Area | z | Unlock | Guards (chase speed) | Nests |
|---|---|---|---|---|
| Safe Hub | -38..2 | — (safe radius 16 @ z=-20) | — | — |
| Meadow | 2..62 | free | 2 Sprout Sentinels (3.6) | 6 |
| Crystal | 62..122 | 400 | 3 Crystal Golems (4.1) | 6 |
| Volcano | 122..182 | 3,000 | 4 Magma Brutes (4.6) | 7 |
| Void | 182..242 | 12,000 | 5 Void Wraiths (5.1) | 7 |

Each boundary is a themed wall with one arch chokepoint
(gap 10/8/7/6 m, egg-topped pillars, banners, torches, sign).
Hub: golden-egg monument on a ringed plaza, Hatchery / Sell /
Upgrades / Rebirth Shrine buildings with keepers, benches,
planters, welcome arch; spawn inside the safe radius.
Landmarks: giant tree + pond (Meadow), giant crystal cluster +
floating shards (Crystal), volcano cone with lava cap, smoke and
lava pools (Volcano), void portal behind the final nest, floating
isles and spinning stars (Void). Staggered cover rows (hay bales,
bushes, fences, crystals, ice, obsidian, mushrooms, rocks) give
stealth routes between the 26 nests; lamps and glowing path-edge
stones run the whole central path.

## Economy (`scene.eggsteal`)

- Currency **Egg Coins**, starting 100. Egg weights per zone shift
  from mostly-common (Meadow 70/22/6/2/0) to mythic-rich
  (Void 5/18/35/30/12).
- Rarities: Common / Uncommon / Rare / Epic / Mythic — carry speed
  penalty 5/10/16/24/34%, hatch 20s/1m/3m/8m/20m, pet income
  0.3/1/3.5/12/45 Egg Coins **per second**, sell value
  30/100/400/1,600/7,000.
- Upgrades (runtime-applied ids): Swift Boots `speed`
  (150, ×1.6, max 12), Egg Satchel `carry` (200, ×1.8, max 7),
  Warm Incubator `hatch` (250, ×1.7, max 7), Pet Treats `income`
  (300, ×1.75, max 15). Rebirth: 60,000, ×4 growth.
- Guard balance vs walk 4.2 / sprint 6: chase = `pace × 1.25`, so
  light eggs are escapable sprinting; epic/mythic eggs from deep
  zones need Swift Boots levels. Vision 13→19, catch radius
  1.4→1.7 by zone.

## Contract notes for the runtime

- Visuals: `egg-<nestId>` sphere per nest, `guard-<guardId>` enemy
  per guard, both with explicit `animation:{kind:"none"}` so the
  runtime fully owns their position. Nest `y=0.6` is the nest base
  (runtime rests the egg at `nest.y + 0.55`).
- Guards carry both `speed` (contract) and `pace` (the field the
  current runtime reads), always equal to the zone `guardSpeed`.
- Locked-zone pushback at `zone.minZ` matches the visual gate wall;
  hub deposit/disengage uses hub `{x:0,y:0,z:-20,r:16}`.

## Numbers (generator-measured, phone-unverified)

- 1,631 objects (< 2,500 cap), 140 platforms (14×10 m ground tiles
  + 10 m path strips), scene.json ~248 KB, deterministic output.
- Area-stream friendly: ~160–186 objects per 32 m z-band across
  the whole map, widest object is the 17 m plaza disc.
- Generator asserts: unique ids, egg/guard visuals match config,
  nests/patrols inside their zone, gate gaps unblocked, no solid
  object within 2.9 m of a nest, egg weights sum to 100,
  guard counts match, spawn inside hub radius.

Regenerate: `node scripts/generate-egg-heist.mjs`
(writes `scene.json` + `manifest.json`, prints stats, throws on
any contract/layout violation).

## Publish

Deploy `scene.json` as version `1.0.0` of **Egg Heist**
(category `simulator`, maxPlayers 20) from the developer account,
publish, add a thumbnail, and enable its own coin
("Egg Coins", 1 GV = 100) if wanted. Requires an APK/Studio/
backend build that understands `scene.eggsteal`; the scene itself
is package-only (no new engine mechanics in the scene data).
