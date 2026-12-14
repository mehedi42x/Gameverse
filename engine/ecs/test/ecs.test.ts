import { test } from "node:test";
import assert from "node:assert/strict";
import { World } from "../src/index.ts";

test("create, components, query, destroy", () => {
  const w = new World();
  const a = w.createEntity(); const b = w.createEntity();
  w.addComponent(a, "pos", { x: 1 }); w.addComponent(a, "vel", { x: 2 });
  w.addComponent(b, "pos", { x: 3 });
  assert.deepEqual(w.query("pos", "vel"), [a]);
  assert.deepEqual(w.query("pos").sort(), [a, b]);
  assert.equal(w.getComponent<{x:number}>(a, "pos")?.x, 1);
  assert.equal(w.removeComponent(a, "vel"), true);
  assert.deepEqual(w.query("pos", "vel"), []);
  assert.equal(w.destroyEntity(a), true);
  assert.equal(w.hasComponent(a, "pos"), false);
  assert.equal(w.entityCount, 1);
  assert.throws(() => w.addComponent(999, "pos", {}));
});
test("systems run in order with dt", () => {
  const w = new World(); const e = w.createEntity();
  w.addComponent(e, "pos", { x: 0 });
  const order: string[] = [];
  w.addSystem((world, dt) => { order.push("move"); world.getComponent<{x:number}>(e,"pos")!.x += dt * 10; });
  w.addSystem(() => order.push("render"));
  w.update(0.5);
  assert.deepEqual(order, ["move", "render"]);
  assert.equal(w.getComponent<{x:number}>(e,"pos")?.x, 5);
});
