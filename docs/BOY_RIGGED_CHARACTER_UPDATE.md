# Boy rigged character update (2026-12-16)

Owner supplied `anime_character_finger_rigged_static_1_ym5a.bin`
(GLB 2.0, 4.14 MB). Safe inspection (parse only, nothing executed):
1 skinned mesh, 3,782 verts / 4,944 tris, 53 Mixamo-style joints with
full finger rig, 2048 base-color/normal/ORM textures, height
normalized to 1.0, **zero animation clips**, Tripo3D node/material
names, **no license file — check Tripo3D plan terms before commercial
release** (same open item as the Girl model).

## Integration

- `scripts/build-boy-rigged.py` converts offline to
  `apps/android/www/assets/boy-rigged.bin` (+ `.gvchar`, 404 KB) and
  `boy-rigged.webp` (base color 1024, 77 KB; normal/ORM dropped).
- Static source has no clips, so idle/walk/run/sit/prone/crawl are
  retargeted offline from the shipped Girl clips: both models share
  the normalized bind space with near-identical joint world positions,
  so Girl world-space rotation deltas are applied to mapped Boy bind
  rotations; hip translation delta carried over. Jump = idle+sit pose
  blend in air (no jump clip), run resumes on landing — same as Girl.
- Runtime rig path generalized (`makeRig`/`loadRig`/`queueRigged`/
  `drawRigged`): Girl 71 joints and Boy 53 joints share GPU bone-texture
  skinning (width per rig) with CPU-skin fallback, pooled queues,
  held farm item at the rigged right hand, remote Boy/Girl both rigged.
- Fallback: if asset/texture/shader fails, procedural Boy/Girl draws,
  gameplay never breaks. Build stamp `2026-12-16 boy-rigged`.
  Diagnostics: `window.__boyRigState` / `window.__girlRigState`.

## Verified locally

- Bind-pose skin identity error 0.0; retargeted pose joint positions
  sane (hands down idle/walk, feet alternate, sit hips lower).
- `scripts/test-girl-rigged.mjs` now covers both rigs: idle/walk/run/
  jump/sit/sit-move/lie/crawl/blends finite, hand near player.
- check-app-undeclared, animation-speed, fps-spikes, farm-plant-unlock,
  game-actions, store-copy, control-icons, plant-id-fix,
  unlock-oneside, character-winding, decor-inventory,
  farmverse-compat 51/51 — pass.
- Device appearance/FPS not yet confirmed by owner.

## Ship

Upload `apps/android/www/index.html`,
`apps/android/www/assets/boy-rigged.{bin,gvchar,webp}`,
`scripts/build-boy-rigged.py`, `scripts/test-girl-rigged.mjs` and the
stamp-needle test scripts; wait APK asset, stamp `boy-rigged`.
FarmVerse republish not needed (app-only). Phone test: Boy select →
new model, walk/run/jump/sit/crawl, held item in hand, remote Boy,
FPS unchanged.
