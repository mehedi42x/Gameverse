# engine/camera

Status: **implemented (Phase 2 core)** — source in `src/index.ts`, unit tests in `test/` where applicable. Run from repo root: `node --test engine/camera/test/*.test.ts` (renderer has no Node test; it needs a WebGL2 context).

Implemented: `PerspectiveCamera` (view/projection/view-projection matrices) and `ThirdPersonCamera` (orbit yaw/pitch with clamping, zoom limits, smoothed follow).

Pending: Collision-aware camera boom, FOV effects, cutscene cameras.
