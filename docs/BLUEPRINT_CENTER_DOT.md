# Blueprint centre dot (owner 2026-12-16 13:11 +06)

Owner correction: blueprint must sit exactly under a dot at the
exact middle of the screen; wherever the dot is seen, the blueprint
sits there. Character slightly left so the middle dot is visible on
the right side of the character, but not so far that it looks like
the character is off to the side.

Implementation (`apps/android/www/index.html`, build stamp
`2026-12-16 blueprint-dot-set`):

- `#blueprintDot`: fixed at `left:50%; top:50%` with
  `translate(-50%,-50%)`, white dot, cyan ring = valid, red ring =
  invalid. Shown only while seed/decoration blueprint is active
  (same condition as the place bar), hidden on cancel/leave.
- Ghost position = camera ray through the centre dot intersected
  with the ground plane (`farmBlueprintPoint`: camera pos -> look
  target, extended to `y = game.y`), so the ghost is under the dot
  even while the camera damps into blueprint framing.
- Blueprint-only camera framing: look target moves from the
  character chest to the ground target 3.4m ahead at default pitch
  (pitch changes distance 1.7-6.5m: look down = nearer, look up =
  farther; yaw rotates it around). Target is offset 0.8m to
  camera-right of the character axis, so the character renders
  slightly left of centre and the dot/ghost clears the character's
  right side. Measured: character chest NDC x = -0.062 (~3% of
  screen width left — subtle). Normal play framing unchanged;
  damping (10/s in blueprint, 7.5/s normal) makes enter/exit smooth.
- Seed blueprint: ghost exactly on the dot, valid only when the dot
  itself is over an unlocked empty/prepared plot (point-in-plot,
  half 0.8m + 0.05 tolerance). No nearest-plot snap anymore.
- Decoration blueprint (place + move): ghost exactly on the dot,
  no 0.25m grid snap. Validity (own land / not on plot / not
  occupied) unchanged, shown by ghost + dot colour.

Verified: `scripts/check-farm-plant-unlock.mjs` (centre-dot needles,
no-snap assertions, ray/NDC math proof), `check-decor-inventory`,
`check-app-undeclared`, `check-farmverse-compat` 51/51. Quality/
resolution unchanged. Device test pending: dot exact middle, ghost
under dot for seed + decor, character slight left only in blueprint,
camera drag moves dot smoothly, place/plant lands where dot was.

Upload: `apps/android/www/index.html`,
`scripts/check-farm-plant-unlock.mjs`, `docs/BLUEPRINT_CENTER_DOT.md`
-> wait APK workflow + asset verify -> Settings stamp
`blueprint-dot-set`. No FarmVerse republish needed (app-only change).


## Center dot setting (owner clarification 2026-12-16 13:12 +06)

Owner: the small middle dot belongs in the app settings, and the
blueprint system stays inside the game. Implemented as one persisted
setting `gameSettings.centerDot` (in `gv_game_settings`), **default
ON** including old saves that predate the key:

- App Settings > Appearance > **Center dot** toggle.
- In-game Settings popup > **Center dot** toggle (same setting,
  both surfaces stay in sync).
- Dot is visible only while seed/decoration blueprint is active
  inside the game and the setting is ON. OFF hides the dot only;
  the blueprint ghost/place bar still work at exact screen centre,
  so placement is unchanged.
