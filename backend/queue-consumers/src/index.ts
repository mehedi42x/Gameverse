/**
 * GameVerse queue consumers (Cloudflare Worker, queue handler).
 *
 * Two responsibilities:
 * 1. Validation jobs from backend/upload-service: load the package bytes
 *    from R2, run the full game-package validation, and move the version
 *    processing -> in_review (valid) or processing -> rejected (with the
 *    validation report stored on the row). A validation job NEVER touches
 *    the currently published version or games.current_version_id, so a bad
 *    upload cannot break the live game.
 * 2. The publish / rollback / takedown state machine as pure functions, so
 *    every legal and illegal transition is unit-testable without a database.
 *
 * Idempotency: queue delivery is at-least-once. Re-delivering a job for a
 * version that already left `processing` is a no-op ack, not an error.
 * A missing package object is treated as retryable (upload/queue race);
 * a validation failure is final (ack, version rejected with reasons).
 */
import type { VersionStatus, GameStatus } from "../../../packages/shared-types/src/index.ts";
import { parsePackage } from "../../../packages/game-package/src/index.ts";
import type { ValidationReport } from "../../../packages/game-package/src/index.ts";

/** Job shape shared with backend/upload-service — keep both copies in sync. */
export interface ValidationJob {
  type: "validate-package";
  gameId: string;
  versionId: string;
  version: string;
  r2Key: string;
}

// ---------------------------------------------------------------------------
// Publishing state machine (pure)
// ---------------------------------------------------------------------------

export type VersionAction =
  | "submit" // draft -> processing (upload accepted)
  | "validation_passed" // processing -> in_review
  | "validation_failed" // processing -> rejected
  | "review_rejected" // in_review -> rejected (moderation)
  | "publish" // in_review -> published
  | "supersede" // published -> superseded (a newer version went live)
  | "rollback_publish"; // superseded -> published (rollback target)

const TRANSITIONS: Record<VersionAction, { from: VersionStatus; to: VersionStatus }> = {
  submit: { from: "draft", to: "processing" },
  validation_passed: { from: "processing", to: "in_review" },
  validation_failed: { from: "processing", to: "rejected" },
  review_rejected: { from: "in_review", to: "rejected" },
  publish: { from: "in_review", to: "published" },
  supersede: { from: "published", to: "superseded" },
  rollback_publish: { from: "superseded", to: "published" },
};

export class InvalidTransitionError extends Error {
  readonly from: VersionStatus;
  readonly action: VersionAction;
  constructor(from: VersionStatus, action: VersionAction) {
    super(
      `Invalid version transition: cannot apply "${action}" to a version in "${from}" ` +
      `(requires "${TRANSITIONS[action].from}")`,
    );
    this.name = "InvalidTransitionError";
    this.from = from;
    this.action = action;
  }
}

export function canApplyAction(from: VersionStatus, action: VersionAction): boolean {
  return TRANSITIONS[action].from === from;
}

/** Apply one action or throw InvalidTransitionError. */
export function transitionVersion(from: VersionStatus, action: VersionAction): VersionStatus {
  if (!canApplyAction(from, action)) throw new InvalidTransitionError(from, action);
  return TRANSITIONS[action].to;
}

export interface VersionSnapshot {
  id: string;
  version: string;
  status: VersionStatus;
}

export interface PublishOutcome {
  versions: VersionSnapshot[];
  currentVersionId: string;
  /** Version that was live before and is now superseded, if any. */
  supersededVersionId: string | null;
  action: "publish" | "rollback";
}

/**
 * Publish a version (from in_review) or roll back to one (from superseded).
 * The previously published version, if any, becomes superseded in the same
 * outcome — there is never a state with two published versions, and the old
 * package object is preserved for future rollback. Pure: returns new
 * snapshots, mutates nothing.
 */
export function publishVersion(
  versions: VersionSnapshot[],
  targetVersionId: string,
  mode: "publish" | "rollback",
): PublishOutcome {
  const target = versions.find((v) => v.id === targetVersionId);
  if (!target) throw new Error(`Version ${targetVersionId} not found`);
  const action: VersionAction = mode === "publish" ? "publish" : "rollback_publish";
  // Throws InvalidTransitionError for e.g. publishing a draft/rejected/
  // processing version, or "rolling back" to a version that never shipped.
  const targetStatus = transitionVersion(target.status, action);

  let supersededVersionId: string | null = null;
  const next = versions.map((v) => {
    if (v.id === targetVersionId) return { ...v, status: targetStatus };
    if (v.status === "published") {
      supersededVersionId = v.id;
      return { ...v, status: transitionVersion(v.status, "supersede") };
    }
    return { ...v };
  });
  return {
    versions: next,
    currentVersionId: targetVersionId,
    supersededVersionId,
    action: mode,
  };
}

export interface TakedownOutcome {
  gameStatus: GameStatus;
  versions: VersionSnapshot[];
  currentVersionId: null;
}

/**
 * Take a game down (moderation): game status -> taken_down, the live version
 * is superseded (its package is preserved for audit/appeal), and there is no
 * current version. Note `taken_down` is a game-level status in the schema;
 * version rows only ever hold VersionStatus values.
 */
export function takedownGame(
  gameStatus: GameStatus,
  versions: VersionSnapshot[],
): TakedownOutcome {
  if (gameStatus === "taken_down") {
    throw new Error("Game is already taken down");
  }
  return {
    gameStatus: "taken_down",
    versions: versions.map((v) =>
      v.status === "published"
        ? { ...v, status: transitionVersion(v.status, "supersede") }
        : { ...v }),
    currentVersionId: null,
  };
}

// ---------------------------------------------------------------------------
// Validation job processing
// ---------------------------------------------------------------------------

export interface VersionRow {
  id: string;
  gameId: string;
  version: string;
  status: VersionStatus;
  packageR2Key: string | null;
}

export interface ConsumerStore {
  getVersion(versionId: string): Promise<VersionRow | null>;
  /** Guarded update: only applies while the version is still `processing`. */
  completeValidation(
    versionId: string,
    status: "in_review" | "rejected",
    report: ValidationReport,
  ): Promise<boolean>;
}

export interface PackageStorage {
  get(key: string): Promise<Uint8Array | null>;
}

export interface ConsumerDeps {
  store: ConsumerStore;
  storage: PackageStorage;
}

export type ValidationOutcome =
  | { outcome: "in_review"; versionId: string; report: ValidationReport }
  | { outcome: "rejected"; versionId: string; report: ValidationReport }
  | { outcome: "already_processed"; versionId: string; status: VersionStatus }
  | { outcome: "retry"; versionId: string; reason: string };

function rejectionReport(code: string, message: string): ValidationReport {
  return { ok: false, errors: [{ code, message }], warnings: [] };
}

/**
 * Process one validation job. Returns an outcome instead of throwing for
 * expected failure modes; the queue handler maps "retry" to msg.retry()
 * and everything else to msg.ack().
 */
export async function processValidationJob(
  deps: ConsumerDeps,
  job: ValidationJob,
): Promise<ValidationOutcome> {
  const row = await deps.store.getVersion(job.versionId);
  if (!row) {
    // Version row vanished (game deleted): nothing to validate, do not retry forever.
    return { outcome: "already_processed", versionId: job.versionId, status: "rejected" };
  }
  if (row.status !== "processing") {
    return { outcome: "already_processed", versionId: row.id, status: row.status };
  }
  if (row.gameId !== job.gameId || row.version !== job.version) {
    const report = rejectionReport(
      "job-mismatch", "Validation job does not match the version row",
    );
    await deps.store.completeValidation(row.id, "rejected", report);
    return { outcome: "rejected", versionId: row.id, report };
  }

  const r2Key = row.packageR2Key ?? job.r2Key;
  const bytes = await deps.storage.get(r2Key);
  if (!bytes) {
    // Possibly an upload/queue race; let the queue redeliver with backoff.
    return { outcome: "retry", versionId: row.id, reason: `Package object ${r2Key} not found yet` };
  }

  const parsed = await parsePackage(bytes);
  const report = parsed.report;
  if (parsed.ok && parsed.manifest) {
    // The manifest inside the package must be the version that was uploaded.
    if (parsed.manifest.gameId !== row.gameId || parsed.manifest.version !== row.version) {
      report.ok = false;
      report.errors.push({
        code: "manifest-mismatch",
        message:
          `Package manifest is game ${parsed.manifest.gameId} v${parsed.manifest.version}, ` +
          `but the upload was for game ${row.gameId} v${row.version}`,
      });
    }
  }

  const status = report.ok ? "in_review" : "rejected";
  const applied = await deps.store.completeValidation(row.id, status, report);
  if (!applied) {
    // Another delivery finished first; our result is discarded.
    const fresh = await deps.store.getVersion(row.id);
    return {
      outcome: "already_processed",
      versionId: row.id,
      status: fresh?.status ?? status,
    };
  }
  return status === "in_review"
    ? { outcome: "in_review", versionId: row.id, report }
    : { outcome: "rejected", versionId: row.id, report };
}

// ---------------------------------------------------------------------------
// Cloudflare bindings (production wiring)
// ---------------------------------------------------------------------------

export interface Env {
  DB: D1Database;
  GAME_PACKAGES: R2Bucket;
}

export function d1ConsumerStore(db: D1Database): ConsumerStore {
  return {
    async getVersion(versionId) {
      const row = await db.prepare(
        "SELECT id, game_id, version, status, package_r2_key FROM game_versions WHERE id = ?",
      ).bind(versionId).first<{
        id: string; game_id: string; version: string;
        status: VersionStatus; package_r2_key: string | null;
      }>();
      return row ? {
        id: row.id, gameId: row.game_id, version: row.version,
        status: row.status, packageR2Key: row.package_r2_key,
      } : null;
    },
    async completeValidation(versionId, status, report) {
      // The status='processing' guard makes concurrent/duplicate deliveries
      // safe and guarantees a published version is never overwritten here.
      const result = await db.prepare(
        `UPDATE game_versions SET status = ?, validation_report = ?
         WHERE id = ? AND status = 'processing'`,
      ).bind(status, JSON.stringify(report), versionId).run();
      return (result.meta?.changes ?? 0) > 0;
    },
  };
}

export function depsFromEnv(env: Env): ConsumerDeps {
  return {
    store: d1ConsumerStore(env.DB),
    storage: {
      async get(key) {
        const object = await env.GAME_PACKAGES.get(key);
        if (!object) return null;
        return new Uint8Array(await object.arrayBuffer());
      },
    },
  };
}

export default {
  async fetch(): Promise<Response> {
    return new Response(
      JSON.stringify({ ok: true, service: "gameverse-queue-consumers", version: "0.1.0" }),
      { headers: { "content-type": "application/json" } },
    );
  },

  async queue(batch: MessageBatch<ValidationJob>, env: Env): Promise<void> {
    const deps = depsFromEnv(env);
    for (const msg of batch.messages) {
      try {
        if (msg.body?.type !== "validate-package") {
          console.error("Unknown queue job type", msg.body);
          msg.ack(); // poison message: do not redeliver forever
          continue;
        }
        const result = await processValidationJob(deps, msg.body);
        if (result.outcome === "retry") {
          console.warn(`Retrying validation for ${result.versionId}: ${result.reason}`);
          msg.retry();
        } else {
          msg.ack();
        }
      } catch (e) {
        console.error("Validation job failed unexpectedly", e);
        msg.retry();
      }
    }
  },
};
