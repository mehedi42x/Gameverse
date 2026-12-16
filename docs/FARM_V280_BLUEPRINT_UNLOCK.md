# FarmVerse v2.8.0 — one-side unlock + camera blueprint

Evidence why both sides unlocked: v2.7 scene left starter line 0 open
on BOTH sides (groups 0/1 each 5 open + 5 locked), and old saves
persisted those starter plots in `unlockedPlots`. Unlocking group 0
then group 1 therefore opened 5 south then 5 north.

Fix: default ONLY group 0 (first 10, south lines 0-1, one side of
road) unlocked; groups 1-9 fully locked, each unlock = 10 same side
(5+5 two adjacent lines). Client v2.8 migration relocks empty
formerly-free north starter plots (plot-1..5); crops/prepared soil
and paid plots preserved. Server extraction from v2.8 scene: starter
plotIds = group 0 ten, purchasable groups 1-9 x10.

Blueprint: seed (bag/panel) and decoration ghosts move with camera
yaw/pitch (not only joystick/player facing), snap to plot / 0.25m.
Placed decoration: Move (blueprint re-place) or Destroy with 50%
coin refund. Run button click toggles auto-run forward in camera
direction; joystick overrides direction; click again stops.

Build stamp: `2026-12-16 blueprint-camera`. Publish FarmVerse
v2.8.0 in Studio (scene.json + farmverse.cpp), APK rebuild, phone
test: default south 10 only, unlock north 10, camera blueprint
seed/decor, decor move/destroy refund, run auto-forward.
