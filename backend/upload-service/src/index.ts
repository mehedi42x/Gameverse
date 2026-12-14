/**
 * GameVerse upload service (Cloudflare Worker).
 *
 * Flow: an authenticated developer uploads a built .gvpkg package for a game
 * they own. The service verifies the session against the D1 `sessions`
 * table (same scheme as backend/api-worker: opaque token, only its SHA-256
 * hash is stored), checks game ownership, stores the package bytes at the
 * immutable R2 key games/<gameId>/versions/<version>/package.gvpkg, creates
 * the game_versions row in `processing`, and enqueues a validation job for
 * backend/queue-consumers. The currently published version is never touched
 * by an upload.
 *
 * Honest limits (Phase 4 core):
 * - Package bytes travel in the request body (base64 JSON), so practical
 *   size is bounded by Worker request limits. Resumable multipart upload
 *   straight to R2 via presigned URLs is pending (see README).
 * - Full package validation runs asynchronously in the queue consumer; this
 *   service only does cheap synchronous checks (auth, ownership, manifest
 *   shape, declared hash/size match) so bad uploads fail fast where possible.
 *
 * All persistence sits behind small interfaces so the pure logic is unit
 * tested with in-memory fakes (fakes exist only in test/).
 */
import {
  validateManifest,
} from "../../../packages/shared-types/src/index.ts";
import type { GameManifest } from "../../../packages/shared-types/src/index.ts";
import {
  buildPackageR2Key, isValidVersion, sha256Hex, DEFAULT_PACKAGE_LIMITS,
} from "../../../packages/game-package/src/index.ts";

/** Job shape shared with backend/queue-consumers — keep both copies in sync. */
export interface ValidationJob {
  type: "validate-package";
  gameId: string;
  versionId: string;
  version: string;
  r2Key: string;
}

export interface SessionIdentity {
  userId: string;
  developerEnabled: boolean;
  suspended: boolean;
}

/** Verifies a session token. Production impl checks D1; never faked here. */
export interface SessionVerifier {
  verify(token: string): Promise<SessionIdentity | null>;
}

export interface GameOwnership {
  id: string;
  developerId: string;
  status: string;
}

export interface NewVersionRow {
  id: string;
  gameId: string;
  version: string;
  packageR2Key: string;
  manifestJson: string;
  status: "processing";
}

export interface UploadStore {
  getGame(gameId: string): Promise<GameOwnership | null>;
  /** Existing version row id for (gameId, version), or null. Versions are immutable. */
  findVersionId(gameId: string, version: string): Promise<string | null>;
  createVersion(row: NewVersionRow): Promise<void>;
  setVersionStatus(versionId: string, status: string, reportJson: string | null): Promise<void>;
  getVersion(versionId: string): Promise<{
    id: string; gameId: string; version: string; status: string;
    validationReport: string | null;
  } | null>;
}

export interface PackageStorage {
  put(key: string, bytes: Uint8Array): Promise<void>;
  exists(key: string): Promise<boolean>;
}

export interface ValidationQueue {
  send(job: ValidationJob): Promise<void>;
}

export interface UploadDeps {
  sessions: SessionVerifier;
  store: UploadStore;
  storage: PackageStorage;
  queue: ValidationQueue;
  newId?: () => string;
}

export interface UploadInput {
  token: string | null;
  gameId: string;
  manifest: unknown;
  packageBytes: Uint8Array;
  /** Optional client-declared SHA-256 of packageBytes; verified when given. */
  declaredSha256?: string;
}

export type UploadResult =
  | {
      ok: true; status: 201; versionId: string; gameId: string;
      version: string; r2Key: string; packageSha256: string;
      versionStatus: "processing";
    }
  | { ok: false; status: number; error: string };

const fail = (status: number, error: string): UploadResult => ({ ok: false, status, error });

/**
 * Create an upload: authenticate, authorize ownership, store, record, enqueue.
 * Identity comes only from the verified session — manifest developerId and
 * any client-supplied ids are checked against it, never trusted.
 */
export async function createUpload(deps: UploadDeps, input: UploadInput): Promise<UploadResult> {
  if (!input.token) return fail(401, "Not signed in");
  const identity = await deps.sessions.verify(input.token);
  if (!identity) return fail(401, "Session is invalid or expired");
  if (identity.suspended) return fail(403, "This account is suspended");
  if (!identity.developerEnabled) return fail(403, "Enable developer access first");

  const manifestProblems = validateManifest(input.manifest);
  if (manifestProblems.length > 0) {
    return fail(400, `Invalid manifest: ${manifestProblems.join("; ")}`);
  }
  const manifest = input.manifest as GameManifest;
  if (!isValidVersion(manifest.version)) {
    return fail(400, `Manifest version "${manifest.version}" is not a valid x.y.z version`);
  }
  if (manifest.gameId !== input.gameId) {
    return fail(400, "Manifest gameId does not match the upload target game");
  }
  if (manifest.developerId !== identity.userId) {
    return fail(403, "Manifest developerId does not match the signed-in developer");
  }
  if (input.packageBytes.length === 0) return fail(400, "Package body is empty");
  // Container overhead (base64) inflates size; allow headroom over file total.
  const maxContainerBytes = Math.ceil(DEFAULT_PACKAGE_LIMITS.maxTotalBytes * 1.4);
  if (input.packageBytes.length > maxContainerBytes) {
    return fail(413, `Package exceeds the ${DEFAULT_PACKAGE_LIMITS.maxTotalBytes}-byte platform limit`);
  }

  const game = await deps.store.getGame(input.gameId);
  if (!game) return fail(404, "Game not found");
  if (game.developerId !== identity.userId) {
    return fail(403, "You can only upload versions for your own games");
  }
  if (game.status === "taken_down") {
    return fail(403, "This game has been taken down and cannot receive uploads");
  }

  const existing = await deps.store.findVersionId(input.gameId, manifest.version);
  if (existing) {
    return fail(
      409,
      `Version ${manifest.version} already exists for this game; versions are immutable — upload a new version number`,
    );
  }

  const packageSha256 = await sha256Hex(input.packageBytes);
  if (input.declaredSha256 && input.declaredSha256.toLowerCase() !== packageSha256) {
    return fail(400, "Declared package SHA-256 does not match the uploaded bytes");
  }

  const r2Key = buildPackageR2Key(input.gameId, manifest.version);
  if (await deps.storage.exists(r2Key)) {
    // Belt-and-braces immutability: never overwrite an existing package object.
    return fail(409, `Package object for version ${manifest.version} already exists`);
  }
  await deps.storage.put(r2Key, input.packageBytes);

  const versionId = (deps.newId ?? (() => crypto.randomUUID()))();
  await deps.store.createVersion({
    id: versionId,
    gameId: input.gameId,
    version: manifest.version,
    packageR2Key: r2Key,
    manifestJson: JSON.stringify(manifest),
    status: "processing",
  });

  try {
    await deps.queue.send({
      type: "validate-package",
      gameId: input.gameId,
      versionId,
      version: manifest.version,
      r2Key,
    });
  } catch {
    // Do not leave a version stuck in processing with no job behind it.
    await deps.store.setVersionStatus(
      versionId, "rejected",
      JSON.stringify({ ok: false, errors: [{ code: "enqueue-failed", message: "Validation job could not be queued; please re-upload as a new version" }], warnings: [] }),
    );
    return fail(502, "Upload stored but validation could not be queued; please retry with a new version number");
  }

  return {
    ok: true, status: 201, versionId, gameId: input.gameId,
    version: manifest.version, r2Key, packageSha256, versionStatus: "processing",
  };
}

/** Owner-only upload status lookup (processing / in_review / rejected / ...). */
export async function getUploadStatus(
  deps: UploadDeps, token: string | null, versionId: string,
): Promise<{ ok: true; version: unknown } | { ok: false; status: number; error: string }> {
  if (!token) return { ok: false, status: 401, error: "Not signed in" };
  const identity = await deps.sessions.verify(token);
  if (!identity) return { ok: false, status: 401, error: "Session is invalid or expired" };
  const version = await deps.store.getVersion(versionId);
  if (!version) return { ok: false, status: 404, error: "Version not found" };
  const game = await deps.store.getGame(version.gameId);
  if (!game || game.developerId !== identity.userId) {
    return { ok: false, status: 403, error: "You can only view uploads for your own games" };
  }
  return {
    ok: true,
    version: {
      ...version,
      validationReport: version.validationReport
        ? safeParse(version.validationReport) : null,
    },
  };
}

function safeParse(json: string): unknown {
  try { return JSON.parse(json); } catch { return null; }
}

// ---------------------------------------------------------------------------
// Cloudflare bindings (production wiring)
// ---------------------------------------------------------------------------

export interface Env {
  DB: D1Database;
  GAME_PACKAGES: R2Bucket;
  VALIDATION_QUEUE: Queue<ValidationJob>;
  ALLOWED_ORIGIN?: string;
}

/** D1 session check, identical scheme to backend/api-worker. */
export function d1SessionVerifier(db: D1Database): SessionVerifier {
  return {
    async verify(token: string): Promise<SessionIdentity | null> {
      const row = await db.prepare(
        `SELECT u.id AS user_id, u.developer_enabled, u.suspended_at
         FROM sessions s JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = ? AND s.expires_at > datetime('now')`,
      ).bind(await sha256Hex(token)).first<{
        user_id: string; developer_enabled: number; suspended_at: string | null;
      }>();
      if (!row) return null;
      return {
        userId: row.user_id,
        developerEnabled: row.developer_enabled === 1,
        suspended: row.suspended_at !== null,
      };
    },
  };
}

export function d1UploadStore(db: D1Database): UploadStore {
  return {
    async getGame(gameId) {
      const row = await db.prepare(
        "SELECT id, developer_id, status FROM games WHERE id = ?",
      ).bind(gameId).first<{ id: string; developer_id: string; status: string }>();
      return row ? { id: row.id, developerId: row.developer_id, status: row.status } : null;
    },
    async findVersionId(gameId, version) {
      const row = await db.prepare(
        "SELECT id FROM game_versions WHERE game_id = ? AND version = ?",
      ).bind(gameId, version).first<{ id: string }>();
      return row?.id ?? null;
    },
    async createVersion(row) {
      await db.prepare(
        `INSERT INTO game_versions (id, game_id, version, package_r2_key, manifest_json, status)
         VALUES (?, ?, ?, ?, ?, 'processing')`,
      ).bind(row.id, row.gameId, row.version, row.packageR2Key, row.manifestJson).run();
    },
    async setVersionStatus(versionId, status, reportJson) {
      await db.prepare(
        "UPDATE game_versions SET status = ?, validation_report = ? WHERE id = ?",
      ).bind(status, reportJson, versionId).run();
    },
    async getVersion(versionId) {
      const row = await db.prepare(
        "SELECT id, game_id, version, status, validation_report FROM game_versions WHERE id = ?",
      ).bind(versionId).first<{
        id: string; game_id: string; version: string; status: string;
        validation_report: string | null;
      }>();
      return row ? {
        id: row.id, gameId: row.game_id, version: row.version,
        status: row.status, validationReport: row.validation_report,
      } : null;
    },
  };
}

export function depsFromEnv(env: Env): UploadDeps {
  return {
    sessions: d1SessionVerifier(env.DB),
    store: d1UploadStore(env.DB),
    storage: {
      async put(key, bytes) {
        await env.GAME_PACKAGES.put(key, bytes, {
          httpMetadata: { contentType: "application/octet-stream" },
        });
      },
      async exists(key) {
        return (await env.GAME_PACKAGES.head(key)) !== null;
      },
    },
    queue: {
      async send(job) { await env.VALIDATION_QUEUE.send(job); },
    },
  };
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status, headers: { "content-type": "application/json" },
  });
}

function sessionToken(req: Request): string | null {
  const auth = req.headers.get("authorization");
  if (auth?.startsWith("Bearer ")) return auth.slice(7);
  const cookie = req.headers.get("cookie") ?? "";
  return /(?:^|;\s*)gv_session=([^;]+)/.exec(cookie)?.[1] ?? null;
}

function base64ToBytes(b64: string): Uint8Array | null {
  try {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    const origin = env.ALLOWED_ORIGIN ?? "*";
    const cors: Record<string, string> = {
      "access-control-allow-origin": origin,
      "access-control-allow-credentials": "true",
      "access-control-allow-headers": "content-type, authorization",
      "access-control-allow-methods": "GET, POST, OPTIONS",
      vary: "origin",
    };
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    const reply = (r: Response) => {
      for (const [k, v] of Object.entries(cors)) r.headers.set(k, v);
      return r;
    };

    try {
      if (url.pathname === "/api/health" && req.method === "GET") {
        return reply(json({ ok: true, service: "gameverse-upload", version: "0.1.0" }));
      }

      // POST /api/games/:gameId/uploads  { manifest, packageBase64, packageSha256? }
      const uploadMatch = /^\/api\/games\/([^/]+)\/uploads$/.exec(url.pathname);
      if (uploadMatch && req.method === "POST") {
        let body: Record<string, unknown>;
        try {
          const parsed: unknown = await req.json();
          body = (typeof parsed === "object" && parsed !== null)
            ? parsed as Record<string, unknown> : {};
        } catch {
          return reply(json({ ok: false, error: "Request body must be JSON" }, 400));
        }
        const packageBytes = typeof body.packageBase64 === "string"
          ? base64ToBytes(body.packageBase64) : null;
        if (!packageBytes) {
          return reply(json({ ok: false, error: "packageBase64 must be base64 package bytes" }, 400));
        }
        const result = await createUpload(depsFromEnv(env), {
          token: sessionToken(req),
          gameId: decodeURIComponent(uploadMatch[1]),
          manifest: body.manifest,
          packageBytes,
          declaredSha256: typeof body.packageSha256 === "string" ? body.packageSha256 : undefined,
        });
        return reply(json(result, result.status));
      }

      const statusMatch = /^\/api\/uploads\/([^/]+)$/.exec(url.pathname);
      if (statusMatch && req.method === "GET") {
        const result = await getUploadStatus(
          depsFromEnv(env), sessionToken(req), decodeURIComponent(statusMatch[1]),
        );
        return reply(json(result, result.ok ? 200 : result.status));
      }

      return reply(json({ ok: false, error: "Not found" }, 404));
    } catch (e) {
      console.error(e);
      return reply(json({ ok: false, error: "Internal error" }, 500));
    }
  },
};
