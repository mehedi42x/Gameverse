# engine/physics

Status: **implemented (Phase 2 core)** — source in `src/index.ts`, unit tests in `test/` where applicable. Run from repo root: `node --test engine/physics/test/*.test.ts` (renderer has no Node test; it needs a WebGL2 context).

Implemented: AABB colliders, capsule overlap test, gravity/terminal velocity, axis-separated character-motor stepping with penetration resolution, ground detection. **Rapier integration is still pending** — this is a lightweight deterministic motor for character movement, not a general rigid-body engine, and capsule resolution is approximated with its AABB.

Pending: Rapier (rigid bodies, joints, raycasts, triggers), slopes/steps, moving platforms.
