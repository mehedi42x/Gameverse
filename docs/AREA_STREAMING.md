# Area streaming (2026-12-17, build area-stream)

Owner order: resources load for a specific area around the character.

- Generic engine, all games: static geometry is grouped into 32 m
  spatial cells (CPU item references only). GPU buffers are built
  only for cells within load radius = draw distance + 32 m
  (High: 262 m) around the character, nearest first, ~10 ms/frame
  slices; each slice uploads as a sub-chunk and draws same frame.
- Near area (64 m) always completes first (40 ms hard ANR guard) so
  spawn/landing ground is visible immediately.
- Cells beyond unload radius (load + 64 m hysteresis) have GPU
  buffers deleted; returning rebuilds them. Animated groups stream
  the same way; members draw dynamically until their group buffer
  exists, so nothing is invisible while streaming.
- No whole-scene cap, no skipped objects, full detail/quality kept.

Headless proof (scripts/check-area-stream.mjs, Parkour scene):
first frame ranges drawn > 0; spawn settled 14/272 cells loaded;
teleport to checkpoint 6: 14 cells unloaded, new area 24 cells;
return to spawn: far cells unloaded (40 total), spawn redrawn.
Sandbox CPU is inflated; device FPS/appearance still owner test.
