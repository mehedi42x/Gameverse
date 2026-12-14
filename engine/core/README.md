# engine/core

Status: **implemented (Phase 2 core)** — source in `src/index.ts`, unit tests in `test/` where applicable. Run from repo root: `node --test engine/core/test/*.test.ts` (renderer has no Node test; it needs a WebGL2 context).

Implemented: Vec3/Mat4 math (column-major, WebGL convention) and `GameLoop`, a fixed-timestep loop with spiral-of-death guard and interpolation alpha.

Pending: Job system / task scheduler; SIMD or typed-array vector pools.
