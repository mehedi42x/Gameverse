# Parkour invisible objects fix (2026-12-17, stamp parkour-v12)

Owner report: "Kono object dakha e jai na" + "some object skipped
for smooth run" message on Parkour Adventure v1.1.0.

## Root cause (headless proof, shipped scene + shipped runtime)

- Scene is fine: 1,802 platforms, 1,944 objects, spawn on stage 1.
- Static geometry used ONE merged GPU buffer with a whole-scene cap
  of 3,000,000 floats = 125,000 triangles. Items were sorted by
  cellX ascending, so the far finish end (cellX -114) built first
  and filled the cap; every later item was dropped with the
  "some objects were skipped" toast.
- Measured before: staticTris exactly 125,000, 158 of 272 ranges
  with count 0 -- including ALL spawn ranges -- chunksDrawn 0.
  That is exactly "no object visible" at spawn.
- Parkour v1.1 needs 287,754 static triangles, so raising the cap
  a little would only move the cliff; quality must not drop.

## Fix (app engine, no scene change needed)

- Per-spatial-cell GPU buffers (32 m cells): no whole-scene cap,
  nothing skipped, full detail kept.
- Cells build spawn-first and finished cells draw progressively
  while the rest stream in (~8 ms/frame budget kept), so the world
  is visible immediately instead of after the whole map builds.
- Frustum + distance culling per cell unchanged; only visible
  cells draw (13 chunks at spawn in headless proof).

## Verified headless (sandbox CPU inflated, not device FPS)

- Parkour: ranges 272, zero-count ranges 0, staticTris 287,754,
  spawn ranges all non-empty, chunksDrawn 13, partial first frame
  already has 4 spawn-area ranges / 5,244 tris.
- FarmVerse regression: ranges 16, zero 0, chunksDrawn 12.
- check-parkour-adventure (new chunk-cap guards),
  check-app-undeclared, check-control-icons, check-store-copy,
  check-plant-id-fix pass.

## Ship

Upload index.html + stamp-needle scripts + manifest/README + this
doc, wait APK asset, stamp `2026-12-17 parkour-v12`, publish
Parkour Adventure v1.1.1 (same scene) so phones re-enter on the
fixed build. Phone test: objects visible at spawn immediately,
no "skipped" toast, stage 1 ghost frames/rails, FPS.
