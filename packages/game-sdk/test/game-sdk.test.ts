import { test } from "node:test";
import assert from "node:assert/strict";
import {
  GameSdk, InProcessScriptRunner, ProtectedOperationError, SdkPermissionError,
  validateScript, MAX_SCRIPT_BYTES,
} from "../src/index.ts";

test("permitted calls reach the host", () => {
  const calls: string[] = [];
  const sdk = new GameSdk(
    ["spawn-object", "move-object", "rewards", "checkpoints", "messages", "sounds"],
    {
      spawnObject: (o) => { calls.push(`spawn:${o.kind}`); return "obj-9"; },
      moveObject: (id) => calls.push(`move:${id}`),
      giveReward: (p) => calls.push(`reward:${p}`),
      setCheckpoint: (p, c) => calls.push(`checkpoint:${p}:${c}`),
      showMessage: (t, m) => calls.push(`msg:${t}:${m}`),
      playSound: (s) => calls.push(`sound:${s}`),
    },
  );
  assert.equal(sdk.spawnObject({ kind: "box", position: { x: 0, y: 1, z: 0 } }), "obj-9");
  sdk.moveObject("obj-9", { x: 1, y: 1, z: 0 });
  sdk.giveReward("player-1", { kind: "points", amount: 50 });
  sdk.setCheckpoint("player-1", "cp-1");
  sdk.showMessage("all", "Race started");
  sdk.playSound("sounds/cheer.mp3");
  assert.deepEqual(calls, [
    "spawn:box", "move:obj-9", "reward:player-1",
    "checkpoint:player-1:cp-1", "msg:all:Race started", "sound:sounds/cheer.mp3",
  ]);
});

test("calls without the granted permission are denied", () => {
  const sdk = new GameSdk(["messages"]);
  assert.throws(
    () => sdk.spawnObject({ kind: "box", position: { x: 0, y: 0, z: 0 } }),
    SdkPermissionError,
  );
  assert.throws(() => sdk.giveReward("p1", { kind: "points", amount: 1 }), /not granted "rewards"/);
  assert.throws(() => sdk.onTrigger("t1", () => {}), SdkPermissionError);
  assert.equal(sdk.hasPermission("messages"), true);
  assert.deepEqual(sdk.grantedPermissions(), ["messages"]);
});

test("protected operations are denied even with every permission", () => {
  const sdk = new GameSdk([
    "spawn-object", "move-object", "triggers", "rewards",
    "checkpoints", "messages", "sounds",
  ]);
  for (const attempt of [
    () => sdk.setCharacterModel("custom.glb"),
    () => sdk.setCharacterRig({}),
    () => sdk.setCharacterSpeed(99),
    () => sdk.setCharacterAnimation("fly"),
    () => sdk.setMovementController({}),
    () => sdk.modifyAuth({ admin: true }),
    () => sdk.overrideServerAuthority({}),
    () => sdk.requestProtectedOperation("character.model"),
    () => sdk.spawnObject({ kind: "character" as never, position: { x: 0, y: 0, z: 0 } }),
    () => sdk.playSound("character/boy.glb"),
  ]) {
    assert.throws(attempt, ProtectedOperationError);
  }
});

test("granting protected or unknown permissions is rejected", () => {
  assert.throws(() => new GameSdk(["character.speed"]), ProtectedOperationError);
  assert.throws(() => new GameSdk(["auth"]), ProtectedOperationError);
  assert.throws(() => new GameSdk(["fly-anywhere"]), /Unknown SDK permission/);
});

test("argument validation", () => {
  const sdk = new GameSdk(["spawn-object", "rewards", "messages"]);
  assert.throws(
    () => sdk.spawnObject({ kind: "box", position: { x: NaN, y: 0, z: 0 } }),
    /finite/,
  );
  assert.throws(() => sdk.giveReward("p1", { kind: "points", amount: 0 }), /1-10000/);
  assert.throws(() => sdk.giveReward("p1", { kind: "points", amount: 1.5 }), /integer/);
  assert.throws(() => sdk.showMessage("all", "<script>alert(1)</script>"), /plain text/);
  assert.throws(() => sdk.showMessage("all", "x".repeat(201)), /1-200/);
});

test("trigger handlers fire via dispatch and unsubscribe works", () => {
  const sdk = new GameSdk(["triggers"]);
  const seen: string[] = [];
  const off = sdk.onTrigger("door-1", (e) => seen.push(e.playerId));
  assert.equal(sdk.dispatchTrigger("door-1", "player-1"), 1);
  off();
  assert.equal(sdk.dispatchTrigger("door-1", "player-2"), 0);
  assert.deepEqual(seen, ["player-1"]);
  // The script facade must not expose runtime dispatch.
  assert.equal("dispatchTrigger" in sdk.scriptFacade(), false);
  assert.equal(Object.isFrozen(sdk.scriptFacade()), true);
});

test("script validator accepts a normal SDK script", () => {
  const result = validateScript(`
    game.onTrigger("door-1", (event) => {
      game.showMessage(event.playerId, "Welcome!");
      game.giveReward(event.playerId, { kind: "points", amount: 10 });
    });
  `);
  assert.deepEqual(result, { ok: true, problems: [] });
});

test("script validator rejects banned capabilities and protected paths", () => {
  const cases: [string, string][] = [
    ["eval('1+1')", "eval"],
    ["const f = new Function('return 1')", "function-constructor"],
    ["fetch('https://example.com')", "fetch"],
    ["new XMLHttpRequest()", "xmlhttprequest"],
    ["new WebSocket('wss://example.com')", "websocket"],
    ["import x from 'y'", "import"],
    ["const fs = require('fs')", "require"],
    ["process.exit(1)", "process"],
    ["globalThis.game = null", "global-this"],
    ["x.constructor.name", "constructor-access"],
    ["({}).__proto__", "proto-access"],
    ["game.playSound('character/boy.glb')", "protected-path"],
    ["game.playSound('protected/secret.mp3')", "protected-path"],
  ];
  for (const [source, code] of cases) {
    const result = validateScript(source);
    assert.equal(result.ok, false, source);
    assert.ok(result.problems.some((p) => p.code === code), `${source} -> ${code}`);
  }
  assert.equal(validateScript("").ok, false);
  assert.equal(validateScript("  \n ").ok, false);
  const big = "//" + "x".repeat(MAX_SCRIPT_BYTES);
  assert.ok(validateScript(big).problems.some((p) => p.code === "too-large"));
});

test("in-process runner executes validated scripts with only the SDK facade", async () => {
  const messages: string[] = [];
  const sdk = new GameSdk(["messages", "triggers"], {
    showMessage: (_t, m) => messages.push(m),
  });
  const runner = new InProcessScriptRunner();
  const ok = await runner.run(
    'game.showMessage("all", "hello"); game.onTrigger("t1", () => {});',
    sdk,
  );
  assert.equal(ok.ok, true);
  assert.equal(ok.sdkCalls, 2);
  assert.deepEqual(messages, ["hello"]);

  const banned = await runner.run("fetch('https://example.com')", sdk);
  assert.equal(banned.ok, false);
  assert.match(banned.error ?? "", /fetch/);

  const denied = await runner.run(
    'game.giveReward("p1", { kind: "points", amount: 5 })', sdk,
  );
  assert.equal(denied.ok, false);
  assert.match(denied.error ?? "", /not granted/);

  const protectedAttempt = await runner.run("game.setCharacterSpeed(99)", sdk);
  assert.equal(protectedAttempt.ok, false);
  assert.match(protectedAttempt.error ?? "", /Protected operation/);
});

test("runner enforces the SDK-call step budget", async () => {
  const sdk = new GameSdk(["messages"]);
  const runner = new InProcessScriptRunner();
  const result = await runner.run(
    'for (let i = 0; i < 10; i++) game.showMessage("all", "spam");',
    sdk,
    { maxDurationMs: 1000, maxSdkCalls: 3 },
  );
  assert.equal(result.ok, false);
  assert.match(result.error ?? "", /step budget/);
});
