# Camera sensitivity + jump camera steering (2026-12-16)

Owner request: a Camera sensitivity option in Settings to raise/lower
camera movement sensitivity, and camera movement while jumping —
normally, per sensitivity, like running or standing — so mid-jump the
player can move off to another side.

## Implemented (apps/android/www/index.html, build `cam-sens-air`)

- **Slider 20–300%, default 100%** (= previous drag speed), step 5%.
  Shown in BOTH app Settings > Appearance ("Camera sensitivity —
  Camera movement speed in all games") and the in-game Settings popup;
  one persisted value (`gameSettings.sens` multiplier in
  `gv_game_settings`, clamped 0.2–3 on load), both surfaces sync.
- **Drag math**: yaw `dx * 0.0055 * sens`, pitch `dy * 0.004 * sens`
  (`gvCamSens()`), invert setting still respected. Camera drag is
  deliberately **not gated on `game.grounded`** — standing, running
  and airborne/jumping all drag identically per sensitivity.
- **Air steering**: with joystick/auto-run held, the movement target
  already follows `cam.yaw` in the air. Added: airborne + camera
  dragging + no joystick input turns horizontal jump momentum toward
  the camera forward direction (`gvAirSteerVelocity`, max 4.5 rad/s,
  speed preserved, no velocity decay while steering) and the character
  facing follows — a running jump can be steered to another side
  mid-air. No momentum (standing jump) = camera orbits only, no fake
  propulsion. Auto-run cancel rules unchanged (camera/jump keep run).

## Verified

`scripts/check-farm-plant-unlock.mjs` cam-sens section: slider needles
both surfaces, clamp/default, linear drag scaling, extracted
`gvAirSteerVelocity` steers +z momentum to +x and fully opposite at
preserved speed, zero-momentum no-propulsion. Plus check-app-undeclared,
check-decor-inventory, farmverse compat. Device test pending: Settings
sensitivity 50/200% feel, run-jump + right-side slide steers landing
side, standing jump camera orbits.
