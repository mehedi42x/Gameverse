# engine/networking

Phase 6 wire protocol, implemented and unit-tested (`node --test test/*.test.ts`).

Implemented:
- Message types: join, welcome, input, state delta, player joined/left, chat,
  ping/pong, error.
- Strict JSON codec: unknown types, wrong field types, out-of-range values and
  over-length chat are rejected with `ProtocolError`.
- Binary codec (DataView): 16-byte movement input frame; state delta frame
  (12-byte header + 22 bytes/player, so a full 50-player delta is 1,112 bytes
  vs ~9 KB as JSON).
- uint32 sequence numbers with wraparound handling and replay rejection.
- Shared movement integration (`applyInputMovement`) used identically by
  client prediction and the authoritative server, so they cannot drift apart.
- Client prediction + server reconciliation (replay unacknowledged inputs).
- Remote-player interpolation buffer (no extrapolation on packet loss).

Pending:
- Binary frames are not yet the live transport (room currently speaks JSON;
  switching the DO/client to binary is a later optimisation).
- Compression, interest management (only nearby players in deltas), and
  UDP-style unreliable channel — WebSocket/TCP only for now.
