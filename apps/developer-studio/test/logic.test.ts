import { test } from "node:test";
import assert from "node:assert/strict";
import {
  emptyLogicProject, generateLogicScript, registerLogic, validateLogicProject,
} from "../src/logic.ts";
import type { LogicProject } from "../src/logic.ts";
import {
  GameSdk, InProcessScriptRunner, validateScript,
} from "../../../packages/game-sdk/src/index.ts";

function sampleProject(): LogicProject {
  return {
    triggers: [
      {
        id: "door-trigger", name: "Open door", event: "player-enter",
        objectId: "obj-1",
        actions: [
          { type: "show-message", message: "Welcome to the castle" },
          { type: "give-reward", rewardId: "welcome-points" },
          { type: "set-checkpoint", checkpointId: "cp-1" },
          { type: "play-sound", soundId: "sounds/door.ogg" },
        ],
      },
      {
        id: "rain-timer", name: "Rain", event: "timer", intervalSeconds: 60,
        actions: [{ type: "show-message", message: "It starts raining", target: "all" }],
      },
    ],
    missions: [{
      id: "collect-coins", title: "Collect coins",
      objectives: [{ id: "coins", description: "Collect 10 coins", targetCount: 10 }],
      rewardId: "welcome-points",
    }],
    checkpoints: [{
      id: "cp-1", name: "Castle gate", objectId: "obj-1",
      position: { x: 0, y: 1, z: 0 },
    }],
    rewards: [{ id: "welcome-points", reward: { kind: "points", amount: 25 } }],
    npcs: [
      {
        id: "guard-1", name: "Guard", role: "enemy", behaviour: "patrol",
        speed: 3, health: 100, damage: 10,
        patrolPoints: [{ x: 0, y: 0, z: 0 }, { x: 10, y: 0, z: 0 }],
      },
      {
        id: "villager-1", name: "Villager", role: "npc", behaviour: "idle",
        speed: 0, health: 50, damage: 0,
      },
    ],
  };
}

test("a well-formed logic project validates", () => {
  assert.deepEqual(
    validateLogicProject(sampleProject(), { objectIds: ["obj-1"] }),
    [],
  );
  assert.deepEqual(validateLogicProject(emptyLogicProject()), []);
});

test("invalid references and configs are reported", () => {
  const project = sampleProject();
  project.triggers[0]!.objectId = "obj-missing";
  project.triggers[0]!.actions.push({ type: "give-reward", rewardId: "nope" });
  project.triggers[0]!.actions.push({ type: "set-checkpoint", checkpointId: "nope" });
  project.triggers[0]!.actions.push({ type: "complete-mission", missionId: "nope" });
  project.missions[0]!.rewardId = "nope";
  const problems = validateLogicProject(project, { objectIds: ["obj-1"] });
  assert.ok(problems.some((p) => p.includes('unknown scene object "obj-missing"')));
  assert.ok(problems.some((p) => p.includes('unknown reward "nope"')));
  assert.ok(problems.some((p) => p.includes('unknown checkpoint "nope"')));
  assert.ok(problems.some((p) => p.includes('unknown mission "nope"')));
});

test("structural validation: duplicates, timers, patrols, npc rules", () => {
  const project = sampleProject();
  project.rewards.push({ id: "welcome-points", reward: { kind: "points", amount: 1 } });
  project.triggers[1]!.intervalSeconds = 0;
  project.npcs[0]!.patrolPoints = [{ x: 0, y: 0, z: 0 }];
  project.npcs[1]!.damage = 5; // friendly npc with damage
  project.npcs.push({
    id: "chaser", name: "Chaser", role: "enemy", behaviour: "chase",
    speed: 4, health: 80, damage: 5, // missing detectionRadius
  });
  project.missions.push({
    id: "empty-mission", title: "Empty", objectives: [],
  });
  const problems = validateLogicProject(project, { objectIds: ["obj-1"] });
  assert.ok(problems.some((p) => p.includes("Duplicate reward id")));
  assert.ok(problems.some((p) => p.includes("intervalSeconds")));
  assert.ok(problems.some((p) => p.includes("at least 2 patrol points")));
  assert.ok(problems.some((p) => p.includes("not an enemy")));
  assert.ok(problems.some((p) => p.includes("detectionRadius")));
  assert.ok(problems.some((p) => p.includes("at least one objective")));
});

test("registerLogic compiles triggers to SDK calls", () => {
  const calls: string[] = [];
  const sdk = new GameSdk(
    ["triggers", "messages", "rewards", "checkpoints", "sounds"],
    {
      showMessage: (t, m) => calls.push(`msg:${t}:${m}`),
      giveReward: (p, r) => calls.push(`reward:${p}:${JSON.stringify(r)}`),
      setCheckpoint: (p, c) => calls.push(`cp:${p}:${c}`),
      playSound: (s) => calls.push(`sound:${s}`),
    },
  );
  const registered = registerLogic(sampleProject(), sdk, { objectIds: ["obj-1"] });
  assert.deepEqual(registered.registeredTriggerIds, ["door-trigger"]);
  // Timer triggers are honestly reported as needing the runtime scheduler.
  assert.deepEqual(registered.skippedTimerTriggerIds, ["rain-timer"]);

  sdk.dispatchTrigger("door-trigger", "player-1");
  assert.deepEqual(calls, [
    "msg:player-1:Welcome to the castle",
    'reward:player-1:{"kind":"points","amount":25}',
    "cp:player-1:cp-1",
    "sound:sounds/door.ogg",
  ]);

  registered.dispose();
  sdk.dispatchTrigger("door-trigger", "player-1");
  assert.equal(calls.length, 4);
});

test("registerLogic rejects invalid projects and missing permissions surface", () => {
  const broken = sampleProject();
  broken.triggers[0]!.actions = [{ type: "give-reward", rewardId: "ghost" }];
  assert.throws(
    () => registerLogic(broken, new GameSdk(["triggers"])),
    /unknown reward/,
  );

  // Valid logic but the game lacks the "rewards" permission: the SDK denies.
  const sdk = new GameSdk(["triggers", "messages", "checkpoints", "sounds"]);
  registerLogic(sampleProject(), sdk, { objectIds: ["obj-1"] });
  assert.throws(() => sdk.dispatchTrigger("door-trigger", "p1"), /not granted "rewards"/);
});

test("generated script passes the SDK validator and runs", async () => {
  const script = generateLogicScript(sampleProject());
  assert.match(script, /game\.onTrigger\("door-trigger"/);
  assert.match(script, /Timer trigger "rain-timer"/);
  assert.deepEqual(validateScript(script), { ok: true, problems: [] });

  const messages: string[] = [];
  const sdk = new GameSdk(
    ["triggers", "messages", "rewards", "checkpoints", "sounds"],
    { showMessage: (_t, m) => messages.push(m) },
  );
  const result = await new InProcessScriptRunner().run(script, sdk);
  assert.equal(result.ok, true, result.error);
  sdk.dispatchTrigger("door-trigger", "player-1");
  assert.deepEqual(messages, ["Welcome to the castle"]);
});
