import { test } from "node:test";
import assert from "node:assert/strict";
import {
  transitionVersion, publishVersion, takedownGame, processValidationJob,
  InvalidTransitionError,
} from "../src/index.ts";
import type {
  ConsumerDeps, ValidationJob, VersionRow, VersionSnapshot,
} from "../src/index.ts";
import { buildPackage } from "../../../packages/game-package/src/index.ts";
import type { GameManifest } from "../../../packages/shared-types/src/index.ts";

test("legal transition chain draft->processing->in_review->published", () => {
  assert.equal(transitionVersion("draft", "submit"), "processing");
  assert.equal(transitionVersion("processing", "validation_passed"), "in_review");
  assert.equal(transitionVersion("processing", "validation_failed"), "rejected");
  assert.equal(transitionVersion("in_review", "publish"), "published");
  assert.equal(transitionVersion("in_review", "review_rejected"), "rejected");
  assert.equal(transitionVersion("published", "supersede"), "superseded");
  assert.equal(transitionVersion("superseded", "rollback_publish"), "published");
});

test("invalid transitions are rejected", () => {
  for (const [from, action] of [
    ["draft", "publish"],
    ["processing", "publish"],
    ["rejected", "publish"],
    ["published", "publish"],
    ["in_review", "rollback_publish"], // never shipped, cannot roll back to it
    ["draft", "validation_passed"],
    ["superseded", "submit"],
  ] as const) {
    assert.throws(() => transitionVersion(from, action), InvalidTransitionError, `${from}/${action}`);
  }
});

const v = (id: string, version: string, status: VersionSnapshot["status"]): VersionSnapshot =>
  ({ id, version, status });

test("publish supersedes the previously live version", () => {
  const outcome = publishVersion(
    [v("v1", "1.0.0", "published"), v("v2", "1.1.0", "in_review")],
    "v2", "publish",
  );
  assert.equal(outcome.currentVersionId, "v2");
  assert.equal(outcome.supersededVersionId, "v1");
  assert.deepEqual(outcome.versions.map((x) => x.status), ["superseded", "published"]);
});

test("first publish has nothing to supersede", () => {
  const outcome = publishVersion([v("v1", "1.0.0", "in_review")], "v1", "publish");
  assert.equal(outcome.supersededVersionId, null);
  assert.equal(outcome.versions[0].status, "published");
});

test("rollback republishes a superseded version and supersedes the live one", () => {
  const outcome = publishVersion(
    [v("v1", "1.0.0", "superseded"), v("v2", "1.1.0", "published")],
    "v1", "rollback",
  );
  assert.equal(outcome.action, "rollback");
  assert.equal(outcome.currentVersionId, "v1");
  assert.equal(outcome.supersededVersionId, "v2");
  assert.deepEqual(outcome.versions.map((x) => x.status), ["published", "superseded"]);

  // Rolling back to a rejected/draft version is not allowed.
  assert.throws(
    () => publishVersion([v("v3", "2.0.0", "rejected")], "v3", "rollback"),
    InvalidTransitionError,
  );
  // Publishing an unvalidated version is not allowed.
  assert.throws(
    () => publishVersion([v("v3", "2.0.0", "processing")], "v3", "publish"),
    InvalidTransitionError,
  );
});

test("takedown clears the current version and preserves history", () => {
  const outcome = takedownGame("published", [
    v("v1", "1.0.0", "superseded"), v("v2", "1.1.0", "published"),
  ]);
  assert.equal(outcome.gameStatus, "taken_down");
  assert.equal(outcome.currentVersionId, null);
  assert.deepEqual(outcome.versions.map((x) => x.status), ["superseded", "superseded"]);
  assert.throws(() => takedownGame("taken_down", []), /already taken down/);
});

// ---- Validation job processing (in-memory fakes, tests only) -------------

const manifest: GameManifest = {
  formatVersion: 1,
  gameId: "game-1",
  developerId: "dev-1",
  version: "1.0.0",
  engineCompatibility: ">=0.1.0 <1.0.0",
  entryScene: "scenes/main.json",
  maxPlayers: 20,
  gameMode: "adventure",
  permissions: ["messages"],
  assets: ["scenes/main.json"],
};

const job: ValidationJob = {
  type: "validate-package", gameId: "game-1", versionId: "ver-1",
  version: "1.0.0", r2Key: "games/game-1/versions/1.0.0/package.gvpkg",
};

function makeDeps(
  row: VersionRow | null,
  objects: Map<string, Uint8Array>,
): { deps: ConsumerDeps; completed: { status: string; report: unknown }[] } {
  const completed: { status: string; report: unknown }[] = [];
  const deps: ConsumerDeps = {
    store: {
      async getVersion() { return row; },
      async completeValidation(_id, status, report) {
        if (!row || row.status !== "processing") return false;
        row.status = status;
        completed.push({ status, report });
        return true;
      },
    },
    storage: {
      async get(key) { return objects.get(key) ?? null; },
    },
  };
  return { deps, completed };
}

const processingRow = (): VersionRow => ({
  id: "ver-1", gameId: "game-1", version: "1.0.0",
  status: "processing", packageR2Key: job.r2Key,
});

test("valid package moves processing -> in_review", async () => {
  const built = await buildPackage(
    new Map([["scenes/main.json", JSON.stringify({ name: "Main" })]]), manifest,
  );
  const { deps, completed } = makeDeps(processingRow(), new Map([[job.r2Key, built.bytes]]));
  const result = await processValidationJob(deps, job);
  assert.equal(result.outcome, "in_review");
  assert.equal(completed[0].status, "in_review");
});

test("invalid package is rejected with a stored report", async () => {
  const { deps, completed } = makeDeps(
    processingRow(),
    new Map([[job.r2Key, new TextEncoder().encode("not a package")]]),
  );
  const result = await processValidationJob(deps, job);
  assert.equal(result.outcome, "rejected");
  assert.equal(completed[0].status, "rejected");
  if (result.outcome === "rejected") assert.equal(result.report.ok, false);
});

test("package whose manifest disagrees with the upload is rejected", async () => {
  const built = await buildPackage(
    new Map([["scenes/main.json", "{}"]]),
    { ...manifest, version: "9.9.9" },
  );
  const { deps } = makeDeps(processingRow(), new Map([[job.r2Key, built.bytes]]));
  const result = await processValidationJob(deps, job);
  assert.equal(result.outcome, "rejected");
  if (result.outcome === "rejected") {
    assert.ok(result.report.errors.some((e) => e.code === "manifest-mismatch"));
  }
});

test("missing package object is retryable; duplicate delivery is a no-op", async () => {
  const missing = makeDeps(processingRow(), new Map());
  const retry = await processValidationJob(missing.deps, job);
  assert.equal(retry.outcome, "retry");
  assert.equal(missing.completed.length, 0);

  const doneRow = { ...processingRow(), status: "published" as const };
  const done = makeDeps(doneRow, new Map());
  const again = await processValidationJob(done.deps, job);
  assert.equal(again.outcome, "already_processed");
  assert.equal(done.completed.length, 0); // published version untouched
});
