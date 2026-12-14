# engine/character

Status: **implemented (Phase 2 core)** — source in `src/index.ts`, unit tests in `test/` where applicable. Run from repo root: `node --test engine/character/test/*.test.ts` (renderer has no Node test; it needs a WebGL2 context).

Implemented: Protected Boy/Girl definitions (exactly two, `Object.freeze`d; walk/run speeds from shared-types `PLATFORM`) and `CharacterController`: camera-relative movement, crouch/run speeds, grounded jump (no double jump), death/respawn, facing yaw. Developers cannot change speeds/capsule through this API. **No Boy/Girl 3D models, skeletons/rigs, textures or animation clips exist yet.**

Pending: Boy/Girl models + rigs + clips, swimming/climbing controllers, network prediction/reconciliation.
