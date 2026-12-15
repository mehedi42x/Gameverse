# GameVerse Phase 8–13 QA (Tasks 102–175)

Date: 2026-12-15. Scope: Studio / website / backend / multiplayer /
economy / characters+packages. `apps/android-kotlin` and `native/`
were not touched. No production deploy was made in this increment.
Status source: `docs/GAMEVERSE_MIGRATION_PROGRESS.md` (102–175 all
IN PROGRESS) audited against code + tests in this repo. Nothing below
is claimed complete unless implemented **and** tested here; live/device
claims are marked unverified.

## Test run (this increment)

Backend suite, local Node test harness (`node --test`):

```
node --test backend/api-worker/test/*.test.ts \
  backend/economy-service/test/*.test.ts \
  backend/multiplayer-worker/test/*.test.ts \
  backend/room-durable-object/test/*.test.ts \
  backend/voice-service/test/*.test.ts \
  backend/upload-service/test/*.test.ts \
  backend/queue-consumers/test/*.test.ts apps/admin/test/*.test.ts
# tests 169, pass 169, fail 0
```

New file: `backend/api-worker/test/phase8-13-validation.test.ts`
(4 tests). Gap found: exported `clampLobbyCapacity` /
`declaredLobbyCapacity` had only end-to-end lobby coverage, no direct
malformed-input tests. Now covered: bounds clamp 1–50, float floor,
NaN/Infinity/string/null/object → fallback 1, scene-over-manifest
precedence, malformed JSON / string / float / zero declarations →
`null` (caller falls back to `games.max_players`), invalid scene
falling through to valid manifest. No production code changed.

Already-covered areas checked and **not** duplicated: package engine
compatibility ranges + version compare (`packages/game-package`, 12
tests), package manifest/download/rollback/install endpoints
(`package.test.ts`, 10), economy idempotent conversion + concurrent
double-spend + webhook duplicate no-op (`economy.test.ts` 16,
`payments.test.ts` 5), room 50-cap/teleport-kick/chat-rate-limit/
reconnect (`room-durable-object`, 8), join-ticket tamper/expiry
(`multiplayer-worker`, 4).

## Per-range status (honest)

| Tasks | Area | Implemented + locally tested | Not done / unverified |
|---|---|---|---|
| 102–120 | Studio | Live TS Studio (`apps/website/src/studio.tsx`, ~1.5k lines; C/C++/Visual modes, templates, node palette per migration doc), editor core `apps/developer-studio` (hierarchy/inspector/undo, 15 tests), C-logic compile/scan in backend (`clogic.ts`, 7 tests) | C++ desktop editor pending; no node-canvas visual editor; safe C/C++ subset → bytecode only, not full ISO C++→WASM; Studio UI not device/browser-verified in this increment |
| 121–130 | Website | Live TS site (`App.tsx` ~1.8k lines, `admin.tsx`, `economy.tsx`, `api.ts`); account/developer/publishing only, no web gameplay; `website.test.ts` 9 tests | No live-site check in this increment (no deploy/browser); email verification/password reset + Turnstile still pending credentials (TASKS.md Phase 1) |
| 131–142 | Backend | API Worker (`index.ts` ~3.5k lines), migrations 0001–0014, upload/queue/admin services, 97 api-worker tests incl. auth/deploy/friends/gifts/ratings/manage | Queues/KV live wiring pending per migration doc; single-backend consolidation tests exist but live Cloudflare state not re-verified here |
| 143–156 | Multiplayer | Room Durable Object (server-authoritative movement, 50 cap, violations/kick), lobby matchmaking developer-controlled 1–50, friends/private rooms, proximity voice logic + chat safety (voice-service 17 tests) | No live 50-player load test; SFU/TURN pending (lobby voice is WebRTC mesh, STUN only); binary transport + server map collision pending; 2-phone voice test still awaited from owner |
| 157–167 | Economy | GV wallet/ledger, GV→G conversion idempotent + atomic, direct GV shop, payout request flow, payment webhook HMAC + refund clawback (21 economy tests) | Real-money purchases and live payouts **disabled** pending owner approval + verified provider/KYC; farm economy is save-based, not server-authoritative |
| 168–175 | Characters / packages | Exactly two protected default characters (Boy/Girl) by design; `.gvpkg` format + validator (hashes, protected-path rejection, engine ranges), package manifest/download/rollback/install/update endpoints (10 tests), immutable R2 keys | Binary assets in packages pending (scene JSON only, `assets: []` per TASKS.md); developer scripts data-only in app runtime, no real sandbox execution on device; rigged Boy/Girl models/animation clips not verified here |

## Risks / next feasible increments

1. Owner device test still blocks: FarmVerse v2.4.0, voice (2 phones),
   movement/camera/HUD — cannot be closed from this repo alone.
2. Add direct tests for economy idempotency-key reuse with a
   *different* amount/game (same-key-same-request is covered;
   conflicting reuse semantics are not asserted).
3. Package compat: backend manifest exposes `engineVersion` /
   `minimumRuntimeVersion`, but no test asserts an old runtime is
   refused at download/install time — enforcement is client-side.
4. Multiplayer: lobby rebalance reserved/party paths are covered via
   lobby/friends tests; a deterministic 50-member rebalance stress
   test would strengthen tasks 143–156 without live infra.
