# GameVerse C Language + Security Hardening

## C logic (Studio only)
- All developer game logic is written in **C inside GameVerse Studio**
  (code panel: syntax highlight, templates, Compile/Validate with line errors).
- External assets may be imported: 3D models (glb/gltf/obj/fbx),
  textures (png/jpg/webp), sounds (wav/mp3/ogg) — validated by
  `POST /api/developer/games/:id/clogic/assets/validate`.
  Code/executables (exe/dll/js/c/wasm/zip…) are rejected: logic lives in Studio.
- Honest scope: this is a **safe C subset**, not full ISO C.
  Supported: int/float/void/char types, globals, functions, if/else,
  while/for, return/break/continue, arithmetic/logic/ternary, string
  literals for API calls, `#include "gv.h"`.
  Not supported: pointers, arrays (yet), structs/unions, goto, any other
  preprocessor, file/network/syscalls.
- Pipeline: Studio → `POST .../clogic/compile` (compile + malware scan)
  → deploy embeds `{language:"c", source, program, sourceHash}` in the
  package scene → publish re-scans → app executes bytecode in a sandboxed
  VM (200k step limit, depth 32, capability API only, no eval).
- SDK `gv.h`: gv_message, gv_score/gv_add_score, gv_lives/gv_heal/gv_damage,
  gv_win/gv_lose, gv_teleport, gv_player_x/y/z, gv_time, gv_random,
  gv_play_sound (no-op until audio assets ship), gv_collected, math helpers.
  Events: gv_on_start, gv_on_update(dt), gv_on_collect(id)
  (gv_on_touch/win/lose reserved in header docs).

## Malware / abnormal tracking
- Static scan blocks: banned APIs (system/exec/socket/fopen/malloc/…),
  pointers, non-gv.h includes, infinite loops without exit, hex-escape
  obfuscation, oversized source/functions.
- Every compile/deploy scan is recorded in `code_scans` (migration 0014);
  blocked attempts also write `audit_logs` (`clogic.blocked`).
  Admin: `GET /api/admin/code-scans`, `GET /api/admin/audit`.
- Blocked code cannot deploy; publish re-compiles/re-scans (tamper check).

## Security hardening (this pass)
- CORS: default origin restricted to the website (was `*` with credentials);
  localhost/Capacitor origins kept for the app.
- API security headers on every response: CSP `default-src 'none'`,
  nosniff, frame DENY, referrer no-referrer, permissions-policy, HSTS, CORP.
- Website `public/_headers`: CSP, nosniff, frame DENY, HSTS, etc.
- Request body cap 3MB (413); in-isolate rate limits on auth (30/min/IP)
  and compile/deploy/chat (60/min/IP) → 429. Honest limit: per-isolate,
  not global — enable Cloudflare dashboard rate-limiting/WAF rules too.
- Existing: PBKDF2-HMAC-SHA256 passwords, hashed opaque session tokens,
  login lockout (10 fails/15min), suspended-account block, server-side
  authorization on every owner/admin route, scene/manifest allowlists,
  protected Boy/Girl + controls rejection.
- Packages: SHA-256 content hash verified by app before install;
  optional HMAC signature when `PACKAGE_SIGNING_SECRET` is set
  (`packageSignature()`), not yet enforced client-side.
- Multiplayer anti-cheat: server-authoritative Room DO validates
  sequence, speed/teleport bounds, packet rate; corrections issued.
  Farm economy remains save-based (known limitation, not server-authoritative).

## Honest limits / next
- No Turnstile/captcha, no email verification, no 2FA yet.
- Session token in WS query string (browser limitation) — keep short-lived
  ticket exchange as future work.
- Asset binaries are validated by metadata only; binary upload/storage
  pipeline for models/textures/sounds is not yet wired end-to-end.
- Anti-tamper on a rooted device cannot be absolute; server authority is
  the real protection for multiplayer/economy.
