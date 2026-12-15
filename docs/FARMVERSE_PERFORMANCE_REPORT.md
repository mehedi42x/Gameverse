# FarmVerse Performance Report — High Graphics Preservation

Date: 2026-12-15. Scope: GameVerse Android runtime renderer
(`apps/android/www/index.html`, raw WebGL). Rule honoured throughout:
**lag is never fixed by switching to Low or removing detail.** High
remains the default and the visual target; the player may still choose
Low manually in settings.

## Root causes found

1. **All geometry was regenerated on the CPU every frame** — every
   platform, object, crop and the hero character — then re-uploaded
   to the GPU as one dynamic buffer. FarmVerse drew ~50k triangles,
   so ~4.8 MB of vertex data was rebuilt and re-uploaded per frame.
2. Primitive builders allocated thousands of temporary arrays/closures
   per frame (character + crops), causing GC hitches.
3. Depth range was near 0.1 / far 420 regardless of fog, wasting
   depth-buffer precision → distant Z-fighting/flicker. Thin path
   platforms were coplanar with the ground.
4. Procedural texture patterns had no distance filtering (no mip
   equivalent), so distant grass/brick/checker shimmered.
5. Auto-quality silently dropped High → Low. **Removed.**
6. Physics used variable frame dt (pacing jitter on 90/120 Hz screens).

## What was implemented

- **Static geometry batching:** static platforms/objects/finish are
  merged once per scene (cache key = game id + version + scene hash)
  into 32-unit grid-chunk GPU buffers at **full detail**. Per frame
  only chunk visibility tests run.
- **Frustum + distance culling:** Gribb–Hartmann planes from the MVP;
  chunks tested as bounding spheres. Sky Parkour: 398 chunks total,
  9 drawn from spawn.
- **Animated-object grouping:** translation-only animated objects
  (bob/move/bounce — FarmVerse's 48 bobbing flowers, moving clouds)
  sharing animation parameters merge into one cached buffer per group,
  drawn with a `uOffset` uniform. No per-frame regeneration.
- **Farm crop cache:** soil/crop geometry rebuilds only when a plot
  state, watering, or growth stage changes.
- **Zero-allocation dynamic writer:** hero/animated geometry writes
  into a preallocated `Float32Array` (`bufferSubData`, capacity
  reused); primitive builders rewritten scalar (same geometry/shading).
- **Flicker fixes:** tight depth range (near 0.2, far = fog + 50,
  capped 420), `LEQUAL`, polygon offset for static vs dynamic decals,
  thin path platforms lifted 3 cm proud of the ground, and a
  mip-like pattern-contrast fade in the fragment shader (depth +
  `fwidth` derivative when `OES_standard_derivatives` is available).
- **LOD with hysteresis:** dynamic objects keep maximum detail within
  ~26 units, step to 0.75× segments beyond 34, 0.55× beyond 72, with
  separate enter/exit thresholds so nothing pops. Hero always full
  detail; static geometry always built full detail.
- **Adaptive performance within High:** sustained FPS < 28 trims only
  pixel ratio (×0.9, then ×0.82) and view distance (×0.88, then
  ×0.78) inside the High preset — same models, textures, detail —
  and restores them when FPS > 50. It never switches to Low.
- **Frame pacing:** fixed 60 Hz physics accumulator (max 4 steps,
  backlog dropped), camera smoothing on clamped frame dt.
- **Instrumentation:** settings Performance row now shows
  FPS · draw calls · triangles (`window.__gvFps/__gvDrawCalls/__gvTris`).

## Benchmarks (headless Node, fake GL — CPU generation cost only)

Measured with a DOM/GL-stub harness loading the real app script and
both real scenes. This measures CPU geometry generation, draw calls
and upload bytes; it is **not** a device GPU/FPS measurement.

| Metric | FarmVerse before | FarmVerse after | Sky Parkour after |
|---|---|---|---|
| Triangles drawn/frame | ~50,144 (all regenerated) | 50,144 (same detail) | 7,162 |
| Static triangles cached | 0 | 31,834 in 10 chunks (7 drawn) | 16,836 in 398 chunks (9 drawn) |
| Dynamic triangles/frame | ~50,144 | 9,192 | 6,730 (hero) |
| Vertex upload/frame | ~4.81 MB | ~0.88 MB | ~0.65 MB |
| Draw calls/frame | 1 (one huge dynamic buffer) | 11 | 10 |
| CPU frame generation | ~8.7 ms (underestimate*) | ~2.2 ms | ~4.1 ms |
| One-time static build | — | ~100 ms at scene load | ~50–70 ms at scene load |

\* The "before" CPU figure replays the old generation path with the
new scalar builders, so the real old cost (allocating builders) was
higher. Upload-byte and triangle figures are exact counts.

## Visual quality verification

- Same geometry, segment counts (nearby), procedural textures, fog,
  colours and character model as before; static detail is built at
  `lodScale = 1` always.
- Only intended visual changes: distant texture patterns fade
  smoothly instead of shimmering (mip-like), path platforms sit 3 cm
  proud (invisible, kills Z-fighting), far dynamic objects use fewer
  segments beyond 34 units with hysteresis.
- Verified headlessly: both scenes load, all generated vertices
  finite, JS syntax + element-id audit clean, adaptive levels keep
  `quality = "high"`.

## Honest limitations

- **No real-device test yet.** 60 FPS on capable devices / stable
  30 FPS minimum are targets, not proven claims. Needs Mehedi's phone
  (and ideally low/mid/high devices) with the settings Performance
  row (FPS · calls · tris) read out in FarmVerse.
- Static cache build adds a one-time ~50–100 ms hitch on first frame
  of a scene (desktop Node timing; phone will differ). It happens at
  game entry, not during gameplay.
- The hero character is still ~6.7k triangles regenerated per frame
  (animated pose). A skinned/bone-matrix character would cut this
  further; not done here to avoid changing the protected character.
- No shadow maps exist in this renderer (blob shadow only), so
  "shadow cascade" optimisation does not apply; lighting is baked
  per-face shading, unchanged.
- If a device cannot sustain the target even after adaptive trims,
  the honest report is the FPS readout — graphics are not secretly
  lowered beyond the documented pixel-ratio/view-distance steps.
