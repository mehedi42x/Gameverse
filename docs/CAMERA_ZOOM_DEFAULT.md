# Camera zoom default remap (2026-12-16, build zoom-default)

Owner rule: the position that was **150%** on the old camera-zoom
slider is now the **default, labelled 100%**. Less/more scale from
there.

- Old scale: 100% = 5 m, 150% = 3.33 m, range 50-200% (10-2.5 m).
- New scale: **100% = 3.33 m** (old 150% position), slider
  **33-133%** step 1 (old range divided by 1.5, relative range
  preserved: about 10.1 m far to 2.5 m close).
- `gvCamDist(pct) = (5/1.5) * 100 / pct`.
- Saved settings migrate once (`zoomV:2` marker): saved old value
  divides by 1.5, so the player's actual camera distance stays the
  same (old 150 -> 100, old 100 -> 67). Fresh installs start at the
  new 100% default. Settings slider only, still no pinch zoom.

Verified: `scripts/check-farm-plant-unlock.mjs` zoom section
(new 100% distance equals old 150% exactly, migration distance
preserved within 2% across old 50-200, clamps 33/133).
Device test pending.
