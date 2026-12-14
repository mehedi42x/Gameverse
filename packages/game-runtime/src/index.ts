/**
 * GameVerse game runtime core (Phase 5).
 *
 * Loads a verified .gvpkg, builds the entry scene, spawns the protected
 * Boy/Girl character and steps it on a fixed timestep from input intents.
 * Rendering, real sandbox isolation for developer scripts, multiplayer and
 * voice are later-phase integrations; this core is the testable lifecycle,
 * HUD, download and crash-recovery state those integrations plug into.
 */
import { parsePackage, isNewerVersion } from "../../game-package/src/index.ts";
import type { GameManifest, ParsedPackage } from "../../game-package/src/index.ts";
import { planDownload } from "../../asset-manager/src/index.ts";
import type { AssetDescriptor, DownloadPlan } from "../../asset-manager/src/index.ts";
import { CharacterController } from "../../../engine/character/src/index.ts";
import { deserializeScene } from "../../../engine/scene/src/index.ts";
import type { SceneNode } from "../../../engine/scene/src/index.ts";
import { GameLoop } from "../../../engine/core/src/index.ts";
import { aabbFromCenterSize } from "../../../engine/physics/src/index.ts";
import type { Aabb } from "../../../engine/physics/src/index.ts";
import { neutralIntent } from "../../../engine/input/src/index.ts";
import type { MovementIntent } from "../../../engine/input/src/index.ts";
import { isCharacterType, validateChatMessage } from "../../shared-types/src/index.ts";
import type { CharacterType, Vec3 } from "../../shared-types/src/index.ts";

export type RuntimeState = "empty" | "loading" | "ready" | "running" | "paused" | "disposed" | "crashed";

export interface HudState {
  health: number;
  maxHealth: number;
  score: number;
  messages: string[];
  chat: Array<{ from: string; text: string; at: number }>;
  characterType: CharacterType | null;
  gameTitle: string;
}

export interface RuntimeSnapshot {
  formatVersion: 1;
  gameId: string;
  version: string;
  characterType: CharacterType;
  position: Vec3;
  yaw: number;
  dead: boolean;
  tick: number;
  hud: { health: number; maxHealth: number; score: number; messages: string[] };
}

export class RuntimeError extends Error {
  constructor(message: string) { super(message); this.name = "RuntimeError"; }
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

function readSpawn(scene: SceneNode): Vec3 {
  let spawn: Vec3 = { x: 0, y: 0, z: 0 };
  scene.traverse((node) => {
    const s = node.data.spawn;
    if (node.name.toLowerCase() === "spawn" || s === true) {
      spawn = node.worldPosition();
    } else if (typeof s === "object" && s !== null) {
      const o = s as Record<string, unknown>;
      if ([o.x, o.y, o.z].every((v) => typeof v === "number" && Number.isFinite(v))) {
        spawn = { x: o.x as number, y: o.y as number, z: o.z as number };
      }
    }
  });
  return spawn;
}

function readColliders(scene: SceneNode): Aabb[] {
  const colliders: Aabb[] = [
    // Platform ground plane so every game has a floor at y=0.
    { min: { x: -500, y: -1, z: -500 }, max: { x: 500, y: 0, z: 500 } },
  ];
  scene.traverse((node) => {
    const size = node.data.colliderSize ?? node.data.size;
    const isBlock = node.data.kind === "block" || node.data.collider === true;
    if (!isBlock || typeof size !== "object" || size === null) return;
    const o = size as Record<string, unknown>;
    if (![o.x, o.y, o.z].every((v) => typeof v === "number" && Number.isFinite(v) && (v as number) > 0)) return;
    colliders.push(aabbFromCenterSize(node.worldPosition(),
      { x: o.x as number, y: o.y as number, z: o.z as number }));
  });
  return colliders;
}

export class GameRuntime {
  state: RuntimeState = "empty";
  manifest: GameManifest | null = null;
  scene: SceneNode | null = null;
  character: CharacterController | null = null;
  tick = 0;
  private loop = new GameLoop(1 / 60, 5);
  private colliders: Aabb[] = [];
  private spawnPoint: Vec3 = { x: 0, y: 0, z: 0 };
  readonly hud: HudState = {
    health: 100, maxHealth: 100, score: 0, messages: [], chat: [],
    characterType: null, gameTitle: "",
  };

  /**
   * Verify and load a package, build its entry scene and spawn the player's
   * protected character. Invalid/tampered/protected packages are rejected
   * before any scene or script exists.
   */
  async loadPackage(
    bytes: Uint8Array | string,
    characterType: CharacterType,
  ): Promise<ParsedPackage> {
    if (this.state === "disposed") throw new RuntimeError("Runtime is disposed");
    if (!isCharacterType(characterType)) throw new RuntimeError("Character must be 'boy' or 'girl'");
    this.state = "loading";
    const parsed = await parsePackage(bytes);
    if (!parsed.ok || !parsed.manifest) {
      this.state = "empty";
      throw new RuntimeError(
        "Package rejected: " + parsed.report.errors.map((e) => e.message).join("; "));
    }
    const entry = parsed.files.get(parsed.manifest.entryScene);
    if (!entry) {
      this.state = "empty";
      throw new RuntimeError(`Entry scene missing: ${parsed.manifest.entryScene}`);
    }
    let sceneJson: unknown;
    try {
      sceneJson = JSON.parse(new TextDecoder().decode(entry));
    } catch {
      this.state = "empty";
      throw new RuntimeError("Entry scene is not valid JSON");
    }
    const root = (typeof sceneJson === "object" && sceneJson !== null
      && "root" in (sceneJson as Record<string, unknown>))
      ? (sceneJson as Record<string, unknown>).root : sceneJson;
    try {
      this.scene = deserializeScene(root);
    } catch (e) {
      this.state = "empty";
      throw new RuntimeError(`Entry scene invalid: ${(e as Error).message}`);
    }
    this.manifest = parsed.manifest;
    this.spawnPoint = readSpawn(this.scene);
    this.colliders = readColliders(this.scene);
    this.character = new CharacterController(characterType, this.spawnPoint);
    this.tick = 0;
    this.loop = new GameLoop(1 / 60, 5);
    this.hud.health = this.hud.maxHealth = 100;
    this.hud.score = 0;
    this.hud.messages = [];
    this.hud.chat = [];
    this.hud.characterType = characterType;
    this.hud.gameTitle = parsed.manifest.gameId;
    this.state = "ready";
    return parsed;
  }

  start(): void {
    if (this.state !== "ready" && this.state !== "paused") {
      throw new RuntimeError(`Cannot start from state '${this.state}'`);
    }
    this.state = "running";
  }

  pause(): void {
    if (this.state === "running") this.state = "paused";
  }

  resume(): void {
    if (this.state === "paused") this.state = "running";
  }

  dispose(): void {
    this.state = "disposed";
    this.scene = null;
    this.character = null;
    this.manifest = null;
    this.colliders = [];
  }

  /** Advance by a frame duration; fixed steps run only while running. */
  advance(frameDt: number, intent: MovementIntent = neutralIntent(), cameraYaw = 0): number {
    if (this.state !== "running" || !this.character) return 0;
    let steps = 0;
    this.loop.advance(frameDt, (dt) => {
      this.character!.update(dt, intent, this.colliders, cameraYaw);
      this.tick++;
      steps++;
    });
    return steps;
  }

  /** Direct fixed-step helper (tests, headless simulation). */
  step(intent: MovementIntent = neutralIntent(), cameraYaw = 0): void {
    if (this.state === "ready") this.start();
    this.advance(1 / 60, intent, cameraYaw);
  }

  // --- HUD operations (platform-owned; developer SDK calls land here) ---
  setHealth(health: number): void {
    this.hud.health = clamp(Math.round(health), 0, this.hud.maxHealth);
    if (this.hud.health === 0) this.character?.kill();
  }
  addScore(points: number): void {
    if (!Number.isFinite(points)) throw new RuntimeError("Score must be a number");
    this.hud.score = Math.max(0, this.hud.score + Math.round(points));
  }
  showMessage(message: string): void {
    const text = String(message).slice(0, 200);
    if (text) this.hud.messages = [...this.hud.messages.slice(-4), text];
  }
  addChat(from: string, text: string, at = Date.now()): void {
    const problem = validateChatMessage(text);
    if (problem) throw new RuntimeError(problem);
    this.hud.chat = [...this.hud.chat.slice(-49),
      { from: String(from).slice(0, 40), text: text.trim(), at }];
  }
  respawn(): void {
    this.character?.respawn(this.spawnPoint);
    this.hud.health = this.hud.maxHealth;
  }

  /** Crash-recovery snapshot: enough to resume the same session. */
  snapshot(): RuntimeSnapshot {
    if (!this.manifest || !this.character) throw new RuntimeError("No game loaded");
    return {
      formatVersion: 1,
      gameId: this.manifest.gameId,
      version: this.manifest.version,
      characterType: this.character.type,
      position: this.character.position,
      yaw: this.character.yaw,
      dead: this.character.dead,
      tick: this.tick,
      hud: {
        health: this.hud.health, maxHealth: this.hud.maxHealth,
        score: this.hud.score, messages: [...this.hud.messages],
      },
    };
  }

  restore(snap: RuntimeSnapshot): void {
    if (!this.manifest || !this.character) throw new RuntimeError("Load the game before restoring");
    if (snap.formatVersion !== 1) throw new RuntimeError("Unsupported snapshot format");
    if (snap.gameId !== this.manifest.gameId) {
      throw new RuntimeError("Snapshot belongs to a different game");
    }
    if (snap.characterType !== this.character.type) {
      throw new RuntimeError("Snapshot character does not match the selected character");
    }
    this.character.platformTeleport(snap.position);
    this.character.yaw = snap.yaw;
    if (snap.dead) this.character.kill(); else if (this.character.dead) this.character.respawn(snap.position);
    this.tick = snap.tick;
    this.hud.maxHealth = snap.hud.maxHealth;
    this.hud.health = clamp(snap.hud.health, 0, snap.hud.maxHealth);
    this.hud.score = snap.hud.score;
    this.hud.messages = [...snap.hud.messages];
    if (this.state === "crashed" || this.state === "ready") this.state = "paused";
  }

  markCrashed(): RuntimeSnapshot | null {
    try {
      const snap = this.snapshot();
      this.state = "crashed";
      return snap;
    } catch {
      this.state = "crashed";
      return null;
    }
  }

  /** True when `latestVersion` is a real update over the loaded version. */
  hasUpdate(latestVersion: string): boolean {
    return isNewerVersion(latestVersion, this.manifest?.version ?? null);
  }
}

export function checkForUpdate(
  installedVersion: string | null, latestVersion: string,
): { updateAvailable: boolean; installedVersion: string | null; latestVersion: string } {
  return {
    updateAvailable: isNewerVersion(latestVersion, installedVersion),
    installedVersion, latestVersion,
  };
}

// ---------------------------------------------------------------------------
// Download manager: queued -> downloading <-> paused -> verifying -> installed
//                    \-> failed -> queued (retry, resume offsets kept)
// ---------------------------------------------------------------------------

export type DownloadState =
  | "queued" | "downloading" | "paused" | "verifying" | "installed" | "failed";

const DOWNLOAD_TRANSITIONS: Record<DownloadState, readonly DownloadState[]> = {
  queued: ["downloading", "failed"],
  downloading: ["paused", "verifying", "failed"],
  paused: ["downloading", "failed"],
  verifying: ["installed", "failed"],
  installed: [],
  failed: ["queued"],
};

export class DownloadManager {
  state: DownloadState = "queued";
  readonly plan: DownloadPlan;
  private offsets = new Map<string, number>();
  private completed = new Set<string>();
  failureReason: string | null = null;

  constructor(required: AssetDescriptor[], cachedHashes: Iterable<string> = []) {
    this.plan = planDownload(required, cachedHashes);
    for (const asset of this.plan.alreadyCached) this.completed.add(asset.sha256);
  }

  private transition(to: DownloadState): void {
    if (!DOWNLOAD_TRANSITIONS[this.state].includes(to)) {
      throw new RuntimeError(`Invalid download transition ${this.state} -> ${to}`);
    }
    this.state = to;
  }

  start(): void { this.transition("downloading"); }
  pause(): void { this.transition("paused"); }
  resume(): void { this.transition("downloading"); }
  beginVerify(): void {
    if (this.remainingBytes > 0) throw new RuntimeError("Download is not complete yet");
    this.transition("verifying");
  }
  markInstalled(): void { this.transition("installed"); }
  fail(reason: string): void {
    this.failureReason = reason;
    this.transition("failed");
  }
  retry(): void {
    this.failureReason = null;
    this.transition("queued"); // offsets/completed kept: resume, not restart
  }

  /** Bytes already fetched for one asset (resume offset for Range requests). */
  resumeOffset(sha256: string): number {
    return this.completed.has(sha256)
      ? (this.plan.toDownload.find((a) => a.sha256 === sha256)?.size
        ?? this.plan.alreadyCached.find((a) => a.sha256 === sha256)?.size ?? 0)
      : (this.offsets.get(sha256) ?? 0);
  }

  reportChunk(sha256: string, bytes: number): void {
    if (this.state !== "downloading") throw new RuntimeError("Not downloading");
    const asset = this.plan.toDownload.find((a) => a.sha256 === sha256);
    if (!asset) throw new RuntimeError(`Unknown asset: ${sha256}`);
    if (!Number.isFinite(bytes) || bytes <= 0) throw new RuntimeError("Chunk size must be positive");
    const next = Math.min(asset.size, (this.offsets.get(sha256) ?? 0) + bytes);
    this.offsets.set(sha256, next);
    if (next >= asset.size) this.completed.add(sha256);
  }

  get downloadedBytes(): number {
    let total = this.plan.bytesAlreadyCached;
    for (const asset of this.plan.toDownload) total += this.resumeOffset(asset.sha256);
    return total;
  }
  get totalBytes(): number { return this.plan.totalBytes; }
  get remainingBytes(): number { return this.totalBytes - this.downloadedBytes; }
  get progress(): number {
    return this.totalBytes === 0 ? 1 : this.downloadedBytes / this.totalBytes;
  }
  get isComplete(): boolean { return this.remainingBytes === 0; }
}
