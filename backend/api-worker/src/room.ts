/**
 * GameVerse Multiplayer Networking 2.0 — room core + binary protocol.
 *
 * Pure, testable core (no Cloudflare APIs) used by the RoomServer
 * Durable Object in index.ts and by the load-simulation tests.
 * The Android client duplicates the small codec in apps/android/www.
 *
 * Architecture: server-authoritative, client-predicted,
 * interest-managed. One Durable Object per room/lobby; movement is
 * compact binary over a persistent WebSocket; join/leave/chat are
 * reliable JSON; D1 is never touched per movement packet.
 *
 * Binary protocol v1 (little-endian):
 *  Movement (client->server, 24 B): u8 type=1, u8 ver, u8 state,
 *    u8 pad, u32 seq, f32 x, f32 y, f32 z, f32 rot.
 *  Snapshot (server->client): u8 type=2, u8 ver, u8 count, u8 pad,
 *    u32 tick, then per player 32 B: u8 slot, u8 state, u16 pad,
 *    u32 ackSeq, f32 x, f32 y, f32 z, f32 rot, f32 vx, f32 vz.
 *  Ping/Pong (16 B): u8 type=3/4, u8 ver, u16 pad, u32 seq, f64 t.
 */
import { scoreAntiCheatRisk, type AntiCheatRisk } from "./security-hardening.ts";
export type { AntiCheatRisk } from "./security-hardening.ts";
export const PROTOCOL_VERSION = 1;
export const MSG_MOVE = 1, MSG_SNAPSHOT = 2, MSG_PING = 3, MSG_PONG = 4;
export const MOVE_BYTES = 24, SNAP_HEADER = 8, SNAP_PLAYER = 32, PING_BYTES = 16;
/** Protected character controller limits (platform-controlled). */
export const MOVE_LIMITS = {
  walk: 4.2, sprint: 6, jumpVel: 6.57,
  speedTolerance: 1.4, slack: 0.6, maxCoord: 100_000,
  maxPacketsPerSecond: 40, snapshotHz: 20, moveHz: 20,
};
export interface MoveMsg {
  seq: number; x: number; y: number; z: number; rot: number; state: number;
}
export interface SnapPlayer {
  slot: number; state: number; ackSeq: number;
  x: number; y: number; z: number; rot: number; vx: number; vz: number;
}
export function encodeMove(m: MoveMsg): ArrayBuffer {
  const buf = new ArrayBuffer(MOVE_BYTES), dv = new DataView(buf);
  dv.setUint8(0, MSG_MOVE); dv.setUint8(1, PROTOCOL_VERSION);
  dv.setUint8(2, m.state & 0xff);
  dv.setUint32(4, m.seq >>> 0, true);
  dv.setFloat32(8, m.x, true); dv.setFloat32(12, m.y, true);
  dv.setFloat32(16, m.z, true); dv.setFloat32(20, m.rot, true);
  return buf;
}
export function decodeMove(buf: ArrayBuffer): MoveMsg | null {
  if (buf.byteLength !== MOVE_BYTES) return null;
  const dv = new DataView(buf);
  if (dv.getUint8(0) !== MSG_MOVE || dv.getUint8(1) !== PROTOCOL_VERSION) return null;
  const m: MoveMsg = { state: dv.getUint8(2), seq: dv.getUint32(4, true),
    x: dv.getFloat32(8, true), y: dv.getFloat32(12, true),
    z: dv.getFloat32(16, true), rot: dv.getFloat32(20, true) };
  if (![m.x, m.y, m.z, m.rot].every(Number.isFinite)) return null;
  return m;
}
export function encodeSnapshot(tick: number, players: SnapPlayer[]): ArrayBuffer {
  const buf = new ArrayBuffer(SNAP_HEADER + players.length * SNAP_PLAYER);
  const dv = new DataView(buf);
  dv.setUint8(0, MSG_SNAPSHOT); dv.setUint8(1, PROTOCOL_VERSION);
  dv.setUint8(2, players.length); dv.setUint32(4, tick >>> 0, true);
  players.forEach((p, i) => {
    const o = SNAP_HEADER + i * SNAP_PLAYER;
    dv.setUint8(o, p.slot); dv.setUint8(o + 1, p.state & 0xff);
    dv.setUint32(o + 4, p.ackSeq >>> 0, true);
    dv.setFloat32(o + 8, p.x, true); dv.setFloat32(o + 12, p.y, true);
    dv.setFloat32(o + 16, p.z, true); dv.setFloat32(o + 20, p.rot, true);
    dv.setFloat32(o + 24, p.vx, true); dv.setFloat32(o + 28, p.vz, true);
  });
  return buf;
}
export function decodeSnapshot(buf: ArrayBuffer):
  { tick: number; players: SnapPlayer[] } | null {
  if (buf.byteLength < SNAP_HEADER) return null;
  const dv = new DataView(buf);
  if (dv.getUint8(0) !== MSG_SNAPSHOT || dv.getUint8(1) !== PROTOCOL_VERSION) return null;
  const count = dv.getUint8(2);
  if (buf.byteLength !== SNAP_HEADER + count * SNAP_PLAYER) return null;
  const players: SnapPlayer[] = [];
  for (let i = 0; i < count; i++) {
    const o = SNAP_HEADER + i * SNAP_PLAYER;
    players.push({ slot: dv.getUint8(o), state: dv.getUint8(o + 1),
      ackSeq: dv.getUint32(o + 4, true),
      x: dv.getFloat32(o + 8, true), y: dv.getFloat32(o + 12, true),
      z: dv.getFloat32(o + 16, true), rot: dv.getFloat32(o + 20, true),
      vx: dv.getFloat32(o + 24, true), vz: dv.getFloat32(o + 28, true) });
  }
  return { tick: dv.getUint32(4, true), players };
}
export function encodePing(type: number, seq: number, t: number): ArrayBuffer {
  const buf = new ArrayBuffer(PING_BYTES), dv = new DataView(buf);
  dv.setUint8(0, type); dv.setUint8(1, PROTOCOL_VERSION);
  dv.setUint32(4, seq >>> 0, true); dv.setFloat64(8, t, true);
  return buf;
}
export interface RoomMember {
  userId: string; username: string; character: string; slot: number;
  x: number; y: number; z: number; rot: number; vx: number; vz: number;
  state: number; lastSeq: number; lastMoveAt: number; joinedAt: number;
  violations: number; windowStart: number; windowCount: number;
  lastChatAt: number;
  /** Anti-cheat (Phase 9): server-observed reject counts by reason. */
  violationCounts: Record<string, number>; movesAccepted: number;
}
export type MoveResult =
  | { ok: true }
  | { ok: false; reason: string; risk?: AntiCheatRisk;
      correction?: { seq: number; x: number; y: number; z: number } };

/** Interest tiers: distance -> snapshot every N ticks (20 Hz base). */
export function interestEvery(distance: number): number {
  if (distance <= 30) return 1;        // nearby: 20 Hz
  if (distance <= 80) return 3;        // medium: ~6.7 Hz
  if (distance <= 160) return 10;      // far: 2 Hz
  return 20;                           // irrelevant: 1 Hz heartbeat state
}

export class RoomCore {
  capacity: number;
  members = new Map<string, RoomMember>();
  tick = 0;
  private lastSent = new Map<string, Map<string, number>>();
  stats = { movesAccepted: 0, movesRejected: 0, snapshotsSent: 0,
    snapshotBytes: 0, corrections: 0 };
  constructor(capacity: number) {
    this.capacity = Math.max(1, Math.min(50, Math.floor(capacity) || 1));
  }
  join(userId: string, username: string, character: string,
       x = 0, y = 0, z = 0, now = Date.now()): RoomMember | null {
    const existing = this.members.get(userId);
    if (existing) { existing.username = username; return existing; }
    if (this.members.size >= this.capacity) return null;
    const used = new Set([...this.members.values()].map((m) => m.slot));
    let slot = 0; while (used.has(slot)) slot++;
    const m: RoomMember = { userId, username, character, slot, x, y, z,
      rot: 0, vx: 0, vz: 0, state: 0, lastSeq: -1, lastMoveAt: now,
      joinedAt: now, violations: 0, windowStart: now, windowCount: 0,
      lastChatAt: 0, violationCounts: {}, movesAccepted: 0 };
    this.members.set(userId, m);
    return m;
  }
  leave(userId: string): RoomMember | null {
    const m = this.members.get(userId) ?? null;
    this.members.delete(userId); this.lastSent.delete(userId);
    for (const s of this.lastSent.values()) s.delete(userId);
    return m;
  }
  /** Server-authoritative movement validation. Never trusts client. */
  applyMove(userId: string, msg: MoveMsg, now = Date.now()): MoveResult {
    const m = this.members.get(userId);
    const reject = (reason: string, correction = false): MoveResult => {
      this.stats.movesRejected++;
      if (correction && m) this.stats.corrections++;
      if (m) m.violationCounts[reason] = (m.violationCounts[reason] ?? 0) + 1;
      return { ok: false, reason, ...(m ? { risk: this.riskFor(userId, now)! } : {}),
        ...(correction && m
        ? { correction: { seq: msg.seq, x: m.x, y: m.y, z: m.z } } : {}) };
    };
    if (!m) return reject("not_in_room");
    if (Math.abs(msg.x) > MOVE_LIMITS.maxCoord ||
        Math.abs(msg.y) > MOVE_LIMITS.maxCoord ||
        Math.abs(msg.z) > MOVE_LIMITS.maxCoord) return reject("out_of_bounds", true);
    if (msg.seq <= m.lastSeq) return reject("stale_sequence");
    // Rate limit: bounded packets per rolling second.
    if (now - m.windowStart >= 1000) { m.windowStart = now; m.windowCount = 0; }
    if (++m.windowCount > MOVE_LIMITS.maxPacketsPerSecond) {
      m.violations++; return reject("rate_limited");
    }
    const dt = Math.max(0.001, Math.min(1, (now - m.lastMoveAt) / 1000));
    const dx = msg.x - m.x, dz = msg.z - m.z, dy = msg.y - m.y;
    const dist = Math.hypot(dx, dz);
    const maxDist = MOVE_LIMITS.sprint * MOVE_LIMITS.speedTolerance * dt
      + MOVE_LIMITS.slack;
    // First move after join sets spawn (server placed the player).
    if (m.lastSeq >= 0 && dist > maxDist) {
      m.violations++; return reject("teleport_or_speed", true);
    }
    if (m.lastSeq >= 0 && Math.abs(dy) >
        MOVE_LIMITS.jumpVel * 1.6 * dt + MOVE_LIMITS.slack) {
      m.violations++; return reject("vertical_speed", true);
    }
    m.vx = dx / dt; m.vz = dz / dt;
    m.x = msg.x; m.y = msg.y; m.z = msg.z; m.rot = msg.rot;
    m.state = msg.state; m.lastSeq = msg.seq; m.lastMoveAt = now;
    this.stats.movesAccepted++; m.movesAccepted++;
    return { ok: true };
  }
  /** Phase 9 anti-cheat risk for one member (null if not in room). */
  riskFor(userId: string, now = Date.now()): AntiCheatRisk | null {
    const m = this.members.get(userId);
    if (!m) return null;
    return scoreAntiCheatRisk({ violations: m.violationCounts,
      acceptedMoves: m.movesAccepted,
      sessionSeconds: Math.max(0, (now - m.joinedAt) / 1000) });
  }
  validateChat(userId: string, text: unknown, now = Date.now()):
    { ok: true; text: string } | { ok: false; reason: string } {
    const m = this.members.get(userId);
    if (!m) return { ok: false, reason: "not_in_room" };
    if (typeof text !== "string") return { ok: false, reason: "bad_text" };
    const clean = text.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 300);
    if (!clean) return { ok: false, reason: "empty" };
    if (now - m.lastChatAt < 500) {
      m.violationCounts.chat_rate_limited = (m.violationCounts.chat_rate_limited ?? 0) + 1;
      return { ok: false, reason: "rate_limited" };
    }
    m.lastChatAt = now;
    return { ok: true, text: clean };
  }
  /** Interest-managed snapshot for one recipient at the current tick. */
  snapshotFor(recipientId: string): ArrayBuffer | null {
    const me = this.members.get(recipientId);
    if (!me) return null;
    let sent = this.lastSent.get(recipientId);
    if (!sent) { sent = new Map(); this.lastSent.set(recipientId, sent); }
    const players: SnapPlayer[] = [];
    for (const m of this.members.values()) {
      if (m.userId === recipientId) {
        // Always ack own input for reconciliation.
        players.push({ slot: m.slot, state: m.state, ackSeq: Math.max(0, m.lastSeq),
          x: m.x, y: m.y, z: m.z, rot: m.rot, vx: m.vx, vz: m.vz });
        continue;
      }
      const d = Math.hypot(m.x - me.x, m.z - me.z);
      const every = interestEvery(d);
      const last = sent.get(m.userId);
      if (last !== undefined && this.tick - last < every) continue;
      sent.set(m.userId, this.tick);
      players.push({ slot: m.slot, state: m.state, ackSeq: Math.max(0, m.lastSeq),
        x: m.x, y: m.y, z: m.z, rot: m.rot, vx: m.vx, vz: m.vz });
    }
    const buf = encodeSnapshot(this.tick, players);
    this.stats.snapshotsSent++; this.stats.snapshotBytes += buf.byteLength;
    return buf;
  }
  advanceTick(): number { return ++this.tick; }
  memberList() {
    return [...this.members.values()].sort((a, b) => a.slot - b.slot)
      .map((m) => ({ userId: m.userId, username: m.username, slot: m.slot,
        character: m.character, x: m.x, y: m.y, z: m.z, rot: m.rot }));
  }
}
