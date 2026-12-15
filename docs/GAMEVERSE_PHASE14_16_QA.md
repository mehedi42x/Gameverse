# GameVerse Phase 14–16 QA — FarmVerse compatibility, performance, security

Date: 2026-12-15. Scope: repo-only QA increment. **No production was
touched, nothing was deployed, and `apps/android-kotlin` was not
modified.** FarmVerse here is game **version 2.4.0** on **scene format
v4** (`games/farmverse/manifest.json` + `scene.json`) — "scene v2.4"
in task shorthand means the v2.4.0 package, not scene format 2.4.

## What was added

- `scripts/check-farmverse-compat.mjs` — read-only checker, exit 1 on
  any FAIL, `--json` for machine output, `--scene/--manifest` overrides
  for negative tests. Backend limits are parsed from
  `backend/api-worker/src/index.ts`, not copied, so limit changes are
  picked up automatically.
- `tests/farmverse-compat.test.ts` — wraps the checker in `npm test`
  (added to the root test script), including a negative case: removing
  `land0-plot-60` must make the checker fail.
- This document.

## Compatibility results (checker: 51/51 PASS, 1 WARN)

- Identity: manifest `version 2.4.0`, `sceneVersion 4`; scene
  `format 3d`, `version 4`, name `FarmVerse`; protected Boy/Girl with
  platform-controlled movement/animation.
- Lands/plots: multiplayer 6 players / 6 lands / **60 plots per land**
  = 360 plots, manifest agrees. Every land: `localId plot-1..60`, ids
  `land<slot>-plot-<n>`, 5 unlock groups of 12, first 12 open, group
  prices single-valued and rising (0 / 1500 / 5000 / 12000 / 25000
  Farm Coins). Manifest `unlockedPlots: 12` matches scene group 0.
- Scene objects: 662 objects, ids unique; farming plots and `plot`
  objects match 1:1 (360); `board-land-0..5` signs, `shop`, `market`
  present; spawn, all plots, shop and market inside bounds
  (±40.6 × ±60.6).
- Crops/economy config in package: 28 crops, `unlockLevel` 1..28 in
  order, tiers within rare/epic/legendary/mythic, all prices/growth/
  yield positive and harvest value (`sellPrice × yield`) above seed
  cost. Currency `Farm Coins`, `startingCoins 500`, manifest agrees.
  No GV/exchange-rate fields are baked into scene or manifest — Farm
  Coins are game-local; GV↔G conversion belongs to the economy
  service only.
- Backend limits: 360 ≤ `MAX_FARMING_PLOTS` 500, 28 ≤
  `MAX_FARMING_CROPS` 50, starting coins within 0..100000.
- Save keys/shape (Android runtime `apps/android/www/index.html`):
  local `gv_save_<gameId>`, offline queue `gv_save_queue`, cloud sync
  `PUT /api/player/games/:id/save`; farm state rides in the same save
  as `farm` alongside `checkpoint`, `gameVersion`, `cloudVersion`.
  `farmNormState` keys verified present: `coins, seeds, cropsInv,
  plots, xp, level, starterGranted, tutorialStep, equip, held,
  unlockedPlots, mutInv`.
- Economy service repo defaults: new game economy rows start with
  `g_coin_enabled: 0` and `exchange_rate: 100` until the developer
  enables/sets them (`backend/economy-service/src/economy.ts`).

### WARN (not proven here)

- **Live FarmVerse economy config** (whether Farm Coin G-coin is
  enabled in production D1 and at what rate) is **not in the repo**
  and was not checked — this pass had no production access. Do not
  read the repo default `exchange_rate: 100` as the live setting.

## Performance QA (measured here vs not measured)

Measured in this pass:

- `scene.json` is 352,953 bytes on disk (238,056 bytes minified);
  662 objects, 15 platforms, 360 plot objects. The compat checker
  parses and validates the whole package in ~0.1 s on this machine.
- Worst-case farm save (own land fully planted with mutations, all
  360 plot ids in `unlockedPlots`, full seed/crop/mutation
  inventories) serializes to **16,789 bytes**, well under the backend
  `MAX_SAVE_BYTES` cap of 65,536 — save sync will not hit the 413
  limit from legitimate play.
- Observation, not a bug: a fresh save's `unlockedPlots` contains the
  12 open plots of **all 6 lands** (72 ids), because the runtime
  default is "every plot the scene leaves unlocked". Farming itself
  is restricted to the player's own land slot in the runtime
  (`p.land !== lobby.slot` guards), so this is save-size noise only.

Not measured here (honest gaps):

- **No device FPS/frame-time numbers.** Renderer work (static
  batching, frustum culling, LOD, no auto-Low) is documented in
  `docs/FARMVERSE_PERFORMANCE_REPORT.md`, but phone FPS for v2.4.0
  still awaits Mehedi's device feedback. Nothing in this pass
  re-verified on-device performance, thermals, or memory.
- No load test of 6-player lobbies or room refill was run here.

## Security QA

What holds, by code inspection + existing tests:

- Cloud save endpoint requires sign-in, checks the game exists, caps
  saves at 64 KB, and uses optimistic concurrency (`baseVersion`
  mismatch → 409), so two devices cannot silently overwrite each
  other.
- Scene validator rejects protected-character / engine-control keys
  anywhere, including inside `scene.farming`, and bounds plots/crops/
  starting coins (covered by `backend/api-worker/test/farmverse.test.ts`).
- GV/G Coin balances live in the economy service ledger, not in the
  game save; G Coin is off by default and the exchange rate is
  developer-set with history. There is no conversion back from Farm
  Coins to GV in the package.

Known limits (accepted, must stay true):

- **Farm economy is save-based, not server-authoritative.** Coins,
  seeds, inventory, unlocks and the one-time 500-coin starter grant
  (`starterGranted`) live in the client save; a tampered client can
  inflate Farm Coins or re-grant the starter by clearing the save.
  This is only acceptable while Farm Coins cannot convert to GV,
  cannot be paid out, and do not affect other players' lands. If any
  of those change, farm state must move server-side first.
- The save payload itself is opaque JSON to the server (shape is
  normalized client-side by `farmNormState`); the server does not
  validate farm fields. Same boundary as above.
- No 2FA/captcha/WAF claims are made here; see
  `docs/GAMEVERSE_SECURITY.md` and `docs/KNOWN_LIMITATIONS.md`.

## Tests run (2026-12-15, this machine)

| Command | Result |
| --- | --- |
| `node scripts/check-farmverse-compat.mjs` | 51/51 PASS, 1 WARN, exit 0 |
| `node --test tests/farmverse-compat.test.ts` | 2/2 pass (incl. negative case) |
| `node --test backend/api-worker/test/farmverse.test.ts` | 7/7 pass |
| `node --test backend/api-worker/test/farmverse.test.ts backend/economy-service/test/economy.test.ts tests/e2e/security.test.ts tests/farmverse-compat.test.ts` | 34/34 pass |
| native `ctest` | **not run — no `native/build` directory or `CMakeCache.txt` exists**; configuring a build was out of scope for this increment |

Full `npm test` was not run in this increment; only the relevant
suites above. A feature is not claimed complete beyond what these
checks actually exercised: package/config agreement, save-size
headroom, and the existing backend/economy/security unit tests.
