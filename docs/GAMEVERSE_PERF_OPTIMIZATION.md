# GameVerse Performance Optimization (Tasks 1–13)

Date: 2026-12-15. Scope: Android app runtime
(`apps/android/www/index.html`), FarmVerse v2.6.0 + Sky Parkour.
Rules honored: no feature removed, no visible quality reduction,
no auto-Low, resolution/High/Ultra unchanged.

## Measurement honesty

Headless benchmark: `node --expose-gc scripts/perf-headless.mjs 120`
(DOM/WebGL stubs, real FarmVerse scene, moving player). It measures
JS frame CPU, draw calls, DOM writes, heap — **not device FPS/GPU**.
The VM sandbox inflates typed-array write costs heavily (a raw
200k-float write loop takes ~170 ms in the sandbox), so absolute ms
are not phone numbers; before/after ratios and counts are the signal.
Real FPS must be read on device via Settings → Show FPS (new).

## Task 1 — Profile / baseline

Engine: raw WebGL1, single-file JS, Capacitor Android shell.
FarmVerse scene: 902 objects (600 plot, 174 sphere, 46 box, 36 cone,
30 tree, 6 house, 6 sign, 2 npc, shop, market), 15 platforms.

Baseline (headless, after caches built):
- Frame CPU avg 328 ms (sandbox-inflated), phys ~1.8 ms, draw ~324 ms
- Draw calls 15/frame, tris drawn ~188k/frame
  (static 124,296 in 16 chunk buffers, farm cache 62,500,
  dynamic regenerated 11,666)
- DOM writes/frame: text 3, innerHTML 1, style 3
- Top bottlenecks: (1) character+NPC procedural geometry regenerated
  every frame (~11.7k tris), (2) static geometry >3M-float cap so
  ~13k tris of objects were silently dropped at build, (3) farm
  cache whole-map rebuild on any plot change + whole-buffer draw,
  (4) HUD DOM writes every physics step, (5) per-frame full scans
  (902 objects: boards regex, asset scan, logic scan, string
  toLowerCase classification).

## Tasks 2–13 — what changed

2. Per-frame allocations: matrix/frustum/snap/keep objects pooled;
   spatial-query + nearby arrays reused; HUD elements cached with
   change-only writes (DOM text 3→0.17/frame, innerHTML 1→0);
   trig tables + ring-point reuse in sphere/cylinder/cone builders
   (identical vertices); single reused character transform object;
   precomputed per-object flags/lists (static/animated/keeper/
   logic/boards/assets) at scene load; audio music constants hoisted.
3. Pooling: render-state ping-pong pool, geometry writer buffers,
   nameplate elements already pooled; NPC/enemy geometry cached
   once on GPU (below) instead of rebuilt.
4. Rendering/batching: **single merged static mesh** — all static
   platforms/objects/finish generated once into one typed array,
   uploaded once to one GPU buffer, JS copy freed. Spatial ranges
   inside the buffer are frustum+distance culled; when ≥85% visible
   it is one draw call. NPC/enemy figures built once into GPU
   buffers, rotated via shader uniform (uRot/uPivot) — zero CPU
   regeneration. Farm geometry in per-area chunk buffers
   (half-land chunks, 50 plots each + decor): planting one plot
   rebuilds only that chunk (verified: only `land0_0` rebuilt),
   far/behind-camera chunks culled.
5. Culling: static ranges, farm chunks (distance+frustum), dynamic
   objects, remotes, boards, checkpoints — all distance/frustum
   culled. Sky Parkour: 398 static ranges, 9 drawn.
6. Textures/images: in-game textures are procedural (shader), no
   image textures. UI icons: back/leave/lie/sit PNG 333 KB total →
   WebP 41 KB, same dimensions. Hero images already WebP.
7. Logic/algorithms: spatial hash already used for collision;
   logic scan now only logic-bearing objects with scalar overlap;
   classification precomputed; UI scans at 12.5 Hz (existing);
   movement fixed-timestep 60 Hz with interpolation (existing).
8. Physics/animation: fixed timestep (existing); solid-object AABB
   inlined (no per-candidate allocation); remote character LOD by
   distance (own character full detail).
9. Audio: already capped (14 voices, per-name rate limit, distance
   cull, shared noise buffer, procedural — no files). Music
   scheduler arrays hoisted to constants.
10. UI/text: HUD change-only writes (above); farm HUD already
    cached; nameplates change-only (existing).
11. Mobile settings: High default/Ultra explicit, never auto-Low
    (existing, preserved); resolution unchanged. **New: Settings →
    Show FPS toggle; realtime FPS pill beside the settings icon,
    updated 4×/sec from real frame times, persisted.**
12. Build size/loading: www 3.6 MB → 3.3 MB (icons + stray JSON
    removed). Static/farm geometry JS copies freed after GPU upload
    (one copy in GPU RAM, none duplicated in JS heap). Geometry
    reduction where invisible: 0.62 m spheres seg14→10, cylinder
    caps disc instead of flattened spheres — static tris
    137,484 generated → 105,036, now under the safety cap so
    **nothing is dropped** (previously ~13k tris silently missing).
13. Final test: headless FarmVerse + Sky Parkour launch/frames pass,
    `scripts/check-app-undeclared.mjs` OK. Device test still needed
    (owner phone, Show FPS on).

## Before / after (headless, FarmVerse, moving player)

| Metric | Before | After |
|---|---|---|
| Frame CPU avg (sandbox) | 328 ms | 175 ms |
| Dynamic tris regenerated/frame | 11,666 | 6,718 (hero only) |
| Static tris (complete, none dropped) | 124,296 drawn of 137,484 | 105,036 |
| Tris drawn/frame | ~188k | ~152k |
| Draw calls/frame | 15 | ~16–21 (more, smaller culled chunks) |
| DOM text writes/frame | 3 | 0.17 |
| DOM innerHTML/frame | 1 | 0 |
| Heap delta over 120 frames | — | ~+0.1 MB |
| Plant one plot | whole farm rebuild (62.5k tris) | one chunk (~1/12) |
| www bundle | 3.6 MB | 3.3 MB |

Draw calls rose slightly because culled chunks replace whole-buffer
draws; GPU vertex/fragment work fell. On-device FPS is the deciding
metric — read it with Show FPS.

## Remaining / further ideas

- Hero character (6.7k tris) still regenerates per frame; part-level
  caching or a skinned mesh is the next big CPU win.
- Farm chunk tris total 126k across chunks (all plots now included);
  culled per chunk, but locked-plot sign/weeds geometry could merge
  into static.
- Fragment cost: procedural texture shader + overdraw on low-end
  GPUs; measure on device before touching quality.
- Signed release build (R8/minify) still needs owner signing keys;
  debug APK is unminified.
