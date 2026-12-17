# Button glow + instant touch (2026-12-17)

Owner rule: joystick stays exactly as it is; every other game button
must not grow/shrink on press — glow only — and must act instantly on
touch.

## Audit (before)

- Press scale animation: `.hudIconBtn`, `.touch button`/`#btnSprint`,
  `#farmInteractBtn`, `.popClose`, `.leaveBtn`, `.setBtn`,
  `button.farmChip`, `.hotBox`, `.bagBox`, `#bagActionBtn`, `.nearBtn`,
  `.farmBtn` all had `:active{transform:scale(.9–.98)}` plus a
  `transform` transition. Mic "joining" pulse also scaled.
- Instant already: Jump, Sit, Lie, Run used `pointerdown`.
- Release-only (`onclick` = fires on finger lift): chat, mic, speaker,
  settings, farm interact, Daily Mission, hotbar/bag boxes, near-player
  Add/Gift, farm panel buttons, popup close/leave/restart, settings
  switches, win-overlay buttons.

## Fix (`apps/android/www/index.html`, stamp `2026-12-17 button-glow`)

- CSS: `#gameScreen button` transition no longer includes `transform`;
  `:active`/`.gvPressed` = `transform:none` + brightness + blue glow
  ring/shadow. Mic joining pulse is glow-only. Joystick (`#joyBase`,
  not a button) untouched.
- JS: one delegated capture `pointerdown` handler fires every in-game
  button's `onclick` on touch (dynamic hotbar/bag/farm/near buttons
  included), adds the glow class from the first touch frame (removed on
  pointerup/cancel), and suppresses the following release `click` once
  so toggles never double-fire. Jump/Sit/Lie/Run keep their own
  pointerdown handlers (glow still applied). Button-layout edit mode is
  excluded — there a touch drags/selects. Keyboard Enter/Space still
  works as a fresh press.

## Proof

`scripts/check-button-glow.mjs`: CSS asserts (no scale, glow present,
joystick scale intact) + runs the real delegated handlers against a
stub DOM — action fires on pointerdown, glow on/off, release click
suppressed (calls stay 1), jump not double-handled but glows.
Regression pass: control-icons, parkour-adventure, app-undeclared,
area-stream, farm-plant-unlock, plant-id-fix, store-copy, game-actions,
unlock-oneside, animation-speed, fps-spikes, decor-inventory.

Device test pending — not claimed fixed until Mehedi checks on phone
(stamp `button-glow`): button press glow without size change, chat/
settings/interact respond on touch, joystick unchanged.
