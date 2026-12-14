import { test } from "node:test";
import assert from "node:assert/strict";
import { SceneNode, deserializeScene } from "../src/index.ts";

test("hierarchy and world position", () => {
  const root = new SceneNode("Root", "root");
  root.transform.position = { x: 10, y: 0, z: 0 };
  const child = root.addChild(new SceneNode("Child", "child"));
  child.transform.position = { x: 0, y: 2, z: 0 };
  assert.deepEqual(child.worldPosition(), { x: 10, y: 2, z: 0 });
  assert.equal(root.find("child"), child);
  root.removeChild(child);
  assert.equal(child.parent, null);
});
test("serialize/deserialize round-trip", () => {
  const root = new SceneNode("Root", "root");
  const box = root.addChild(new SceneNode("Box", "box"));
  box.transform.position = { x: 1, y: 2, z: 3 };
  box.data = { box: { size: { x: 2, y: 2, z: 2 }, color: [1, 0, 0] } };
  const restored = deserializeScene(JSON.parse(JSON.stringify(root.serialize())));
  assert.equal(restored.find("box")?.transform.position.y, 2);
  assert.deepEqual(restored.serialize(), root.serialize());
});
test("deserialize rejects invalid scenes", () => {
  assert.throws(() => deserializeScene({ id: "a", name: "A", children: [{ id: "a", name: "B" }] }), /Duplicate/);
  assert.throws(() => deserializeScene({ id: "a", name: "A", transform: { position: { x: "no", y: 0, z: 0 } } }), /finite/);
  assert.throws(() => deserializeScene(null));
});
