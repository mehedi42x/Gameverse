# engine/renderer

Status: **implemented (Phase 2 core)** — source in `src/index.ts`, unit tests in `test/` where applicable. Run from repo root: `node --test engine/renderer/test/*.test.ts` (renderer has no Node test; it needs a WebGL2 context).

Implemented: `WebGL2Renderer`: shader compile/link with error reporting, unit-cube mesh buffers, lambert-lit box drawing from a scene graph (`collectSceneBoxes`), resize/clear/dispose, WebGL2 availability guard. Typechecks; not yet run on a real GPU/device in tests.

Pending: Textures/materials, arbitrary meshes (glTF), skeletal rendering, shadows, post-processing, WebGPU renderer.
