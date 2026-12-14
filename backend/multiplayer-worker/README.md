# backend/multiplayer-worker

Phase 6 multiplayer entry Worker, implemented and unit-tested.

Implemented:
- `POST /api/rooms/join-ticket`: verifies the session against the same D1
  `sessions` table as the API Worker, rejects suspended accounts and accounts
  without a Boy/Girl character, checks the game exists and is `published`,
  then issues a 60-second HMAC-SHA256-signed room ticket.
- `GET /api/rooms/:roomId/ws?ticket=...`: verifies signature, expiry and room
  match, then forwards the WebSocket upgrade to the room Durable Object stub
  with verified identity in `x-gv-*` headers (client-supplied copies are
  overwritten).
- Pure `signTicket` / `verifyTicket` (WebCrypto) exported for tests; the
  secret comes from the `ROOM_TICKET_SECRET` Worker secret, never hardcoded.
- `wrangler.toml` with D1 + Durable Object bindings (placeholder ids).

Pending (not faked):
- Not deployed; needs real D1 id, the DO script binding decision noted in
  `wrangler.toml`, and `wrangler secret put ROOM_TICKET_SECRET`.
- Ticket replay within its 60 s window is possible (nonce is issued but not
  yet consumed server-side); add a consumed-nonce check if abuse appears.
- Rate limiting on ticket issuance and per-game room allocation/matchmaking.
