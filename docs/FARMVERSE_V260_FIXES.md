# FarmVerse v2.6.0 fixes (2026-12-15)

User report: hang fixed, but one ANR "wait or close app" popup; seeds stayed
locked after level up; plot could not be bought despite coins. Layout request:
10 lines, each line 5+5 plots across the small road, unlock 10 at a time from
one side; house rotated sideways, door facing the small road.

## 1. ANR (wait/close)
Root causes: full static geometry and full farm geometry built in one frame;
O(plots x objects) + O(plots^2) farm rebuild; multi-KB signature strings every
120ms; save JSON re-parse/stringify several times per action.
Fixes (apps/android/www/index.html, no quality reduction): chunked static
build (~8ms/frame), chunked farm build with atomic swap, plot-object index +
spatial hash + O(1) unlock set, numeric signature hash at 200ms, parsed-save
cache + coalesced yielded writes (flush on leave/pagehide), yield before scene
parse/start, poll in-flight guards. Geometry may pop in over a few frames on
first enter instead of freezing. Needs phone confirmation.

## 2. Seeds locked after level up
Split-brain level: server FarmState.level was fixed at 1 (XP never modelled),
client seed panel used only server level. Server now models xp
(level = 1+floor(xp/100); plant +2, harvest +10, sell +1/crop), exposes xp+level,
legacy rows seeded, never demoted. Client farmEffectiveLevel() = max(xp-derived,
saved, server), max-merge sync both ways, never backwards.
Caveat: existing save-side XP/coins are not imported server-side (server cannot
credit client-claimed values); client max-merge keeps seeds unlocked in UI.

## 3. Plot buy fails despite coins
Causes: server required ascending group order while client sent tapped group;
HUD coins (server - saveDebt + save earnings) exceeded server balance charged;
groupPrice extraction brittleness; owned-group retry rejected.
Fixes: any group purchasable any order at scene price, owned retry = no-charge
success, generic price extraction, purchasable/affordable flags; client buys
next line from one side, exact need/have check, balance refresh, save-coin
fallback, exact error surfacing. "Unlock 12 plots" hardcode removed.

## 4. Layout: 10 lines x (5+5) = 100 plots/land, 600 total
scripts/generate-farmverse.mjs regenerated scene.json. Each line = one column,
small road down land middle, 5 north + 5 south. Unlock = one full line of 10,
ordered gate side -> house side. Prices: free, 1500, 5000, 12000, 25000,
40000, 65000, 100000, 150000, 220000 (total 618,500). localId plot-1..100
(first 60 ids preserved, crops by localId carry over at new positions; old
groups-of-12 unlocks do not map 1:1, unlocked ids stay unlocked).
Backend caps raised: MAX_FARMING_PLOTS 500->1000, plotsPerLand 64->128.

## 5. House sideways, door to small road
House centred on small road at far end (x=+-31.5, z=land centre), rotY +90/-90,
door facing back down the small road toward gate. Road extended gate->house.

## Package
games/farmverse/package-v2.6.0.json (358,376 B) = {version 2.6.0, scene,
clogic cpp farmverse.cpp, manifest}. Publish via Studio import scene.json +
C++20 paste farmverse.cpp (plot limit already 1000) or deploy API body, then
publish. Rollback: republish/rollback to 2.5.0 versionId.

## Tests
api-worker suite, build-farmverse-cpp 31 checks, compat 51/51, client
node --check + headless asserts, generator overlap/z-fight audit 0.
Not device-tested.
