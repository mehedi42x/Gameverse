# GameVerse — Master Task List

Rule: a task is only checked when implemented **and** tested. Unchecked = not done,
even if a folder or document exists. Code is pushed to
https://github.com/mehedi42x/Gameverse after each verified phase.

## Phase 1 — Foundation
- [x] Inspect environment (Node 24, npm, git; no Java/Android SDK yet) and GitHub repo (empty)
- [x] Monorepo structure (apps / engine / packages / backend / database / docs)
- [x] Shared types + validation (`packages/shared-types`) with unit tests
- [x] D1 schema migration with all platform entities (`database/migrations/0001_init.sql`)
- [x] API Worker foundation: register, login, logout, session, profile,
      enable-developer, character selection, game create/list (D1-backed)
- [x] Password hashing (PBKDF2-HMAC-SHA256 via WebCrypto) + hashed session tokens, unit tested
- [x] Website shell (React + Vite): home, games, login, register, dashboard,
      developer, download, help, privacy, terms, community guidelines — no web gameplay
- [x] CI workflow (typecheck + unit tests + website build)
- [x] Architecture / API / security / deployment docs, known-limitations list
- [ ] Email verification + password reset (needs email provider credentials)
- [ ] Turnstile on register/login (needs Cloudflare keys)
- [ ] Real Cloudflare resources created (D1/R2/Queues/Pages) — needs Cloudflare account access

## Phase 2 — Custom Engine
- [x] ECS, scene graph + JSON serialization, camera, input (27 engine tests pass)
- [x] WebGL2 renderer (lit boxes from scene graph; textures/glTF/shadows pending, not yet run on a real GPU)
- [x] Physics core (AABB/capsule, gravity, ground) + protected character controller
- [ ] Rapier physics integration (rigid bodies, raycasts, triggers, slopes)
- [x] Animation state machine with blending (idle/walk/run/jump/fall/land/crouch/swim/climb/death/respawn transitions)
- [ ] Boy/Girl 3D models, skeletons/rigs, textures, animation clips, skinning
- [x] Audio proximity gain/mixer core (HRTF pending)
- [ ] Asset manager (Phase 4)

## Phase 3 — Developer Studio
- [x] Developer dashboard basics on website (published/draft counts, plays, create draft)
- [x] Editor core: hierarchy, inspector allowlist, transform tools + snapping, undo/redo, asset browser, lighting/settings validation (30 Phase 3 tests pass)
- [ ] Visual 3D viewport UI, drag gizmos, terrain sculpting, wiring editor into website portal
- [x] Game SDK: capability-based permissions, protected ops always denied, script validator
- [ ] Real script sandbox isolation (Worker/iframe) in Android runtime (Phase 5)
- [x] Scene/project serialization format with load-time re-validation

## Phase 4 — Game Publishing
- [x] Versioned .gvpkg package format + validator (hashes, protected-path/script/tamper rejection; 35 Phase 4 tests pass)
- [x] Asset manager (dedupe, download/resume planning, LRU cache)
- [x] Upload service + queue validation + publish/supersede/rollback/takedown state machine (code + tests)
- [ ] Live R2/Queue/D1 deployment (needs Cloudflare credentials), resumable multipart upload
- [x] Game discovery API (published games only, Phase 1)

## Phase 5 — Android Application
- [x] Capacitor project config (com.gameverse.app), AndroidManifest (internet/mic/deep-link), MainActivity, secure token storage interface, mic-permission gate, lifecycle pause/resume
- [x] Screen router + auth guards (splash/login/register/home/discovery/details/library/profile/friends/notifications/settings/voice/privacy/character-select/game)
- [x] Game runtime: package load+validate, protected character spawn, fixed-step loop, HUD/chat state, crash snapshot, download state machine with resume (14 Phase 5 tests pass)
- [ ] Real app UI screens + canvas bundle, launcher icon/splash art
- [ ] Debug APK build (needs JDK 17 + Android SDK; commands in apps/android/README.md)

## Phase 6 — Multiplayer
- [x] Room Durable Object code (WebSocket hibernation wrapper, membership, reconnect, heartbeat, 50 cap)
- [x] Server-authoritative movement (server integrates inputs, speed/teleport checks, kick threshold)
- [x] Interpolation/reconciliation, JSON + binary protocol, chat relay + rate limit, signed join tickets
- [x] Logic load simulation 10/25/50 players (22 Phase 6 tests pass; 50p: 1000 inputs/s, 0 violations)
- [ ] Live Cloudflare deployment + real 50-player load test (claim unproven until then), binary transport wiring, server map collision

## Phase 7 — Communication
- [x] Room text chat safety pipeline (validation, rate limit, profanity/spam/link/personal-info filter, block/report, restricted mode)
- [x] Proximity voice logic (20-unit hearing, subscribe <18 / unsubscribe >22 hysteresis, volume bands, nearest-12 cap, blocked/muted exclusion; 17 Phase 7 tests pass)
- [x] Voice safety logic: mic gate, self/per-player mute, push-to-talk, block, authorization checks, SFU secret never sent to clients
- [ ] Live Cloudflare Realtime SFU + real WebRTC audio (needs SFU credentials + Android wiring)

## Phase 8 — Security & Admin
- [x] Admin service + API (reports, game review approve/reject, stats, audit logs, feature flags; server-side role checks)
- [x] Moderation actions, suspension with session revocation, game takedown, self/last-admin guards
- [x] Security test suite + logic E2E (15 Phase 8 tests pass)
- [ ] Rendered admin UI, live deployment, human moderation operations

## Phase 9 — Final Testing & Deployment
- [x] Full local verification: all unit/integration/logic-E2E tests, typecheck, website build (see docs/test-report.md)
- [ ] Live integration/E2E on deployed Cloudflare + Android device
- [ ] Cloudflare staging + production deployment, verified end to end (needs owner Cloudflare account)
- [ ] Debug APK (needs JDK 17 + Android SDK), signed release APK/AAB (needs owner signing keystore)
- [x] Final docs, test report, known limitations (docs/)

## GV Economy (add-on, started 2026-12-15)
- [x] Economy DB schema migration 0003 (wallets, immutable ledgers, packages, orders, revenue, payouts, audit, idempotency, fraud, reconciliation)
- [x] Economy core service: GV wallet, developer exchange rate + history, GV->G conversion (atomic, idempotent), direct GV shop purchases, revenue attribution (no double-counting)
- [x] GV Coin payment abstraction: provider interface, webhook HMAC verification, idempotent crediting, refund/chargeback clawback (20 economy tests pass)
- [ ] Live payment provider integration (needs owner approval + provider credentials)
- [x] Developer earnings wallet + payout request flow with admin review states
- [ ] Live payout execution (needs verified provider, KYC/tax, owner approval)
- [x] Website economy panels (wallet, game economy, developer settings/earnings, admin overview)
- [ ] Wire economy panels into website routes + Android app
- [x] Game SDK Economy API (server-verified, scripts cannot mint/modify balances, host confirmation required)
- [x] Economy security tests: concurrency double-spend, duplicate prevention, unauthorized access, reconciliation, rollback

## Hybrid Local Game Runtime (add-on, started 2026-12-15)
- [x] Package manifest contract: `GET /api/games/:id/package/latest` (version, engine/minimum runtime, entry scene, assets, permissions, size, SHA-256 content hash, offline flag, downloadUrl) — see `docs/hybrid-runtime.md`
- [x] Per-version package metadata on developer versions API (`content_hash`, `package_size`, `offline_supported`, `engine_version`)
- [x] Rollback endpoint `POST /api/developer/games/:id/rollback` (owner-only, published/superseded versions only)
- [x] Website dashboard: package info per version (size KB, short hash, offline/online-only, engine version) + Rollback button with confirm for superseded versions (website build verified; live rollback against deployed backend not yet tested)
- [x] Android runtime: manifest check, download, hash verify, versioned install (`games/<id>/versions/<v>/package.json` + `current` pointer, Capacitor Filesystem), local scene execution, localStorage fallback store
- [x] Hybrid runtime docs (`docs/hybrid-runtime.md`): architecture, manifest schema, download/install/update/rollback flow, storage layout, API list, security, honest limitations
- [x] R2-backed package delivery in code (binding `PACKAGES`, bucket `gameverse-packages`, key `games/<id>/<version>/package.json`; deploy/publish/rollback write, download R2 + lazy backfill + D1 fallback) — owner creates bucket + live verify pending
- [ ] Binary assets in packages (models/textures/audio) — today scene JSON only, `assets: []`
- [ ] Developer script execution in a real sandbox — today scripts are not executed (data-only)
- [ ] Live server-authoritative multiplayer (50/room) + proximity voice in the app
- [x] Pause/resume/retry package downloads (Range 206 backend D1+R2, partial bytes in memory; no background service / app-kill persistence yet)
- [x] Cloud saves (migration 0007, GET/PUT save API 64KB + 409 optimistic version, app checkpoint save + offline queue + newer-wins restore)
- [x] In-game FPS counter in settings popup + optional auto quality drop (High→Low under sustained 28 FPS)
- [ ] Device testing: rebuilt APK, download/install/update/rollback + offline play verified on a real Android device
