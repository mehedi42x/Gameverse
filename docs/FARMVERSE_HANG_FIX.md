# FarmVerse hang fix (2026-12-15)
Cause candidates fixed:
- GPU buffer leak: farmCache was set null on remote sync/actions without gl.deleteBuffer; buffers accumulated until context/GPU hang. Now gvDisposeFarmCache() deletes.
- C/C++ VM: step budget was per recursive call (branching recursion could explode). Now shared budget + stack/size caps.
- Audio graph nodes never disconnected (music/sfx gains accumulated). Now disconnect/reuse.
- Chat DOM, gift list, ICE candidates unbounded. Now capped (80/50/50).
- Board textures/buffer not disposed on re-init. Now disposed.
- Watchdog restarts stalled rAF loop; quality unchanged (no Low downgrade).
Not device-tested; needs Mehedi phone test 10+ min.
