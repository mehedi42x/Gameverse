# engine/ecs

Status: **implemented (Phase 2 core)** — source in `src/index.ts`, unit tests in `test/` where applicable. Run from repo root: `node --test engine/ecs/test/*.test.ts` (renderer has no Node test; it needs a WebGL2 context).

Implemented: `World`: create/destroy entities, add/get/remove named components, multi-component `query`, ordered systems with `update(dt)`.

Pending: Archetype storage, change detection, system scheduling/parallelism; component schemas.
