# Parkour trap pass-through root cause + knockback (v1.2.0)

Root cause (proven in code): Studio `normalize()` only knew the old
object types (no island/spike/hammer/crystal/cloud/ladder/spring/
gate/balloon), animation kinds (no swing) and logic actions (no
kill/spring). Publishing through Studio therefore turned hammers
into static boxes and stripped kill logic from spinning bars —
character passed through with no harm. It also dropped
animation.phase/amplitude, cycle, crumble, climb, color2, platform
texture, stages and bounds. The scene file and app were correct;
the publish path destroyed the trap data.

Fix:
- Studio preserves all parkour types, swing, kill/spring/knockback,
  phase/amplitude, cycle/crumble/climb, color2, platform texture,
  stages, bounds, name.
- Backend validator allows logic knockback (amount = throw power).
- App: generic knockback action — spinning bar throws tangentially
  + outward, hammer/ball throws along its travel, up-bounce 6.8;
  landing back survives, falling out respawns at checkpoint.
- Swept trap collision (previous→current pose sampling) so fast
  traps cannot tunnel through the character at low FPS.
- Rotating disc carries the standing player around its centre.
- Moving crusher spikes now actually kill (had no logic).
- Harder scene: difficulty 0.38→1.0, smaller pads, bigger gaps,
  trap speeds up (spinner 78–140 deg/s, hammer 3.3–4.7), moving
  platforms faster, timed platforms shorter on-time.
  Generator: 371 sprint-required jumps (was 284), worst sprint
  81% of max, 0 impossible transitions.

Publish order: backend deploy (knockback validator) + website
deploy (Studio fix) -> APK stamp 2026-12-17 parkour-v13 ->
Studio import scene.json, version 1.2.0, deploy+publish.
Phone check: spinner/hammer hit = character chitke jay, pore gele
checkpoint respawn; stage 1 thekei harder.
