# Ops: monitoring, crash reports, backup, monetization gate

Status date: 2026-12-17. Nothing in this document was deployed or
published as part of this increment; code is in the repo only.

## What exists now (code)

| Area | Code | Wired route |
|---|---|---|
| Structured monitoring logs | `backend/api-worker/src/ops.ts` (`logEvent`, `scrubText`) | crash intake emits one JSON log line |
| Health | `ops.ts` `healthSummary` | `GET /api/health` (real `SELECT 1` DB check, rooms binding presence, monetization state) |
| Crash-report intake | `ops.ts` `validateCrashReport` (validate + scrub secrets/PII + bound sizes) | `POST /api/ops/crash-report` → 202 `{accepted:true, stored:false}` |
| Backup manifest/retention | `ops.ts` `buildBackupManifest`, `retentionPlan` (pure planning, deletes nothing) | none (operator tooling boundary) |
| Monetization gate | `backend/api-worker/src/monetization.ts` | `GET /api/ops/monetization` (public status, no config leak) |
| Tests | `backend/api-worker/test/ops-monetization.test.ts` | — |

## Honest limits / blockers

- **No log pipeline or alerting sink is configured.** Structured log
  lines go to Cloudflare Workers logs only. No dashboard, no alert on
  error rate, no uptime monitor, no on-call notification exists yet.
  Configuring one (e.g. Workers Logpush + an alert destination) needs
  the owner's Cloudflare account decisions and is not done here.
- **Crash reports are not stored.** Intake validates/scrubs and logs;
  there is no crash database, deduplication, symbolication, or
  client-side crash capture wired in either app yet. `stored:false`
  in the response says exactly that — do not claim crash reporting
  is complete.
- **No automatic backup runs.** `buildBackupManifest`/`retentionPlan`
  only validate a manifest (name/bytes/sha256) and plan which old
  backups to keep (newest 7 daily + newest of last 4 weeks by
  default). Taking a backup is still a manual operator action, e.g.
  `wrangler d1 export <db> --remote --output backup.sql` plus an R2
  object listing/copy for `gameverse-packages`, then recording
  sha256 + sizes in a manifest. **No restore drill has been run**;
  backup/restore is unproven until an export is restored into a
  scratch D1 and row counts/checksums are compared. Never test
  restore against production data.
- **Health check depth:** DB `SELECT 1` + ROOMS binding presence
  only. It does not prove a Durable Object room accepts sockets, R2
  is reachable, or voice signaling works.

## Monetization: disabled

Real-money purchases and live payouts are **disabled**, fail-closed,
at two layers:

1. `monetization.ts` gate: opens only if `MONETIZATION_ENABLED=true`
   AND `MONETIZATION_OWNER_APPROVED=true` AND `PAYMENT_PROVIDER` is a
   non-empty, non-test provider. Default state (none set):
   `{enabled:false, reason:"disabled_by_default"}`.
2. Existing economy wiring constructs `PaymentService` with a null
   provider, so purchase orders/webhooks return not-configured.

Enabling requires, in order: Mehedi's explicit approval, a verified
payment provider (KYC/tax/payout terms), webhook secret via
`wrangler secret put`, then setting the three vars above. In-game
GV Coin / G Coin (no real money) is unaffected by this gate.

## Room/voice native client abstraction (same increment)

- Native C++ `gv::room::RoomClient`
  (`native/engine/include/gv/room_client.hpp`): protocol-v1 binary
  codec parity with `room.ts`, welcome/join/leave/chat/correction
  policy, snapshot replication with interpolation (≤100 ms
  extrapolation), stale pruning, 20 Hz move + 500 ms chat rate
  mirrors, ping RTT. Transport is an interface; no socket inside.
  Tests: `native/tests/room_client_test.cpp` (CMake
  `gv_room_client_tests`).
- Kotlin `data/room/RoomTransport.kt`: transport boundary +
  `UnavailableRoomTransport` (fail-closed — no WebSocket library is
  bundled in the native host yet). The shipping Capacitor app's room
  client is separate and unaffected.
- Voice transport abstraction already existed and was audited, not
  duplicated: native `gv::session::VoiceSession::Transport`
  (proximity policy, lobby-only, mic starts muted) + Kotlin
  `data/voice/VoiceTransport.kt` (`UnavailableVoiceTransport`,
  signaling over `/api/voice/*`). **Blocker unchanged:** no WebRTC
  stack is bundled in the native host, and TURN/SFU do not exist;
  native voice join fails closed. Capacitor app voice is WebRTC
  mesh, STUN only.
