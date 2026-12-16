# 30-Minute 3D Parkour Adventure — Mehedi spec (2026-12-17)

Mehedi's order: "Ager parkour game delet koro r akta new game banaw game er map super super polished r colourful" + full spec below (reference images in chat were style examples only — colorful low-poly floating islands, cartoon; do NOT copy any third-party assets).

Style: Colorful low-poly 3D, floating islands, cartoon, third-person parkour. Super polished + colourful.

## Structure
- 10 stages, ~3 min each, ~30 min total gameplay target.
- Each stage: distinct environment + color theme, multiple small+big obstacles, checkpoint at end.
- One continuous course; next obstacle always visible ahead.

## Stages (difficulty rising)
1. Green Starter Island (Easy): starting gate, small jump blocks, floating stone platforms, zigzag platforms, wooden bridge, small moving platform, rotating small blocks, checkpoint.
2. Floating Sky World (Easy–Medium): horizontal moving blocks, vertical moving blocks, disappearing platforms, floating islands, rotating platforms, narrow jump blocks, timed platforms, checkpoint.
3. Rotating Machine Island (Medium): rotating hammers, spinning bars, swinging obstacles, rotating discs, timed jump gates, moving walls, rotating arms, checkpoint.
4. Narrow Bridge Valley (Medium): narrow wooden bridge, broken bridge, swinging bridge, tilting platforms, falling wooden blocks, rope bridge, moving bridge sections, checkpoint.
5. Climbing Mountain (Medium–Hard): climbing wall, wooden ladders, rock ledges, vertical moving platforms, hanging platforms, high jump gaps, narrow mountain path, checkpoint.
6. Spike and Trap Island (Hard): spike floors, swinging balls, crushing blocks, moving spike walls, rotating spike bars, timed doors, falling trap floors, checkpoint.
7. Lava Volcano World (Hard): lava stone platforms, moving lava blocks, falling rocks, lava waterfalls, rotating fire bars, narrow safe paths, crumbling platforms, lava checkpoint island.
8. Extreme Jump World (Hard–Extreme): long distance jumps, spring pads, tiny platforms, disappearing bridges, moving jump blocks, high tower jumps, rotating platforms, checkpoint.
9. Advanced Parkour City (Extreme): moving platform combinations, rotating hammer bridge, narrow wall jumps, moving staircases, spike bridges, falling platforms, moving gates, final checkpoint.
10. Final Extreme Castle (Final): giant rotating hammers, lava jump platforms, moving bridges, falling tower blocks, spinning spike wheels, long distance jumps, final climbing wall, final narrow bridge, finish gate.

## Themes
1 Green Grass Island, 2 Blue Sky Islands, 3 Red Machine Island, 4 Wooden Bridge Valley, 5 Mountain Forest, 6 Dark Trap Island, 7 Orange Lava Volcano, 8 Purple Crystal World, 9 Futuristic Floating City, 10 Golden Fantasy Castle.

## Checkpoint system
Round platform, glowing circle center, flag or floating crystal above; active = green/blue light; touch saves; death respawns at last active; once active never resets.

## Death/respawn
Death on: lava touch, spike touch, falling off map, crushing block. Death animation, respawn at last checkpoint, brief invulnerability after respawn.

## UI
Top-left level number, top-center timer, top-right pause; bottom-left joystick; bottom-right jump/sprint/crouch; checkpoint-activated notification; death counter; stage progress bar; level complete screen; victory reward.
(NOTE: must reconcile with GameVerse engine-controlled HUD rules: clean gameplay screen, chat popup top-left, settings popup top-right, engine buttons Sit/Jump/Lie/Run etc. Game-declared HUD elements only where engine supports; do not break FarmVerse HUD.)

## Gameplay rules
No double jump, no wall run, no slide; normal jump only; sprint yes; crouch/sit yes; climb yes; fall+landing animation; no impossible/uncontrolled jumps required; difficulty rises stage by stage.
