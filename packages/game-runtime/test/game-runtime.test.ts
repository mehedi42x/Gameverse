import { test } from "node:test";
import assert from "node:assert/strict";
import { GameRuntime, DownloadManager, checkForUpdate, RuntimeError } from "../src/index.ts";
import { buildPackage } from "../../game-package/src/index.ts";
import type { GameManifest } from "../../game-package/src/index.ts";

const manifest: GameManifest = {
  formatVersion: 1, gameId: "game-1", developerId: "dev-1", version: "1.2.0",
  engineCompatibility: ">=0.1.0 <1.0.0", entryScene: "scenes/main.json",
  maxPlayers: 20, gameMode: "adventure", permissions: ["messages"],
  assets: ["scenes/main.json"],
};

const scene = {
  id: "root", name: "Main",
  transform: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
  data: {},
  children: [
    {
      id: "spawn", name: "Spawn",
      transform: { position: { x: 1, y: 0, z: 2 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
      data: { spawn: true }, children: [],
    },
    {
      id: "wall", name: "Wall",
      transform: { position: { x: 0, y: 1, z: -5 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
      data: { kind: "block", colliderSize: { x: 10, y: 2, z: 1 } }, children: [],
    },
  ],
};

async function builtBytes(): Promise<Uint8Array> {
  const built = await buildPackage(
    new Map([["scenes/main.json", JSON.stringify(scene)]]), manifest);
  return built.bytes;
}

test("loads a valid package and spawns boy and girl at the spawn point", async () => {
  for (const type of ["boy", "girl"] as const) {
    const rt = new GameRuntime();
    await rt.loadPackage(await builtBytes(), type);
    assert.equal(rt.state, "ready");
    assert.equal(rt.character?.type, type);
    assert.deepEqual(rt.character?.position, { x: 1, y: 0, z: 2 });
    assert.equal(rt.hud.characterType, type);
    assert.ok(rt.scene?.find("wall"));
  }
});

test("rejects tampered and garbage packages before spawning", async () => {
  const bytes = await builtBytes();
  const container = JSON.parse(new TextDecoder().decode(bytes));
  container.files[0].contentBase64 = btoa('{"id":"x","name":"Evil","children":[]}');
  const rt = new GameRuntime();
  await assert.rejects(() => rt.loadPackage(JSON.stringify(container), "boy"), RuntimeError);
  assert.equal(rt.state, "empty");
  assert.equal(rt.character, null);
  await assert.rejects(() => rt.loadPackage("not a package", "girl"), RuntimeError);
});

test("fixed-step loop moves the character; pause stops it, resume continues", async () => {
  const rt = new GameRuntime();
  await rt.loadPackage(await builtBytes(), "boy");
  const forward = { moveX: 0, moveZ: 1, jump: false, run: false, crouch: false };
  const z0 = rt.character!.position.z;
  for (let i = 0; i < 30; i++) rt.step(forward);
  assert.ok(rt.character!.position.z < z0 - 1, "walked forward (-Z)");
  assert.equal(rt.tick, 30);
  rt.pause();
  const pausedAt = rt.character!.position.z;
  assert.equal(rt.advance(1, forward), 0);
  assert.equal(rt.character!.position.z, pausedAt);
  rt.resume();
  rt.step(forward);
  assert.ok(rt.character!.position.z < pausedAt);
});

test("HUD health/score/messages/chat and death/respawn", async () => {
  const rt = new GameRuntime();
  await rt.loadPackage(await builtBytes(), "girl");
  rt.addScore(50); rt.addScore(-20);
  assert.equal(rt.hud.score, 30);
  rt.showMessage("Quest complete");
  assert.deepEqual(rt.hud.messages, ["Quest complete"]);
  rt.addChat("Mehedi", "hello room");
  assert.equal(rt.hud.chat[0].text, "hello room");
  assert.throws(() => rt.addChat("Mehedi", "x".repeat(301)), RuntimeError);
  rt.setHealth(0);
  assert.equal(rt.character?.dead, true);
  rt.respawn();
  assert.equal(rt.character?.dead, false);
  assert.equal(rt.hud.health, 100);
  assert.deepEqual(rt.character?.position, { x: 1, y: 0, z: 2 });
});

test("snapshot/restore recovers a crashed session; wrong game rejected", async () => {
  const rt = new GameRuntime();
  await rt.loadPackage(await builtBytes(), "boy");
  const forward = { moveX: 0, moveZ: 1, jump: false, run: true, crouch: false };
  for (let i = 0; i < 20; i++) rt.step(forward);
  rt.addScore(75); rt.setHealth(40);
  const snap = rt.markCrashed();
  assert.equal(rt.state, "crashed");
  assert.ok(snap);

  const rt2 = new GameRuntime();
  await rt2.loadPackage(await builtBytes(), "boy");
  rt2.restore(snap!);
  assert.deepEqual(rt2.character?.position, snap!.position);
  assert.equal(rt2.hud.score, 75);
  assert.equal(rt2.hud.health, 40);
  assert.equal(rt2.tick, 20);
  assert.throws(() => rt2.restore({ ...snap!, gameId: "other" }), RuntimeError);
  assert.throws(() => rt2.restore({ ...snap!, characterType: "girl" }), RuntimeError);
});

test("update check uses version comparison", async () => {
  const rt = new GameRuntime();
  await rt.loadPackage(await builtBytes(), "boy");
  assert.equal(rt.hasUpdate("1.3.0"), true);
  assert.equal(rt.hasUpdate("1.2.0"), false);
  assert.equal(rt.hasUpdate("1.1.9"), false);
  assert.deepEqual(checkForUpdate(null, "1.0.0"),
    { updateAvailable: true, installedVersion: null, latestVersion: "1.0.0" });
  assert.equal(checkForUpdate("2.0.0", "1.9.9").updateAvailable, false);
});

test("download state machine with progress, pause/resume offsets and retry", () => {
  const required = [
    { path: "a.glb", sha256: "aa", size: 100 },
    { path: "b.png", sha256: "bb", size: 50 },
    { path: "c.mp3", sha256: "cc", size: 30 },
  ];
  const dl = new DownloadManager(required, ["cc"]); // cc already cached
  assert.equal(dl.state, "queued");
  assert.equal(dl.totalBytes, 180);
  assert.equal(dl.downloadedBytes, 30);
  assert.throws(() => dl.pause(), RuntimeError); // invalid: not downloading
  assert.throws(() => dl.markInstalled(), RuntimeError);
  dl.start();
  dl.reportChunk("aa", 40);
  assert.equal(dl.resumeOffset("aa"), 40);
  assert.equal(dl.progress, 70 / 180);
  dl.pause();
  assert.throws(() => dl.reportChunk("aa", 10), RuntimeError);
  dl.resume();
  assert.equal(dl.resumeOffset("aa"), 40); // resume keeps offset
  dl.reportChunk("aa", 100); // clamps to size
  assert.equal(dl.resumeOffset("aa"), 100);
  assert.throws(() => dl.beginVerify(), RuntimeError); // b.png missing
  dl.fail("network lost");
  assert.equal(dl.state, "failed");
  dl.retry();
  assert.equal(dl.state, "queued");
  assert.equal(dl.resumeOffset("aa"), 100); // retry resumes, not restarts
  dl.start();
  dl.reportChunk("bb", 50);
  assert.equal(dl.isComplete, true);
  dl.beginVerify();
  dl.markInstalled();
  assert.equal(dl.state, "installed");
  assert.equal(dl.progress, 1);
  assert.throws(() => dl.start(), RuntimeError); // terminal
});
