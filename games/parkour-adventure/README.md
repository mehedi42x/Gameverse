# Parkour Adventure

Mehedi's new parkour game (2026-12-17), replacing Sky Parkour.
Spec: `docs/PARKOUR_ADVENTURE_SPEC.md`. Premium mineral low-poly
floating islands (v1.1 redesign: docs/PARKOUR_V11_REDESIGN.md), third-person, protected Boy/Girl, engine controls.

## Course

10 stages, one continuous course, checkpoint at the end of stages
1–9 and midway through stage 10, golden castle finish gate:

1. Green Starter Island — small jumps, zigzag, wooden bridge, moving
   platform, rotating disc
2. Floating Sky World — moving blocks, disappearing/timed platforms,
   narrow beam
3. Rotating Machine Island — swinging hammers, spinning bars,
   swinging balls, timed gates
4. Narrow Bridge Valley — narrow/broken bridges, crumbling blocks
5. Climbing Mountain — ladders, vertical movers, narrow paths
6. Spike and Trap Island — spike floors, crushers, timed doors
7. Lava Volcano World — lava pools + stones, fire bars, crumbling
8. Extreme Jump World — spring pads, tiny platforms, disappearing
9. Advanced Parkour City — combos, hammer/spike bridges, wall zigzag
10. Final Extreme Castle — giant hammers, lava, moving bridges,
    spike wheels, final climb, finish gate

Generated deterministically: `node scripts/generate-parkour-adventure.mjs`
(prints stats; throws on any impossible transition).
Proof renders: `python3 scripts/render-parkour-proof.py` → `proof/`.
Check: `node scripts/check-parkour-adventure.mjs`.

## Numbers (generator-measured, phone-unverified)

- v1.2 (harder): 1,802 platforms, 1,944 objects, 1,162 landing
  surfaces, 10 checkpoints, 260 coins, scene ~517 KB. Stage
  difficulty 0.38→1.0, smaller pads, bigger gaps, faster traps.
- Every transition validated against runtime physics (walk 4.2,
  sprint 6, gravity 18, jump 6.57): worst walk jump 80% of max,
  371 sprint-required jumps, worst sprint 81%, 0 impossible.
- Spinning bars / swinging hammers / balls KNOCK the character
  flying along the trap motion (logic knockback, power 13–17);
  falling out respawns at the last checkpoint. Lava/spike/crush
  kill -> checkpoint. Swept trap collision: no tunnelling.
  Normal jump only; sprint, sit/crouch and climb supported.

## Publish (developer account — no inbuilt game)

Not built into the APK. Deploy `scene.json` as version `1.2.1`
(v1.2.1: timed-plate appear wave fixed to run entry->exit, forward
in the player's travel direction; scene-only, no new APK needed —
docs/PARKOUR_TIMED_WAVE_DIRECTION.md) of the game titled
**Parkour Adventure** (category `obby`,
maxPlayers 20) from Mehedi's developer account, publish, set
thumbnail (`thumbnail.webp` via game asset + PATCH thumbnailUrl),
enable its own coin (e.g. "Adventure Coin", 1 GV = 100) if wanted.
Requires APK stamp `2026-12-17 parkour-v13`, updated Studio (preserves kill/knockback/swing/hammer/spike/cycle) and backend validator (knockback) (new generic
runtime mechanics) and the updated `gameverse-api` validator
(new object types/logic) deployed first. Only after the new game is
published and verified: delete Sky Parkour
(`9e1e7d94-3bf8-4dee-98c8-40d424676c30`); if delete returns 409
(economy/player history), unpublish it instead. Never touch
FarmVerse.
