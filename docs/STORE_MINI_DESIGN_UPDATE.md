# Store mini-store design update

Owner reference image (`workspace/user/files/1000040834_0_pb0g.png`): all stores use the same design, only paint colour differs.

- Single room, wide open front, cream walls, coloured corner pillars with base blocks, grey base slab.
- Striped (colour/white) sloped awning with scalloped front edge.
- Big coloured sign board above the roof with cached canvas texture: shopping-cart glyph + store name (first word white, last word yellow). Labels come from scene logic message: STORE, SELL STORE, DECOR STORE.
- Wood counter across the open front, keeper NPC behind it, cash register, goods crates, left-wall shelves with colourful boxes, warm interior + ceiling light.
- Hanging "Open" sign on a bracket at the right pillar (canvas texture quad).
- Palettes: STORE red (#dc2626), SELL STORE green (#16a34a), DECOR STORE pink/purple (#db2777 / #a855f7).
- Runtime-only (`apps/android/www/index.html` `drawStoreRoom` + `storeSignTexture`/`drawBoards` store quads): published FarmVerse scene needs no republish. Collision unchanged (solid object AABB, buy at counter).
- Perf: static merged geometry; headless static tris 104,088 (was 104,016, +72). Sign textures cached (4 textures), 2 extra quad draws per visible store.
- Verified: `check-app-undeclared` OK; perf-headless launch pass (startGame true, 902 objects). Device visual/FPS test still needed.
