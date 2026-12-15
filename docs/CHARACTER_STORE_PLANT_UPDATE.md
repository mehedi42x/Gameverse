# Character, store, plant and texture update

## Character (Boy/Girl)
- Realistic proportions: smaller head, cranium/jaw/cheeks/chin, almond
  eyes with iris/pupil/lashes/brows/blink, nose bridge/tip/nostrils,
  lips, ears with inner ear.
- Layered hair with highlight strands; Boy swept crop, Girl long
  layered hair, side locks, bun and tapered ponytail.
- Tapered limbs, deltoids, cuffs, palm + four fingers + thumb,
  pelvis/waist/chest clothing volumes, hoodie/dress details, shaped
  shoes with sole/heel/toe/stripe/laces.
- Smooth per-vertex baked shading for spheres, tapered segments,
  frustums and torus rings (same vertex format, no extra draw calls).
- Animation: pelvis sway, shoulder counter-twist, breathing, blink,
  foot roll, hair lag, skirt sway; walk/run/jump/sit/crouch retained.
- Crawl is now prone hamaguri: face/chest down, head lifted, forearm
  support, opposite arm reach, opposite knee drive, trailing toes.
  It is no longer supine leg-shaking.

## Stores
- STORE and SELL STORE are one enclosed room each: four walls, flat
  roof, flush sign, central doorway and two front windows.
- Counter, goods and shelves are inside the room.
- No veranda, front porch, awning, front posts or display stall.
- Runtime change only: existing published FarmVerse scene objects are
  reinterpreted, so no FarmVerse republish is required for this fix.
  The generator comment was updated to match.

## Plants, trees and fruit
- Per-crop real-life mature height, fruit scale and plants per 1.6m
  plot (e.g. carrot 0.35m x5, tomato 1.25m x3, corn 2.25m x3,
  mango young tree 3.2m x1, pumpkin/watermelon x1).
- Leaf blades, tapered stems and sprout leaves replace plain blobs.
- Trees: tapered trunk, root flare, primary branches and layered
  canopy clusters; scene heights are already 3.8-7.6m.

## Textures
- HD procedural detail: value-noise grass/dirt, wood planks+grain,
  brick grain, stone cracks; existing distance fade prevents shimmer.
- Correct texture assignment: tree trunk wood / canopy leaf, store
  floor+counter wood / walls brick / roof metal.

## Headless verification (not device FPS)
- Boy: 6,492 tris (baseline 6,718), all poses finite.
- Girl: 7,552 tris, all poses finite.
- FarmVerse static tris: 104,016 (baseline 105,036).
- Farm chunk tris: 80,724 (baseline 80,688, empty-plot scene).
- Dynamic hero tris in perf run: 6,492.
- `node scripts/check-app-undeclared.mjs`: OK.
- Sandbox CPU timings are inflated by throttling and are not device
  FPS; M12 phone retest with Show FPS is still required.
