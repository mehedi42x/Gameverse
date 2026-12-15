# GameVerse next increment — farm authority, MFA UI, Ed25519 dual-sign, visual canvas, notifications, binary assets

Date: 2026-12-15. Local implementation + tests only. **No production
deployment, no payment change, no secret values created or stored.**
Existing accounts, games, cloud saves (`player_game_saves`), and economy
flows are preserved untouched.

## 1. Server-authoritative farm endpoints (save preserved)

- `GET /api/player/games/:id/farm/state`
- `POST /api/player/games/:id/farm/action` — body is the action directly
  `{type, plotId?, cropId?, quantity?, idempotencyKey}` or `{action:{...}}`;
  types `plant|water|harvest|sell`.
- Auth required; game must exist with a published current version and
  farming enabled (else 404), invalid published farming config → 422,
  migration 0016 absent → 503.
- Config (crops, prices, growth, starting coins, plot ids) comes only from
  the published scene `farming` block. For multiplayer-land scenes only
  the lowest-numbered land's unlocked plots form the per-user template
  (`locked:true` plots excluded — there is no server plot-purchase action
  yet, so including them would make them free).
- State persists in `farm_state` + append-only `farm_ledger` (migration
  0016) via one D1 batch with optimistic `version` checking; lost race →
  409 `version_conflict` and neither write lands. Idempotency: same
  key+payload replays as 200 `replayed:true`, same key+different payload →
  409 `idempotency_conflict`; the ledger UNIQUE constraint is the
  cross-isolate backstop. Growth uses server time only.
- Response exposes public state (balance, level, inventory, per-plot
  status/needsWater/remainingMs); idempotency fingerprints never leave
  the server.
- Honest limits: locked-plot purchase, land-slot assignment, and level-ups
  are not modelled server-side yet; the Android client still plays from
  the cloud save until it is switched to these endpoints. The save flow
  was not modified.

## 2. MFA enrollment UI (website + Android app)

Backend TOTP endpoints already existed (`/api/auth/mfa/enroll|verify|disable`,
all requiring the current password; login returns 401 `{mfaRequired:true}`
and accepts `mfaCode`/`recoveryCode` on retry).

- Website: login reveals an MFA prompt (authenticator ⇄ recovery code) on
  `mfaRequired`; Profile gained an MFA panel — enroll shows secret +
  otpauth URI + recovery codes once with copy/hide, verify-to-enable,
  disable with code/recovery. No external QR service; secrets are kept in
  component state only, never `localStorage`. There is no MFA status
  endpoint, so enabled state is inferred and worded honestly.
- Android app (`apps/android/www/index.html`): login MFA prompt with
  recovery toggle; Settings → Security / MFA with the same
  enroll/verify/disable flow; secret held in memory only and cleared on
  logout/hide/verify/disable.

## 3. Ed25519 package dual-sign (code only, no secret)

- Env (documented in code, values NOT set): Worker secret
  `PACKAGE_ED25519_PRIVATE_KEY_PKCS8_B64` (base64 PKCS#8) and
  `PACKAGE_ED25519_PUBLIC_KEY_HEX` (32-byte raw hex).
- `signEd25519PackageHash` signs the lowercase hex content hash via
  WebCrypto (non-extractable import), same payload as the existing HMAC
  scheme, verifiable by the existing `verifyEd25519PackageSignature`.
  Returns `null` when unset/invalid; the private key is never returned
  or logged.
- Package manifest responses (`package/latest|manifest`,
  `download-session`, `updates`) now additively carry `signature`
  (existing HMAC), `signatureEd25519`, and `signaturePublicKeyHex`
  (nulls until the owner configures the keypair). Client-side public-key
  pinning/required-mode enforcement remains a follow-up.

## 4. Visual node editor (Studio)

- New `apps/website/src/visual-canvas.tsx`: SVG canvas with node drag,
  background pan, zoom, click-port→click-target connect (branch
  `true|false` ports, one edge per port, no edges into event nodes or
  self), node/edge delete, parameter editor (type, id rename with edge
  rewrite, value, text/sound, teleport x/y/z).
- Layout lives only in extra `ui:{x,y}` node fields the backend compiler
  ignores; teleport `x/y/z` gameplay coordinates are never touched by
  dragging. Canvas ⇄ JSON toggle; both sync `visualGraph` +
  `gv_studio_visual`. Palette covers all 13 node types including
  `on_update`, `on_touch`, `play_sound`. Compile/deploy paths unchanged;
  verified against the real backend `compileVisual`.

## 5. Notifications backend + UI (in-app only, no push claim)

- Migration `0017_notifications_assets.sql` (additive): `notifications`
  and `game_assets` tables + indexes.
- `GET /api/notifications?limit&offset`, `GET /api/notifications/unread-count`,
  `POST /api/notifications/:id/read` (own only), `POST /api/notifications/read-all`.
  Pre-migration: reads degrade to empty/0 with `unavailable:true`,
  writes 503.
- Creation wired into friend request, friend accepted, room invite, and
  gift received (allowlisted types, self-notify skipped, deep-link ids
  only — no invite codes in payloads).
- Website `/notifications` route with unread badge and mark-read/all;
  Android notifications screen fetches with badges and mark-read/all.
  Both show an honest empty/not-live state on 404/503. No push provider
  is integrated or claimed.

## 6. Binary asset pipeline increment

- `POST /api/developer/games/:id/assets` JSON `{name, contentType?,
  dataBase64}`, decoded cap 2 MB → 413 (fits the existing 3 MB body
  guard; no multipart yet). `GET` same path lists the game's assets.
- Owner-only (developer flag + `developer_id` match). Validation reuses
  magic-byte sniffing: png/jpg/jpeg/webp/glb/gltf/obj/wav/mp3/ogg only,
  extension/content-type agreement, traversal/percent-encoding/
  executable/zip rejection, extra glTF/OBJ structure checks, SHA-256
  content addressing. Bytes go to R2 `PACKAGES` at
  `assets/<gameId>/<sha256>-<basename>`, metadata to `game_assets`;
  `UNIQUE(game_id,sha256,name)` dedupes. No R2 binding or pre-migration
  → upload 503, list degrades empty with `unavailable:true`.
- Studio UI validates first (existing `clogic/assets/validate`), then
  uploads valid files ≤2 MB and lists assets; failures are reported
  honestly as not uploaded. Assets are not yet referenced from published
  scenes/packages or loaded by the runtime — that wiring is a follow-up.

## Verification (local)

- api-worker: **149/149 tests pass** (14 new in
  `backend/api-worker/test/backend-next.test.ts`), `tsc` clean.
- Website: `npm run build` passes (tsc + vite, 35 modules).
- Android app JS: both script blocks pass `node --check`.
- Migration 0017 validated in SQLite, idempotent re-run.
- Not device/browser tested; nothing deployed.

## Activation checklist (owner approval required)

1. Apply migrations 0016 + 0017 in production (graceful degradation
   until then).
2. Generate an Ed25519 keypair offline; set
   `PACKAGE_ED25519_PRIVATE_KEY_PKCS8_B64` via `wrangler secret put` and
   `PACKAGE_ED25519_PUBLIC_KEY_HEX` as a var; then pin the public key in
   clients and flip signature mode optional → required.
3. Switch the Android farm client from cloud save to the farm endpoints
   (after plot-purchase/level modelling) and device-test MFA,
   notifications, visual canvas, and asset upload.
