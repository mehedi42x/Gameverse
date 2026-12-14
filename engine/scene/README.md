# engine/scene

Status: **implemented (Phase 2 core)** — source in `src/index.ts`, unit tests in `test/` where applicable. Run from repo root: `node --test engine/scene/test/*.test.ts` (renderer has no Node test; it needs a WebGL2 context).

Implemented: `SceneNode` hierarchy with position/rotation(Euler)/scale transforms, world matrices/positions, find/traverse, and validated JSON serialize/deserialize (unique ids, finite transforms, size/depth limits).

Pending: Prefab instancing, streaming/LOD, binary scene format.
