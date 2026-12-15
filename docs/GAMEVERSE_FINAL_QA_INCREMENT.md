# GameVerse final QA increment (2026-12-15)

No production deploy, payment, secret, or signing change in this increment.

## Live public-endpoint verification (2026-12-15 ~17:28 Asia/Dhaka)
- `GET https://gameverse-api.vid0.workers.dev/api/health` → 200 `{ok:true,service:"gameverse-api",version:"0.1.0"}`.
- `GET /api/games` → 200, Sky Parkour v3.0.0 + FarmVerse v2.4.0 published.
- FarmVerse `package/latest` → 200, hash `a5f91253…`, `signature:null` (no signing secret set).
- Website `https://gameverse-website.pages.dev/` → 200.
- Room WS route without upgrade → 426 (route live); admin security events unauthenticated → 401.
- **Live build lags local code:** `/api/notifications`, farm state, developer assets, email-captcha status → 404 on live, although they exist locally. Migrations 0016–0019 and the newer Worker code are therefore NOT confirmed live; a production deploy (owner-approved) is required and Workers Builds status should be checked in Cloudflare. Client farm code falls back to cloud save until then.

## Implemented this increment
- Native minimal safe WASM interpreter (`native/sandbox/include/gv/wasm_interpreter.hpp`): i32 subset, fuel/memory/stack/host-call caps, exact `gv.*` allowlist, no WASI, pre-decode rejection. Not spec-complete; typical clang/Rust output (tables/call_indirect/multi-value) is rejected.
- GPU skinning (`native/engine/include/gv/gpu_skinning.hpp`): joint matrices, 48-joint cap, GLSL ES 3.00 shader source + matching CPU reference. Not compiled/drawn on a device yet.
- Farm plot-group purchase server-authoritative (`buy_plot_group`, scene prices 1500/5000/12000/25000, ordered, idempotent, ledgered; migration 0019).
- Remote crop/decor sync `GET /api/player/games/:id/farm/remote` (lobby members only, caller excluded, no balance/inventory leak) + Android polling/rendering with graceful 404/503 handling.
- Push notifications disabled-by-default (`push.ts`, migration 0019 `push_subscriptions`, status endpoint, 503 registration until provider+secret; Android honest disabled UI). No fake send.
- Client/backend contract aligned: `/farm/remote`, `buy_plot_group {group}`, `unlockedGroups` union.

## Verification
- api-worker: 179/179 tests, `tsc` clean.
- Native: ctest 9/9 Debug (ASan/UBSan 9/9 in slice run).
- Android inline scripts: `node --check` pass. Not device-tested.

## Remaining blockers (owner/device/provider)
Production deploy approval + check Workers Builds; apply migrations 0016–0019; Ed25519 secret + client pinning; push/email/captcha providers; TURN/SFU; payments/payouts; release signing; phone + 2-phone + real 50-player tests; GLES/WASM on-device verification; real Boy/Girl rig assets.
