# Store exact DECOR copy (2026-12-16)

Owner rule: seed STORE and SELL STORE removed as separate designs;
both are exact copies of DECOR STORE. Only paint and board text differ:
STORE red `#dc2626`, SELL STORE green `#16a34a`, DECOR STORE pink
`#db2777` (accent shades follow paint).

Audit found one `drawStoreRoom` builder already, but per-store goods
palettes, keeper colours and scene-message sign labels still differed,
and older published scenes could carry different dimensions. Runtime
`prepareSceneRuntime` now normalizes every shop/market/decorstore to
6.4×5.2×6.4, rotY 0, wood, solid, canonical label/paint; keepers to
0.9×1.8×0.9 at store x, y 0.9, z+1, paint colour. `drawObject` shop
and market share one case with the DECOR goods palette, so room,
striped scalloped awning, counter, shelves, crates, register and Open
sign are identical. Generator paint colours aligned for future scenes.
No FarmVerse republish needed (app runtime normalization).
Build stamp `2026-12-16 store-copy`. Test: `scripts/check-store-copy.mjs`.
