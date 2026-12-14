/**
 * GameVerse admin Worker (Phase 8).
 *
 * Exposes /api/admin/* over the AdminService. Every request is authenticated
 * against the D1 sessions table (SHA-256 hashed token, same as the API
 * Worker) and the actor's role is read from the database — is_admin column
 * plus user_roles — never from client input. AdminService then re-checks
 * authorization per operation, so a UI bug cannot grant access.
 *
 * NOTE: feature flags need a `feature_flags` table that does not exist in
 * migration 0001 yet (see README for the pending migration). Flag reads fall
 * back to defaults; flag writes will error until that migration lands.
 */
import {
  AdminService, AuthorizationError, isAdminActor, isModeratorActor,
  type Actor, type AdminStore, type FlagValue, type ReportStatus, type Role,
} from "./admin-service.ts";
import { hashToken } from "../../../backend/api-worker/src/auth.ts";

/* ------------------------- admin UI section model ------------------------ */
/* Descriptors only: which screens exist and who may see them. Visibility is
 * a UX hint; the service enforces the same rules server-side. */

export interface AdminSection {
  id: string; title: string; path: string; minRole: "moderator" | "admin";
  description: string;
}
export const ADMIN_SECTIONS: readonly AdminSection[] = [
  { id: "dashboard", title: "Dashboard", path: "/admin", minRole: "moderator", description: "Platform statistics and open report counts" },
  { id: "reports", title: "Reports", path: "/admin/reports", minRole: "moderator", description: "Moderation report queue" },
  { id: "users", title: "Users", path: "/admin/users", minRole: "moderator", description: "Suspend / unsuspend accounts" },
  { id: "games-review", title: "Games review", path: "/admin/games", minRole: "moderator", description: "Versions in review, takedowns (approve is admin-only)" },
  { id: "audit", title: "Audit log", path: "/admin/audit", minRole: "moderator", description: "Every mutating admin action" },
  { id: "flags", title: "Feature flags", path: "/admin/flags", minRole: "admin", description: "Platform feature flags" },
];

export function visibleSections(actor: Actor | null): AdminSection[] {
  if (!actor || actor.suspendedAt || !isModeratorActor(actor)) return [];
  return ADMIN_SECTIONS.filter((s) => s.minRole === "moderator" || isAdminActor(actor));
}

/* ------------------------------- handler -------------------------------- */

export interface AdminEnv { DB: D1Database; ALLOWED_ORIGIN?: string }

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status, headers: { "content-type": "application/json" },
  });
}
async function body(req: Request): Promise<Record<string, unknown>> {
  try {
    const v = await req.json();
    return typeof v === "object" && v !== null ? v as Record<string, unknown> : {};
  } catch { return {}; }
}
const noteOf = (b: Record<string, unknown>) => typeof b.note === "string" ? b.note : "";

/**
 * Core handler with injected dependencies (tests inject a fake store and
 * authenticator; production wires D1 below). `authenticate` returns the
 * session actor or null.
 */
export async function handleAdminRequest(
  req: Request,
  deps: { service: AdminService; authenticate: (req: Request) => Promise<Actor | null> },
): Promise<Response> {
  const url = new URL(req.url);
  const path = url.pathname;
  if (!path.startsWith("/api/admin")) return json({ ok: false, error: "Not found" }, 404);

  const actor = await deps.authenticate(req);
  if (!actor) return json({ ok: false, error: "Not signed in" }, 401);
  if (!isModeratorActor(actor) || actor.suspendedAt) {
    return json({ ok: false, error: "Moderator or admin role required" }, 403);
  }
  const svc = deps.service;
  try {
    if (req.method === "GET" && path === "/api/admin/sections") {
      return json({ ok: true, sections: visibleSections(actor) });
    }
    if (req.method === "GET" && path === "/api/admin/stats") {
      return json({ ok: true, stats: await svc.getStats(actor) });
    }
    if (req.method === "GET" && path === "/api/admin/reports") {
      const status = url.searchParams.get("status") as ReportStatus | null;
      return json({ ok: true, reports: await svc.listReports(actor, status ?? undefined) });
    }
    if (req.method === "GET" && path === "/api/admin/audit") {
      return json({
        ok: true,
        audit: await svc.listAudit(actor, {
          actorId: url.searchParams.get("actorId") ?? undefined,
          action: url.searchParams.get("action") ?? undefined,
          targetId: url.searchParams.get("targetId") ?? undefined,
          limit: Number(url.searchParams.get("limit") ?? 100) || 100,
        }),
      });
    }
    if (req.method === "GET" && path === "/api/admin/flags") {
      return json({ ok: true, flags: await svc.getFeatureFlags(actor) });
    }

    const reportAction = /^\/api\/admin\/reports\/([^/]+)\/(resolve|dismiss)$/.exec(path);
    if (req.method === "POST" && reportAction) {
      const b = await body(req);
      const report = reportAction[2] === "resolve"
        ? await svc.resolveReport(actor, reportAction[1], noteOf(b))
        : await svc.dismissReport(actor, reportAction[1], noteOf(b));
      return json({ ok: true, report });
    }
    const userAction = /^\/api\/admin\/users\/([^/]+)\/(suspend|unsuspend|admin)$/.exec(path);
    if (req.method === "POST" && userAction) {
      const b = await body(req);
      if (userAction[2] === "suspend") {
        return json({ ok: true, ...(await svc.suspendUser(actor, userAction[1], noteOf(b))) });
      }
      if (userAction[2] === "unsuspend") {
        return json({ ok: true, user: await svc.unsuspendUser(actor, userAction[1], noteOf(b)) });
      }
      if (typeof b.grant !== "boolean") return json({ ok: false, error: "grant must be a boolean" }, 400);
      return json({ ok: true, user: await svc.setAdminRole(actor, userAction[1], b.grant, noteOf(b)) });
    }
    const versionAction = /^\/api\/admin\/versions\/([^/]+)\/(approve|reject)$/.exec(path);
    if (req.method === "POST" && versionAction) {
      const b = await body(req);
      const result = versionAction[2] === "approve"
        ? await svc.approveVersion(actor, versionAction[1], noteOf(b))
        : { version: await svc.rejectVersion(actor, versionAction[1], noteOf(b)) };
      return json({ ok: true, ...result });
    }
    const takedown = /^\/api\/admin\/games\/([^/]+)\/takedown$/.exec(path);
    if (req.method === "POST" && takedown) {
      const b = await body(req);
      return json({ ok: true, game: await svc.takedownGame(actor, takedown[1], noteOf(b)) });
    }
    const flagSet = /^\/api\/admin\/flags\/([^/]+)$/.exec(path);
    if ((req.method === "POST" || req.method === "PUT") && flagSet) {
      const b = await body(req);
      return json({ ok: true, flags: await svc.setFeatureFlag(actor, flagSet[1], b.value, noteOf(b)) });
    }
    return json({ ok: false, error: "Not found" }, 404);
  } catch (e) {
    const status = (e as { status?: number }).status;
    if (typeof status === "number") {
      return json({ ok: false, error: (e as Error).message }, status);
    }
    if (e instanceof AuthorizationError) return json({ ok: false, error: e.message }, 403);
    console.error(e);
    return json({ ok: false, error: "Internal error" }, 500);
  }
}

/* ------------------------------ D1 adapter ------------------------------- */

interface UserRow {
  id: string; username: string; email: string; is_admin: number;
  developer_enabled: number; suspended_at: string | null; created_at: string;
}

export function d1AdminStore(db: D1Database): AdminStore {
  const rolesOf = async (userId: string): Promise<Role[]> => {
    const { results } = await db.prepare("SELECT role FROM user_roles WHERE user_id = ?")
      .bind(userId).all<{ role: Role }>();
    return results.map((r) => r.role);
  };
  const toUser = async (row: UserRow) => ({
    id: row.id, username: row.username, email: row.email,
    roles: await rolesOf(row.id), isAdmin: row.is_admin === 1,
    developerEnabled: row.developer_enabled === 1,
    suspendedAt: row.suspended_at, createdAt: row.created_at,
  });
  return {
    async getUser(id) {
      const row = await db.prepare("SELECT * FROM users WHERE id = ?").bind(id).first<UserRow>();
      return row ? toUser(row) : null;
    },
    async countAdmins() {
      const row = await db.prepare(
        `SELECT COUNT(DISTINCT u.id) AS n FROM users u
         LEFT JOIN user_roles r ON r.user_id = u.id AND r.role = 'admin'
         WHERE u.is_admin = 1 OR r.role = 'admin'`,
      ).first<{ n: number }>();
      return row?.n ?? 0;
    },
    async setUserSuspended(id, suspendedAt) {
      await db.prepare("UPDATE users SET suspended_at = ?, updated_at = datetime('now') WHERE id = ?")
        .bind(suspendedAt, id).run();
    },
    async deleteUserSessions(id) {
      const res = await db.prepare("DELETE FROM sessions WHERE user_id = ?").bind(id).run();
      return res.meta.changes ?? 0;
    },
    async setAdminRole(id, grant) {
      await db.batch(grant
        ? [db.prepare("UPDATE users SET is_admin = 1 WHERE id = ?").bind(id),
           db.prepare("INSERT OR IGNORE INTO user_roles (user_id, role) VALUES (?, 'admin')").bind(id)]
        : [db.prepare("UPDATE users SET is_admin = 0 WHERE id = ?").bind(id),
           db.prepare("DELETE FROM user_roles WHERE user_id = ? AND role = 'admin'").bind(id)]);
    },
    async listReports(status) {
      const stmt = status
        ? db.prepare("SELECT * FROM moderation_reports WHERE status = ? ORDER BY created_at DESC LIMIT 200").bind(status)
        : db.prepare("SELECT * FROM moderation_reports ORDER BY created_at DESC LIMIT 200");
      const { results } = await stmt.all<Record<string, string>>();
      return results.map((r) => ({
        id: r.id, reporterId: r.reporter_id,
        targetType: r.target_type as "user" | "game" | "chat",
        targetId: r.target_id, reason: r.reason,
        status: r.status as ReportStatus, createdAt: r.created_at,
      }));
    },
    async getReport(id) {
      const r = await db.prepare("SELECT * FROM moderation_reports WHERE id = ?")
        .bind(id).first<Record<string, string>>();
      return r ? {
        id: r.id, reporterId: r.reporter_id,
        targetType: r.target_type as "user" | "game" | "chat",
        targetId: r.target_id, reason: r.reason,
        status: r.status as ReportStatus, createdAt: r.created_at,
      } : null;
    },
    async setReportStatus(id, status) {
      await db.prepare("UPDATE moderation_reports SET status = ? WHERE id = ?").bind(status, id).run();
    },
    async addModerationAction(a) {
      await db.prepare(
        `INSERT INTO moderation_actions (id, report_id, moderator_id, action, target_type, target_id, note)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).bind(a.id, a.reportId, a.moderatorId, a.action, a.targetType, a.targetId, a.note).run();
    },
    async getGame(id) {
      const r = await db.prepare("SELECT * FROM games WHERE id = ?").bind(id)
        .first<Record<string, string | number | null>>();
      return r ? {
        id: String(r.id), developerId: String(r.developer_id), title: String(r.title),
        status: r.status as never, currentVersionId: (r.current_version_id as string | null) ?? null,
        playCount: Number(r.play_count ?? 0),
      } : null;
    },
    async listVersions(gameId) {
      const { results } = await db.prepare("SELECT * FROM game_versions WHERE game_id = ?")
        .bind(gameId).all<Record<string, string>>();
      return results.map((r) => ({ id: r.id, gameId: r.game_id, version: r.version, status: r.status as never }));
    },
    async getVersion(id) {
      const r = await db.prepare("SELECT * FROM game_versions WHERE id = ?").bind(id)
        .first<Record<string, string>>();
      return r ? { id: r.id, gameId: r.game_id, version: r.version, status: r.status as never } : null;
    },
    async setVersionStatus(id, status) {
      await db.prepare(
        `UPDATE game_versions SET status = ?,
           published_at = CASE WHEN ? = 'published' THEN datetime('now') ELSE published_at END
         WHERE id = ?`,
      ).bind(status, status, id).run();
    },
    async setGameStatus(id, status, currentVersionId) {
      await db.prepare(
        "UPDATE games SET status = ?, current_version_id = ?, updated_at = datetime('now') WHERE id = ?",
      ).bind(status, currentVersionId, id).run();
    },
    async addGamePublication(p) {
      await db.prepare(
        `INSERT INTO game_publications (id, game_id, version_id, action, actor_id)
         VALUES (?, ?, ?, ?, ?)`,
      ).bind(p.id, p.gameId, p.versionId, p.action, p.actorId).run();
    },
    async getFeatureFlags() {
      try {
        const { results } = await db.prepare("SELECT key, value_json FROM feature_flags")
          .all<{ key: string; value_json: string }>();
        const out: Record<string, FlagValue> = {};
        for (const r of results) {
          try { out[r.key] = JSON.parse(r.value_json) as FlagValue; } catch { /* skip bad row */ }
        }
        return out;
      } catch {
        return {}; // table not migrated yet — service falls back to defaults
      }
    },
    async setFeatureFlag(key, value) {
      // Throws until the feature_flags migration lands; surfaced as 500, not faked.
      await db.prepare(
        `INSERT INTO feature_flags (key, value_json, updated_at) VALUES (?, ?, datetime('now'))
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      ).bind(key, JSON.stringify(value)).run();
    },
    async addAudit(entry) {
      await db.prepare(
        `INSERT INTO audit_logs (id, actor_id, action, target_type, target_id, detail)
         VALUES (?, ?, ?, ?, ?, ?)`,
      ).bind(entry.id, entry.actorId, entry.action, entry.targetType, entry.targetId, entry.detail).run();
    },
    async listAudit(filter) {
      const where: string[] = [];
      const binds: unknown[] = [];
      if (filter.actorId) { where.push("actor_id = ?"); binds.push(filter.actorId); }
      if (filter.action) { where.push("action = ?"); binds.push(filter.action); }
      if (filter.targetId) { where.push("target_id = ?"); binds.push(filter.targetId); }
      const sql = `SELECT * FROM audit_logs ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
                   ORDER BY created_at DESC LIMIT ?`;
      const { results } = await db.prepare(sql).bind(...binds, filter.limit)
        .all<Record<string, string | null>>();
      return results.map((r) => ({
        id: String(r.id), actorId: String(r.actor_id ?? ""), action: String(r.action),
        targetType: r.target_type, targetId: r.target_id,
        detail: String(r.detail ?? ""), createdAt: String(r.created_at),
      }));
    },
    async getStatsRaw() {
      const one = async (sql: string) =>
        (await db.prepare(sql).first<{ n: number }>())?.n ?? 0;
      const grouped = async (sql: string) => {
        const { results } = await db.prepare(sql).all<{ k: string; n: number }>();
        return Object.fromEntries(results.map((r) => [r.k, r.n]));
      };
      return {
        totalUsers: await one("SELECT COUNT(*) AS n FROM users"),
        suspendedUsers: await one("SELECT COUNT(*) AS n FROM users WHERE suspended_at IS NOT NULL"),
        developers: await one("SELECT COUNT(*) AS n FROM users WHERE developer_enabled = 1"),
        gamesByStatus: await grouped("SELECT status AS k, COUNT(*) AS n FROM games GROUP BY status"),
        totalPlays: await one("SELECT COALESCE(SUM(play_count), 0) AS n FROM games"),
        reportsByStatus: await grouped("SELECT status AS k, COUNT(*) AS n FROM moderation_reports GROUP BY status"),
        versionsInReview: await one("SELECT COUNT(*) AS n FROM game_versions WHERE status = 'in_review'"),
      };
    },
  };
}

/** Verify session cookie/Bearer token against D1 and build the actor. */
export async function authenticateAdmin(req: Request, db: D1Database): Promise<Actor | null> {
  const auth = req.headers.get("authorization");
  const cookieToken = /(?:^|;\s*)gv_session=([^;]+)/.exec(req.headers.get("cookie") ?? "")?.[1];
  const token = auth?.startsWith("Bearer ") ? auth.slice(7) : cookieToken;
  if (!token) return null;
  const row = await db.prepare(
    `SELECT u.id, u.username, u.is_admin, u.suspended_at FROM sessions s
     JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ? AND s.expires_at > datetime('now')`,
  ).bind(await hashToken(token))
    .first<{ id: string; username: string; is_admin: number; suspended_at: string | null }>();
  if (!row) return null;
  const { results } = await db.prepare("SELECT role FROM user_roles WHERE user_id = ?")
    .bind(row.id).all<{ role: Role }>();
  return {
    id: row.id, username: row.username, roles: results.map((r) => r.role),
    isAdmin: row.is_admin === 1, suspendedAt: row.suspended_at,
  };
}

export default {
  async fetch(req: Request, env: AdminEnv): Promise<Response> {
    const origin = env.ALLOWED_ORIGIN ?? "*";
    const cors: Record<string, string> = {
      "access-control-allow-origin": origin,
      "access-control-allow-credentials": "true",
      "access-control-allow-headers": "content-type, authorization",
      "access-control-allow-methods": "GET, POST, PUT, OPTIONS",
      vary: "origin",
    };
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    const res = await handleAdminRequest(req, {
      service: new AdminService(d1AdminStore(env.DB)),
      authenticate: (r) => authenticateAdmin(r, env.DB),
    });
    for (const [k, v] of Object.entries(cors)) res.headers.set(k, v);
    return res;
  },
};
