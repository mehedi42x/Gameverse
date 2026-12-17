# Parkour timed-plate wave direction fix (v1.2.1)

Mehedi's report (2026-12-17 12:58 +06): stage 1, after the moving
plates, the timed/teleport plates appear in reverse — the wave
comes from the far side toward the player instead of starting at
the player's side and advancing one by one in the direction the
player travels. "Ulto dik theke ashle player kivabe jabe?"

## Root cause (proven, not guessed)

Engine cycle semantics (`gvCycleState`, apps/android/www/index.html):

```
ph = (t + phase) % period;  solid while ph < on
```

So a plate turns ON at `t = (-phase) mod period` — a BIGGER phase
means it appears EARLIER. The generator (`mDisappear`) assigned
`phase = i * period / n` increasing along the entry->exit path,
which makes the appear wave run BACKWARDS: the far plate appears
first and the wave travels toward the player.

Stage-1 first sequence (objects 37-40, z 95.87 -> 110.76, player
travels +z, period 3.06) before the fix:
phases 0, 0.76, 1.53, 2.29 -> turn-on times t = 0, 2.30, 1.53,
0.77. Order of appearance: plate 1, then 4, 3, 2 — reversed wave.

Audit of the whole scene: 18 timed-plate sequences (87 plates),
ALL 18 had the reversed wave (turn-on delta = period - step
instead of step). Crumble plates are step-triggered (naturally
forward), timed doors are single gates (no sequence), moving
plates carry the player (no wave) — only the cycle sequences
were wrong.

## Fix

Generator: `phase = (period - i * period / n) % period`, so plate
i turns on at `t = i * period / n` — one by one, forward, entry
to exit, in the player's travel direction. Scene regenerated
deterministically; diff vs v1.2.0 scene is exactly 66
`cycle.phase` values, nothing else (positions, gaps, difficulty,
traps unchanged).

Stage-1 first sequence after: phases 0, 2.29, 1.53, 0.76 ->
turn-on t = 0, 0.77, 1.53, 2.30. The plate under/ahead of the
player appears first, the next one 0.77s later as the player
reaches it, and so on to the exit side.

## Proof

- Generator simulation: 1,802 platforms, 1,944 objects, 1,162
  surfaces, 371 sprint-required jumps, worst sprint 81% of max,
  0 impossible transitions (unchanged from v1.2.0).
- `node scripts/check-parkour-adventure.mjs`: new v1.2.1 guard
  asserts every timed sequence's turn-on delta equals the forward
  step (period/n) — 18 sequences, 87 plates forward.
- Scene-only change: no APK needed (stamp stays
  `2026-12-17 parkour-v13`). Publish Parkour Adventure v1.2.1 via
  Studio scene import; players get it on re-enter (Resource
  loading). Studio preserves cycle phase since the v1.2 fix.
- Phone test still needed: stage-1 timed plates appear from the
  player's side advancing forward; do not claim fixed until
  Mehedi confirms on device.
