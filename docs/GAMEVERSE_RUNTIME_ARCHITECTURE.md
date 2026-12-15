# GameVerse Runtime Architecture

Date: 2026-12-15. The Android app is one APK with a shared runtime
(`apps/android/www/index.html`, Capacitor shell). Games are
downloadable scene packages executed locally; the server (single
backend `gameverse-api`) is authoritative for auth, economy,
publishing and cloud saves. Website = account/developer/publishing;
Studio and Admin are separate webpages; gameplay only in the APK.

## Runtime systems

- **Launcher / package manager**: download with progress, pause/resume
  (Range), SHA-256 verify, atomic install, update/rollback, offline
  launch, storage management. Packages served from R2 via the API.
- **Renderer**: raw WebGL1, one shader program, procedural textures,
  static chunk batching + frustum/distance culling, animated-group
  caching, zero-allocation dynamic writer, LOD with hysteresis,
  PBR-lite lighting (hemisphere + directional + specular + emissive),
  sky-gradient fog, tight depth range (anti-flicker).
- **Quality profiles**: Low / High (default) / Ultra — explicit
  player choice, never auto-downgraded; adaptive pixel-ratio/view
  trims inside High/Ultra only.
- **Physics**: fixed 60 Hz accumulator (max 4 steps), AABB collision,
  spatial-hash broadphase for platforms/solid objects (identical
  results to full scan), protected Boy/Girl movement/animation and
  engine-controlled controls (joystick/jump/camera/chat/settings)
  that scenes cannot override.
- **Scene format v4**: platforms, objects (13+ types), textures,
  animation, logic (collect/damage/heal/win/lose/teleport/message),
  triggers, rules, sky, farming contract. Backend-validated;
  protected character/control fields are rejected.
- **Profiler**: settings toggle overlay — FPS/refresh, frame/CPU/
  physics/draw ms, calls, tris, chunk culling, GPU buffer estimate,
  warnings. Device capability detection in settings.
- **Robustness**: WebGL context-loss recovery (rebuild shaders/
  buffers), visibility/pagehide lifecycle pause + save, splash
  failsafe, fetch timeouts.
- **Economy**: GV Coin global + per-game G Coin, immutable ledger,
  server-side only; real-money payments not enabled.

## Not yet implemented (honest)

Live multiplayer/voice (Durable Objects/SFU), WebGPU backend, shadow
maps, image textures/PBR maps, developer script sandbox (logic is
data-only), background downloads, signed release APK, email/payment
providers. See `GAMEVERSE_ENGINE_UPGRADE_PROGRESS.md`.
