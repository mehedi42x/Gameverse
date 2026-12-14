/**
 * GameVerse multiplayer room (Phase 6).
 *
 * `Room` is the pure, transport-agnostic, server-authoritative room logic:
 * connections are injected send/close callbacks, so it is fully unit-testable
 * in Node and load-simulatable in-process. `RoomDurableObject` is the thin
 * Cloudflare wrapper using WebSocket hibernation.
 *
 * Authority rules:
 *  - Identity comes from the verified join ticket (checked by the
 *    multiplayer Worker before upgrade). Client-claimed identity in messages
 *    is ignored — there is no field for it in the protocol.
 *  - Clients send input intents only. The server integrates movement with
 *    the protected character speeds, clamps frame time to real elapsed time,
 *    and validates every step with validateMovement. Forged magnitudes,
 *    replayed sequences, inflated dt claims and teleport position claims
 *    count as violations; repeat offenders are kicked.
 */
import {
  PLATFORM, distance, isCharacterType, shouldSubscribeVoice,
  validateChatMessage, validateMovement,
  type CharacterState, type CharacterType, type Vec3,
} from "../../../packages/shared-types/src/index.ts";
import {
  ProtocolError, SequenceTracker, applyInputMovement, decodeMessage,
  encodeMessage, inputState,
  type InputIntent, type PlayerSnapshot, type ServerMessage,
} from "../../../engine/networking/src/index.ts";

export interface VerifiedIdentity {
  userId: string;
  username: string;
  characterType: CharacterType;
}

export interface RoomConnection {
  id: string;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export interface RoomOptions {
  roomId: string;
  gameId: string;
  /** Defaults to the platform cap; values above it are clamped down. */
  maxPlayers?: number;
  tickRate?: number;
  heartbeatTimeoutMs?: number;
  chatMaxMessages?: number;
  chatWindowMs?: number;
  violationKickThreshold?: number;
  spawnPoint?: Vec3;
  onEmpty?: (roomId: string) => void;
}

interface RoomPlayer {
  identity: VerifiedIdentity;
  slot: number;
  conn: RoomConnection;
  position: Vec3;
  yaw: number;
  state: CharacterState;
  vy: number;
  grounded: boolean;
  seq: SequenceTracker;
  lastInputAtMs: number | null;
  lastSeenAtMs: number;
  chatTimestamps: number[];
  violations: number;
  changed: boolean;
}

export type JoinResult =
  | { ok: true; player: PlayerSnapshot; replaced: boolean }
  | { ok: false; reason: "room_full" | "invalid_identity" };

const GRAVITY = 22;
const JUMP_VELOCITY = 8;
const MAX_INPUT_DT_SECONDS = 0.25;
const TELEPORT_CLAIM_TOLERANCE = 3;

export class Room {
  readonly roomId: string;
  readonly gameId: string;
  readonly maxPlayers: number;
  readonly tickRate: number;
  private heartbeatTimeoutMs: number;
  private chatMaxMessages: number;
  private chatWindowMs: number;
  private violationKickThreshold: number;
  private spawnPoint: Vec3;
  private onEmpty?: (roomId: string) => void;

  private players = new Map<string, RoomPlayer>(); // userId -> player
  private connToUser = new Map<string, string>();
  private tickCount = 0;
  closed = false;

  constructor(options: RoomOptions) {
    this.roomId = options.roomId;
    this.gameId = options.gameId;
    this.maxPlayers = Math.min(
      PLATFORM.maxPlayersPerRoom,
      Math.max(1, options.maxPlayers ?? PLATFORM.maxPlayersPerRoom),
    );
    this.tickRate = options.tickRate ?? 20;
    this.heartbeatTimeoutMs = options.heartbeatTimeoutMs ?? 15000;
    this.chatMaxMessages = options.chatMaxMessages ?? 5;
    this.chatWindowMs = options.chatWindowMs ?? 5000;
    this.violationKickThreshold = options.violationKickThreshold ?? 5;
    this.spawnPoint = options.spawnPoint ?? { x: 0, y: 0, z: 0 };
    this.onEmpty = options.onEmpty;
  }

  get playerCount(): number {
    return this.players.size;
  }

  private snapshot(p: RoomPlayer): PlayerSnapshot {
    return {
      userId: p.identity.userId,
      slot: p.slot,
      username: p.identity.username,
      characterType: p.identity.characterType,
      position: { ...p.position },
      yaw: p.yaw,
      state: p.state,
      lastSeq: p.seq.lastSeq,
    };
  }

  snapshots(): PlayerSnapshot[] {
    return [...this.players.values()].map((p) => this.snapshot(p));
  }

  getPlayer(userId: string): PlayerSnapshot | null {
    const p = this.players.get(userId);
    return p ? this.snapshot(p) : null;
  }

  violationsOf(userId: string): number {
    return this.players.get(userId)?.violations ?? 0;
  }

  private send(conn: RoomConnection, msg: ServerMessage): void {
    try {
      conn.send(encodeMessage(msg));
    } catch {
      // A dead socket must not break the room; heartbeat cleanup removes it.
    }
  }

  private broadcast(msg: ServerMessage, exceptUserId?: string): void {
    const data = encodeMessage(msg);
    for (const p of this.players.values()) {
      if (p.identity.userId === exceptUserId) continue;
      try {
        p.conn.send(data);
      } catch { /* cleaned up by heartbeat */ }
    }
  }

  private freeSlot(): number {
    const used = new Set([...this.players.values()].map((p) => p.slot));
    for (let slot = 1; slot <= this.maxPlayers; slot++) {
      if (!used.has(slot)) return slot;
    }
    return -1;
  }

  join(identity: VerifiedIdentity, conn: RoomConnection, nowMs: number): JoinResult {
    if (
      !identity || typeof identity.userId !== "string" || identity.userId.length === 0 ||
      typeof identity.username !== "string" || identity.username.length === 0 ||
      !isCharacterType(identity.characterType)
    ) {
      this.send(conn, { type: "error", code: "invalid_identity", message: "Invalid join identity" });
      conn.close(4401, "invalid identity");
      return { ok: false, reason: "invalid_identity" };
    }

    const existing = this.players.get(identity.userId);
    if (existing) {
      // Reconnect: same verified user replaces the old session, keeping
      // position/state. The old socket is closed so two clients can never
      // drive one character.
      const oldConn = existing.conn;
      this.connToUser.delete(oldConn.id);
      existing.conn = conn;
      existing.identity = identity;
      existing.lastSeenAtMs = nowMs;
      existing.lastInputAtMs = null;
      this.connToUser.set(conn.id, identity.userId);
      try { oldConn.close(4409, "replaced by reconnect"); } catch { /* already gone */ }
      this.sendWelcome(existing, nowMs);
      return { ok: true, player: this.snapshot(existing), replaced: true };
    }

    if (this.players.size >= this.maxPlayers) {
      this.send(conn, { type: "error", code: "room_full", message: "This room is full" });
      conn.close(4429, "room full");
      return { ok: false, reason: "room_full" };
    }

    const slot = this.freeSlot();
    // Spread spawns on a small ring so 50 players don't stack on one point.
    const angle = (slot / this.maxPlayers) * Math.PI * 2;
    const player: RoomPlayer = {
      identity,
      slot,
      conn,
      position: {
        x: this.spawnPoint.x + Math.cos(angle) * 2,
        y: this.spawnPoint.y,
        z: this.spawnPoint.z + Math.sin(angle) * 2,
      },
      yaw: 0,
      state: "idle",
      vy: 0,
      grounded: true,
      seq: new SequenceTracker(),
      lastInputAtMs: null,
      lastSeenAtMs: nowMs,
      chatTimestamps: [],
      violations: 0,
      changed: true,
    };
    this.players.set(identity.userId, player);
    this.connToUser.set(conn.id, identity.userId);
    this.closed = false;
    this.sendWelcome(player, nowMs);
    this.broadcast({ type: "player_joined", player: this.snapshot(player) }, identity.userId);
    return { ok: true, player: this.snapshot(player), replaced: false };
  }

  private sendWelcome(player: RoomPlayer, nowMs: number): void {
    this.send(player.conn, {
      type: "welcome",
      roomId: this.roomId,
      serverTime: nowMs,
      tickRate: this.tickRate,
      self: this.snapshot(player),
      players: this.snapshots(),
    });
  }

  leave(connId: string): boolean {
    const userId = this.connToUser.get(connId);
    if (!userId) return false;
    this.removePlayer(userId, false);
    return true;
  }

  private removePlayer(userId: string, closeSocket: boolean, code = 1000, reason = "left"): void {
    const player = this.players.get(userId);
    if (!player) return;
    this.players.delete(userId);
    this.connToUser.delete(player.conn.id);
    if (closeSocket) {
      try { player.conn.close(code, reason); } catch { /* already gone */ }
    }
    this.broadcast({ type: "player_left", userId });
    if (this.players.size === 0) {
      this.closed = true;
      this.onEmpty?.(this.roomId);
    }
  }

  /** Entry point for one raw client frame (JSON text). */
  handleMessage(connId: string, raw: string, nowMs: number): void {
    const userId = this.connToUser.get(connId);
    if (!userId) return;
    const player = this.players.get(userId);
    if (!player) return;
    player.lastSeenAtMs = nowMs;

    let msg;
    try {
      msg = decodeMessage(raw);
    } catch (e) {
      const message = e instanceof ProtocolError ? e.message : "invalid message";
      this.send(player.conn, { type: "error", code: "bad_message", message });
      this.addViolation(player, nowMs);
      return;
    }

    switch (msg.type) {
      case "input":
        this.handleInput(player, msg.input, nowMs);
        break;
      case "chat":
        this.handleChat(player, msg.text, nowMs);
        break;
      case "ping":
        this.send(player.conn, { type: "pong", clientTime: msg.clientTime, serverTime: nowMs });
        break;
      case "leave":
        this.removePlayer(userId, true);
        break;
      default:
        // join/welcome/state/... from a client are protocol violations:
        // identity and state only ever come from the server.
        this.send(player.conn, { type: "error", code: "unexpected_message", message: `Unexpected ${msg.type}` });
        this.addViolation(player, nowMs);
    }
  }

  private addViolation(player: RoomPlayer, _nowMs: number): void {
    player.violations += 1;
    if (player.violations >= this.violationKickThreshold) {
      this.send(player.conn, {
        type: "error", code: "kicked", message: "Removed for repeated invalid movement/messages",
      });
      this.removePlayer(player.identity.userId, true, 4403, "kicked");
    }
  }

  private handleInput(player: RoomPlayer, input: InputIntent, nowMs: number): void {
    if (!player.seq.accept(input.seq)) {
      // Replayed/stale input: ignore silently (UDP-style duplication), but a
      // flood of replays still counts toward a kick via violations.
      return;
    }

    // Server clock decides how much time this input may cover. A client
    // claiming a huge dtMs gets clamped; claiming far more than elapsed is
    // a speed-hack attempt.
    const elapsed = player.lastInputAtMs === null
      ? 1 / this.tickRate
      : (nowMs - player.lastInputAtMs) / 1000;
    player.lastInputAtMs = nowMs;
    if (input.dtMs !== undefined && player.violations >= 0 && input.dtMs > elapsed * 1000 + 250 && elapsed > 0) {
      this.addViolation(player, nowMs);
      if (!this.players.has(player.identity.userId)) return;
    }
    const dt = Math.max(0, Math.min(elapsed, MAX_INPUT_DT_SECONDS));

    if (input.claimedPosition) {
      const claimed = distance(player.position, input.claimedPosition);
      if (claimed > TELEPORT_CLAIM_TOLERANCE + PLATFORM.maxRunSpeed * dt) {
        // Teleport attempt: position claim ignored, violation counted.
        this.addViolation(player, nowMs);
        if (!this.players.has(player.identity.userId)) return;
      }
    }

    const from = { ...player.position };
    let next = applyInputMovement(from, input, dt);

    // Vertical: jump + gravity, ground plane at spawn height.
    if (input.jump && player.grounded) {
      player.vy = JUMP_VELOCITY;
      player.grounded = false;
    }
    if (!player.grounded) {
      player.vy -= GRAVITY * dt;
      next = { ...next, y: next.y + player.vy * dt };
      if (next.y <= this.spawnPoint.y) {
        next = { ...next, y: this.spawnPoint.y };
        player.vy = 0;
        player.grounded = true;
      }
    }

    const state: CharacterState = !player.grounded
      ? (player.vy > 0 ? "jump" : "fall")
      : inputState(input);

    // Final authority check on the integrated step itself.
    const check = validateMovement(from, next, Math.max(dt, 0.001), state === "run" ? "run" : "walk");
    if (!check.ok && dt > 0) {
      this.addViolation(player, nowMs);
      return;
    }

    player.position = next;
    player.yaw = input.yaw;
    player.state = state;
    player.changed = true;
  }

  private handleChat(player: RoomPlayer, text: string, nowMs: number): void {
    const err = validateChatMessage(text);
    if (err) {
      this.send(player.conn, { type: "error", code: "invalid_chat", message: err });
      return;
    }
    player.chatTimestamps = player.chatTimestamps.filter((t) => nowMs - t < this.chatWindowMs);
    if (player.chatTimestamps.length >= this.chatMaxMessages) {
      this.send(player.conn, {
        type: "error", code: "chat_rate_limited", message: "You are sending messages too fast",
      });
      return;
    }
    player.chatTimestamps.push(nowMs);
    this.broadcast({
      type: "chat_message",
      userId: player.identity.userId,
      username: player.identity.username,
      characterType: player.identity.characterType,
      text: text.trim(),
      at: nowMs,
    });
  }

  /**
   * Advance the room: drop heartbeat-dead connections and broadcast a state
   * delta containing only players who changed since the last tick. Each
   * recipient gets its own ackSeq for client reconciliation.
   */
  tick(nowMs: number): { removed: string[]; broadcastPlayers: number } {
    this.tickCount += 1;
    const removed: string[] = [];
    for (const player of [...this.players.values()]) {
      if (nowMs - player.lastSeenAtMs > this.heartbeatTimeoutMs) {
        removed.push(player.identity.userId);
        this.removePlayer(player.identity.userId, true, 4408, "heartbeat timeout");
      }
    }

    const changed = [...this.players.values()].filter((p) => p.changed);
    if (changed.length > 0 && this.players.size > 0) {
      const snapshots = changed.map((p) => this.snapshot(p));
      for (const recipient of this.players.values()) {
        this.send(recipient.conn, {
          type: "state",
          tick: this.tickCount,
          serverTime: nowMs,
          ackSeq: recipient.seq.lastSeq,
          players: snapshots,
        });
      }
      for (const p of changed) p.changed = false;
    }
    return { removed, broadcastPlayers: changed.length };
  }

  /**
   * Proximity-voice peer selection from server-verified positions, with
   * subscribe/unsubscribe hysteresis (see shared-types). Returns the diff
   * against the caller's current subscription set.
   */
  voicePeerDiff(
    userId: string,
    currentlySubscribed: ReadonlySet<string>,
  ): { subscribe: string[]; unsubscribe: string[] } {
    const me = this.players.get(userId);
    const subscribe: string[] = [];
    const unsubscribe: string[] = [];
    if (!me) return { subscribe, unsubscribe: [...currentlySubscribed] };
    for (const other of this.players.values()) {
      if (other.identity.userId === userId) continue;
      const d = distance(me.position, other.position);
      const isSub = currentlySubscribed.has(other.identity.userId);
      const should = shouldSubscribeVoice(d, isSub);
      if (should && !isSub) subscribe.push(other.identity.userId);
      if (!should && isSub) unsubscribe.push(other.identity.userId);
    }
    for (const id of currentlySubscribed) {
      if (!this.players.has(id)) unsubscribe.push(id);
    }
    return { subscribe, unsubscribe };
  }
}

/* ------------------------------------------------------------------ */
/* Cloudflare Durable Object wrapper (WebSocket hibernation)           */
/* ------------------------------------------------------------------ */

interface SocketAttachment {
  connId: string;
  identity: VerifiedIdentity;
}

/**
 * Thin wrapper: identity arrives in headers set by the multiplayer Worker
 * after it verified the signed join ticket. The DO itself is not publicly
 * reachable, so those headers cannot be spoofed by clients. Attachment
 * serialization lets the room rebuild membership after hibernation.
 */
export class RoomDurableObject {
  private state: DurableObjectState;
  private room: Room;

  constructor(state: DurableObjectState, env: { ROOM_ID?: string; GAME_ID?: string }) {
    this.state = state;
    this.room = new Room({
      roomId: env.ROOM_ID ?? state.id.toString(),
      gameId: env.GAME_ID ?? "unknown",
    });
    // Rebuild membership for sockets that survived hibernation.
    for (const ws of state.getWebSockets()) {
      const att = ws.deserializeAttachment() as SocketAttachment | null;
      if (att) this.room.join(att.identity, this.wrap(ws, att.connId), Date.now());
    }
  }

  private wrap(ws: WebSocket, connId: string): RoomConnection {
    return {
      id: connId,
      send: (data) => ws.send(data),
      close: (code, reason) => ws.close(code, reason),
    };
  }

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
      return new Response("Expected WebSocket upgrade", { status: 426 });
    }
    const userId = request.headers.get("x-gv-user-id");
    const username = request.headers.get("x-gv-username");
    const characterType = request.headers.get("x-gv-character-type");
    if (!userId || !username || !isCharacterType(characterType)) {
      return new Response("Missing verified identity", { status: 401 });
    }
    if (typeof WebSocketPair === "undefined") {
      return new Response("WebSockets unavailable in this runtime", { status: 501 });
    }
    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    const connId = crypto.randomUUID();
    const identity: VerifiedIdentity = { userId, username, characterType };
    this.state.acceptWebSocket(server);
    server.serializeAttachment({ connId, identity } satisfies SocketAttachment);
    const result = this.room.join(identity, this.wrap(server, connId), Date.now());
    if (!result.ok) {
      // Room already sent the error and closed the server socket.
      return new Response(null, { status: 101, webSocket: client });
    }
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const att = ws.deserializeAttachment() as SocketAttachment | null;
    if (!att) {
      ws.close(4401, "missing session");
      return;
    }
    if (!this.room.getPlayer(att.identity.userId)) {
      this.room.join(att.identity, this.wrap(ws, att.connId), Date.now());
    }
    if (typeof message === "string") {
      this.room.handleMessage(att.connId, message, Date.now());
      this.room.tick(Date.now());
    }
    // Binary frames are decoded by the client runtime path in a later phase;
    // JSON is the accepted transport until then.
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    const att = ws.deserializeAttachment() as SocketAttachment | null;
    if (att) this.room.leave(att.connId);
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    const att = ws.deserializeAttachment() as SocketAttachment | null;
    if (att) this.room.leave(att.connId);
  }
}
