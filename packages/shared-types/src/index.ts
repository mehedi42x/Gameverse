/**
 * GameVerse shared types and pure validation logic.
 * Used by the website, API Worker, engine, SDK and Android runtime so the
 * platform rules exist in exactly one place.
 */

export type CharacterType = "boy" | "girl";
export const CHARACTER_TYPES: readonly CharacterType[] = ["boy", "girl"];

export type CharacterState =
  | "idle" | "walk" | "run" | "jump" | "fall" | "land"
  | "crouch" | "swim" | "climb" | "death" | "respawn";

export type GameStatus = "draft" | "in_review" | "published" | "rejected" | "taken_down";
export type VersionStatus = "draft" | "processing" | "in_review" | "published" | "rejected" | "superseded";

export interface UserProfile {
  id: string;
  username: string;
  email: string;
  avatarUrl: string | null;
  characterType: CharacterType | null;
  developerEnabled: boolean;
  isAdmin: boolean;
  createdAt: string;
}

export interface GameSummary {
  id: string;
  developerId: string;
  developerUsername: string;
  title: string;
  description: string;
  category: string;
  thumbnailUrl: string | null;
  status: GameStatus;
  maxPlayers: number;
  currentVersion: string | null;
  playCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface GameManifest {
  formatVersion: 1;
  gameId: string;
  developerId: string;
  version: string;
  engineCompatibility: string;
  entryScene: string;
  maxPlayers: number;
  gameMode: string;
  permissions: string[];
  assets: string[];
}

export interface Vec3 { x: number; y: number; z: number }

export const PLATFORM = {
  maxPlayersPerRoom: 50,
  voiceHearingDistance: 20,
  voiceSubscribeDistance: 18,
  voiceUnsubscribeDistance: 22,
  maxChatMessageLength: 300,
  maxRunSpeed: 9, // game units / second, enforced server-side
  maxWalkSpeed: 5,
} as const;

/** Paths a developer package may never contain: protected character system. */
export const PROTECTED_PACKAGE_PATHS: readonly string[] = [
  "character/", "characters/", "engine/", "protected/",
  "boy.glb", "girl.glb", "character-controller", "animation-library",
];

export function isCharacterType(v: unknown): v is CharacterType {
  return v === "boy" || v === "girl";
}

const USERNAME_RE = /^[A-Za-z][A-Za-z0-9_]{2,19}$/;
export function validateUsername(v: unknown): string | null {
  if (typeof v !== "string" || !USERNAME_RE.test(v)) {
    return "Username must be 3-20 characters, start with a letter, and use only letters, numbers or _";
  }
  return null;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
export function validateEmail(v: unknown): string | null {
  if (typeof v !== "string" || v.length > 254 || !EMAIL_RE.test(v)) return "Enter a valid email address";
  return null;
}

export function validatePassword(v: unknown): string | null {
  if (typeof v !== "string" || v.length < 10 || v.length > 128) {
    return "Password must be 10-128 characters";
  }
  if (!/[a-z]/.test(v) || !/[A-Z]/.test(v) || !/[0-9]/.test(v)) {
    return "Password must include lowercase, uppercase and a number";
  }
  return null;
}

export function validateGameTitle(v: unknown): string | null {
  if (typeof v !== "string" || v.trim().length < 3 || v.trim().length > 60) {
    return "Title must be 3-60 characters";
  }
  return null;
}

export function validateChatMessage(v: unknown): string | null {
  if (typeof v !== "string") return "Message must be text";
  const t = v.trim();
  if (t.length === 0) return "Message is empty";
  if (t.length > PLATFORM.maxChatMessageLength) return `Message is over ${PLATFORM.maxChatMessageLength} characters`;
  return null;
}

/** Validate a game package manifest. Returns a list of problems (empty = valid). */
export function validateManifest(m: unknown): string[] {
  const problems: string[] = [];
  if (typeof m !== "object" || m === null) return ["Manifest must be an object"];
  const o = m as Record<string, unknown>;
  if (o.formatVersion !== 1) problems.push("formatVersion must be 1");
  for (const key of ["gameId", "developerId", "version", "engineCompatibility", "entryScene", "gameMode"]) {
    if (typeof o[key] !== "string" || (o[key] as string).length === 0) problems.push(`${key} is required`);
  }
  if (typeof o.maxPlayers !== "number" || o.maxPlayers < 1 || o.maxPlayers > PLATFORM.maxPlayersPerRoom) {
    problems.push(`maxPlayers must be 1-${PLATFORM.maxPlayersPerRoom}`);
  }
  if (!Array.isArray(o.permissions) || o.permissions.some((p) => typeof p !== "string")) {
    problems.push("permissions must be a string array");
  }
  if (!Array.isArray(o.assets) || o.assets.some((a) => typeof a !== "string")) {
    problems.push("assets must be a string array");
  } else {
    for (const asset of o.assets as string[]) {
      if (asset.includes("..") || asset.startsWith("/") || asset.includes("\\")) {
        problems.push(`Unsafe asset path: ${asset}`);
      }
      const lower = asset.toLowerCase();
      if (PROTECTED_PACKAGE_PATHS.some((p) => lower.includes(p))) {
        problems.push(`Protected platform asset may not be replaced: ${asset}`);
      }
    }
  }
  return problems;
}

export function distance(a: Vec3, b: Vec3): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

/**
 * Proximity voice volume for a listener/speaker distance.
 * 0-5 loud, 5-10 normal, 10-15 quiet, 15-20 very quiet, beyond 20 silent.
 */
export function proximityVolume(d: number): number {
  if (!Number.isFinite(d) || d > PLATFORM.voiceHearingDistance) return 0;
  if (d <= 5) return 1;
  if (d <= 10) return 0.7;
  if (d <= 15) return 0.4;
  return 0.15;
}

/** Subscription hysteresis: subscribe inside 18, unsubscribe beyond 22. */
export function shouldSubscribeVoice(d: number, currentlySubscribed: boolean): boolean {
  return currentlySubscribed
    ? d <= PLATFORM.voiceUnsubscribeDistance
    : d <= PLATFORM.voiceSubscribeDistance;
}

export interface MovementCheck {
  ok: boolean;
  reason?: "teleport" | "too_fast" | "invalid";
  speed: number;
}

/**
 * Server-authoritative movement validation. The server never trusts a
 * client-reported position: it checks the distance travelled against the
 * elapsed time and the protected character's maximum speed.
 */
export function validateMovement(
  from: Vec3, to: Vec3, elapsedSeconds: number, state: CharacterState,
): MovementCheck {
  const vals = [from.x, from.y, from.z, to.x, to.y, to.z, elapsedSeconds];
  if (vals.some((v) => !Number.isFinite(v)) || elapsedSeconds <= 0 || elapsedSeconds > 5) {
    return { ok: false, reason: "invalid", speed: 0 };
  }
  const horizontal = Math.hypot(to.x - from.x, to.z - from.z);
  const speed = horizontal / elapsedSeconds;
  const maxSpeed = state === "run" ? PLATFORM.maxRunSpeed : PLATFORM.maxWalkSpeed;
  // Small tolerance for network jitter / slope.
  if (speed > maxSpeed * 1.35) {
    return { ok: false, reason: speed > maxSpeed * 3 ? "teleport" : "too_fast", speed };
  }
  return { ok: true, speed };
}

const ALLOWED_TRANSITIONS: Record<CharacterState, readonly CharacterState[]> = {
  idle: ["walk", "run", "jump", "crouch", "swim", "climb", "death"],
  walk: ["idle", "run", "jump", "crouch", "fall", "swim", "climb", "death"],
  run: ["idle", "walk", "jump", "fall", "crouch", "swim", "death"],
  jump: ["fall", "land", "death"],
  fall: ["land", "swim", "death"],
  land: ["idle", "walk", "run", "crouch", "death"],
  crouch: ["idle", "walk", "death"],
  swim: ["idle", "walk", "fall", "death"],
  climb: ["idle", "fall", "jump", "death"],
  death: ["respawn"],
  respawn: ["idle"],
};

export function isValidCharacterTransition(from: CharacterState, to: CharacterState): boolean {
  return from === to || ALLOWED_TRANSITIONS[from].includes(to);
}
