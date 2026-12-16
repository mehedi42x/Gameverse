# Plant invisible / locked plants / never finish — root cause + fix (2026-12-16)

Build `2026-12-16 plant-id-fix`, FarmVerse v2.9.3.

## Proof (code audit, no guessing)
- Scene farming plots carry world id (`land0-plot-6`) + `localId`
  (`plot-6`). Save, render (`farmPlotView`), chunk sigs and the
  server plot map all key by **localId**; own-land cfg plot id is
  flipped to localId by `farmApplyLandSlot`.
- Game-declared focus (`gvFocusTarget`, v2.9.0) returned
  `pt.id` = **world id**. So every plot action addressed a key
  nothing else used:
  - New plant: saved under `land0-plot-N`, render reads `plot-N`
    → plant invisible. Server map lookup by world id missed, so
    it also bypassed server authority into the save flow.
  - Old plant (local key, renders fine): action context read
    `plots[worldId]` = empty → Prepare/Plant offered, Water/
    Harvest never → old plants never finish.
  - Plants both sides / on locked land: migration kept planted
    north starter plots (plot-1..5) unlocked to preserve crops,
    so they rendered on the locked side.
  - Server: stored crops on relocked north plots made
    `ownedPlotIds` miss them → farm state 409 "needs migration"
    → client fell back to save mode.

## Fix
- Scene declares `idField: "localId"` on the plot interactable
  (generator + Studio template/preserve + backend validation);
  generic engine resolves `pt[idField]`. App also canonicalizes
  `near.id = point.localId`, so the old v2.9.2 package works
  with the new APK before re-enter updates the game.
- Save repair in `farmNormState`: world-key plots merge into
  local keys (planted/newer wins), unlockedPlots likewise.
- Locked north crops transplant to empty group-0 (one-side)
  plots with plantedAt/watered/readyAt intact, then north
  relocks. Only if group 0 is fully occupied does a crop stay
  (unlocked) instead of being deleted.
- Server `migrateFarmStatePlots`: same transplant server-side,
  empty unknown plots drop; no more 409 strand.
- Server reconcile keeps a save-grown crop on a server-empty
  starter plot (`localOnly`) instead of wiping it; it harvests
  via save flow, then the plot returns to server authority.

## Verified
- `scripts/check-plant-id-fix.mjs`: shipped engine focus id =
  `plot-6`; owner-state save (mango on locked plot-2, carrot
  under world key) → carrot visible at plot-7, mango
  transplanted one-side, plot-2 locked+empty, mango ready +
  harvests.
- check-game-actions (its old assert encoded the world-id bug),
  farm-plant-unlock, unlock-oneside, store-copy, control-icons,
  decor-inventory, compat 51/51, animation, fps-spikes,
  undeclared: pass. Backend 219/219 (new idField + transplant
  test), tsc clean, website build pass.
- Device test pending: new plant visible instantly, old plant
  water/harvest, no plant on locked grass, one-side only.
