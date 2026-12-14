# packages/game-runtime

Status: **core implemented and tested** (Phase 5).

Implemented:
- Load a `.gvpkg` through `game-package` `parsePackage` — tampered, invalid or
  protected-asset packages are rejected before any scene exists.
- Build the entry scene (validated `deserializeScene`), read spawn point and
  block colliders, spawn the protected Boy/Girl `CharacterController`.
- Fixed-timestep loop (60 Hz) stepping the character from input intents,
  pause/resume/dispose lifecycle.
- HUD state model: health, score, messages, room-chat state (validated).
- Crash recovery: session snapshot serialize/restore (game + character checked).
- Update check via `isNewerVersion`.
- Download manager state machine (queued/downloading/paused/verifying/
  installed/failed) with asset-manager download planning, per-asset resume
  offsets, retry-without-restart and progress.

Pending (not faked):
- Rendering the scene (WebGL2 renderer exists in `engine/renderer`, not yet
  wired to a canvas/Android surface here).
- Real sandbox isolation for developer scripts (Worker/iframe) and SDK host
  wiring; scripts are statically validated by the package gate but not run.
- Multiplayer connection, proximity voice and live chat transport (Phases 6–7).
- Boy/Girl 3D models/rigs/animation clips (Phase 2 remainder).
