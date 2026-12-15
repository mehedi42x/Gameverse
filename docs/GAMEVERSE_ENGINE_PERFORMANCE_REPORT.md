# GameVerse Engine Performance Report — Upgrade Increment

Date: 2026-12-15. Builds on the FarmVerse optimization; shared-engine
changes only, benefiting every game. **High/Ultra quality is never
auto-downgraded**; adaptive performance only trims pixel ratio / view
distance inside the player's chosen profile.

## Implemented

1. **Quality profiles High/Ultra** (Low kept as explicit player
   choice): High = DPR cap 2, draw distance 230, fog near 60, hero
   segments 1.0×, LOD distance 1.0×. Ultra = DPR cap 3, draw
   distance 330, fog near 85, hero segments 1.35×, LOD distance
   1.45×. Default High; profile only changes when the player picks it
   in settings (adaptive trims reset on manual change).
2. **Device capability detection**: WebGL version, unmasked
   renderer/vendor (debug extension when available), max texture
   size, anisotropic/derivatives/ASTC/ETC2 support, reported device
   memory, core count, DPR, and a measured display-refresh estimate.
   Shown in settings → Device.
3. **Runtime profiler overlay** (settings toggle): profile, FPS /
   refresh estimate, frame ms, CPU ms, physics ms, draw ms, draw
   calls, triangles, chunks drawn/culled, GPU buffer estimate, JS
   heap when available, and warnings (calls > 60, tris > 150k,
   frame > 33 ms, physics > 4 ms).
4. **WebGL context loss/restore**: `preventDefault` on loss, pause +
   save, full shader/buffer/static-cache rebuild on restore, user
   toast either way.
5. **Lifecycle**: `visibilitychange` pauses simulation and saves;
   resume resets timers (no dt spike) and resizes; `pagehide` saves
   progress + settings.
6. **Collision broadphase spatial hash** (16-unit cells, oversized
   items always checked, animated-solid bounds include animation
   amplitude). Candidates are index-sorted and passed through the
   exact same centre-distance filter, so results and collision order
   are identical to the old full scan. Small scenes (<128 platforms /
   <64 solids) keep the plain scan, which is faster there.
7. **PBR-lite lighting** in the existing shader: hemisphere ambient,
   directional diffuse, Blinn specular with per-texture roughness
   (metal/water/coin/star glossier), emissive lava + pulsing
   coin/star, sky-gradient fog. Normals from screen-space
   derivatives; baked shading preserved so the look stays familiar,
   just richer. No new draw calls, no texture files.

## Benchmarks (headless Node, fake GL, real scenes)

| Metric | Before | After |
|---|---|---|
| Parkour `nearby(40)` | 33.1 µs/call (1,400 scan) | 8.5 µs/call (hash, ~10 candidates) |
| Parkour nearby equivalence | — | identical index sets, radii 12/40, all sampled positions |
| FarmVerse `nearby(40)` | 0.4 µs/call | 0.4 µs/call (scan kept, 9 platforms) |
| Parkour draw calls / tris | 10 / 7,162 | 10 / 7,162 (High) |
| FarmVerse draw calls / tris | 11 / 50,144 | 11 / 50,144 (High) |
| Physics step (sim) | — | ~0.2 ms Parkour, ~0.9 ms FarmVerse (EMA, shared-CPU sandbox) |

Headless simulation verified: both games boot and run frames,
profiler overlay renders, Ultra applies (3360×1890 canvas at DPR
2.625, draw distance 330), context loss → restore rebuilds program,
visibility pause freezes physics, shader contains lighting/emissive/
sky-gradient code. JS syntax + element-id audit clean
(138 ids, 108 refs, 0 missing).

## Honest limitations

- **No real-device/GPU test.** FPS targets (60 capable / 30 minimum)
  remain targets. Needs Mehedi's phone (ideally low/mid/high) with
  the profiler overlay read out in both games, High and Ultra.
- Renderer is WebGL1 (`getContext("webgl")`); WebGPU is not
  implemented or claimed. ASTC/ETC2 are *detected*, not used —
  textures are procedural, so compression does not apply yet.
- No shadow maps, no true PBR maps (normal/metallic/roughness
  textures), no occlusion culling beyond frustum+distance, no GPU
  instancing API use (batching/grouping already covers repeats).
- Lighting needs `OES_standard_derivatives`; without it the shader
  falls back to the previous baked look (emissive/fog gradient still
  apply).
- Ultra at DPR cap 3 is heavy on some GPUs; it is an explicit player
  choice and adaptive trims still protect frame rate inside it.
