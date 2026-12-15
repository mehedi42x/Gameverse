# FPS spike fix (2026-12-16, build `fps-spike`)

Owner report: Samsung M12 FPS 40–50, suddenly drops to 12–13, then recovers.

## Periodic stall sources found (code audit)

1. **Girl rig per-frame allocation** — `girlClipPose` allocated 3 quaternion
   arrays × 71 joints × up to 3 clips per frame; `queueGirlRigged` allocated
   parts/bones/model/axis/prone/yaw/hand arrays per frame. Periodic GC pauses.
   Fix: pooled pose/queue/matrix objects, zero per-frame allocation.
2. **CPU-skin Girl GPU realloc** — `bufferData` reallocated pos+nrm buffers
   (~576 KB) every frame (Mali sync stall). Fix: ping-pong preallocated
   buffers + `bufferSubData`. GPU-skin path: bone texture `texImage2D`
   realloc → `texSubImage2D`.
3. **Farm chunk rebuild** — new 2 MB `Float32Array` per rebuild (GC) and
   24-plot slices checked against an 8 ms budget only after the slice.
   Fix: pooled buffer, 4-plot slices, 4 ms budget.
4. **Save persist** — full JSON.stringify + synchronous localStorage disk
   write on every farm action and sync response. Fix: coalesced 150 ms
   persist, flushed on pagehide/hidden; in-memory cache stays exact.
5. **Farm signature scan** — every 200 ms over 600 plots with per-plot
   string hashing. Fix: 500 ms (actions still force immediate recheck via
   `gvDisposeFarmCache`) + numeric state/crop/mutation codes. Same for the
   5 s remote-farm signature.
6. **Timer alignment** — gift poll (3 s) aligned with lobby heartbeat (2 s)
   and voice timers. Fix: gift poll staggered by 1.7 s.

Quality/resolution unchanged; no feature removed.

## Verified

- `scripts/check-fps-spikes.mjs` (new regression check) OK
- `check-animation-speed`, `check-app-undeclared`, `test-girl-rigged`,
  `check-character-winding` OK
- Headless perf script is sandbox-CPU inflated and timed out at 60 s after
  static/farm build; not a device FPS measure.
- Device test pending: M12 Show FPS, watch for 12–13 dips; Settings build
  stamp must read `2026-12-16 fps-spike`.
