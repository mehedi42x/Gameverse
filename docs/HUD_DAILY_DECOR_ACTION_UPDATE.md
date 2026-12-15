# HUD: Daily Mission / Decor Store / Icon Action (2026-12-16)

Owner rules implemented in `apps/android/www/index.html`:

- **Daily Mission**: single neat pill at top-right (farm HUD column,
  below the settings icon, 10px clear). No button-in-button: the old
  Daily+Decor chip row and the inventory-panel Daily/Decor buttons
  are removed.
- **Decorations**: no HUD button. A **DECOR STORE** building (single
  enclosed room, pink, keeper NPC) stands between STORE (x=-10) and
  SELL STORE (x=10) at the north end (x=0, edges -3.2..3.2, 3.6m
  clear each side). Walk to it, tap the flower icon button, buy and
  place decorations there. Runtime-injected into the published
  FarmVerse scene (merged static mesh + solid collision), so **no
  FarmVerse republish is needed**; `scripts/generate-farmverse.mjs`
  also emits it + `farming.decorStore` for future publishes.
- **Context action button**: icon-only 64px circle (no text) in the
  empty cluster cell **left of Jump and above Lie** (844x390:
  action 686,224 / jump 762,224 / lie 686,300 / sit 762,300 — zero
  overlap, aligned with both). Icon changes per job: hoe=prepare,
  sprout=plant, watering=water, basket=harvest/sell, store=seeds,
  flower=decor store, coin=unlock with price badge, sprout+% badge
  while growing, spinner glyph while syncing. Words are in
  aria-label/title only.
- **Auto-save silent**: Save mode / Synced chip and panel mode notes
  removed; local+cloud auto-save and server sync continue silently.

Verified: `check-app-undeclared` OK, JS parse OK, layout geometry
checked numerically. Device test pending (phone).
