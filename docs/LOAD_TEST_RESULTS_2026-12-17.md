# Multiplayer load test — results 2026-12-17

Script: `scripts/load/room-load.mjs` (see `scripts/load/README.md`).
Run in **local simulation mode** on this VM (Node, single process):
drives the real `RoomCore` from `backend/api-worker/src/room.ts`,
players move at 20 Hz under sprint speed through the real 24-byte
binary codec, interest-managed snapshots at 20 Hz, spawn spread 40.

```
node scripts/load/room-load.mjs --players 2,10,25,50 --seconds 5
players=2   moves 200/200 accepted, 0 rejected, avgSnapshot 72 B,
            1440 B/s/player downstream, wall 5.5 ms
players=10  moves 1000/1000 accepted, 0 rejected, avgSnapshot 262 B,
            5235 B/s/player, wall 15.7 ms
players=25  moves 2500/2500 accepted, 0 rejected, avgSnapshot 585 B,
            11695 B/s/player, wall 77.2 ms
players=50  moves 5000/5000 accepted, 0 rejected, avgSnapshot 1153 B,
            23064 B/s/player (~23 KB/s), wall 43.7 ms
players=50, --spread 0 (all clustered, worst case):
            moves 5000/5000 accepted, avgSnapshot 1392 B,
            27835 B/s/player, wall 249.6 ms
```

Also covered by tests: `backend/api-worker/test/room.test.ts`
(load simulation 2/10/25/50, capacity, anti-cheat, chat) and
`tests/performance/room-load.test.ts` (10/25/50, 51st rejected).

## Honest limits — not a production capacity proof

- No network, no Cloudflare Durable Object, no WebSocket framing,
  no auth, no D1, no TLS, one machine/CPU. Wall-clock numbers are
  logic throughput only and vary run to run.
- This does **not** prove 50 players/room in production, real
  latency, DO CPU/memory limits, hibernation behaviour, or mobile
  network behaviour. That needs the script's `--ws-url` mode against
  an authorised deployment with 50 distinct accounts (not run here —
  no publish/deploy/load against production in this increment), and
  ultimately real devices.
- Simulated players move smoothly at constant speed; real clustering,
  chat, join/leave churn and lossy networks will change snapshot
  sizes and rejection rates. Clustered worst case above bounds
  downstream at ~28 KB/s/player at 20 Hz snapshots.
