import { test } from "node:test";
import assert from "node:assert/strict";
import {
  AssetRegistry, LruAssetCache, detectAssetKind, extractAssetReferences,
  planDownload, AssetError,
} from "../src/index.ts";

const enc = (s: string) => new TextEncoder().encode(s);
const hash = (c: string) => c.repeat(64);

test("kind detection by extension and location", () => {
  assert.equal(detectAssetKind("assets/tree.glb"), "model");
  assert.equal(detectAssetKind("assets/grass.PNG"), "texture");
  assert.equal(detectAssetKind("thumbnail.png"), "thumbnail");
  assert.equal(detectAssetKind("sounds/cheer.mp3"), "audio");
  assert.equal(detectAssetKind("scenes/main.json"), "scene");
  assert.equal(detectAssetKind("ui/hud.json"), "ui");
  assert.equal(detectAssetKind("data/config.json"), "data");
  assert.equal(detectAssetKind("scripts/main.js"), "script");
  assert.equal(detectAssetKind("evil.exe"), null);
  assert.equal(detectAssetKind("noextension"), null);
});

test("registration dedupes identical content under different paths", async () => {
  const registry = new AssetRegistry();
  const a = await registry.register("assets/grass.png", enc("same-texture"));
  const b = await registry.register("assets/grass-copy.png", enc("same-texture"));
  assert.equal(a.sha256, b.sha256);
  assert.equal(registry.assets().length, 1);
  assert.deepEqual(registry.assets()[0].aliases, ["assets/grass-copy.png"]);
  assert.equal(registry.uniqueBytes(), enc("same-texture").length);
  assert.equal(registry.dedupeSavedBytes(), enc("same-texture").length);
  assert.equal(registry.getByPath("assets/grass-copy.png")?.path, "assets/grass.png");
});

test("per-kind size limits and path conflicts are enforced", async () => {
  const registry = new AssetRegistry({ texture: 4 });
  await assert.rejects(registry.register("assets/big.png", enc("12345")), AssetError);
  await assert.rejects(registry.register("assets/big.png", enc("12345")), /texture limit/);
  await registry.register("assets/a.png", enc("123"));
  await assert.rejects(registry.register("assets/a.png", enc("xyz")), /different content/);
  await assert.rejects(registry.register("assets/a.exe", enc("x")), /classify/);
  assert.throws(
    () => registry.registerMetadata({ path: "assets/b.png", size: 1, sha256: "nope" }),
    /64 hex/,
  );
});

test("reference counting and missing-reference detection", async () => {
  const registry = new AssetRegistry();
  await registry.register("assets/tree.glb", enc("tree"));
  await registry.register("assets/rock.glb", enc("rock"));
  registry.addReferences("scenes/main.json", ["assets/tree.glb", "assets/missing.png"]);
  registry.addReferences("manifest", ["assets/tree.glb"]);

  assert.equal(registry.referenceCount("assets/tree.glb"), 2);
  assert.deepEqual(registry.missingReferences(), [
    { source: "scenes/main.json", path: "assets/missing.png" },
  ]);
  assert.deepEqual(
    registry.unreferencedAssets().map((a) => a.path),
    ["assets/rock.glb"],
  );
  assert.deepEqual(registry.getByPath("assets/tree.glb")?.referencedBy,
    ["manifest", "scenes/main.json"]);
});

test("extractAssetReferences walks scene JSON", () => {
  const scene = {
    name: "Main",
    objects: [
      { kind: "tree", model: "assets/tree.glb", position: { x: 0, y: 0, z: 0 } },
      { kind: "decoration", texture: "assets/grass.png" },
      { kind: "trigger-zone", sound: "sounds/cheer.mp3" },
    ],
    entryScene: "scenes/main.json",
    label: "not a path at all",
  };
  assert.deepEqual(extractAssetReferences(scene), [
    "assets/grass.png", "assets/tree.glb", "scenes/main.json", "sounds/cheer.mp3",
  ]);
});

test("download plan skips cached hashes and dedupes requirements", () => {
  const required = [
    { path: "assets/tree.glb", sha256: hash("a"), size: 100 },
    { path: "assets/tree-copy.glb", sha256: hash("a"), size: 100 },
    { path: "assets/rock.glb", sha256: hash("b"), size: 50 },
    { path: "scenes/main.json", sha256: hash("c"), size: 10 },
  ];
  const plan = planDownload(required, [hash("b")]);
  assert.deepEqual(plan.toDownload.map((a) => a.path),
    ["assets/tree.glb", "scenes/main.json"]); // largest first
  assert.deepEqual(plan.alreadyCached.map((a) => a.path), ["assets/rock.glb"]);
  assert.equal(plan.bytesToDownload, 110);
  assert.equal(plan.bytesAlreadyCached, 50);
  assert.equal(plan.totalBytes, 160);

  // Resume: after the tree finishes, re-planning leaves only the scene.
  const resumed = planDownload(required, [hash("b"), hash("a")]);
  assert.deepEqual(resumed.toDownload.map((a) => a.path), ["scenes/main.json"]);
});

test("LRU eviction respects recency and pinning", () => {
  const cache = new LruAssetCache(100);
  cache.put(hash("a"), 40);
  cache.put(hash("b"), 40);
  cache.put(hash("c"), 40);
  cache.touch(hash("a")); // a is now most-recent; b is LRU
  const result = cache.evictToFit();
  assert.deepEqual(result.evicted, [hash("b")]);
  assert.equal(result.bytesFreed, 40);
  assert.equal(cache.totalBytes(), 80);
  assert.equal(cache.has(hash("a")), true);

  // Pinned entries are never evicted; overflow is reported instead.
  const pinned = new LruAssetCache(50);
  pinned.put(hash("a"), 40, { pinned: true });
  pinned.put(hash("b"), 40);
  const r2 = pinned.evictToFit();
  assert.deepEqual(r2.evicted, [hash("b")]);
  pinned.put(hash("c"), 40, { pinned: true });
  const r3 = pinned.evictToFit();
  assert.deepEqual(r3.evicted, []);
  assert.equal(r3.overflowBytes, 30);
  assert.deepEqual(pinned.hashes().sort(), [hash("a"), hash("c")]);
});
