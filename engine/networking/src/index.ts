/**
 * GameVerse multiplayer wire protocol (Phase 6).
 *
 * Two codecs:
 *  - JSON for control/chat messages, strictly validated on decode. Unknown
 *    message types, missing fields, wrong types and out-of-range values are
 *    rejected with ProtocolError — the server never acts on unvalidated input.
 *  - A compact binary codec (DataView, fixed layout) for the hot path:
 *    movement input intents and state deltas.
 *
 * Clients send *intents* (direction/buttons), never authoritative positions.
 * `claimedPosition` may be attached for debugging/prediction checks; the
 * server only uses it to detect teleport attempts.
 */
import {
  PLATFORM, isCharacterType, validateChatMessage,
  type CharacterState, type CharacterType, type Vec3,
} from "../../../packages/shared-types/src/index.ts";

export const PROTOCOL_VERSION = 1;

export class ProtocolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProtocolError";
  }
}

export interface InputIntent {
  seq: number;
  /** Strafe axis, -1 (left) .. 1 (right), relative to yaw. */
  moveX: number;
  /** Forward axis, -1 (back) .. 1 (forward), relative to yaw. */
  moveZ: number;
  yaw: number;
  run: boolean;
  jump: boolean;
  crouch: boolean;
  /** Client-claimed frame time; the server clamps it to real elapsed time. */
  dtMs?: number;
  /** Untrusted client position claim; used only for cheat detection. */
  claimedPosition?: Vec3;
}

export interface PlayerSnapshot {
  userId: string;
  /** Small numeric slot (1..50) used by the binary codec. */
  slot: number;
  username: string;
  characterType: CharacterType;
  position: Vec3;
  yaw: number;
  state: CharacterState;
  /** Last input sequence the server has applied for this player. */
  lastSeq: number;
}

export type ClientMessage =
  | { type: "join"; ticket: string }
  | { type: "input"; input: InputIntent }
  | { type: "chat"; text: string }
  | { type: "ping"; clientTime: number }
  | { type: "leave" };

export type ServerMessage =
  | {
      type: "welcome"; roomId: string; serverTime: number; tickRate: number;
      self: PlayerSnapshot; players: PlayerSnapshot[];
    }
  | { type: "state"; tick: number; serverTime: number; ackSeq: number; players: PlayerSnapshot[] }
  | { type: "player_joined"; player: PlayerSnapshot }
  | { type: "player_left"; userId: string }
  | {
      type: "chat_message"; userId: string; username: string;
      characterType: CharacterType; text: string; at: number;
    }
  | { type: "pong"; clientTime: number; serverTime: number }
  | { type: "error"; code: string; message: string };

export type WireMessage = ClientMessage | ServerMessage;

/* ------------------------------------------------------------------ */
/* Validation helpers                                                  */
/* ------------------------------------------------------------------ */

function fail(msg: string): never {
  throw new ProtocolError(msg);
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function reqString(o: Record<string, unknown>, key: string, max = 512): string {
  const v = o[key];
  if (typeof v !== "string" || v.length === 0 || v.length > max) fail(`"${key}" must be a non-empty string`);
  return v as string;
}

function reqNumber(o: Record<string, unknown>, key: string, min = -Infinity, max = Infinity): number {
  const v = o[key];
  if (typeof v !== "number" || !Number.isFinite(v) || v < min || v > max) {
    fail(`"${key}" must be a finite number in range`);
  }
  return v as number;
}

function reqBool(o: Record<string, unknown>, key: string): boolean {
  if (typeof o[key] !== "boolean") fail(`"${key}" must be a boolean`);
  return o[key] as boolean;
}

function reqVec3(v: unknown, key: string): Vec3 {
  if (!isRecord(v)) fail(`"${key}" must be an object`);
  return {
    x: reqNumber(v, "x", -100000, 100000),
    y: reqNumber(v, "y", -100000, 100000),
    z: reqNumber(v, "z", -100000, 100000),
  };
}

const CHARACTER_STATES: readonly string[] = [
  "idle", "walk", "run", "jump", "fall", "land", "crouch", "swim", "climb", "death", "respawn",
];

export function validateInputIntent(v: unknown): InputIntent {
  if (!isRecord(v)) fail("input must be an object");
  const seq = v.seq;
  if (typeof seq !== "number" || !Number.isInteger(seq) || seq < 0 || seq > 0xffffffff) {
    fail("input.seq must be a uint32");
  }
  const input: InputIntent = {
    seq,
    moveX: reqNumber(v, "moveX", -1, 1),
    moveZ: reqNumber(v, "moveZ", -1, 1),
    // Any finite yaw is accepted (clients may accumulate rotation);
    // consumers normalise with sin/cos, which are periodic.
    yaw: reqNumber(v, "yaw", -1e6, 1e6),
    run: reqBool(v, "run"),
    jump: reqBool(v, "jump"),
    crouch: reqBool(v, "crouch"),
  };
  if (v.dtMs !== undefined) input.dtMs = reqNumber(v, "dtMs", 0, 1000);
  if (v.claimedPosition !== undefined) input.claimedPosition = reqVec3(v.claimedPosition, "claimedPosition");
  return input;
}

export function validatePlayerSnapshot(v: unknown): PlayerSnapshot {
  if (!isRecord(v)) fail("player must be an object");
  if (!isCharacterType(v.characterType)) fail("player.characterType must be 'boy' or 'girl'");
  if (typeof v.state !== "string" || !CHARACTER_STATES.includes(v.state)) fail("player.state is invalid");
  const slot = v.slot;
  if (typeof slot !== "number" || !Number.isInteger(slot) || slot < 1 || slot > PLATFORM.maxPlayersPerRoom) {
    fail("player.slot out of range");
  }
  const lastSeq = v.lastSeq;
  if (typeof lastSeq !== "number" || !Number.isInteger(lastSeq) || lastSeq < 0) fail("player.lastSeq invalid");
  return {
    userId: reqString(v, "userId", 128),
    slot,
    username: reqString(v, "username", 64),
    characterType: v.characterType,
    position: reqVec3(v.position, "position"),
    yaw: reqNumber(v, "yaw"),
    state: v.state as CharacterState,
    lastSeq,
  };
}

function validateSnapshotList(v: unknown): PlayerSnapshot[] {
  if (!Array.isArray(v) || v.length > PLATFORM.maxPlayersPerRoom) fail("players must be an array of <= 50");
  return v.map(validatePlayerSnapshot);
}

/* ------------------------------------------------------------------ */
/* JSON codec                                                          */
/* ------------------------------------------------------------------ */

export function encodeMessage(msg: WireMessage): string {
  // Validate on the way out too, so a bug never puts junk on the wire.
  decodeMessage(msg);
  return JSON.stringify(msg);
}

export function decodeMessage(raw: string | unknown): WireMessage {
  let v: unknown = raw;
  if (typeof raw === "string") {
    if (raw.length > 65536) fail("message too large");
    try {
      v = JSON.parse(raw);
    } catch {
      fail("message is not valid JSON");
    }
  }
  if (!isRecord(v)) fail("message must be an object");
  switch (v.type) {
    case "join":
      return { type: "join", ticket: reqString(v, "ticket", 4096) };
    case "input":
      return { type: "input", input: validateInputIntent(v.input) };
    case "chat": {
      const text = reqString(v, "text", PLATFORM.maxChatMessageLength + 50);
      const err = validateChatMessage(text);
      if (err) fail(err);
      return { type: "chat", text: text.trim() };
    }
    case "ping":
      return { type: "ping", clientTime: reqNumber(v, "clientTime", 0) };
    case "leave":
      return { type: "leave" };
    case "welcome":
      return {
        type: "welcome",
        roomId: reqString(v, "roomId", 256),
        serverTime: reqNumber(v, "serverTime", 0),
        tickRate: reqNumber(v, "tickRate", 1, 240),
        self: validatePlayerSnapshot(v.self),
        players: validateSnapshotList(v.players),
      };
    case "state": {
      const tick = v.tick;
      const ackSeq = v.ackSeq;
      if (typeof tick !== "number" || !Number.isInteger(tick) || tick < 0) fail("state.tick invalid");
      if (typeof ackSeq !== "number" || !Number.isInteger(ackSeq) || ackSeq < 0) fail("state.ackSeq invalid");
      return {
        type: "state", tick, ackSeq,
        serverTime: reqNumber(v, "serverTime", 0),
        players: validateSnapshotList(v.players),
      };
    }
    case "player_joined":
      return { type: "player_joined", player: validatePlayerSnapshot(v.player) };
    case "player_left":
      return { type: "player_left", userId: reqString(v, "userId", 128) };
    case "chat_message": {
      if (!isCharacterType(v.characterType)) fail("chat_message.characterType invalid");
      const text = reqString(v, "text", PLATFORM.maxChatMessageLength);
      return {
        type: "chat_message",
        userId: reqString(v, "userId", 128),
        username: reqString(v, "username", 64),
        characterType: v.characterType,
        text,
        at: reqNumber(v, "at", 0),
      };
    }
    case "pong":
      return {
        type: "pong",
        clientTime: reqNumber(v, "clientTime", 0),
        serverTime: reqNumber(v, "serverTime", 0),
      };
    case "error":
      return { type: "error", code: reqString(v, "code", 64), message: reqString(v, "message", 512) };
    default:
      fail(`unknown message type: ${String(v.type)}`);
  }
}

/* ------------------------------------------------------------------ */
/* Binary codec (hot path)                                             */
/*                                                                     */
/* Input frame (16 bytes, little-endian):                              */
/*   u8 version, u8 kind=1, u32 seq, u16 dtMs, i8 moveX*127,           */
/*   i8 moveZ*127, f32 yaw, u8 flags (run|jump<<1|crouch<<2), u8 pad   */
/* State delta frame:                                                  */
/*   u8 version, u8 kind=2, u16 count, u32 tick, u32 ackSeq,           */
/*   then per player (22 bytes): u8 slot, u8 stateCode, u32 lastSeq,   */
/*   f32 x, f32 y, f32 z, f32 yaw                                     */
/* ------------------------------------------------------------------ */

const KIND_INPUT = 1;
const KIND_STATE = 2;
export const INPUT_FRAME_BYTES = 16;
export const STATE_HEADER_BYTES = 12;
export const STATE_PLAYER_BYTES = 22;

const STATE_TO_CODE = new Map(CHARACTER_STATES.map((s, i) => [s, i]));

export function encodeInputBinary(input: InputIntent): Uint8Array {
  validateInputIntent(input);
  const buf = new ArrayBuffer(INPUT_FRAME_BYTES);
  const dv = new DataView(buf);
  dv.setUint8(0, PROTOCOL_VERSION);
  dv.setUint8(1, KIND_INPUT);
  dv.setUint32(2, input.seq >>> 0, true);
  dv.setUint16(6, Math.min(1000, Math.round(input.dtMs ?? 0)), true);
  dv.setInt8(8, Math.round(Math.max(-1, Math.min(1, input.moveX)) * 127));
  dv.setInt8(9, Math.round(Math.max(-1, Math.min(1, input.moveZ)) * 127));
  dv.setFloat32(10, input.yaw, true);
  dv.setUint8(14, (input.run ? 1 : 0) | (input.jump ? 2 : 0) | (input.crouch ? 4 : 0));
  dv.setUint8(15, 0);
  return new Uint8Array(buf);
}

export function decodeInputBinary(data: Uint8Array): InputIntent {
  if (data.byteLength !== INPUT_FRAME_BYTES) fail("input frame has wrong length");
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (dv.getUint8(0) !== PROTOCOL_VERSION) fail("unsupported protocol version");
  if (dv.getUint8(1) !== KIND_INPUT) fail("not an input frame");
  const flags = dv.getUint8(14);
  return validateInputIntent({
    seq: dv.getUint32(2, true),
    dtMs: dv.getUint16(6, true),
    moveX: dv.getInt8(8) / 127,
    moveZ: dv.getInt8(9) / 127,
    yaw: dv.getFloat32(10, true),
    run: (flags & 1) !== 0,
    jump: (flags & 2) !== 0,
    crouch: (flags & 4) !== 0,
  });
}

export interface BinaryPlayerState {
  slot: number;
  state: CharacterState;
  lastSeq: number;
  position: Vec3;
  yaw: number;
}

export interface BinaryStateDelta {
  tick: number;
  ackSeq: number;
  players: BinaryPlayerState[];
}

export function encodeStateDeltaBinary(delta: BinaryStateDelta): Uint8Array {
  if (delta.players.length > PLATFORM.maxPlayersPerRoom) fail("too many players in delta");
  const buf = new ArrayBuffer(STATE_HEADER_BYTES + delta.players.length * STATE_PLAYER_BYTES);
  const dv = new DataView(buf);
  dv.setUint8(0, PROTOCOL_VERSION);
  dv.setUint8(1, KIND_STATE);
  dv.setUint16(2, delta.players.length, true);
  dv.setUint32(4, delta.tick >>> 0, true);
  dv.setUint32(8, delta.ackSeq >>> 0, true);
  delta.players.forEach((p, i) => {
    const off = STATE_HEADER_BYTES + i * STATE_PLAYER_BYTES;
    if (!Number.isInteger(p.slot) || p.slot < 1 || p.slot > PLATFORM.maxPlayersPerRoom) fail("slot out of range");
    const code = STATE_TO_CODE.get(p.state);
    if (code === undefined) fail("invalid character state");
    dv.setUint8(off, p.slot);
    dv.setUint8(off + 1, code);
    dv.setUint32(off + 2, p.lastSeq >>> 0, true);
    dv.setFloat32(off + 6, p.position.x, true);
    dv.setFloat32(off + 10, p.position.y, true);
    dv.setFloat32(off + 14, p.position.z, true);
    dv.setFloat32(off + 18, p.yaw, true);
  });
  return new Uint8Array(buf);
}

export function decodeStateDeltaBinary(data: Uint8Array): BinaryStateDelta {
  if (data.byteLength < STATE_HEADER_BYTES) fail("state frame too short");
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (dv.getUint8(0) !== PROTOCOL_VERSION) fail("unsupported protocol version");
  if (dv.getUint8(1) !== KIND_STATE) fail("not a state frame");
  const count = dv.getUint16(2, true);
  if (count > PLATFORM.maxPlayersPerRoom) fail("too many players in delta");
  if (data.byteLength !== STATE_HEADER_BYTES + count * STATE_PLAYER_BYTES) fail("state frame length mismatch");
  const players: BinaryPlayerState[] = [];
  for (let i = 0; i < count; i++) {
    const off = STATE_HEADER_BYTES + i * STATE_PLAYER_BYTES;
    const state = CHARACTER_STATES[dv.getUint8(off + 1)];
    if (!state) fail("invalid character state code");
    players.push({
      slot: dv.getUint8(off),
      state: state as CharacterState,
      lastSeq: dv.getUint32(off + 2, true),
      position: {
        x: dv.getFloat32(off + 6, true),
        y: dv.getFloat32(off + 10, true),
        z: dv.getFloat32(off + 14, true),
      },
      yaw: dv.getFloat32(off + 18, true),
    });
  }
  return { tick: dv.getUint32(4, true), ackSeq: dv.getUint32(8, true), players };
}

/* ------------------------------------------------------------------ */
/* Sequence numbers (uint32 wraparound)                                */
/* ------------------------------------------------------------------ */

/** True when `seq` is strictly newer than `last` (serial-number arithmetic). */
export function isNewerSeq(seq: number, last: number): boolean {
  const diff = ((seq >>> 0) - (last >>> 0)) | 0;
  return diff > 0;
}

export class SequenceTracker {
  private last = -1;
  /** Returns true and records the seq when it is newer than all previous. */
  accept(seq: number): boolean {
    if (this.last === -1 || isNewerSeq(seq, this.last)) {
      this.last = seq >>> 0;
      return true;
    }
    return false;
  }
  get lastSeq(): number {
    return this.last === -1 ? 0 : this.last;
  }
}

/* ------------------------------------------------------------------ */
/* Movement integration shared by prediction and the server            */
/* ------------------------------------------------------------------ */

export const CROUCH_SPEED = 2.5;

export function inputSpeed(input: InputIntent): number {
  if (input.crouch) return CROUCH_SPEED;
  return input.run ? PLATFORM.maxRunSpeed : PLATFORM.maxWalkSpeed;
}

export function inputState(input: InputIntent): CharacterState {
  const moving = Math.hypot(input.moveX, input.moveZ) > 0.01;
  if (!moving) return input.crouch ? "crouch" : "idle";
  if (input.crouch) return "crouch";
  return input.run ? "run" : "walk";
}

/**
 * Integrate one input intent horizontally. The direction is normalised, so a
 * diagonal (or a forged magnitude > 1, already rejected by validation) can
 * never exceed the protected character speed. Y is untouched: vertical
 * motion (jump/gravity) is integrated by the character controller / room.
 */
export function applyInputMovement(pos: Vec3, input: InputIntent, dtSeconds: number): Vec3 {
  const dt = Math.max(0, Math.min(dtSeconds, 0.25));
  const len = Math.hypot(input.moveX, input.moveZ);
  if (len < 0.001 || dt === 0) return { ...pos };
  const nx = input.moveX / Math.max(1, len);
  const nz = input.moveZ / Math.max(1, len);
  const sin = Math.sin(input.yaw);
  const cos = Math.cos(input.yaw);
  // Forward is -Z rotated by yaw; right is +X rotated by yaw.
  const worldX = nx * cos - nz * sin;
  const worldZ = -nx * sin - nz * cos;
  const speed = inputSpeed(input);
  return {
    x: pos.x + worldX * speed * dt,
    y: pos.y,
    z: pos.z + worldZ * speed * dt,
  };
}

/* ------------------------------------------------------------------ */
/* Client prediction + server reconciliation                           */
/* ------------------------------------------------------------------ */

interface PendingInput {
  input: InputIntent;
  dtSeconds: number;
}

export class ClientPredictor {
  position: Vec3;
  private pending: PendingInput[] = [];

  constructor(start: Vec3) {
    this.position = { ...start };
  }

  /** Apply a local input immediately (prediction) and remember it for replay. */
  applyLocal(input: InputIntent, dtSeconds: number): Vec3 {
    this.position = applyInputMovement(this.position, input, dtSeconds);
    this.pending.push({ input, dtSeconds });
    if (this.pending.length > 256) this.pending.shift();
    return { ...this.position };
  }

  /**
   * Accept the authoritative position for inputs up to `ackSeq`, drop those,
   * and replay the still-unacknowledged inputs on top. Returns the corrected
   * predicted position.
   */
  reconcile(authoritative: Vec3, ackSeq: number): Vec3 {
    this.pending = this.pending.filter((p) => isNewerSeq(p.input.seq, ackSeq));
    let pos = { ...authoritative };
    for (const p of this.pending) pos = applyInputMovement(pos, p.input, p.dtSeconds);
    this.position = pos;
    return { ...pos };
  }

  get pendingCount(): number {
    return this.pending.length;
  }
}

/* ------------------------------------------------------------------ */
/* Remote-player interpolation                                         */
/* ------------------------------------------------------------------ */

interface TimedSnapshot {
  atMs: number;
  position: Vec3;
  yaw: number;
  state: CharacterState;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function lerpAngle(a: number, b: number, t: number): number {
  let diff = (b - a) % (Math.PI * 2);
  if (diff > Math.PI) diff -= Math.PI * 2;
  if (diff < -Math.PI) diff += Math.PI * 2;
  return a + diff * t;
}

export class InterpolationBuffer {
  private buffers = new Map<string, TimedSnapshot[]>();

  push(userId: string, snap: { position: Vec3; yaw: number; state: CharacterState }, atMs: number): void {
    const list = this.buffers.get(userId) ?? [];
    if (list.length > 0 && atMs <= list[list.length - 1].atMs) return; // stale
    list.push({ atMs, position: { ...snap.position }, yaw: snap.yaw, state: snap.state });
    while (list.length > 32) list.shift();
    this.buffers.set(userId, list);
  }

  remove(userId: string): void {
    this.buffers.delete(userId);
  }

  /**
   * Sample a remote player at render time (typically now - interpolation
   * delay). Before the first snapshot returns it; after the last, holds it
   * (no extrapolation, so players never drift through walls on packet loss).
   */
  sample(userId: string, renderTimeMs: number): TimedSnapshot | null {
    const list = this.buffers.get(userId);
    if (!list || list.length === 0) return null;
    if (renderTimeMs <= list[0].atMs) return { ...list[0], position: { ...list[0].position } };
    for (let i = 1; i < list.length; i++) {
      if (renderTimeMs <= list[i].atMs) {
        const a = list[i - 1];
        const b = list[i];
        const t = (renderTimeMs - a.atMs) / (b.atMs - a.atMs);
        return {
          atMs: renderTimeMs,
          position: {
            x: lerp(a.position.x, b.position.x, t),
            y: lerp(a.position.y, b.position.y, t),
            z: lerp(a.position.z, b.position.z, t),
          },
          yaw: lerpAngle(a.yaw, b.yaw, t),
          state: b.state,
        };
      }
    }
    const last = list[list.length - 1];
    return { ...last, position: { ...last.position } };
  }
}
