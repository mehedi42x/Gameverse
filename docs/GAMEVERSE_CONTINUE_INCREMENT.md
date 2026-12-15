# GameVerse continue increment — farm server client, assets, glTF, audio, daily/decor, email/captcha, staging

Date: 2026-12-15. Local implementation + tests only. **No production
deployment, no payment change, no secret values created or stored, no
`zkl-*` resource touched.** Existing accounts, games, cloud saves, and
APIs are preserved; every change is additive or falls back to the
previous flow.

## 1. Farm client switched to server-authority (save fallback)

`apps/android/www/index.html` (7,538 → 9,118 lines):

- On farm enter: `GET /api/player/games/:id/farm/state` (4s timeout).
  Success → server is authority for plant/water/harvest/sell on
  server-modelled plots: intent + `idempotencyKey` only to
  `POST .../farm/action`, reconcile balance/inventory/plots **only from
  the returned public state**, no optimistic apply, interact guarded
  while in flight (`☁ Syncing…`), ambiguous failure refreshes to
  reconcile instead of retrying (no double-apply).
- 503/offline/guest/error → existing cloud-save flow unchanged; HUD
  chip honestly shows `💾 Save mode` (tap to re-check; `☁ Synced` in
  server mode). No fake server claim.
- Plot mapping: server template = lowest land's unlocked plots;
  own-land `localId` → template `worldId`. Plots not in server state
  (purchased/locked) keep the save flow — never blocked or corrupted.
- Server semantics honoured: plant charges seed price directly, water
  required before harvest, growth tracks server `readyAtMs`.
- Save-side by design: plot purchase/unlock, XP/level, gifts, seeds,
  mutations. Shadow ledger `save.farm.saveDebt`/`saveInvDelta` so
  reconcile never refunds a purchase nor duplicates a gifted crop:
  `coins = serverBalance − saveDebt`,
  `cropsInv = serverInventory + saveInvDelta`; sell splits
  server-grown vs save-grown portions.
- Honest limit: server level is not modelled (stays 1), so crops with
  `unlockLevel > 1` are locked on server plots and shown as such.

## 2. Asset runtime referencing (backend + client)

- Backend (`assets.ts`, `index.ts`): `scene.assetRefs` /
  `manifest.assetRefs` = `[{assetId?, sha256?, name?}]` (≤200, deduped);
  refs validated at **deploy and publish** — foreign/unknown/mismatched
  refs rejected (400), pre-0017 → 503, no query when no refs. Resolved
  refs echoed in deploy/publish responses and package manifest
  `assetRefs` (best-effort, never breaks download).
- `GET /api/games/:gameId/assets/:assetId/download`: published game =
  public-read, unpublished = owner-only (others 404), serves from R2
  `PACKAGES`, **bytes verified against stored size + SHA-256 before
  serving** (mismatch = 502, never served), ETag/304, immutable public
  / no-store private headers.
- Client: tolerant reader for `scene.assets[]`/`packageAssets[]`/
  `manifest.assets[]` and object `assetId/textureAssetId/modelAssetId/
  soundAssetId` refs; fetch download endpoint (auth when signed in) or
  https `url`; caps 32 assets / 4MB each / 16MB total / concurrency 3 /
  9s timeout; SHA-256 verified when present (mismatch discarded);
  Cache Storage keyed by hash; 404/offline → procedural fallback;
  fully async, never blocks game start. Textures → WebGL texture drawn
  on referencing objects; sounds → `decodeAudioData`, playable via
  `gv_play_sound`; glb/gltf/obj validated + stored + reported, objects
  keep procedural look (native glTF rendering is §3, not yet wired
  into the WebGL client).

## 3. Rigged character glTF loader (native C++20)

`native/engine/include/gv/gltf_loader.hpp` (~1,555 lines, header-only,
dependency-free):

- Bounded glTF 2.0 JSON + GLB parser: magic/version/length/chunk
  bounds, overflow-checked accessor/bufferView slices, index/joint
  bounds, acyclic single-parent hierarchy, finite TRS/quaternions,
  skin-weight checks, keyframe ordering. **No external URI fetch ever**
  (non-`data:` → `ExternalUri`); data-URI size caps;
  `extensionsRequired`/sparse/non-TRIANGLES/morph/CUBICSPLINE refused
  as `Unsupported`, not guessed.
- Extracts meshes (pos/normal/UV/indices/JOINTS_0/WEIGHTS_0), skins
  (joints + inverse bind matrices), animations (TRS, LINEAR/STEP),
  skeleton. Caps: 32MiB, 1M vertices, ≤128 joints/skin, ≤64
  animations/skins.
- Pure math: joint matrices, CPU `skinVertex`/`skinNormal`, animation
  sampling (lerp/slerp/step).
- **Protected Boy/Girl guard**: developer loads always
  `DeveloperUntrusted`, usable as Prop/Npc only;
  `bindProtectedCharacter` refuses developer models (even forged trust
  flags); only `loadPlatformCharacter(PlatformAssetId::BoyV1|GirlV1)`
  — a closed platform enum, never a developer string — mints platform
  trust, and Boy asset ≠ Girl binding.
- Honest limits: CPU skinning only (not GPU), no texture/material
  decoding, **no real Boy/Girl rig asset yet**, asset
  provenance/signature is a pipeline concern outside the loader.

## 4. Audio system (client + native)

- Client WebAudio: context created/resumed only on first gesture (no
  autoplay), respects `gameSettings.sound/music` + new persisted
  Volume slider; procedural oscillator/noise SFX (tap, coin, buy,
  sell, plant, water, harvest, jump, error, win/lose…), procedural
  music loop on gameplay screen, voice cap 14, per-name rate limits,
  distance volume + stereo pan. `gv_play_sound` now plays allowlisted
  names or loaded uploaded sound assets (rate-limited); `play_sound`
  object/trigger action handled.
- Native `native/engine/include/gv/audio.hpp`: Music/Sfx/Voice buses +
  master, music ducking under voice, proximity bands exactly per rules
  (0–5 loud, 5–10 normal, 10–15 quiet, 15–20 very quiet, >20 silent),
  capped voice pool with generation handles + stealing, bounded WAV
  parser, pure mixer kernel, `IAudioBackend` interface.
  `NullBackend` honestly reports `Unavailable` — **no device output
  yet** (AAudio/OpenSL backend still to implement).

## 5. Farm daily tasks + decorations

- Server (`farm-authority.ts`, `index.ts`): deterministic daily tasks
  seeded by user + UTC date + crop ids (3 distinct kinds), progress
  moved only by accepted plant/water/harvest/sell at server time, UTC
  rollover; claim reward server-derived, capped 5,000, idempotent per
  key and once-per-task-per-day. Decoration catalog server-priced only
  (`stone-path` 80, `wooden-fence` 150, `flower-bed` 120, `lamp-post`
  300, `scarecrow` 450, `pond` 800, `windmill` 2,500); buy/place/remove
  with owned-only placement, 0–63 grid bounds, one-per-cell, caps.
  Optional `daily`/`decorations` state fields — old `state_json`
  parses unchanged. Routes: `GET .../farm/daily-tasks`,
  `GET .../farm/decorations`, actions `claim_daily_task` /
  `buy_decoration` / `place_decoration` / `remove_decoration` via
  `POST .../farm/action` (same atomic state+ledger batch).
- Migration `0018_farm_daily_decorations.sql` widens the
  `farm_ledger.action` CHECK (idempotent table rebuild, verified in
  scratch SQLite twice, rows preserved). **Not applied anywhere** —
  new actions 503 until the owner applies it; save flow untouched.
- Client: icon-first `★ Daily` / `✿ Decor` HUD chips + bag buttons
  (clean HUD preserved, no health bar). Daily tries server
  `daily-tasks` + `claim_daily_task` action when server farm is
  active, else deterministic local tasks labelled
  `💾 Local daily tasks…`. Decorations shop ids/prices aligned to the
  server catalog; buy tries server first (explicit 4xx → save
  fallback, ambiguous → not charged locally), place mode on own land
  (0.5-grid snap, cap 120), persisted in save, rendered procedurally
  (own land only — other players' decor is not synced, honest limit;
  server 0–63 grid not yet mapped to client land coordinates).

## 6. Email + captcha — design code, DISABLED by default

- `backend/api-worker/src/email-captcha.ts`: provider-agnostic
  interfaces; gating requires flag exactly `"true"` **and** provider
  secret/config, else honest disabled/no-op with **no network call**.
  Turnstile siteverify builder/parser + injectable-fetch verify
  (hostname check, fail-closed); generic-HTTP email sender (https-only,
  header-injection rejected); tokens `gv1.<purpose>.<64hex>` hashed-only,
  purpose-bound, expiring (verify 24h / reset 1h), single-use;
  rate-limit hooks.
- Endpoints: `GET /api/auth/email-captcha/status` (enabled:false, no
  secrets), `POST /api/auth/captcha/verify`,
  `/api/auth/email/verify-request`, `/api/auth/email/verify`,
  `/api/auth/password-reset/request|confirm` — all **503
  `{disabled:true}`** until the owner enables. Enabled paths reuse
  existing tables, reset revokes all sessions, request is
  enumeration-safe. **Login/register unchanged; captcha/verified email
  never required.** Enabled paths unit-tested with fake fetch only —
  no real provider call made.

## 7. Staging config (no deploy)

- `backend/api-worker/wrangler.toml`: `EMAIL_ENABLED/CAPTCHA_ENABLED=
  "false"`; complete `[env.staging]` (separate name, placeholder
  `ALLOWED_ORIGIN=https://staging.example.com`, commented D1/R2/DO
  bindings with `TODO_OWNER_STAGING_*` — no invented IDs, never the
  prod DB/bucket, explicit do-not-deploy-before-TODOs warning). TOML
  parse verified.
- `docs/GAMEVERSE_STAGING.md`: owner runbook (create staging D1/R2,
  fill TODOs, apply migrations `--env staging`, per-env secrets,
  deploy `--env staging`, smoke checklist, rollback).
  **No staging resources created, nothing deployed.**

## Verification (local, re-run by parent)

- api-worker: **164/164 tests pass** (15 new in
  `backend/api-worker/test/backend-continue.test.ts`), `tsc` clean.
- Native: **ctest 8/8** Debug + ASan/UBSan (new
  `gv_gltf_audio_tests`, 124 checks: rigged GLB, skinning, animation,
  protected-character refusal, malformed rejection, audio
  bands/mixer/WAV).
- Android app: both script blocks pass `node --check`; client logic
  harness (plot mapping, reconcile math, sell-split, daily
  determinism, asset collect) passed in the client slice.
- Client↔backend contract alignment done after slices merged: asset
  download path (`.../download`), daily route (`daily-tasks`), claim
  via `farm/action` `claim_daily_task`, decoration catalog ids/prices.
- Not device/browser tested; nothing deployed.

## Activation checklist (owner approval required)

1. Apply migrations 0016 + 0017 + 0018 in production to activate
   server farm / notifications / assets / daily / decorations
   (graceful save fallback until then), then device-test farm sync.
2. Create staging D1/R2 per `docs/GAMEVERSE_STAGING.md` before any
   staging deploy; never point staging at prod data.
3. Choose email + captcha providers, set secrets + flags to enable;
   adapt generic email HTTP shape if the provider differs.
4. Produce/sign real Boy/Girl rigged glTF assets through the platform
   pipeline; wire native GPU skinning + AAudio backend; device-test.
5. Still blocked elsewhere: WASM runtime vendoring, TURN/SFU,
   payments/payouts, release signing, 50-player prod load, Ed25519
   signing secret + client pinning.
