# Decor inventory + blueprint placement (2026-12-16)

Root cause: bought decor went to `farmState.decorInv`, but neither the
bag grid (`bagItems`) nor the Farm Bag panel rendered `decorInv`, and
server-owned stock (`st.decorations.owned`) was never merged into the
bag — so purchases looked lost. They were only visible in DECOR STORE.

Fix: decor in bag upper row + Farm Bag Decorations section with Place;
server owned stock merged (max, no double count). Select in bag ->
blueprint ghost 2.4m in front (cyan valid / red invalid: plot, occupied,
not own land), footprint frame + silhouette, rotate ↻ 45°, ✓ Place
confirms at ghost spot/rotation, ✕ cancels back to bag (count only
deducted on place). Removed placed decor returns to bag as before.
Build stamp: 2026-12-16 decor-blueprint. Device test pending.
