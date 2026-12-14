/**
 * GameVerse Game SDK — the capability-based API surface developer scripts
 * are allowed to use.
 *
 * Security model (honest version):
 * - Every SDK call checks a granted-permissions set that comes from the game
 *   package manifest. A call without its permission throws.
 * - Protected platform systems (default Boy/Girl character model, rig,
 *   skeleton, animation library, movement controller/speed, authentication,
 *   server authority) have NO permission that unlocks them. The explicit
 *   protected methods below always throw, even if a manifest asks for them,
 *   and granting a protected/unknown permission is rejected at construction.
 * - `validateScript` is a conservative static filter. It is NOT a security
 *   boundary on its own: string tricks and prototype walks can evade any
 *   text filter. Real isolation must come from the client runtime running
 *   developer scripts inside a dedicated Worker / sandboxed iframe with no
 *   DOM, network or platform-object access, where the host can terminate the
 *   worker when a time budget is exceeded (Phase 5, Android runtime). The
 *   in-process runner in this file exists for trusted local preview/tests
 *   only and must not be used to run untrusted scripts in production.
 */
import { PROTECTED_PACKAGE_PATHS } from "../../shared-types/src/index.ts";
import type { Vec3 } from "../../shared-types/src/index.ts";

export type { Vec3 };

export type SdkPermission =
  | "spawn-object"
  | "move-object"
  | "triggers"
  | "rewards"
  | "checkpoints"
  | "messages"
  | "sounds";

export const ALL_SDK_PERMISSIONS: readonly SdkPermission[] = [
  "spawn-object", "move-object", "triggers", "rewards",
  "checkpoints", "messages", "sounds",
];

/** Operations that are platform-owned and can never be granted to a game. */
export const PROTECTED_OPERATIONS: readonly string[] = [
  "character.model", "character.rig", "character.skeleton",
  "character.animation", "character.speed", "character.controller",
  "character.physics", "auth", "server-authority", "moderation",
  "engine.internals",
];

export class SdkPermissionError extends Error {
  readonly code = "permission-denied";
  readonly permission: string;
  constructor(permission: string) {
    super(`Permission denied: this game was not granted "${permission}"`);
    this.name = "SdkPermissionError";
    this.permission = permission;
  }
}

export class ProtectedOperationError extends Error {
  readonly code = "protected-operation";
  readonly operation: string;
  constructor(operation: string) {
    super(
      `Protected operation denied: "${operation}" is controlled by GameVerse ` +
      `and cannot be changed by developer scripts`,
    );
    this.name = "ProtectedOperationError";
    this.operation = operation;
  }
}

export class SdkValidationError extends Error {
  readonly code = "validation";
  constructor(message: string) {
    super(message);
    this.name = "SdkValidationError";
  }
}

/** Object kinds a developer may spawn. Character kinds are deliberately absent. */
export type SpawnableKind =
  | "box" | "sphere" | "cylinder" | "platform" | "building" | "tree"
  | "road" | "decoration" | "trigger-zone" | "checkpoint" | "npc" | "enemy";

export const SPAWNABLE_KINDS: readonly SpawnableKind[] = [
  "box", "sphere", "cylinder", "platform", "building", "tree",
  "road", "decoration", "trigger-zone", "checkpoint", "npc", "enemy",
];

export interface SpawnObjectOptions {
  kind: SpawnableKind;
  position: Vec3;
  name?: string;
}

export type Reward =
  | { kind: "points"; amount: number }
  | { kind: "item"; itemId: string; amount?: number }
  | { kind: "badge"; badgeId: string };

export interface TriggerEvent {
  triggerId: string;
  playerId: string;
}
export type TriggerHandler = (event: TriggerEvent) => void;

/**
 * Host callbacks supplied by the platform runtime (Android client / preview).
 * The SDK validates and permission-checks first, then forwards to the host,
 * which performs the real engine/server action. All callbacks are optional
 * so the SDK can be unit-tested and used in the editor preview without a
 * running engine; a missing callback means "validated, nothing to render yet".
 */
export interface GameSdkHost {
  spawnObject?: (options: SpawnObjectOptions) => string;
  moveObject?: (objectId: string, position: Vec3) => void;
  giveReward?: (playerId: string, reward: Reward) => void;
  setCheckpoint?: (playerId: string, checkpointId: string) => void;
  showMessage?: (target: string, message: string) => void;
  playSound?: (soundId: string, position: Vec3 | null) => void;
}

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const MAX_COORDINATE = 10000;

function requireId(value: unknown, label: string): string {
  if (typeof value !== "string" || !ID_RE.test(value)) {
    throw new SdkValidationError(`${label} must be 1-64 letters, numbers, _ or -`);
  }
  return value;
}

function requirePosition(value: Vec3, label = "position"): Vec3 {
  if (typeof value !== "object" || value === null) {
    throw new SdkValidationError(`${label} must be an {x, y, z} object`);
  }
  for (const axis of ["x", "y", "z"] as const) {
    const v = value[axis];
    if (!Number.isFinite(v) || Math.abs(v) > MAX_COORDINATE) {
      throw new SdkValidationError(
        `${label}.${axis} must be finite and within ±${MAX_COORDINATE}`,
      );
    }
  }
  return { x: value.x, y: value.y, z: value.z };
}

function rejectProtectedPath(value: string, label: string): void {
  const lower = value.toLowerCase();
  if (value.includes("..") || value.startsWith("/") || value.includes("\\")) {
    throw new SdkValidationError(`${label} is not a safe identifier/path: ${value}`);
  }
  if (PROTECTED_PACKAGE_PATHS.some((p) => lower.includes(p))) {
    throw new ProtectedOperationError(label);
  }
}

let spawnCounter = 0;

export class GameSdk {
  private readonly granted: ReadonlySet<SdkPermission>;
  private readonly host: GameSdkHost;
  private readonly triggerHandlers = new Map<string, Set<TriggerHandler>>();

  constructor(grantedPermissions: Iterable<string>, host: GameSdkHost = {}) {
    const granted = new Set<SdkPermission>();
    for (const permission of grantedPermissions) {
      if (PROTECTED_OPERATIONS.includes(permission) ||
          permission.startsWith("character.") || permission.startsWith("protected")) {
        throw new ProtectedOperationError(permission);
      }
      if (!ALL_SDK_PERMISSIONS.includes(permission as SdkPermission)) {
        throw new SdkValidationError(`Unknown SDK permission: ${permission}`);
      }
      granted.add(permission as SdkPermission);
    }
    this.granted = granted;
    this.host = host;
  }

  hasPermission(permission: SdkPermission): boolean {
    return this.granted.has(permission);
  }

  grantedPermissions(): SdkPermission[] {
    return [...this.granted].sort();
  }

  private require(permission: SdkPermission): void {
    if (!this.granted.has(permission)) throw new SdkPermissionError(permission);
  }

  spawnObject(options: SpawnObjectOptions): string {
    this.require("spawn-object");
    if (typeof options !== "object" || options === null) {
      throw new SdkValidationError("spawnObject options are required");
    }
    if (!SPAWNABLE_KINDS.includes(options.kind)) {
      // Includes attempts to spawn/replace a character.
      if (String(options.kind).toLowerCase().includes("character") ||
          options.kind as string === "boy" || options.kind as string === "girl") {
        throw new ProtectedOperationError("character.model");
      }
      throw new SdkValidationError(
        `kind must be one of: ${SPAWNABLE_KINDS.join(", ")}`,
      );
    }
    const clean: SpawnObjectOptions = {
      kind: options.kind,
      position: requirePosition(options.position),
    };
    if (options.name !== undefined) {
      if (typeof options.name !== "string" || options.name.trim().length === 0 ||
          options.name.length > 60) {
        throw new SdkValidationError("name must be 1-60 characters");
      }
      clean.name = options.name.trim();
    }
    return this.host.spawnObject?.(clean) ?? `spawned-${++spawnCounter}`;
  }

  moveObject(objectId: string, position: Vec3): void {
    this.require("move-object");
    const id = requireId(objectId, "objectId");
    const pos = requirePosition(position);
    this.host.moveObject?.(id, pos);
  }

  /** Register a handler for a trigger zone defined in the game. Returns an unsubscribe function. */
  onTrigger(triggerId: string, handler: TriggerHandler): () => void {
    this.require("triggers");
    const id = requireId(triggerId, "triggerId");
    if (typeof handler !== "function") {
      throw new SdkValidationError("onTrigger handler must be a function");
    }
    let handlers = this.triggerHandlers.get(id);
    if (!handlers) {
      handlers = new Set();
      this.triggerHandlers.set(id, handlers);
    }
    handlers.add(handler);
    return () => { handlers.delete(handler); };
  }

  /**
   * Runtime-side only: the platform calls this when a player enters/leaves a
   * trigger. It is not part of the script facade, so developer scripts
   * cannot forge trigger events for other players.
   */
  dispatchTrigger(triggerId: string, playerId: string): number {
    const handlers = this.triggerHandlers.get(triggerId);
    if (!handlers) return 0;
    let called = 0;
    for (const handler of [...handlers]) {
      handler({ triggerId, playerId });
      called++;
    }
    return called;
  }

  giveReward(playerId: string, reward: Reward): void {
    this.require("rewards");
    const player = requireId(playerId, "playerId");
    if (typeof reward !== "object" || reward === null) {
      throw new SdkValidationError("reward is required");
    }
    if (reward.kind === "points") {
      if (!Number.isInteger(reward.amount) || reward.amount < 1 || reward.amount > 10000) {
        throw new SdkValidationError("points amount must be an integer 1-10000");
      }
    } else if (reward.kind === "item") {
      requireId(reward.itemId, "itemId");
      const amount = reward.amount ?? 1;
      if (!Number.isInteger(amount) || amount < 1 || amount > 999) {
        throw new SdkValidationError("item amount must be an integer 1-999");
      }
    } else if (reward.kind === "badge") {
      requireId(reward.badgeId, "badgeId");
    } else {
      throw new SdkValidationError('reward kind must be "points", "item" or "badge"');
    }
    this.host.giveReward?.(player, reward);
  }

  setCheckpoint(playerId: string, checkpointId: string): void {
    this.require("checkpoints");
    this.host.setCheckpoint?.(
      requireId(playerId, "playerId"),
      requireId(checkpointId, "checkpointId"),
    );
  }

  showMessage(target: string, message: string): void {
    this.require("messages");
    if (target !== "all") requireId(target, "target playerId");
    if (typeof message !== "string" || message.trim().length === 0 || message.length > 200) {
      throw new SdkValidationError("message must be 1-200 characters");
    }
    if (/[<>]/.test(message)) {
      throw new SdkValidationError("message must be plain text, not HTML");
    }
    this.host.showMessage?.(target, message.trim());
  }

  playSound(soundId: string, position?: Vec3): void {
    this.require("sounds");
    if (typeof soundId !== "string" || soundId.length === 0 || soundId.length > 128) {
      throw new SdkValidationError("soundId must be 1-128 characters");
    }
    rejectProtectedPath(soundId, "soundId");
    this.host.playSound?.(soundId, position ? requirePosition(position) : null);
  }

  // ---- Protected operations: always denied, no permission unlocks these ----

  requestProtectedOperation(operation: string): never {
    throw new ProtectedOperationError(operation);
  }
  setCharacterModel(_model: unknown): never {
    throw new ProtectedOperationError("character.model");
  }
  setCharacterRig(_rig: unknown): never {
    throw new ProtectedOperationError("character.rig");
  }
  setCharacterSpeed(_speed: unknown): never {
    throw new ProtectedOperationError("character.speed");
  }
  setCharacterAnimation(_animation: unknown): never {
    throw new ProtectedOperationError("character.animation");
  }
  setMovementController(_controller: unknown): never {
    throw new ProtectedOperationError("character.controller");
  }
  modifyAuth(_change: unknown): never {
    throw new ProtectedOperationError("auth");
  }
  overrideServerAuthority(_change: unknown): never {
    throw new ProtectedOperationError("server-authority");
  }

  /**
   * The frozen object handed to developer scripts. It exposes only the
   * permitted API plus the protected methods (which throw with a clear
   * message instead of being silently undefined). Runtime-only methods such
   * as dispatchTrigger are not reachable from here.
   */
  scriptFacade(): Readonly<Record<string, unknown>> {
    return Object.freeze({
      spawnObject: (o: SpawnObjectOptions) => this.spawnObject(o),
      moveObject: (id: string, p: Vec3) => this.moveObject(id, p),
      onTrigger: (id: string, h: TriggerHandler) => this.onTrigger(id, h),
      giveReward: (p: string, r: Reward) => this.giveReward(p, r),
      setCheckpoint: (p: string, c: string) => this.setCheckpoint(p, c),
      showMessage: (t: string, m: string) => this.showMessage(t, m),
      playSound: (s: string, p?: Vec3) => this.playSound(s, p),
      hasPermission: (p: SdkPermission) => this.hasPermission(p),
      setCharacterModel: (v: unknown) => this.setCharacterModel(v),
      setCharacterRig: (v: unknown) => this.setCharacterRig(v),
      setCharacterSpeed: (v: unknown) => this.setCharacterSpeed(v),
      setCharacterAnimation: (v: unknown) => this.setCharacterAnimation(v),
      setMovementController: (v: unknown) => this.setMovementController(v),
      modifyAuth: (v: unknown) => this.modifyAuth(v),
      overrideServerAuthority: (v: unknown) => this.overrideServerAuthority(v),
    });
  }
}

// ---------------------------------------------------------------------------
// Script validation (static filter — see the security note at the top)
// ---------------------------------------------------------------------------

export const MAX_SCRIPT_BYTES = 32 * 1024;

export interface ScriptProblem {
  code: string;
  message: string;
}
export interface ScriptValidation {
  ok: boolean;
  problems: ScriptProblem[];
}

const BANNED_PATTERNS: { code: string; pattern: RegExp; label: string }[] = [
  { code: "eval", pattern: /\beval\b/, label: "eval" },
  { code: "function-constructor", pattern: /\bFunction\b/, label: "Function constructor" },
  { code: "fetch", pattern: /\bfetch\b/, label: "fetch (network access)" },
  { code: "xmlhttprequest", pattern: /\bXMLHttpRequest\b/, label: "XMLHttpRequest" },
  { code: "websocket", pattern: /\bWebSocket\b/, label: "WebSocket" },
  { code: "import", pattern: /\bimport\b/, label: "import" },
  { code: "require", pattern: /\brequire\b/, label: "require" },
  { code: "process", pattern: /\bprocess\b/, label: "process" },
  { code: "global-this", pattern: /\bglobalThis\b/, label: "globalThis" },
  { code: "window", pattern: /\bwindow\b/, label: "window" },
  { code: "document", pattern: /\bdocument\b/, label: "document (DOM access)" },
  { code: "local-storage", pattern: /\blocalStorage\b/, label: "localStorage" },
  { code: "constructor-access", pattern: /\bconstructor\b/, label: "constructor access" },
  { code: "proto-access", pattern: /__proto__/, label: "__proto__ access" },
  { code: "prototype-access", pattern: /\bprototype\b/, label: "prototype access" },
  { code: "timers", pattern: /\b(setTimeout|setInterval)\b/, label: "timers (use triggers instead)" },
];

/**
 * Conservative static check of a developer script before it is packaged or
 * previewed. Rejects banned capabilities, protected platform paths, empty
 * and oversized scripts. False positives are possible (a banned word inside
 * a string or comment is rejected) — that is intentional for a filter, and
 * it still does not replace real sandbox isolation at runtime.
 */
export function validateScript(source: unknown): ScriptValidation {
  const problems: ScriptProblem[] = [];
  if (typeof source !== "string" || source.trim().length === 0) {
    return { ok: false, problems: [{ code: "empty", message: "Script is empty" }] };
  }
  const bytes = new TextEncoder().encode(source).length;
  if (bytes > MAX_SCRIPT_BYTES) {
    problems.push({
      code: "too-large",
      message: `Script is ${bytes} bytes; the limit is ${MAX_SCRIPT_BYTES} bytes`,
    });
  }
  if (source.includes("\0")) {
    problems.push({ code: "null-byte", message: "Script contains a null byte" });
  }
  for (const banned of BANNED_PATTERNS) {
    if (banned.pattern.test(source)) {
      problems.push({
        code: banned.code,
        message: `Script may not use ${banned.label}`,
      });
    }
  }
  const lower = source.toLowerCase();
  for (const path of PROTECTED_PACKAGE_PATHS) {
    if (lower.includes(path)) {
      problems.push({
        code: "protected-path",
        message: `Script references protected platform path "${path}"`,
      });
    }
  }
  return { ok: problems.length === 0, problems };
}

// ---------------------------------------------------------------------------
// Script runner
// ---------------------------------------------------------------------------

export interface ScriptBudget {
  /** Wall-clock budget. Only enforceable for async scripts in-process; a
   *  Worker-based runner enforces it by terminating the worker. */
  maxDurationMs: number;
  /** Step budget proxy: maximum number of SDK calls the script may make. */
  maxSdkCalls: number;
}

export const DEFAULT_SCRIPT_BUDGET: ScriptBudget = {
  maxDurationMs: 1000,
  maxSdkCalls: 500,
};

export interface ScriptRunResult {
  ok: boolean;
  durationMs: number;
  sdkCalls: number;
  error?: string;
}

/**
 * Interface the Phase 5 client runtime must implement with real isolation
 * (dedicated Worker / sandboxed iframe, no DOM/network, terminable).
 */
export interface ScriptRunner {
  run(source: string, sdk: GameSdk, budget?: ScriptBudget): Promise<ScriptRunResult>;
}

/**
 * In-process runner for TRUSTED local preview and tests only.
 *
 * It validates the script, exposes only the frozen SDK facade as `game`
 * (alias `sdk`), shadows common globals with undefined, and counts SDK
 * calls against the step budget. It CANNOT preempt a synchronous infinite
 * loop and does NOT isolate untrusted code — production execution of
 * developer scripts requires the Worker/iframe runner described above.
 */
export class InProcessScriptRunner implements ScriptRunner {
  async run(
    source: string,
    sdk: GameSdk,
    budget: ScriptBudget = DEFAULT_SCRIPT_BUDGET,
  ): Promise<ScriptRunResult> {
    const started = Date.now();
    const validation = validateScript(source);
    if (!validation.ok) {
      return {
        ok: false,
        durationMs: Date.now() - started,
        sdkCalls: 0,
        error: validation.problems.map((p) => p.message).join("; "),
      };
    }
    let sdkCalls = 0;
    const facade = sdk.scriptFacade();
    const counting: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(facade)) {
      counting[key] = typeof value === "function"
        ? (...args: unknown[]) => {
            sdkCalls++;
            if (sdkCalls > budget.maxSdkCalls) {
              throw new SdkValidationError(
                `Script exceeded its step budget of ${budget.maxSdkCalls} SDK calls`,
              );
            }
            return (value as (...a: unknown[]) => unknown)(...args);
          }
        : value;
    }
    Object.freeze(counting);

    // Shadowed globals are passed as undefined parameters. `eval`/`arguments`
    // cannot be parameter names in strict mode; the validator rejects them.
    const shadowed = [
      "fetch", "XMLHttpRequest", "WebSocket", "process", "globalThis",
      "window", "document", "localStorage", "require", "setTimeout",
      "setInterval", "Function",
    ];
    try {
      const fn = new Function(
        "game", "sdk", ...shadowed,
        `"use strict"; return (async () => {\n${source}\n})();`,
      ) as (...args: unknown[]) => Promise<unknown>;
      const execution = fn(counting, counting, ...shadowed.map(() => undefined));
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new Error(
            `Script exceeded its time budget of ${budget.maxDurationMs}ms`,
          )),
          budget.maxDurationMs,
        );
      });
      try {
        await Promise.race([execution, timeout]);
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
      const durationMs = Date.now() - started;
      if (durationMs > budget.maxDurationMs) {
        return {
          ok: false, durationMs, sdkCalls,
          error: `Script exceeded its time budget of ${budget.maxDurationMs}ms`,
        };
      }
      return { ok: true, durationMs, sdkCalls };
    } catch (err) {
      return {
        ok: false,
        durationMs: Date.now() - started,
        sdkCalls,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }
}
