# GameVerse Security Audit (Phase 1, Tasks 001-006)

Date: 2026-12-15. Scope: existing repo, no production changes in this pass.
Order note: remaining feasible migration increments were done first
(native LOD/culling/batching/particles + tests, Kotlin CI workflow,
migration-progress correction), then this security phase.

## 001 Discovery / 002 Architecture
Android Capacitor APK (live) + Kotlin Compose scaffold (side-by-side);
C++20 native engine/SDK/sandbox/visual skeleton; TypeScript website+Studio;
single Cloudflare Worker API + Room Durable Object + D1 (migrations
0001-0014) + R2 packages; GV/G Coin economy in same Worker; developer
C/C++/visual logic -> sandboxed bytecode VM in app; proximity voice
WebRTC mesh (STUN only, no SFU/TURN yet).

## 003 Inventory
Auth: PBKDF2-HMAC-SHA256 (100k, Workers cap), opaque session tokens
(SHA-256 hashed in D1, 30d), cookie HttpOnly SameSite=Lax + Bearer,
login lockout 10/15min, password reset single-use tokens, session
list/revoke, change-password revokes other sessions. Authorization:
server-side owner/developer/admin checks. Uploads: scene/package/C-logic
validation + malware scan (code_scans). Secrets: Worker env only
(PAYMENT_WEBHOOK_SECRET, PACKAGE_SIGNING_SECRET optional).

## 004 Threat model / 005 Findings
- HIGH: farm economy save-based, not server-authoritative (known).
- HIGH: no MFA/email verification/Turnstile; credential stuffing risk
  mitigated only by lockout + rate limit.
- MEDIUM: query-string session token was accepted on every route
  (log/history leak) — FIXED this pass: room WS only.
- MEDIUM: cookie-auth mutating requests had no CSRF origin check
  (SameSite=Lax only) — FIXED: origin/Sec-Fetch-Site guard + OPTIONS 403.
- MEDIUM: in-isolate rate limiter unbounded map + per-isolate only —
  prune added; durable/global limiter still pending (dashboard WAF).
- MEDIUM: login timing (missing user skipped PBKDF2) — dummy verify added.
- MEDIUM: malformed stored hash could DoS verify (huge iterations) — capped.
- MEDIUM: package HMAC signing optional/not client-enforced.
- MEDIUM: voice STUN-only, WS token in query (browser limit).
- LOW: no security center/alerts; backup/retention policy undocumented;
  Kotlin app not compiled/device-tested; native GPU renderer pending.
- No Critical found in inspected auth/API paths; SQL is parameterized
  (bind) in inspected Worker code; CORS was already allowlisted with
  credentials (no wildcard).

## 006 Baseline / fixes this pass
Existing: security headers, CSP, body cap 3MB, rate limits, scene
allowlists, protected Boy/Girl, Room DO speed/teleport/sequence checks,
immutable economy ledger design, payments disabled pending approval.
Added: security.ts (CSRF/origin/query-token/rate-prune) + tests,
auth hash guards, login dummy-verify, .clang-tidy, security.yml
(ASan/UBSan, cppcheck, clang-tidy, npm audit gate), CMake sanitizer/
hardening options, LibFuzzer scene target. CI results pending first run.
Progress: docs/GAMEVERSE_SECURITY_PROGRESS.md (001-162 honest).
