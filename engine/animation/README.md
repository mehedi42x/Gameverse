# engine/animation

Status: **implemented (Phase 2 core)** — source in `src/index.ts`, unit tests in `test/` where applicable. Run from repo root: `node --test engine/animation/test/*.test.ts` (renderer has no Node test; it needs a WebGL2 context).

Implemented: `AnimationStateMachine` over protected states: transitions validated by shared-types `isValidCharacterTransition`, cross-fade blend weights, `stateFromMotion`, and shortest-valid-path routing (e.g. death -> respawn -> idle). **No animation clips or rigs exist yet** — this produces state + weights for a future clip player.

Pending: Clip playback/skinning, blend trees, IK, animation events.
