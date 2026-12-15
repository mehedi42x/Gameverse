# Girl rigged character update

Owner supplied `cartoon_character_finger_rig_and_animations_2_efou.zip`
(6 GLB files, 28.6 MB uncompressed, no license/readme file inside;
base model generator metadata: Tripo3D, rig/animations exported via
Blender glTF I/O). Rights/license were not in the zip — owner supplied
the asset for the protected Girl character; verify Tripo3D plan terms
before commercial release.

## Inspection (archive never executed)

- 1 skinned mesh, 24,361 verts, 18,541 tris, 71 joints including
  full finger joints (thumb/index/middle/ring/pinky x3 per hand).
- Textures 2048x2048 base color + ORM + normal.
- Clips: idle 15.375s, walk 2.333s, run 1.25s, sit 7.167s,
  shoot, swim, dive, prone_idle 1.25s, crawl_forward 1.042s,
  plus armed/gun variants (rifle prop not used).
- No jump clip in the zip.

## Conversion (`scripts/build-girl-rigged.py`)

Offline conversion to a compact runtime asset, so the APK does not
carry six 4-5 MB GLBs:

- `apps/android/www/assets/girl-rigged.gvchar` (1.14 MB): quantized
  geometry (float pos, int8 normal, uint16 UV, uint8 joints/weights,
  uint16 indices), inverse bind matrices, and idle/walk/run/sit/
  prone/crawl clips sampled at 15 fps, int16 TRS. Forward root
  motion stripped (game physics moves the character).
- `apps/android/www/assets/girl-rigged.webp` (162 KB): base color
  downscaled 2048 -> 1024. Normal/ORM maps dropped to keep the
  mobile fragment shader cheap; diffuse + hemisphere lighting only.

## Runtime (`apps/android/www/index.html`)

- GPU skinning with a 284x1 float bone texture (71 joints x mat4);
  CPU only samples/blends joint TRS per Girl on screen.
- One indexed draw call per Girl (18,541 tris vs ~7,552 procedural,
  but no per-frame CPU geometry generation for Girl).
- Animation mapping: idle / walk (speed blend) / run (sprint blend) /
  sit clip (sit + move blends toward walk for crouch-walk) /
  prone_idle (lie) / crawl_forward (lie + move, prone rotation
  blended by lieT). Jump: no source clip, so air pose blends
  run 65% + idle 35% while physics controls height.
- Scale 1.85 m, facing mapped to game +Z, held farm item drawn at
  the rigged right-hand joint.
- Remote Girl players use the same rigged model; Boy unchanged.
- Fallback: if the asset fails to load or the device lacks
  OES_texture_float / vertex texture fetch, Girl renders with the
  previous procedural model. Gameplay never blocks on the asset.
- Protected character: asset is platform-bundled, developers cannot
  replace Girl model/animation/movement.

## Verified

- `node scripts/test-girl-rigged.mjs`: asset parse, 71 joints,
  finger joints present, all clips present, pose blending for
  idle/walk/run/jump/sit/sit-move/lie/crawl/blends finite, hand
  joint near player.
- `node scripts/check-app-undeclared.mjs`: OK.
- Software-rendered preview of converted asset (idle/walk/run/sit/
  crawl, front+side) checked visually: correct orientation, texture,
  seated and prone poses.
- Not device-tested: M12 FPS with rigged Girl (Show FPS retest
  needed), float-texture support on the M12 WebView, in-game visual
  scale/facing confirmation by owner.

Fix 2026-12-16: WebGL1 GLSL ES 1.00 does not support mat3(mat4); girl shader failed compile on device and silently fell back to procedural Girl. Normal transform rewritten with matrix columns; rig preloads at app start.

## M12 old-Girl root-cause fix (2026-12-16)
Silent fallback paths removed: character value lower-cased, asset loads via XHR from `girl-rigged.bin` (known extension, Capacitor-safe) with `.gvchar` fallback, and if `OES_texture_float`/vertex-texture-fetch is unavailable on the phone GPU, CPU skinning (dynamic position/normal buffers, same clips) renders the rigged Girl instead of the procedural model. Shader failure sets `glFailed` so procedural fallback actually draws (previously queue consumed + nothing drawn). Diagnostic state in `window.__girlRigState` (`ready`/`gpu-skin`/`cpu-skin`/`failed:*`).

## Body-missing root cause (2026-12-16, evidence-based)
Owner: only outfit + head visible, body missing; earlier model body
disappeared after C++ migration era changes. Measured signed volume
of every procedural primitive: cSphere/cBox/cRing/cCap outward, but
cSeg/cCapsule/cFrustum/cCone INWARD-wound. Once the M12 GPU fix
enabled `CULL_FACE/BACK` + `frontFace(CCW)`, inward primitives'
front faces were culled -- limbs/body (capsule/segment) vanished
while head (sphere) stayed. Fixed winding in cSeg/cFrustum/cCone;
regression `scripts/check-character-winding.mjs` asserts all
primitives outward. Rigged Girl source material is
`doubleSided:true`, so her draw now disables culling (restored
after), shader/buffers are ensured BEFORE queueing (a shader
failure previously consumed the queue and drew nothing that frame),
and context-restore clears `glFailed`.

## Update-not-applied evidence
APK workflow triggers on `apps/android/**` pushes, `cap sync`
copies `www` (webDir) into the APK, and publishes `apk-latest`
-- inclusion path is correct. But versionCode/versionName never
changed and the app showed no build stamp, so an old install was
indistinguishable from a new one. Workflow now bumps
versionCode/versionName from the CI run number, and Settings shows
`GameVerse build 2026-12-16 body-fix`. Owner must download AFTER
the workflow finishes and confirm that stamp in Settings.
