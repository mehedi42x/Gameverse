# FarmVerse C++20 Conversion (v2.5.0)

Date: 2026-12-15. Scope: FarmVerse game logic moves to a C++20 Studio
source, `games/farmverse/farmverse.cpp`, deployed as clogic
`language: "cpp"` alongside the unchanged v2.4.0 scene. This document is
the honest record of what that means, what it does not mean yet, and how
to publish or roll back. **Status: source + tests landed in repo;
v2.5.0 is not published until the steps below are run from the developer
account, and it is not device-tested yet.**

## What is C++20 now

- `games/farmverse/farmverse.cpp` (522 lines, ~20 KB) is written against
  the GameVerse C++20 SDK surface: `#include "gv/sdk.hpp"`,
  `gv::sdk::message(...)` / `gv::sdk::add_score(...)`, `constexpr`
  constants, and `extern "C"` lifecycle entry points
  (`gv_on_start`, `gv_on_update(float dt)`, `gv_on_touch(int)`,
  `gv_on_collect(int)`).
- It encodes the shipped FarmVerse rules as pure helper functions:
  the 28-crop table (`crop_seed_price`, `crop_sell_price`,
  `crop_growth_sec`, `crop_yield`, `crop_unlock_level`,
  `crop_is_premium`, `crop_tier`), level/XP rules
  (`level_from_xp` = 1 + xp/100, plant +2 XP, harvest +10 XP,
  sell +1 XP/crop), mutations (golden ×5 at 3%, diamond ×20 at 0.5%),
  plot-group unlock prices, and the growth model (dry time counts half,
  watered time counts full; progress permille, stages 0–4).
- Event feedback is small and deliberate: one welcome message on start,
  small score bumps on touch/collect actions, milestone messages only
  (first plot-group unlock, 25 collected). It never calls win/lose —
  FarmVerse is open-ended.
- At deploy time the server compiles it with `compileCpp`
  (`backend/api-worker/src/clogic.ts`), scans it, and embeds
  `scene.clogic = { language: "cpp", source, program, sourceHash }`
  into the stored version. Publish re-compiles/re-scans the embedded
  source (defense in depth). The Android app executes only the compiled
  bytecode (`gv-c-bytecode` v1) in its sandboxed VM — never source,
  never `eval`.
- Verified by `backend/api-worker/test/farmverse-cpp.test.ts`:
  compiles with zero errors and zero block-severity flags, compilation
  is deterministic, every crop helper matches `scene.json` for all
  28 crops, and per-frame cost is measured (below).

## Honest limit: safe subset → bytecode, not full ISO C++20

This is **not** full ISO C++20, and not WASM or native code yet.

- `compileCpp` is a transition compiler: it maps a safe C++ subset
  (SDK header, `gv::sdk::` calls, `constexpr`/`auto`/`bool`/`true`/
  `false`/`nullptr`, `using namespace gv::sdk;`, `extern "C"`) onto the
  existing safe-C subset, which compiles to the sandboxed bytecode VM.
- Blocked by the compiler/scanner: any include other than
  `"gv/sdk.hpp"`, classes, templates, `virtual`, exceptions
  (`throw`/`try`/`catch`), `new`/`delete`, casts, `std::` (no STL),
  pointers, and the banned-API list (file/network/syscalls, `system`,
  `socket`, `malloc`, …). Limits: 64 KB source, 64 functions,
  4000 instructions per function; VM limits 200,000 steps and call
  depth 32 per call frame. A logic program that throws in the app VM
  is disabled with a toast — it cannot take the game down with it.
- `farmverse.cpp` stays well inside this: plain functions and
  if-chains only, no loops, no arrays, no allocation.
- The target pipeline remains full C++20 → restricted WASM with the
  native SDK (`native/sdk/include/gv/sdk.hpp`, see
  `docs/GAMEVERSE_DEVELOPER_CPP_SDK.md`). Until that lands, "C++20" for
  developer logic means this safe subset. Do not claim otherwise.
- The capability API has no farm-economy calls, so the C++ logic does
  **not** move coins, seeds or plots by itself. Buying / planting /
  watering / harvesting / selling stays with the platform farm runtime
  and the server farm-authority endpoints, exactly as in v2.4.0. The
  helpers are the documented, test-checked encoding of the same rules;
  they become load-bearing when the SDK grows farm calls.
- `gv_on_touch` is defined with documented action codes, but the
  current app runtime fires only `gv_on_start`, `gv_on_update` and
  `gv_on_collect`. Touch feedback activates unchanged if/when the
  runtime starts firing touch events; until then it is inert.

## Save, economy and scene preservation

The conversion adds logic next to the game; it changes nothing players
own.

- **Scene unchanged:** scene v4, 28 crops, 360 plots (6 lands × 60,
  first 12 per land open, groups of 12 unlock), 6-player lobby,
  STORE / SELL STORE, bounds, spawn — all exactly as published in
  v2.4.0. `scene.json` remains the source of truth for crop numbers;
  the C++ table is checked against it by test, so the two cannot
  silently drift.
- **Save unchanged:** farm state still rides in the cloud save
  (`save.farm`: coins, inventory, plots, XP/level, tutorial step),
  with offline growth. No save migration, no reset. A player mid-crop
  in v2.4.0 keeps that crop in v2.5.0.
- **Economy unchanged:** Farm Coins are the game's own currency
  (500 starting coins), never minted into the GV Coin ledger; GV Coin
  and per-game G Coin (Farm Coin rate 1 GV = 100) are untouched. The
  C++ logic cannot mint, transfer or convert any currency — it has no
  API that could.
- **Characters/HUD unchanged:** protected Boy/Girl, platform movement
  and animation, clean gameplay screen with chat/settings popups —
  logic code cannot reach any of it.
- **Old app versions:** a build without clogic support simply finds no
  `scene.clogic.program` and runs no logic; the farm itself still
  plays. Current builds pick the new version up on re-enter via the
  existing update check + Resource loading — no APK reinstall, never
  mid-game.

## Smoothness measures (from the code, measured)

Frame cost was a design constraint, because the app fires
`gv_on_update(dt)` every physics step (60 Hz):

- `gv_on_update` is near-zero by construction: one counter increment
  and an early return. No API calls, no messages, no score changes, no
  loops, no allocation — however often it fires. The counter resets
  roughly every 600 frames so it cannot grow without bound.
- `gv_on_start` is once-guarded (`welcomed` flag) and sends exactly
  one message.
- All crop/rule helpers are pure functions with at most 28 if
  comparisons; they run on events, never per frame. No helper is
  called from `gv_on_update`.
- Measured in `farmverse-cpp.test.ts` (Node harness, `runC`):
  35 functions, 1812 instructions total; `gv_on_update` worst-frame
  step budget **72 of the VM's 200,000** (most of that is global
  initialisation, which the harness re-runs per call and the app runs
  once per session); 3600 update calls (one minute at 60 Hz) took
  ~16 ms total, ~4.6 µs/frame including harness setup. The app-side
  per-frame cost is lower. These are harness numbers, not a device
  FPS measurement — phone FPS still needs Mehedi's device test, and
  High graphics remains the default (no auto-Low; see
  `docs/FARMVERSE_PERFORMANCE_REPORT.md`).

## Publish v2.5.0

Prerequisite: tests green —
`cd backend/api-worker && node --test test/farmverse-cpp.test.ts`
(plus `test/clogic.test.ts`, `test/farmverse.test.ts`).

### Option A — GameVerse Studio (website)

1. Sign in with the developer account that owns FarmVerse; open the
   game in Studio.
2. Set the logic language to **C++20** and paste the exact contents of
   `games/farmverse/farmverse.cpp` as the game logic. Use Studio's
   compile check; it must report ok with no block flags.
3. Confirm the scene is the current FarmVerse scene (28 crops,
   360 plots, lobby size 6) — do not edit crops/economy for this
   release.
4. Set version **2.5.0**, then **Deploy + Publish**. Studio sends
   `clogic: { language: "cpp", source }` with the version; the server
   compiles, scans and embeds the bytecode, then publishes.
5. Verify: `GET /api/games/<gameId>/scene` returns version 2.5.0 with
   `scene.clogic.language == "cpp"` and a `gv-c-bytecode` program.
   Then re-enter FarmVerse in the app (Resource loading), and check
   the welcome message, farming loop, shop/market, HUD and FPS on
   device.

### Option B — Deploy API directly

All calls need the owner's signed-in session (developer enabled):

```http
POST /api/developer/games/<gameId>/clogic/compile
{ "language": "cpp", "source": "<farmverse.cpp contents>" }
→ { ok: true, errors: [], flags: [], stats: {…} }   // must be ok, no block flags

POST /api/developer/games/<gameId>/versions
{ "version": "2.5.0",
  "manifest": { "title": "FarmVerse", "version": "2.5.0", "maxPlayers": 6,
                "characterSystem": { "protected": true,
                  "characters": ["boy", "girl"],
                  "movement": "platform-controlled",
                  "animation": "platform-controlled" } },
  "scene": <games/farmverse/scene.json>,
  "clogic": { "language": "cpp", "source": "<farmverse.cpp contents>" } }
→ 201 { version: { id: "<versionId>", status: "in_review", … } }
   // 400 if the scan/compile blocks; 409 if 2.5.0 already exists

POST /api/developer/games/<gameId>/publish
{ "versionId": "<versionId>" }
→ 200, version published; previous published version superseded.
   // publish re-scans the embedded C++ source before going live
```

Then verify as in Option A step 5. The repo
`games/farmverse/manifest.json` already says 2.5.0 with
`language: "cpp"`, and `games/farmverse/package-v2.5.0.json` is the
literal deploy request body (built by
`node scripts/build-farmverse-cpp.mjs`). Never claim v2.5.0 is live
until the publish call has returned 200 and the scene fetch shows it.

## Rollback to 2.4.0

If v2.5.0 misbehaves on device (logic toast, message spam, FPS drop):

1. List versions to find the 2.4.0 version id:
   `GET /api/developer/games/<gameId>/versions`.
2. Roll back (owner session, developer enabled):

   ```http
   POST /api/developer/games/<gameId>/rollback
   { "versionId": "<2.4.0 versionId>" }
   ```

   Only a previously published version can be rolled back to (409
   otherwise). This supersedes 2.5.0, makes 2.4.0 current again,
   restores its package, and logs the rollback. Players get 2.4.0 on
   next re-enter; saves and economy are unaffected either way, since
   neither version changed them.
3. Verify `GET /api/games/<gameId>/scene` shows 2.4.0 again, fix
   `farmverse.cpp`, re-run the tests, and publish the fix as 2.5.1
   (a deployed version number cannot be reused — 409 on duplicate).
   Unpublish/republish only hides/restores the *current* version; it
   is not a rollback.
