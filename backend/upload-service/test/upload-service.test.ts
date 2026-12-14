import { test } from "node:test";
import assert from "node:assert/strict";
import { createUpload, getUploadStatus } from "../src/index.ts";
import type {
  UploadDeps, ValidationJob, NewVersionRow, SessionIdentity,
} from "../src/index.ts";
import { buildPackage } from "../../../packages/game-package/src/index.ts";
import type { GameManifest } from "../../../packages/shared-types/src/index.ts";

/**
 * In-memory fakes for the injected interfaces. These exist ONLY in tests;
 * production wiring (depsFromEnv) uses real D1/R2/Queue bindings and the
 * real D1 session check. Auth is never faked in src/.
 */
function makeDeps(overrides?: {
  identity?: SessionIdentity | null;
  gameDeveloperId?: string;
  queueFails?: boolean;
}): { deps: UploadDeps; versions: NewVersionRow[]; jobs: ValidationJob[]; stored: Map<string, Uint8Array> } {
  const versions: NewVersionRow[] = [];
  const jobs: ValidationJob[] = [];
  const stored = new Map<string, Uint8Array>();
  const identity: SessionIdentity | null = overrides?.identity === undefined
    ? { userId: "dev-1", developerEnabled: true, suspended: false }
    : overrides.identity;
  const deps: UploadDeps = {
    sessions: {
      async verify(token) {
        return token === "valid-token" ? identity : null;
      },
    },
    store: {
      async getGame(gameId) {
        return gameId === "game-1"
          ? { id: gameId, developerId: overrides?.gameDeveloperId ?? "dev-1", status: "draft" }
          : null;
      },
      async findVersionId(gameId, version) {
        return versions.find((v) => v.gameId === gameId && v.version === version)?.id ?? null;
      },
      async createVersion(row) { versions.push(row); },
      async setVersionStatus(versionId, status) {
        const row = versions.find((v) => v.id === versionId);
        if (row) (row as { status: string }).status = status;
      },
      async getVersion(versionId) {
        const row = versions.find((v) => v.id === versionId);
        return row
          ? { id: row.id, gameId: row.gameId, version: row.version, status: row.status, validationReport: null }
          : null;
      },
    },
    storage: {
      async put(key, bytes) { stored.set(key, bytes); },
      async exists(key) { return stored.has(key); },
    },
    queue: {
      async send(job) {
        if (overrides?.queueFails) throw new Error("queue unavailable");
        jobs.push(job);
      },
    },
    newId: () => "version-1",
  };
  return { deps, versions, jobs, stored };
}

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

async function samplePackage(): Promise<Uint8Array> {
  const built = await buildPackage(
    new Map([["scenes/main.json", JSON.stringify({ name: "Main" })]]),
    manifest,
  );
  return built.bytes;
}

test("happy path: stores package, creates processing version, enqueues job", async () => {
  const { deps, versions, jobs, stored } = makeDeps();
  const result = await createUpload(deps, {
    token: "valid-token", gameId: "game-1", manifest,
    packageBytes: await samplePackage(),
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.versionStatus, "processing");
  assert.equal(result.r2Key, "games/game-1/versions/1.0.0/package.gvpkg");
  assert.equal(stored.has(result.r2Key), true);
  assert.equal(versions.length, 1);
  assert.equal(versions[0].status, "processing");
  assert.deepEqual(jobs, [{
    type: "validate-package", gameId: "game-1",
    versionId: "version-1", version: "1.0.0", r2Key: result.r2Key,
  }]);

  const status = await getUploadStatus(deps, "valid-token", "version-1");
  assert.equal(status.ok, true);
});

test("unauthenticated, non-developer and suspended uploads are rejected", async () => {
  const bytes = await samplePackage();
  for (const [overrides, token, expected] of [
    [{}, null, 401],
    [{}, "wrong-token", 401],
    [{ identity: { userId: "dev-1", developerEnabled: false, suspended: false } }, "valid-token", 403],
    [{ identity: { userId: "dev-1", developerEnabled: true, suspended: true } }, "valid-token", 403],
  ] as const) {
    const { deps, versions, jobs } = makeDeps(overrides);
    const result = await createUpload(deps, {
      token, gameId: "game-1", manifest, packageBytes: bytes,
    });
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.status, expected);
    assert.equal(versions.length, 0);
    assert.equal(jobs.length, 0);
  }
});

test("uploading to another developer's game is rejected (ownership)", async () => {
  const { deps, versions, stored } = makeDeps({ gameDeveloperId: "someone-else" });
  const result = await createUpload(deps, {
    token: "valid-token", gameId: "game-1", manifest,
    packageBytes: await samplePackage(),
  });
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.status, 403);
    assert.match(result.error, /your own games/);
  }
  assert.equal(versions.length, 0);
  assert.equal(stored.size, 0);
});

test("manifest identity mismatches are rejected, never trusted", async () => {
  const bytes = await samplePackage();
  const { deps } = makeDeps();
  const wrongDev = await createUpload(deps, {
    token: "valid-token", gameId: "game-1",
    manifest: { ...manifest, developerId: "dev-2" }, packageBytes: bytes,
  });
  assert.equal(wrongDev.ok, false);
  if (!wrongDev.ok) assert.equal(wrongDev.status, 403);

  const wrongGame = await createUpload(deps, {
    token: "valid-token", gameId: "game-1",
    manifest: { ...manifest, gameId: "game-2" }, packageBytes: bytes,
  });
  assert.equal(wrongGame.ok, false);
  if (!wrongGame.ok) assert.equal(wrongGame.status, 400);

  const badHash = await createUpload(deps, {
    token: "valid-token", gameId: "game-1", manifest,
    packageBytes: bytes, declaredSha256: "0".repeat(64),
  });
  assert.equal(badHash.ok, false);
  if (!badHash.ok) assert.match(badHash.error, /SHA-256/);
});

test("duplicate version numbers are immutable and rejected", async () => {
  const { deps } = makeDeps();
  const bytes = await samplePackage();
  const first = await createUpload(deps, {
    token: "valid-token", gameId: "game-1", manifest, packageBytes: bytes,
  });
  assert.equal(first.ok, true);
  const second = await createUpload(deps, {
    token: "valid-token", gameId: "game-1", manifest, packageBytes: bytes,
  });
  assert.equal(second.ok, false);
  if (!second.ok) {
    assert.equal(second.status, 409);
    assert.match(second.error, /immutable/);
  }
});

test("queue failure rejects the version instead of leaving it processing", async () => {
  const { deps, versions } = makeDeps({ queueFails: true });
  const result = await createUpload(deps, {
    token: "valid-token", gameId: "game-1", manifest,
    packageBytes: await samplePackage(),
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.status, 502);
  assert.equal(versions[0].status as string, "rejected");
});
