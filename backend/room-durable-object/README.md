# backend/room-durable-object

Phase 6 server-authoritative room, implemented and unit-tested.

Implemented:
- `Room`: pure, transport-agnostic room logic (injected send/close), so it is
  testable in Node without Cloudflare.
  - Hard cap of 50 players; the 51st join is rejected `room_full`.
  - Identity only from the verified join ticket; no client-claimed identity.
  - Clients send input intents; the server integrates movement at protected
    walk/run/crouch speeds, clamps frame time to real elapsed server time,
    validates each step with `validateMovement`, and counts violations for
    teleport position claims, inflated dt claims and malformed messages.
    Repeat offenders are kicked (default threshold 5).
  - Jump/gravity, character state derivation, spawn ring.
  - State-delta broadcast: only changed players, per-recipient `ackSeq` for
    client reconciliation.
  - Room chat relay with length validation and rate limit (5 msgs / 5 s).
  - Heartbeat timeout cleanup, reconnect replaces the old session (position
    kept), empty room closes (`onEmpty` callback).
  - Proximity-voice peer diff from server positions with 18/22 hysteresis.
- `RoomDurableObject`: Cloudflare wrapper using WebSocket hibernation
  (`acceptWebSocket`, `serializeAttachment`/`deserializeAttachment`) and
  membership rebuild after hibernation. Identity arrives in internal headers
  set by the multiplayer Worker after ticket verification.
- `wrangler.toml` with the Durable Object binding and migration.

Pending (not faked):
- Not deployed: no live Durable Object exists until Cloudflare resources are
  created (Phase 9). Hibernation behaviour is coded to the documented API
  but untested against the real runtime.
- Collision with game geometry (maps) is not checked server-side yet — only
  speed/teleport/state validation. Needs the scene/physics integration.
- Binary transport, interest management, room persistence across restarts,
  and matchmaking/room allocation policy.
