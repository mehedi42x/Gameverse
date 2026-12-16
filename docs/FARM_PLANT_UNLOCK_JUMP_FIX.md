# FarmVerse plant / locked-grass / one-side unlock / jump animation fix

Date: 2026-12-16. Build stamp: `2026-12-16 farm-plant-fix`.
FarmVerse scene: **v2.7.0** (needs Studio deploy + publish; see below).
Quality/resolution unchanged; no feature removed.

## Owner report (screenshot, 47 FPS)

1. Planting a seed showed nothing — plot looked empty.
2. Locked vs unlocked plots could not be told apart. Locked must be
   green grass texture; unlocked must show soil.
3. Unlock must open one side at a time: 10 plots = 5+5 on the same
   side of the small road (blue mark), not 5 north + 5 south.
4. Keep quality.
5. Running then jumping kept the run animation in the air. Airborne
   must show jump animation only; run animation only while running.
6. Follow-up: move the Run button slightly up-right from its left
   spot (marked); clicking it toggles sprint lock only. Joystick
   full-hold sprint stays as before.

## Root causes found (evidence, not guesses)

1. **Invisible planted crop + missing locked overlay** — a
   missing-braces bug in `farmChunkBuildStep`
   (`apps/android/www/index.html`), introduced by the FPS-spike
   pooled-buffer change. The outer `if (job missing/dirty)` controlled
   only the next statement, so `_farmBuildJob = { idx: 0, ... }` ran
   **every frame**. A 50-plot chunk built in 4-plot slices therefore
   never finished, never swapped into `_farmChunks`, and soil/crop/
   locked overlays never drew — only the static brown plot objects
   showed. That is exactly the screenshot: every plot brown soil,
   planted seed invisible.
   Secondary: stage-0 sprout height was `realHeight * 0.12` (min
   0.06 m) — for small crops ~4–6 cm, invisible at farm zoom even
   once chunks draw.
2. **Locked unclear** — locked overlay drew pale soil `#a8a29e` with
   crossed planks (and did not draw at all due to bug 1); static
   locked plot objects were brown `#8a6a42`.
3. **Unlock shape** — live v2.6.0 group = one line index = one
   x-column, 5 north + 5 south across the small road. Also
   `farmNextGroupInfoNow()` overwrote `purchasable` for every
   purchasable server group, returning the **last** one instead of
   the next.
4. **Run animation while jumping** — Girl rig airborne branch
   explicitly blended **run clip 0.65 + idle 0.35**, so the run cycle
   continued in air (the supplied Girl asset has no jump clip).
   Remote players were always drawn grounded and snapshot state
   `st === 3` (airborne) was discarded, so remote jumps also showed
   run/walk. Boy procedural already gated gait on `grounded`.

## Fixes

### `apps/android/www/index.html`
- `farmChunkBuildStep`: braces fixed so the job-init block runs only
  for a new/dirty chunk. Pooled 2 MB buffer, 4-plot slices and the
  4 ms budget are kept (FPS work preserved).
- Locked plot overlay: grass texture (`curTex = 1`), full-plot green
  `#57b34c`; pale soil/crossed planks removed. Price sign and weeds
  kept. Unlocked plots keep soil/furrows/crops.
- Stage-0 seedling minimum height 0.22 m, thicker stem, longer leaf
  tapers, two flattened leaf spheres — a planted seed reads at farm
  zoom.
- `farmNextGroupInfoNow()`: returns the first purchasable/unowned
  server group that still has locked plots in the scene.
- Girl airborne: fixed jump pose blend (idle 0.62 @ t 0.35 + sit
  0.38 @ t 0.20, knees bent, no cycling); no run/walk clip in air;
  `sitT`/`lieT` forced 0 while airborne. Run/walk resume on landing.
- Remote airborne: snapshot `st === 3` stored as `r.airborne`; Girl
  and Boy remote draw use it.
- Run button: default moved slightly up-right, `left 18px → 34px`,
  `bottom 102px → 118px`; layout migration v4 drops only the saved
  Run position once so the marked spot shows (other custom buttons
  kept, still drag/resize in Settings > Controls). Click toggles the
  sprint **lock** only — holding does nothing extra, releasing never
  unlocks, click again to unlock. Joystick pushed fully
  (`mag > 0.92`) still sprints while held, unchanged.

### FarmVerse v2.7.0 scene (`scripts/generate-farmverse.mjs`,
`games/farmverse/scene.json`, `manifest.json`, `farmverse.cpp`)
- Group formula: `group = floor(line/2)*2 + (south ? 0 : 1)` — two
  adjacent lines, 5+5 on **one side** of the small road, gate pair
  first, south side of each pair before north.
  - G0 south lines 0–1, 0 coins; G1 north lines 0–1, 1,500;
    G2 south 2–3, 5,000; G3 north 2–3, 12,000; G4 south 4–5,
    25,000; G5 north 4–5, 40,000; G6 south 6–7, 65,000;
    G7 north 6–7, 100,000; G8 south 8–9, 150,000;
    G9 north 8–9, 220,000. Prices unchanged.
- **Migration safety:** scene `locked` stays `line > 0`, so starter
  line 0 on both sides remains unlocked exactly as live v2.6.0.
  Groups 0 and 1 therefore start 5 open + 5 locked; groups 2–9 are
  fully locked. No existing crop/unlock is lost, backend starter
  `plotIds` stay the same 10 open plots, and `localId` plot-1..100
  positions are unchanged so saved crops carry over in place.
  Existing players tap group 0 to open south line 1 for 0 coins
  (5 bonus plots), then group 1 opens north line 1 for 1,500; later
  groups open the full 10 at once.
  - Caveat: server `unlockedGroups` numbers recorded under the old
    grouping are reinterpreted under the new grouping after publish.
    The client save `unlockedPlots` union preserves locally unlocked
    plots, but server/remote group ownership may not map 1:1 for
    players who bought old groups. Not claimed as perfect migration.
- Locked static plot objects are green `#57b34c` with
  `texture:"grass"` (540 of them); starter line stays soil.
- Generator overlap allowlist gained `decorstore|decorstorekeeper`
  (pre-existing failure that blocked regeneration). Regenerated
  scene: 904 objects, 600 plots, 28 crops, 0 unintended overlaps,
  337,222 bytes; shop/market/decorstore + keepers present.

## Tests (all run locally 2026-12-16)

- `scripts/check-farm-plant-unlock.mjs` (new) — chunk braces/no-reset,
  locked grass, seedling height, first purchasable group, Girl
  airborne pose with no run/walk, remote airborne wiring, Boy gait
  grounded-only, one-side 5+5 groups/prices/starter ids, 540 grass
  objects, C++ formula, Run button spot + click-lock + joystick
  sprint. **Pass.**
- `scripts/check-farmverse-compat.mjs` — **51/51 pass** (1 warn:
  live economy config not checked locally).
- `scripts/check-app-undeclared.mjs`, `test-girl-rigged.mjs`,
  `check-animation-speed.mjs`, `check-fps-spikes.mjs`,
  `check-character-winding.mjs` — **pass.**
- Backend: farm tests 46/46; full api-worker suite **218/218**
  (includes new one-side group test in `backend-next2.test.ts`;
  `farmverse.test.ts` updated to v2.7 semantics). No backend source
  change was needed.

## Ship steps (parent/browser)

1. Upload to GitHub `main`: `apps/android/www/index.html`,
   `scripts/generate-farmverse.mjs`,
   `scripts/check-farm-plant-unlock.mjs`,
   `scripts/check-farmverse-compat.mjs`,
   `scripts/check-fps-spikes.mjs`, `games/farmverse/scene.json`,
   `games/farmverse/manifest.json`, `games/farmverse/farmverse.cpp`,
   `backend/api-worker/test/backend-next2.test.ts`,
   `backend/api-worker/test/farmverse.test.ts`, this doc.
2. Wait for the Android APK workflow, verify the `apk-latest` asset
   updated time/size and Settings build stamp
   `2026-12-16 farm-plant-fix` before sending the download link.
3. Publish FarmVerse **v2.7.0** in Studio: import
   `games/farmverse/scene.json`, paste updated `farmverse.cpp` into
   the C++20 editor, compile/validate, deploy + publish. The APK
   alone fixes planted visibility, locked grass and jump animation
   on the old scene; the one-side unlock grouping only changes after
   v2.7.0 publish + game re-enter (Resource loading).

## Phone checks for Mehedi

- Plant a seed → sprout visible immediately on the plot.
- Locked plots green grass; unlocked plots soil.
- Unlock opens 5+5 on the same side (group 0 south pair free first
  if south line 1 is still locked, then the north pair).
- Run → jump: jump pose only in the air, run animation resumes on
  landing. Same for a friend jumping nearby.
- Run button at the new slightly up-right spot; click = sprint lock
  on/off, hold/release does not unlock; joystick full push still
  sprints.
- FPS/quality unchanged (High/Ultra kept).

## Honest limits

- Not device-tested by the assistant; Mehedi's phone test decides.
- Girl asset has no jump clip — airborne is a fixed idle+sit pose
  blend, not a true jump clip.
- Server `unlockedGroups` reinterpretation caveat above.
