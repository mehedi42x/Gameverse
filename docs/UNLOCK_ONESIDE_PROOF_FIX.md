# Unlock one-side proof fix (2026-12-16)

Owner: default still 5+5 both sides. Audited live package, save
migration, server merge, Studio — no guesswork.

## Evidence (live v2.9.1 package downloaded from API)
- Live scene default unlocked = plot-6..10 + plot-16..20 (one side,
  two rows of 5) — scene itself correct.
- BUT live plots have NO `group`/`groupPrice` (local scene has them):
  Studio `normalizeFarming` stripped both on import/deploy, so app +
  server saw group:null (single-plot unlock fallback).
- v2.8 save migration never fired: save ids are local `plot-1`,
  cfg ids at migration time are world `land0-plot-1`, regex required
  `-plot-`, and group was stripped — yet `unlockV28=true` was saved,
  so old both-sides starter (plot-1..5 + plot-6..10) stayed open.
- Server merge guard had the same broken regex.

## Fix (build `unlock-oneside`, FarmVerse v2.9.2)
- Studio normalize preserves group/groupPrice (+decorStore, lands,
  plotsPerLand cap 128).
- App: if a package arrives with all groups stripped but localIds
  plot-1..N, derive one-side groups (adjacent line pair, south
  first: 6-10+16-20 group0 default, 1-5+11-15 group1, ...).
- Migration re-runs on local ids regardless of unlockV28: relock
  empty plot-1..5 unless full north 10 open (paid) or planted/
  prepared (crop preserved).
- Server unlockedPlots union same guard; server group ownership =
  paid, kept whole.

## Verified (scripts/check-unlock-oneside.mjs, real extracted code,
## stripped-group scene + owner-state save unlockV28=true)
- Derived groups land0: 0:10/10@0, 1..9: 10 locked each, prices
  1500..220000.
- Old both-sides save -> unlocked plot-6..10 (+16..20 scene-open)
  = one side 10; next group 1, 10 plots, 1500; buy opens exactly
  plot-1..5+11..15 (5+5 same side).
- Planted plot-1 preserved; paid north 10 preserved.
- check-app-undeclared, farm-plant-unlock, game-actions, store-copy,
  control-icons, compat 51/51, website build pass. Device pending.

Ship: upload index.html, studio.tsx, generate-farmverse, scene/
manifest, check scripts, this doc -> APK stamp unlock-oneside ->
website deploy -> Studio import scene.json, publish v2.9.2 ->
verify live package plots carry group -> phone: default one side
10, unlock next 5+5 same side.
