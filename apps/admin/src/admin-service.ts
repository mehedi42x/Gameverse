/**
 * GameVerse admin / moderation service (Phase 8).
 *
 * Authorization is enforced here, in server-side code, on EVERY operation —
 * never by hiding UI. The actor is derived from the verified session by the
 * Worker handler (index.ts); clients cannot supply their own role.
 *
 * Permission matrix:
 *   moderator+ : read reports/stats/audit/flags, resolve/dismiss reports,
 *                suspend/unsuspend non-staff users, reject a version in
 *                review, take a game down (urgent safety action)
 *   admin only : approve (publish) a version, set feature flags,
 *                grant/remove admin, suspend staff accounts
 * Guards: nobody can suspend themselves or remove their own admin role, and
 * the last remaining admin cannot be demoted.
 *
 * Every mutating operation writes an audit_logs entry (actor, action,
 * target, note, timestamp) and, where relevant, a moderation_actions row.
 * Storage is an injected interface shaped like the D1 schema
 * (database/migrations/0001_init.sql); the D1 adapter lives in index.ts and
 * an in-memory fake exists only in tests.
 */
import type { GameStatus, VersionStatus } from "../../../packages/shared-types/src/index.ts";
import { PLATFORM } from "../../../packages/shared-types/src/index.ts";
import {
  publishVersion, takedownGame, transitionVersion,
} from "../../../backend/queue-consumers/src/index.ts";

export type Role = "player" | "developer" | "moderator" | "admin";
export type ReportStatus = "open" | "reviewing" | "resolved" | "dismissed";
export type ReportTargetType = "user" | "game" | "chat";

export interface Actor {
  id: string;
  username: string;
  roles: readonly Role[];
  /** users.is_admin column; equivalent to holding the admin role. */
  isAdmin?: boolean;
  suspendedAt?: string | null;
}

export function isAdminActor(actor: Actor | null | undefined): boolean {
  return !!actor && (actor.isAdmin === true || actor.roles.includes("admin"));
}
export function isModeratorActor(actor: Actor | null | undefined): boolean {
  return isAdminActor(actor) || (!!actor && actor.roles.includes("moderator"));
}

export class AuthorizationError extends Error {
  readonly status = 403;
  constructor(message = "Forbidden") { super(message); this.name = "AuthorizationError"; }
}
export class NotFoundError extends Error {
  readonly status = 404;
  constructor(message = "Not found") { super(message); this.name = "NotFoundError"; }
}
export class AdminValidationError extends Error {
  readonly status = 400;
  constructor(message: string) { super(message); this.name = "AdminValidationError"; }
}
export class GuardError extends Error {
  readonly status = 409;
  constructor(message: string) { super(message); this.name = "GuardError"; }
}

export interface AdminUser {
  id: string; username: string; email: string;
  roles: Role[]; isAdmin: boolean; developerEnabled: boolean;
  suspendedAt: string | null; createdAt: string;
}
export interface AdminReport {
  id: string; reporterId: string; targetType: ReportTargetType;
  targetId: string; reason: string; status: ReportStatus; createdAt: string;
}
export interface AdminGame {
  id: string; developerId: string; title: string; status: GameStatus;
  currentVersionId: string | null; playCount: number;
}
export interface AdminVersion {
  id: string; gameId: string; version: string; status: VersionStatus;
}
export interface AuditEntry {
  id: string; actorId: string; action: string;
  targetType: string | null; targetId: string | null;
  detail: string; createdAt: string;
}
export interface ModerationAction {
  id: string; reportId: string | null; moderatorId: string; action: string;
  targetType: string; targetId: string; note: string; createdAt: string;
}
export interface StatsRaw {
  totalUsers: number; suspendedUsers: number; developers: number;
  gamesByStatus: Record<string, number>; totalPlays: number;
  reportsByStatus: Record<string, number>; versionsInReview: number;
}
export interface PlatformStats extends StatsRaw {
  totalGames: number; publishedGames: number; openReports: number;
}

export type FlagValue = boolean | number | string;

/** Known flags with their value types. Unknown flags are rejected. */
export const FEATURE_FLAGS: Record<string, { type: "boolean" | "number"; default: FlagValue; description: string }> = {
  maintenance_mode: { type: "boolean", default: false, description: "Block new sessions platform-wide" },
  registration_enabled: { type: "boolean", default: true, description: "Allow new account registration" },
  uploads_enabled: { type: "boolean", default: true, description: "Allow developer package uploads" },
  voice_enabled: { type: "boolean", default: true, description: "Enable proximity voice" },
  chat_enabled: { type: "boolean", default: true, description: "Enable room text chat" },
  max_players_cap: { type: "number", default: PLATFORM.maxPlayersPerRoom, description: "Room player cap (1-50)" },
};

export function validateFlag(key: unknown, value: unknown): { key: string; value: FlagValue } {
  if (typeof key !== "string" || !(key in FEATURE_FLAGS)) {
    throw new AdminValidationError(`Unknown feature flag: ${String(key)}`);
  }
  const spec = FEATURE_FLAGS[key];
  if (spec.type === "boolean" && typeof value !== "boolean") {
    throw new AdminValidationError(`Flag ${key} must be a boolean`);
  }
  if (spec.type === "number") {
    if (typeof value !== "number" || !Number.isInteger(value) ||
        value < 1 || value > PLATFORM.maxPlayersPerRoom) {
      throw new AdminValidationError(`Flag ${key} must be an integer 1-${PLATFORM.maxPlayersPerRoom}`);
    }
  }
  return { key, value: value as FlagValue };
}

/** Storage interface (D1-shaped). Implemented by index.ts; faked only in tests. */
export interface AdminStore {
  getUser(id: string): Promise<AdminUser | null>;
  countAdmins(): Promise<number>;
  setUserSuspended(id: string, suspendedAt: string | null): Promise<void>;
  deleteUserSessions(id: string): Promise<number>;
  setAdminRole(id: string, grant: boolean): Promise<void>;
  listReports(status?: ReportStatus): Promise<AdminReport[]>;
  getReport(id: string): Promise<AdminReport | null>;
  setReportStatus(id: string, status: ReportStatus): Promise<void>;
  addModerationAction(action: ModerationAction): Promise<void>;
  getGame(id: string): Promise<AdminGame | null>;
  listVersions(gameId: string): Promise<AdminVersion[]>;
  getVersion(id: string): Promise<AdminVersion | null>;
  setVersionStatus(id: string, status: VersionStatus): Promise<void>;
  setGameStatus(id: string, status: GameStatus, currentVersionId: string | null): Promise<void>;
  addGamePublication(p: { id: string; gameId: string; versionId: string; action: string; actorId: string }): Promise<void>;
  getFeatureFlags(): Promise<Record<string, FlagValue>>;
  setFeatureFlag(key: string, value: FlagValue): Promise<void>;
  addAudit(entry: AuditEntry): Promise<void>;
  listAudit(filter: { actorId?: string; action?: string; targetId?: string; limit: number }): Promise<AuditEntry[]>;
  getStatsRaw(): Promise<StatsRaw>;
}

export function computeStats(raw: StatsRaw): PlatformStats {
  const totalGames = Object.values(raw.gamesByStatus).reduce((a, b) => a + b, 0);
  return {
    ...raw,
    totalGames,
    publishedGames: raw.gamesByStatus["published"] ?? 0,
    openReports: (raw.reportsByStatus["open"] ?? 0) + (raw.reportsByStatus["reviewing"] ?? 0),
  };
}

export interface AdminServiceOptions {
  now?: () => Date;
  newId?: () => string;
}

export class AdminService {
  private readonly store: AdminStore;
  private readonly now: () => Date;
  private readonly newId: () => string;

  constructor(store: AdminStore, opts: AdminServiceOptions = {}) {
    this.store = store;
    this.now = opts.now ?? (() => new Date());
    this.newId = opts.newId ?? (() => crypto.randomUUID());
  }

  private requireModerator(actor: Actor | null | undefined): asserts actor is Actor {
    if (!actor) throw new AuthorizationError("Not signed in");
    if (actor.suspendedAt) throw new AuthorizationError("Suspended accounts cannot moderate");
    if (!isModeratorActor(actor)) throw new AuthorizationError("Moderator or admin role required");
  }
  private requireAdmin(actor: Actor | null | undefined): asserts actor is Actor {
    this.requireModerator(actor);
    if (!isAdminActor(actor)) throw new AuthorizationError("Admin role required");
  }

  private async audit(actor: Actor, action: string, targetType: string | null,
    targetId: string | null, note = ""): Promise<AuditEntry> {
    const entry: AuditEntry = {
      id: this.newId(), actorId: actor.id, action, targetType, targetId,
      detail: note.slice(0, 1000), createdAt: this.now().toISOString(),
    };
    await this.store.addAudit(entry);
    return entry;
  }
  private async moderation(actor: Actor, action: string, targetType: string,
    targetId: string, note = "", reportId: string | null = null): Promise<void> {
    await this.store.addModerationAction({
      id: this.newId(), reportId, moderatorId: actor.id, action,
      targetType, targetId, note: note.slice(0, 1000),
      createdAt: this.now().toISOString(),
    });
  }

  /* ------------------------------ reads ------------------------------ */

  async listReports(actor: Actor, status?: ReportStatus): Promise<AdminReport[]> {
    this.requireModerator(actor);
    if (status && !["open", "reviewing", "resolved", "dismissed"].includes(status)) {
      throw new AdminValidationError(`Invalid report status: ${status}`);
    }
    return this.store.listReports(status);
  }

  async getStats(actor: Actor): Promise<PlatformStats> {
    this.requireModerator(actor);
    return computeStats(await this.store.getStatsRaw());
  }

  async listAudit(actor: Actor, filter: { actorId?: string; action?: string; targetId?: string; limit?: number } = {}): Promise<AuditEntry[]> {
    this.requireModerator(actor);
    const limit = Math.min(Math.max(filter.limit ?? 100, 1), 500);
    return this.store.listAudit({ ...filter, limit });
  }

  async getFeatureFlags(actor: Actor): Promise<Record<string, FlagValue>> {
    this.requireModerator(actor);
    const stored = await this.store.getFeatureFlags();
    const out: Record<string, FlagValue> = {};
    for (const [key, spec] of Object.entries(FEATURE_FLAGS)) {
      out[key] = key in stored ? stored[key] : spec.default;
    }
    return out;
  }

  /* ----------------------------- reports ----------------------------- */

  private async closeReport(actor: Actor, reportId: string,
    status: "resolved" | "dismissed", note: string): Promise<AdminReport> {
    this.requireModerator(actor);
    const report = await this.store.getReport(reportId);
    if (!report) throw new NotFoundError(`Report ${reportId} not found`);
    if (report.status === "resolved" || report.status === "dismissed") {
      throw new GuardError(`Report is already ${report.status}`);
    }
    await this.store.setReportStatus(reportId, status);
    await this.moderation(actor, `report_${status}`, report.targetType, report.targetId, note, reportId);
    await this.audit(actor, `report.${status}`, "moderation_report", reportId, note);
    return { ...report, status };
  }
  resolveReport(actor: Actor, reportId: string, note = "") {
    return this.closeReport(actor, reportId, "resolved", note);
  }
  dismissReport(actor: Actor, reportId: string, note = "") {
    return this.closeReport(actor, reportId, "dismissed", note);
  }

  /* ------------------------------ users ------------------------------ */

  async suspendUser(actor: Actor, userId: string, note = ""): Promise<{ user: AdminUser; sessionsRevoked: number }> {
    this.requireModerator(actor);
    if (actor.id === userId) throw new GuardError("You cannot suspend yourself");
    const user = await this.store.getUser(userId);
    if (!user) throw new NotFoundError(`User ${userId} not found`);
    const targetIsStaff = user.isAdmin || user.roles.includes("admin") || user.roles.includes("moderator");
    if (targetIsStaff && !isAdminActor(actor)) {
      throw new AuthorizationError("Only an admin can suspend a moderator or admin");
    }
    if (user.suspendedAt) throw new GuardError("User is already suspended");
    const at = this.now().toISOString();
    await this.store.setUserSuspended(userId, at);
    const sessionsRevoked = await this.store.deleteUserSessions(userId);
    await this.moderation(actor, "user_suspended", "user", userId, note);
    await this.audit(actor, "user.suspend", "user", userId, note);
    return { user: { ...user, suspendedAt: at }, sessionsRevoked };
  }

  async unsuspendUser(actor: Actor, userId: string, note = ""): Promise<AdminUser> {
    this.requireModerator(actor);
    const user = await this.store.getUser(userId);
    if (!user) throw new NotFoundError(`User ${userId} not found`);
    if (!user.suspendedAt) throw new GuardError("User is not suspended");
    await this.store.setUserSuspended(userId, null);
    await this.moderation(actor, "user_unsuspended", "user", userId, note);
    await this.audit(actor, "user.unsuspend", "user", userId, note);
    return { ...user, suspendedAt: null };
  }

  async setAdminRole(actor: Actor, userId: string, grant: boolean, note = ""): Promise<AdminUser> {
    this.requireAdmin(actor);
    if (!grant && actor.id === userId) {
      throw new GuardError("You cannot remove your own admin role");
    }
    const user = await this.store.getUser(userId);
    if (!user) throw new NotFoundError(`User ${userId} not found`);
    const currentlyAdmin = user.isAdmin || user.roles.includes("admin");
    if (grant === currentlyAdmin) {
      throw new GuardError(grant ? "User is already an admin" : "User is not an admin");
    }
    if (!grant && (await this.store.countAdmins()) <= 1) {
      throw new GuardError("Cannot remove the last remaining admin");
    }
    await this.store.setAdminRole(userId, grant);
    await this.audit(actor, grant ? "user.admin_granted" : "user.admin_removed", "user", userId, note);
    const roles = grant
      ? [...new Set<Role>([...user.roles, "admin"])]
      : user.roles.filter((r) => r !== "admin");
    return { ...user, isAdmin: grant, roles };
  }

  /* ------------------------------ games ------------------------------ */

  /** Admin-only: approve a version in review and publish it. */
  async approveVersion(actor: Actor, versionId: string, note = ""): Promise<{ game: AdminGame; version: AdminVersion }> {
    this.requireAdmin(actor);
    const version = await this.store.getVersion(versionId);
    if (!version) throw new NotFoundError(`Version ${versionId} not found`);
    const game = await this.store.getGame(version.gameId);
    if (!game) throw new NotFoundError(`Game ${version.gameId} not found`);
    if (game.status === "taken_down") throw new GuardError("Game is taken down; restore it before publishing");
    const versions = await this.store.listVersions(game.id);
    // Throws InvalidTransitionError unless the version is in_review.
    const outcome = publishVersion(
      versions.map((v) => ({ id: v.id, version: v.version, status: v.status })),
      versionId, "publish",
    );
    for (const v of outcome.versions) {
      const before = versions.find((x) => x.id === v.id);
      if (before && before.status !== v.status) await this.store.setVersionStatus(v.id, v.status);
    }
    await this.store.setGameStatus(game.id, "published", outcome.currentVersionId);
    await this.store.addGamePublication({
      id: this.newId(), gameId: game.id, versionId, action: "publish", actorId: actor.id,
    });
    await this.moderation(actor, "version_approved", "game", game.id, note);
    await this.audit(actor, "game.version_approved", "game_version", versionId, note);
    return {
      game: { ...game, status: "published", currentVersionId: outcome.currentVersionId },
      version: { ...version, status: "published" },
    };
  }

  /** Moderator+: reject a version in review. Live version (if any) stays live. */
  async rejectVersion(actor: Actor, versionId: string, note = ""): Promise<AdminVersion> {
    this.requireModerator(actor);
    const version = await this.store.getVersion(versionId);
    if (!version) throw new NotFoundError(`Version ${versionId} not found`);
    const game = await this.store.getGame(version.gameId);
    if (!game) throw new NotFoundError(`Game ${version.gameId} not found`);
    const next = transitionVersion(version.status, "review_rejected"); // throws unless in_review
    await this.store.setVersionStatus(versionId, next);
    if (!game.currentVersionId && game.status === "in_review") {
      await this.store.setGameStatus(game.id, "rejected", null);
    }
    await this.moderation(actor, "version_rejected", "game", game.id, note);
    await this.audit(actor, "game.version_rejected", "game_version", versionId, note);
    return { ...version, status: next };
  }

  /** Moderator+: urgent takedown. Reuses the queue-consumers state machine. */
  async takedownGame(actor: Actor, gameId: string, note = ""): Promise<AdminGame> {
    this.requireModerator(actor);
    const game = await this.store.getGame(gameId);
    if (!game) throw new NotFoundError(`Game ${gameId} not found`);
    const versions = await this.store.listVersions(gameId);
    const outcome = takedownGame(game.status,
      versions.map((v) => ({ id: v.id, version: v.version, status: v.status })));
    for (const v of outcome.versions) {
      const before = versions.find((x) => x.id === v.id);
      if (before && before.status !== v.status) await this.store.setVersionStatus(v.id, v.status);
    }
    await this.store.setGameStatus(gameId, outcome.gameStatus, outcome.currentVersionId);
    if (game.currentVersionId) {
      await this.store.addGamePublication({
        id: this.newId(), gameId, versionId: game.currentVersionId,
        action: "takedown", actorId: actor.id,
      });
    }
    await this.moderation(actor, "game_taken_down", "game", gameId, note);
    await this.audit(actor, "game.takedown", "game", gameId, note);
    return { ...game, status: outcome.gameStatus, currentVersionId: null };
  }

  /* --------------------------- feature flags -------------------------- */

  async setFeatureFlag(actor: Actor, key: unknown, value: unknown, note = ""): Promise<Record<string, FlagValue>> {
    this.requireAdmin(actor);
    const valid = validateFlag(key, value);
    await this.store.setFeatureFlag(valid.key, valid.value);
    await this.audit(actor, "flag.set", "feature_flag", valid.key,
      note || `${valid.key}=${String(valid.value)}`);
    return this.getFeatureFlags(actor);
  }
}
