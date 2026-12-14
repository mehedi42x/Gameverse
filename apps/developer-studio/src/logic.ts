/**
 * Developer Studio logic editor model.
 *
 * Game logic (triggers, missions/quests, checkpoints, rewards, NPC/enemy
 * behaviour) is stored as validated data, not free-form code. A validated
 * project compiles to Game SDK calls in two ways:
 * - `registerLogic` wires trigger handlers directly to a GameSdk instance
 *   (used by the editor preview and, later, the Android runtime).
 * - `generateLogicScript` emits an equivalent developer script that only
 *   uses the `game.*` SDK facade and passes the SDK script validator.
 *
 * Timer triggers are validated and stored, but not executed here: scheduling
 * belongs to the runtime (Phase 5), so `registerLogic` reports them as
 * skipped instead of pretending they run.
 */
import {
  SPAWNABLE_KINDS,
} from "../../../packages/game-sdk/src/index.ts";
import type {
  GameSdk, Reward, SpawnableKind, Vec3,
} from "../../../packages/game-sdk/src/index.ts";

export type TriggerEventKind = "player-enter" | "player-exit" | "interact" | "timer";
export const TRIGGER_EVENTS: readonly TriggerEventKind[] = [
  "player-enter", "player-exit", "interact", "timer",
];

export type LogicAction =
  | { type: "show-message"; message: string; target?: "player" | "all" }
  | { type: "give-reward"; rewardId: string }
  | { type: "set-checkpoint"; checkpointId: string }
  | { type: "play-sound"; soundId: string }
  | { type: "spawn-object"; kind: SpawnableKind; position: Vec3; name?: string }
  | { type: "move-object"; objectId: string; position: Vec3 }
  | { type: "start-mission"; missionId: string }
  | { type: "complete-mission"; missionId: string };

export interface TriggerConfig {
  id: string;
  name: string;
  event: TriggerEventKind;
  /** Scene object the trigger is attached to (required except for timers). */
  objectId?: string;
  /** Timer triggers only: seconds between firings, 1-3600. */
  intervalSeconds?: number;
  actions: LogicAction[];
}

export interface MissionObjective {
  id: string;
  description: string;
  targetCount: number;
}

export interface MissionConfig {
  id: string;
  title: string;
  description?: string;
  objectives: MissionObjective[];
  /** Reward granted on completion, referencing a RewardConfig id. */
  rewardId?: string;
}

export interface CheckpointConfig {
  id: string;
  name: string;
  objectId?: string;
  position: Vec3;
}

export interface RewardConfig {
  id: string;
  reward: Reward;
}

export type NpcRole = "npc" | "enemy";
export type NpcBehaviourKind = "idle" | "patrol" | "wander" | "chase" | "guard";
export const NPC_BEHAVIOURS: readonly NpcBehaviourKind[] = [
  "idle", "patrol", "wander", "chase", "guard",
];

export interface NpcConfig {
  id: string;
  name: string;
  role: NpcRole;
  behaviour: NpcBehaviourKind;
  objectId?: string;
  /** NPC movement speed in units/second. This is game-content speed; the
   *  protected player character speed is platform-controlled and separate. */
  speed: number;
  health: number;
  damage: number;
  detectionRadius?: number;
  patrolPoints?: Vec3[];
}

export interface LogicProject {
  triggers: TriggerConfig[];
  missions: MissionConfig[];
  checkpoints: CheckpointConfig[];
  rewards: RewardConfig[];
  npcs: NpcConfig[];
}

export function emptyLogicProject(): LogicProject {
  return { triggers: [], missions: [], checkpoints: [], rewards: [], npcs: [] };
}

export interface LogicValidationContext {
  /** Scene object ids that objectId references must resolve against.
   *  When omitted, scene references are only checked for shape. */
  objectIds?: Iterable<string>;
}

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

function isFiniteVec3(v: unknown): v is Vec3 {
  if (typeof v !== "object" || v === null) return false;
  const o = v as Record<string, unknown>;
  return ["x", "y", "z"].every(
    (axis) => typeof o[axis] === "number" && Number.isFinite(o[axis]) &&
      Math.abs(o[axis] as number) <= 10000,
  );
}

function checkIds(
  items: { id: string }[], label: string, problems: string[],
): Set<string> {
  const ids = new Set<string>();
  for (const item of items) {
    if (typeof item.id !== "string" || !ID_RE.test(item.id)) {
      problems.push(`${label} id "${String(item.id)}" must be 1-64 letters, numbers, _ or -`);
    } else if (ids.has(item.id)) {
      problems.push(`Duplicate ${label} id: ${item.id}`);
    }
    ids.add(item.id);
  }
  return ids;
}

/** Validate a logic project. Returns problems (empty = valid). */
export function validateLogicProject(
  project: LogicProject,
  context: LogicValidationContext = {},
): string[] {
  const problems: string[] = [];
  if (typeof project !== "object" || project === null) {
    return ["Logic project must be an object"];
  }
  for (const key of ["triggers", "missions", "checkpoints", "rewards", "npcs"] as const) {
    if (!Array.isArray(project[key])) problems.push(`${key} must be an array`);
  }
  if (problems.length > 0) return problems;

  const objectIds = context.objectIds ? new Set(context.objectIds) : null;
  const checkObjectRef = (objectId: string | undefined, label: string): void => {
    if (objectId === undefined) return;
    if (!ID_RE.test(objectId)) {
      problems.push(`${label} references invalid object id "${objectId}"`);
    } else if (objectIds && !objectIds.has(objectId)) {
      problems.push(`${label} references unknown scene object "${objectId}"`);
    }
  };

  const triggerIds = checkIds(project.triggers, "trigger", problems);
  const missionIds = checkIds(project.missions, "mission", problems);
  const checkpointIds = checkIds(project.checkpoints, "checkpoint", problems);
  const rewardIds = checkIds(project.rewards, "reward", problems);
  checkIds(project.npcs, "npc", problems);
  void triggerIds;

  for (const reward of project.rewards) {
    const r = reward.reward;
    if (typeof r !== "object" || r === null) {
      problems.push(`Reward ${reward.id} is missing its reward definition`);
    } else if (r.kind === "points") {
      if (!Number.isInteger(r.amount) || r.amount < 1 || r.amount > 10000) {
        problems.push(`Reward ${reward.id}: points amount must be an integer 1-10000`);
      }
    } else if (r.kind === "item") {
      if (!ID_RE.test(r.itemId ?? "")) {
        problems.push(`Reward ${reward.id}: itemId is invalid`);
      }
    } else if (r.kind === "badge") {
      if (!ID_RE.test(r.badgeId ?? "")) {
        problems.push(`Reward ${reward.id}: badgeId is invalid`);
      }
    } else {
      problems.push(`Reward ${reward.id}: unknown reward kind`);
    }
  }

  for (const checkpoint of project.checkpoints) {
    if (!checkpoint.name?.trim()) problems.push(`Checkpoint ${checkpoint.id} needs a name`);
    if (!isFiniteVec3(checkpoint.position)) {
      problems.push(`Checkpoint ${checkpoint.id} position must be finite x/y/z`);
    }
    checkObjectRef(checkpoint.objectId, `Checkpoint ${checkpoint.id}`);
  }

  for (const mission of project.missions) {
    if (!mission.title?.trim() || mission.title.length > 80) {
      problems.push(`Mission ${mission.id} title must be 1-80 characters`);
    }
    if (!Array.isArray(mission.objectives) || mission.objectives.length === 0) {
      problems.push(`Mission ${mission.id} needs at least one objective`);
    } else {
      checkIds(mission.objectives, `mission ${mission.id} objective`, problems);
      for (const objective of mission.objectives) {
        if (!objective.description?.trim()) {
          problems.push(`Mission ${mission.id} objective ${objective.id} needs a description`);
        }
        if (!Number.isInteger(objective.targetCount) ||
            objective.targetCount < 1 || objective.targetCount > 10000) {
          problems.push(
            `Mission ${mission.id} objective ${objective.id} targetCount must be 1-10000`,
          );
        }
      }
    }
    if (mission.rewardId !== undefined && !rewardIds.has(mission.rewardId)) {
      problems.push(`Mission ${mission.id} references unknown reward "${mission.rewardId}"`);
    }
  }

  const checkAction = (action: LogicAction, label: string): void => {
    switch (action.type) {
      case "show-message":
        if (!action.message?.trim() || action.message.length > 200 || /[<>]/.test(action.message)) {
          problems.push(`${label}: message must be 1-200 plain-text characters`);
        }
        break;
      case "give-reward":
        if (!rewardIds.has(action.rewardId)) {
          problems.push(`${label}: references unknown reward "${action.rewardId}"`);
        }
        break;
      case "set-checkpoint":
        if (!checkpointIds.has(action.checkpointId)) {
          problems.push(`${label}: references unknown checkpoint "${action.checkpointId}"`);
        }
        break;
      case "play-sound":
        if (!action.soundId || action.soundId.length > 128 ||
            action.soundId.includes("..")) {
          problems.push(`${label}: soundId is invalid`);
        }
        break;
      case "spawn-object":
        if (!SPAWNABLE_KINDS.includes(action.kind)) {
          problems.push(`${label}: cannot spawn kind "${String(action.kind)}"`);
        }
        if (!isFiniteVec3(action.position)) {
          problems.push(`${label}: spawn position must be finite x/y/z`);
        }
        break;
      case "move-object":
        checkObjectRef(action.objectId, label);
        if (!isFiniteVec3(action.position)) {
          problems.push(`${label}: move position must be finite x/y/z`);
        }
        break;
      case "start-mission":
      case "complete-mission":
        if (!missionIds.has(action.missionId)) {
          problems.push(`${label}: references unknown mission "${action.missionId}"`);
        }
        break;
      default:
        problems.push(`${label}: unknown action type "${String((action as { type: unknown }).type)}"`);
    }
  };

  for (const trigger of project.triggers) {
    if (!trigger.name?.trim()) problems.push(`Trigger ${trigger.id} needs a name`);
    if (!TRIGGER_EVENTS.includes(trigger.event)) {
      problems.push(`Trigger ${trigger.id} event must be one of: ${TRIGGER_EVENTS.join(", ")}`);
    }
    if (trigger.event === "timer") {
      if (typeof trigger.intervalSeconds !== "number" ||
          trigger.intervalSeconds < 1 || trigger.intervalSeconds > 3600) {
        problems.push(`Trigger ${trigger.id} intervalSeconds must be 1-3600`);
      }
    } else if (!trigger.objectId) {
      problems.push(`Trigger ${trigger.id} must be attached to a scene object`);
    }
    checkObjectRef(trigger.objectId, `Trigger ${trigger.id}`);
    if (!Array.isArray(trigger.actions) || trigger.actions.length === 0) {
      problems.push(`Trigger ${trigger.id} needs at least one action`);
    } else {
      trigger.actions.forEach((action, i) =>
        checkAction(action, `Trigger ${trigger.id} action ${i + 1}`));
    }
  }

  for (const npc of project.npcs) {
    if (!npc.name?.trim()) problems.push(`NPC ${npc.id} needs a name`);
    if (npc.role !== "npc" && npc.role !== "enemy") {
      problems.push(`NPC ${npc.id} role must be "npc" or "enemy"`);
    }
    if (!NPC_BEHAVIOURS.includes(npc.behaviour)) {
      problems.push(`NPC ${npc.id} behaviour must be one of: ${NPC_BEHAVIOURS.join(", ")}`);
    }
    if (!Number.isFinite(npc.speed) || npc.speed < 0 || npc.speed > 20) {
      problems.push(`NPC ${npc.id} speed must be 0-20`);
    }
    if (!Number.isFinite(npc.health) || npc.health < 1 || npc.health > 100000) {
      problems.push(`NPC ${npc.id} health must be 1-100000`);
    }
    if (!Number.isFinite(npc.damage) || npc.damage < 0 || npc.damage > 10000) {
      problems.push(`NPC ${npc.id} damage must be 0-10000`);
    }
    if (npc.role === "npc" && npc.damage > 0) {
      problems.push(`NPC ${npc.id} is not an enemy but has damage > 0`);
    }
    if ((npc.behaviour === "chase" || npc.behaviour === "guard") &&
        (typeof npc.detectionRadius !== "number" ||
         npc.detectionRadius <= 0 || npc.detectionRadius > 200)) {
      problems.push(`NPC ${npc.id} detectionRadius must be 0-200 for ${npc.behaviour}`);
    }
    if (npc.behaviour === "patrol") {
      if (!Array.isArray(npc.patrolPoints) || npc.patrolPoints.length < 2) {
        problems.push(`NPC ${npc.id} patrol needs at least 2 patrol points`);
      } else if (!npc.patrolPoints.every(isFiniteVec3)) {
        problems.push(`NPC ${npc.id} patrol points must be finite x/y/z`);
      }
    }
    checkObjectRef(npc.objectId, `NPC ${npc.id}`);
  }

  return problems;
}

/** Execute one validated action through the SDK. Permission errors propagate. */
export function executeLogicAction(
  action: LogicAction,
  project: LogicProject,
  sdk: GameSdk,
  playerId: string,
): void {
  switch (action.type) {
    case "show-message":
      sdk.showMessage(action.target === "all" ? "all" : playerId, action.message);
      return;
    case "give-reward": {
      const reward = project.rewards.find((r) => r.id === action.rewardId);
      if (!reward) throw new Error(`Unknown reward: ${action.rewardId}`);
      sdk.giveReward(playerId, reward.reward);
      return;
    }
    case "set-checkpoint":
      sdk.setCheckpoint(playerId, action.checkpointId);
      return;
    case "play-sound":
      sdk.playSound(action.soundId);
      return;
    case "spawn-object":
      sdk.spawnObject({ kind: action.kind, position: action.position, name: action.name });
      return;
    case "move-object":
      sdk.moveObject(action.objectId, action.position);
      return;
    case "start-mission":
    case "complete-mission": {
      // Mission state itself is runtime-owned (Phase 5); for now this
      // surfaces as a message and, on completion, the mission reward.
      const mission = project.missions.find((m) => m.id === action.missionId);
      if (!mission) throw new Error(`Unknown mission: ${action.missionId}`);
      if (action.type === "start-mission") {
        sdk.showMessage(playerId, `Mission started: ${mission.title}`);
      } else {
        sdk.showMessage(playerId, `Mission complete: ${mission.title}`);
        if (mission.rewardId) {
          const reward = project.rewards.find((r) => r.id === mission.rewardId);
          if (reward) sdk.giveReward(playerId, reward.reward);
        }
      }
      return;
    }
  }
}

export interface RegisteredLogic {
  registeredTriggerIds: string[];
  /** Timer triggers are stored/validated but need the runtime scheduler. */
  skippedTimerTriggerIds: string[];
  dispose: () => void;
}

/**
 * Compile a logic project into live SDK trigger handlers.
 * Throws (with all problems listed) if the project is invalid.
 */
export function registerLogic(
  project: LogicProject,
  sdk: GameSdk,
  context: LogicValidationContext = {},
): RegisteredLogic {
  const problems = validateLogicProject(project, context);
  if (problems.length > 0) {
    throw new Error(`Invalid logic project: ${problems.join("; ")}`);
  }
  const unsubscribes: (() => void)[] = [];
  const registeredTriggerIds: string[] = [];
  const skippedTimerTriggerIds: string[] = [];
  for (const trigger of project.triggers) {
    if (trigger.event === "timer") {
      skippedTimerTriggerIds.push(trigger.id);
      continue;
    }
    unsubscribes.push(sdk.onTrigger(trigger.id, (event) => {
      for (const action of trigger.actions) {
        executeLogicAction(action, project, sdk, event.playerId);
      }
    }));
    registeredTriggerIds.push(trigger.id);
  }
  return {
    registeredTriggerIds,
    skippedTimerTriggerIds,
    dispose: () => { for (const off of unsubscribes) off(); },
  };
}

function actionToScript(action: LogicAction, project: LogicProject): string {
  switch (action.type) {
    case "show-message":
      return `game.showMessage(${action.target === "all" ? '"all"' : "event.playerId"}, ` +
        `${JSON.stringify(action.message)});`;
    case "give-reward": {
      const reward = project.rewards.find((r) => r.id === action.rewardId);
      if (!reward) throw new Error(`Unknown reward: ${action.rewardId}`);
      return `game.giveReward(event.playerId, ${JSON.stringify(reward.reward)});`;
    }
    case "set-checkpoint":
      return `game.setCheckpoint(event.playerId, ${JSON.stringify(action.checkpointId)});`;
    case "play-sound":
      return `game.playSound(${JSON.stringify(action.soundId)});`;
    case "spawn-object":
      return `game.spawnObject(${JSON.stringify({
        kind: action.kind, position: action.position, name: action.name,
      })});`;
    case "move-object":
      return `game.moveObject(${JSON.stringify(action.objectId)}, ` +
        `${JSON.stringify(action.position)});`;
    case "start-mission":
    case "complete-mission": {
      const mission = project.missions.find((m) => m.id === action.missionId);
      if (!mission) throw new Error(`Unknown mission: ${action.missionId}`);
      const verb = action.type === "start-mission" ? "Mission started" : "Mission complete";
      let line = `game.showMessage(event.playerId, ${JSON.stringify(`${verb}: ${mission.title}`)});`;
      if (action.type === "complete-mission" && mission.rewardId) {
        const reward = project.rewards.find((r) => r.id === mission.rewardId);
        if (reward) {
          line += `\n    game.giveReward(event.playerId, ${JSON.stringify(reward.reward)});`;
        }
      }
      return line;
    }
  }
}

/**
 * Generate an equivalent developer script using only the SDK facade.
 * Timer triggers become comments (runtime scheduler, Phase 5) — they are
 * never silently dropped without a note in the output.
 */
export function generateLogicScript(project: LogicProject): string {
  const problems = validateLogicProject(project);
  if (problems.length > 0) {
    throw new Error(`Invalid logic project: ${problems.join("; ")}`);
  }
  const lines: string[] = ["// Generated by GameVerse Developer Studio logic editor."];
  for (const trigger of project.triggers) {
    if (trigger.event === "timer") {
      lines.push(
        `// Timer trigger "${trigger.id}" every ${trigger.intervalSeconds}s ` +
        `runs via the runtime scheduler, not this script.`,
      );
      continue;
    }
    lines.push(`game.onTrigger(${JSON.stringify(trigger.id)}, (event) => {`);
    for (const action of trigger.actions) {
      lines.push(`  ${actionToScript(action, project)}`);
    }
    lines.push("});");
  }
  return lines.join("\n") + "\n";
}
