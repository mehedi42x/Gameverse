import { test } from "node:test";
import assert from "node:assert/strict";
import {
  AssetBrowser, DeveloperStudioEditor, ROOT_ID, snapValue, snapVec3,
  validateAssetEntry, validateGameSettings, validateLighting,
} from "../src/editor.ts";

test("hierarchy add/remove/rename/duplicate/reparent with cycle prevention", () => {
  const editor = new DeveloperStudioEditor("Test Game");
  const house = editor.addObject("building", "House");
  const door = editor.addObject("box", "Door", house);
  const tree = editor.addObject("tree", "Tree");
  assert.equal(editor.selection, tree);
  assert.deepEqual(
    editor.listObjects().map((o) => o.id),
    [ROOT_ID, house, door, tree],
  );

  editor.renameObject(door, "Front Door");
  assert.equal(editor.find(door)?.name, "Front Door");
  assert.throws(() => editor.renameObject(door, "  "), /1-60/);

  // Cycle prevention: a parent cannot move under its own descendant/self.
  assert.throws(() => editor.reparentObject(house, door), /cycle/);
  assert.throws(() => editor.reparentObject(house, house), /cycle/);
  assert.throws(() => editor.reparentObject(ROOT_ID, tree), /root/);

  editor.reparentObject(door, ROOT_ID);
  assert.equal(editor.find(door)?.parent?.id, ROOT_ID);

  const copy = editor.duplicateObject(house);
  assert.notEqual(copy, house);
  assert.equal(editor.find(copy)?.name, "House copy");

  editor.select(door);
  editor.removeObject(door);
  assert.equal(editor.find(door), null);
  assert.equal(editor.selection, null);
  assert.throws(() => editor.removeObject(ROOT_ID), /root/);
  assert.throws(() => editor.removeObject("missing"), /not found/);
});

test("protected/unapproved object kinds are rejected", () => {
  const editor = new DeveloperStudioEditor();
  for (const kind of ["character", "boy", "girl", "player"]) {
    assert.throws(
      () => editor.addObject(kind as never, "Sneaky"),
      /approved kinds/,
    );
  }
});

test("undo/redo restores hierarchy and transform changes", () => {
  const editor = new DeveloperStudioEditor();
  assert.equal(editor.undo(), false);
  const box = editor.addObject("box", "Box");
  editor.moveObject(box, { x: 5, y: 0, z: 0 });
  assert.equal(editor.find(box)?.transform.position.x, 5);

  assert.equal(editor.undo(), true);
  assert.equal(editor.find(box)?.transform.position.x, 0);
  assert.equal(editor.undo(), true);
  assert.equal(editor.find(box), null);
  assert.equal(editor.redo(), true);
  assert.ok(editor.find(box));
  assert.equal(editor.redo(), true);
  assert.equal(editor.find(box)?.transform.position.x, 5);
  assert.equal(editor.redo(), false);

  // A new edit clears the redo stack.
  editor.undo();
  editor.renameObject(box, "Renamed");
  assert.equal(editor.canRedo, false);
});

test("transform editing with snapping and validation", () => {
  assert.equal(snapValue(1.24, 0.5), 1);
  assert.equal(snapValue(1.26, 0.5), 1.5);
  assert.deepEqual(snapVec3({ x: 0.24, y: 0.76, z: -1.1 }, 0.5), { x: 0, y: 1, z: -1 });

  const editor = new DeveloperStudioEditor();
  const box = editor.addObject("box", "Box");
  const moved = editor.setTransform(
    box, { position: { x: 1.24, y: 2.76, z: 0 } }, { snapStep: 0.5 },
  );
  assert.deepEqual(moved.position, { x: 1, y: 3, z: 0 });

  editor.moveObject(box, { x: 0.3, y: 0, z: 0 }, 0.5);
  assert.equal(editor.find(box)?.transform.position.x, 1.5);

  const rotated = editor.rotateObject(box, { x: 0, y: 0.4, z: 0 }, Math.PI / 4);
  assert.ok(Math.abs(rotated.rotation.y - Math.PI / 4) < 1e-9);

  assert.throws(() => editor.scaleObject(box, { x: 0, y: 1, z: 1 }), /scale/);
  assert.throws(
    () => editor.setTransform(box, { position: { x: NaN, y: 0, z: 0 } }),
    /finite/,
  );
  assert.throws(
    () => editor.setTransform(box, { position: { x: 99999, y: 0, z: 0 } }),
    /within/,
  );
});

test("inspector accepts approved properties, rejects protected/unknown", () => {
  const editor = new DeveloperStudioEditor();
  const enemy = editor.addObject("enemy-spawn", "Guard");
  editor.setProperty(enemy, "health", 250);
  editor.setProperty(enemy, "color", "#ff0000");
  editor.setProperty(enemy, "visible", false);
  assert.deepEqual(editor.getProperties(enemy), {
    health: 250, color: "#ff0000", visible: false,
  });

  for (const prop of [
    "characterModel", "rig", "skeleton", "animation", "runSpeed",
    "walkSpeed", "jumpHeight", "movementController", "characterType",
  ]) {
    assert.throws(
      () => editor.setProperty(enemy, prop, 1),
      /protected GameVerse character/,
      prop,
    );
  }
  assert.throws(() => editor.setProperty(enemy, "gravity", 9), /not an approved/);
  assert.throws(() => editor.setProperty(enemy, "opacity", 2), /opacity/);
  assert.throws(() => editor.setProperty(enemy, "color", "red"), /#rrggbb/);
});

test("asset browser validation, filtering and protected paths", () => {
  const browser = new AssetBrowser();
  browser.add({ id: "a1", name: "House", kind: "model", path: "models/house.glb", sizeBytes: 1000 });
  browser.add({ id: "a2", name: "Grass", kind: "texture", path: "textures/grass.png", sizeBytes: 500 });
  browser.add({ id: "a3", name: "House Roof", kind: "texture", path: "textures/roof.jpg", sizeBytes: 700 });
  assert.equal(browser.size, 3);
  assert.equal(browser.totalBytes(), 2200);
  assert.deepEqual(browser.list({ kind: "texture" }).map((a) => a.id), ["a2", "a3"]);
  assert.deepEqual(browser.list({ query: "house" }).map((a) => a.id), ["a1", "a3"]);
  assert.throws(
    () => browser.add({ id: "a1", name: "Dup", kind: "model", path: "m/d.glb", sizeBytes: 1 }),
    /Duplicate/,
  );
  assert.equal(browser.remove("a1"), true);
  assert.equal(browser.remove("a1"), false);

  assert.ok(validateAssetEntry({
    id: "x", name: "Boy", kind: "model", path: "character/boy.glb", sizeBytes: 1,
  }).some((p) => p.includes("Protected")));
  assert.ok(validateAssetEntry({
    id: "x", name: "Evil", kind: "model", path: "../escape.glb", sizeBytes: 1,
  }).some((p) => p.includes("Unsafe")));
  assert.ok(validateAssetEntry({
    id: "x", name: "Wrong", kind: "audio", path: "sounds/song.png", sizeBytes: 1,
  }).some((p) => p.includes("must end with")));
  assert.ok(validateAssetEntry({
    id: "x", name: "Huge", kind: "model", path: "models/huge.glb",
    sizeBytes: 999 * 1024 * 1024,
  }).length > 0);
});

test("lighting and game settings validation with limits", () => {
  const editor = new DeveloperStudioEditor();
  editor.setLighting({ sunIntensity: 3, fogDensity: 0.02 });
  assert.equal(editor.getLighting().sunIntensity, 3);
  assert.throws(() => editor.setLighting({ sunIntensity: 99 }), /sunIntensity/);
  assert.throws(() => editor.setLighting({ sunColor: "white" }), /sunColor/);
  assert.ok(validateLighting({ ...editor.getLighting(), ambientIntensity: -1 }).length > 0);

  editor.setSettings({ title: "Sky Obby", category: "obby", maxPlayers: 50 });
  assert.equal(editor.getSettings().maxPlayers, 50);
  assert.throws(() => editor.setSettings({ maxPlayers: 51 }), /maxPlayers/);
  assert.throws(() => editor.setSettings({ title: "x" }), /Title/);
  assert.throws(
    () => editor.setSettings({ gameMode: "singleplayer", maxPlayers: 20 }),
    /singleplayer/,
  );
  assert.ok(validateGameSettings({
    title: "Ok Game", description: "", category: "nope",
    maxPlayers: 10, gameMode: "multiplayer",
  }).length > 0);
});

test("project serialize/deserialize round-trip", () => {
  const editor = new DeveloperStudioEditor("Sky Obby");
  const platform = editor.addObject("platform", "Start Platform");
  editor.setTransform(platform, { position: { x: 1, y: 2, z: 3 } });
  editor.setProperty(platform, "color", "#00ff00");
  const checkpoint = editor.addObject("checkpoint", "Checkpoint 1", platform);
  editor.addAsset({
    id: "tex-1", name: "Sky", kind: "texture", path: "textures/sky.png", sizeBytes: 42,
  });
  editor.setSettings({ title: "Sky Obby", category: "obby", maxPlayers: 30 });
  editor.setLighting({ sunIntensity: 2 });
  editor.setLogic({
    triggers: [{
      id: "cp-trigger", name: "Reach checkpoint", event: "player-enter",
      objectId: checkpoint,
      actions: [{ type: "set-checkpoint", checkpointId: "cp-1" }],
    }],
    missions: [],
    checkpoints: [{
      id: "cp-1", name: "Checkpoint 1", objectId: checkpoint,
      position: { x: 1, y: 2, z: 3 },
    }],
    rewards: [],
    npcs: [],
  });

  const json = editor.serializeProject();
  const restored = DeveloperStudioEditor.deserializeProject(json);
  assert.equal(restored.serializeProject(), json);
  assert.equal(restored.find(checkpoint)?.parent?.id, platform);
  assert.equal(restored.getSettings().title, "Sky Obby");
  assert.equal(restored.listAssets().length, 1);
  assert.equal(restored.getLogic().triggers[0]?.id, "cp-trigger");

  // New objects after load do not collide with existing ids.
  const added = restored.addObject("box", "New Box");
  assert.ok(restored.find(added));
  assert.equal(new Set(restored.listObjects().map((o) => o.id)).size,
    restored.listObjects().length);
});

test("loading rejects smuggled protected content and bad data", () => {
  const editor = new DeveloperStudioEditor("Game One");
  const box = editor.addObject("box", "Box");
  const data = JSON.parse(editor.serializeProject()) as Record<string, unknown>;

  const smuggledKind = structuredClone(data) as {
    scene: { children: { data: { kind: string } }[] };
  };
  smuggledKind.scene.children[0]!.data.kind = "character";
  assert.throws(
    () => DeveloperStudioEditor.deserializeProject(smuggledKind),
    /unapproved kind/,
  );

  const smuggledProp = structuredClone(data) as {
    scene: { children: { data: { properties: Record<string, unknown> } }[] };
  };
  smuggledProp.scene.children[0]!.data.properties = { runSpeed: 99 };
  assert.throws(
    () => DeveloperStudioEditor.deserializeProject(smuggledProp),
    /protected property/,
  );

  assert.throws(() => DeveloperStudioEditor.deserializeProject("{nope"), /not valid JSON/);
  assert.throws(
    () => DeveloperStudioEditor.deserializeProject({ ...data, formatVersion: 2 }),
    /formatVersion/,
  );
  void box;
});
