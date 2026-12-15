# GameVerse Engine Performance Baseline

Date: 2026-12-15. Scope: shared Android runtime renderer/physics in
`apps/android/www/index.html` (raw WebGL1, no dependencies), measured
**before** this engine upgrade increment, after the FarmVerse
optimization (see `FARMVERSE_PERFORMANCE_REPORT.md`).

## Architecture audit (Task 001)

- Renderer: single raw-WebGL program, one vertex format
  (pos3 + color4 + texId1 = 32 B/vertex), procedural fragment-shader
  textures (no image textures), baked per-face shading, blob shadow
  (no shadow maps), fog + tight depth range.
- Scene: static geometry batched once into 32-unit grid chunks,
  frustum + distance culling; animated groups cached; dynamic writer
  preallocated (`bufferSubData`).
- Physics: fixed 60 Hz accumulator, AABB platform/object collision,
  but broadphase was a **full scan** of all platforms per step
  (Sky Parkour: 1,400) plus all objects for solid checks.
- Quality: Low/High only; adaptive trims inside High.
- No device-capability detection, no profiler beyond FPS/calls/tris,
  no WebGL context-loss handling, no visibility lifecycle handling.

## Baseline measurements (headless Node, fake GL, real scenes)

CPU geometry/draw statistics only — **not** device GPU/FPS proof.

| Metric | Sky Parkour | FarmVerse |
|---|---|---|
| Platforms / objects | 1,400 / 0 | 9 / 128 |
| Triangles drawn/frame | 7,162 | 50,144 |
| Draw calls/frame | 10 | 11 |
| Static tris cached | 16,836 (398 chunks, 9 drawn) | 31,834 (10 chunks, 7 drawn) |
| Dynamic tris/frame | 6,730 (hero) | 9,192 |
| Vertex upload/frame | ~0.65 MB | ~0.88 MB |
| `nearby(40)` broadphase | 33.1 µs/call (full 1,400 scan) | 0.4 µs/call (9 platforms) |

## Bottlenecks (Task 003)

1. Physics broadphase O(n) per step on large scenes (1,400-platform
   scan at 60 Hz, plus object scan).
2. No visibility into device GPU/refresh/memory → quality decisions
   were blind.
3. Context loss (GPU reset, backgrounding on some Android WebViews)
   would leave a frozen/black canvas with no recovery.
4. Flat baked lighting only; no specular/emissive/sky gradient.
5. Hero character ~6.7k dynamic tris/frame (animated pose) — known,
   unchanged to protect the character system.

Targets (not guarantees): 60 FPS capable devices, stable 30 FPS
minimum where hardware permits; 16.7/33.3 ms frame budgets.
