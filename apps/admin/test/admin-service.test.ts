import { test } from "node:test";
import assert from "node:assert/strict";
import {
  AdminService, AuthorizationError, GuardError,
  type Actor, type AdminStore, type AdminUser, type AuditEntry,
} from "../src/admin-service.ts";
import { handleAdminRequest, visibleSections } from "../src/index.ts";

/** In-memory fake store — tests only, never used in production. */
class FakeStore implements AdminStore {
  users = new Map<string, AdminUser>();
  sessions = new Map<string, number>(); // userId -> session count
  reports: Awaited<ReturnType<AdminStore["listReports"]>> = [];
  games = new Map<string, Awaited<ReturnType<AdminStore["getGame"]>> & object>();
  versions: Awaited<ReturnType<AdminStore["listVersions"]>> = [];
  flags: Record<string, boolean | number | string> = {};
  audit: AuditEntry[] = [];
  moderation: unknown[] = [];
  publications: unknown[] = [];

  async getUser(id: string) { return this.users.get(id) ?? null; }
  async countAdmins() {
    return [...this.users.values()].filter((u) => u.isAdmin || u.roles.includes("admin")).length;
  }
  async setUserSuspended(id: string, at: string | null) {
    const u = this.users.get(id)!; u.suspendedAt = at;
  }
  async deleteUserSessions(id: string) {
    const n = this.sessions.get(id) ?? 0; this.sessions.set(id, 0); return n;
  }
  async setAdminRole(id: string, grant: boolean) {
    const u = this.users.get(id)!;
    u.isAdmin = grant;
    u.roles = grant ? [...new Set([...u.roles, "admin" as const])]
      : u.roles.filter((r) => r !== "admin");
  }
  async listReports(status?: string) {
    return this.reports.filter((r) => !status || r.status === status);
  }
  async getReport(id: string) { return this.reports.find((r) => r.id === id) ?? null; }
  async setReportStatus(id: string, status: never) {
    this.reports.find((r) => r.id === id)!.status = status;
  }
  async addModerationAction(a: never) { this.moderation.push(a); }
  async getGame(id: string) { return this.games.get(id) ?? null; }
  async listVersions(gameId: string) { return this.versions.filter((v) => v.gameId === gameId); }
  async getVersion(id: string) { return this.versions.find((v) => v.id === id) ?? null; }
  async setVersionStatus(id: string, status: never) {
    this.versions.find((v) => v.id === id)!.status = status;
  }
  async setGameStatus(id: string, status: never, currentVersionId: string | null) {
    const g = this.games.get(id)!; g.status = status; g.currentVersionId = currentVersionId;
  }
  async addGamePublication(p: never) { this.publications.push(p); }
  async getFeatureFlags() { return { ...this.flags }; }
  async setFeatureFlag(key: string, value: boolean | number | string) { this.flags[key] = value; }
  async addAudit(e: AuditEntry) { this.audit.push(e); }
  async listAudit(f: { actorId?: string; action?: string; targetId?: string; limit: number }) {
    return this.audit.filter((e) =>
      (!f.actorId || e.actorId === f.actorId) &&
      (!f.action || e.action === f.action) &&
      (!f.targetId || e.targetId === f.targetId)).slice(0, f.limit);
  }
  async getStatsRaw() {
    const gamesByStatus: Record<string, number> = {};
    let totalPlays = 0;
    for (const g of this.games.values()) {
      gamesByStatus[g.status] = (gamesByStatus[g.status] ?? 0) + 1;
      totalPlays += g.playCount;
    }
    const reportsByStatus: Record<string, number> = {};
    for (const r of this.reports) reportsByStatus[r.status] = (reportsByStatus[r.status] ?? 0) + 1;
    return {
      totalUsers: this.users.size,
      suspendedUsers: [...this.users.values()].filter((u) => u.suspendedAt).length,
      developers: [...this.users.values()].filter((u) => u.developerEnabled).length,
      gamesByStatus, totalPlays, reportsByStatus,
      versionsInReview: this.versions.filter((v) => v.status === "in_review").length,
    };
  }
}

const mkUser = (id: string, roles: AdminUser["roles"], extra: Partial<AdminUser> = {}): AdminUser => ({
  id, username: id, email: `${id}@example.com`, roles,
  isAdmin: roles.includes("admin"), developerEnabled: false,
  suspendedAt: null, createdAt: "2026-01-01T00:00:00Z", ...extra,
});
const actorOf = (u: AdminUser): Actor => ({
  id: u.id, username: u.username, roles: u.roles, isAdmin: u.isAdmin, suspendedAt: u.suspendedAt,
});

function setup() {
  const store = new FakeStore();
  const admin = mkUser("admin1", ["player", "admin"]);
  const mod = mkUser("mod1", ["player", "moderator"]);
  const player = mkUser("player1", ["player"], { developerEnabled: true });
  const bad = mkUser("bad1", ["player"]);
  for (const u of [admin, mod, player, bad]) store.users.set(u.id, u);
  store.sessions.set("bad1", 3);
  store.reports.push({
    id: "rep1", reporterId: "player1", targetType: "user", targetId: "bad1",
    reason: "harassment", status: "open", createdAt: "2026-01-02T00:00:00Z",
  });
  store.games.set("game1", {
    id: "game1", developerId: "player1", title: "Obby", status: "published",
    currentVersionId: "ver1", playCount: 120,
  });
  store.games.set("game2", {
    id: "game2", developerId: "player1", title: "Drafty", status: "in_review",
    currentVersionId: null, playCount: 0,
  });
  store.versions.push(
    { id: "ver1", gameId: "game1", version: "1.0.0", status: "published" },
    { id: "ver2", gameId: "game1", version: "1.1.0", status: "in_review" },
    { id: "ver3", gameId: "game2", version: "0.1.0", status: "in_review" },
  );
  let n = 0;
  const svc = new AdminService(store, {
    now: () => new Date("2026-01-03T00:00:00Z"), newId: () => `id-${++n}`,
  });
  return { store, svc, admin: actorOf(admin), mod: actorOf(mod), player: actorOf(player) };
}

test("non-staff actor is denied every operation", async () => {
  const { svc, player } = setup();
  await assert.rejects(() => svc.listReports(player), AuthorizationError);
  await assert.rejects(() => svc.getStats(player), AuthorizationError);
  await assert.rejects(() => svc.resolveReport(player, "rep1"), AuthorizationError);
  await assert.rejects(() => svc.suspendUser(player, "bad1"), AuthorizationError);
  await assert.rejects(() => svc.approveVersion(player, "ver2"), AuthorizationError);
  await assert.rejects(() => svc.rejectVersion(player, "ver2"), AuthorizationError);
  await assert.rejects(() => svc.takedownGame(player, "game1"), AuthorizationError);
  await assert.rejects(() => svc.setFeatureFlag(player, "voice_enabled", false), AuthorizationError);
  await assert.rejects(() => svc.setAdminRole(player, "player1", true), AuthorizationError);
  await assert.rejects(() => svc.listAudit(player), AuthorizationError);
});

test("moderator can moderate but not admin-only operations", async () => {
  const { svc, mod, store } = setup();
  assert.equal((await svc.listReports(mod)).length, 1);
  const resolved = await svc.resolveReport(mod, "rep1", "warned");
  assert.equal(resolved.status, "resolved");
  await assert.rejects(() => svc.dismissReport(mod, "rep1"), GuardError); // already closed

  const { sessionsRevoked } = await svc.suspendUser(mod, "bad1", "harassment");
  assert.equal(sessionsRevoked, 3);
  assert.equal(store.sessions.get("bad1"), 0);
  await svc.unsuspendUser(mod, "bad1");

  await assert.rejects(() => svc.approveVersion(mod, "ver2"), AuthorizationError);
  await assert.rejects(() => svc.setFeatureFlag(mod, "voice_enabled", false), AuthorizationError);
  await assert.rejects(() => svc.setAdminRole(mod, "player1", true), AuthorizationError);
  await assert.rejects(() => svc.suspendUser(mod, "admin1"), AuthorizationError); // staff
});

test("self-action and last-admin guards", async () => {
  const { svc, admin, mod } = setup();
  await assert.rejects(() => svc.suspendUser(admin, "admin1"), GuardError);
  await assert.rejects(() => svc.suspendUser(mod, "mod1"), GuardError);
  await assert.rejects(() => svc.setAdminRole(admin, "admin1", false), GuardError);
  // Grant a second admin, then the first can be demoted by the second.
  await svc.setAdminRole(admin, "player1", true);
  const playerAdmin: Actor = { id: "player1", username: "player1", roles: ["admin"], isAdmin: true };
  await svc.setAdminRole(playerAdmin, "admin1", false);
  // Now player1 is the last admin: self-demotion blocked, and no one else can do it.
  await assert.rejects(() => svc.setAdminRole(playerAdmin, "player1", false), GuardError);
});

test("approve publishes and supersedes, reject keeps live version, takedown works", async () => {
  const { svc, admin, mod, store } = setup();
  const { game, version } = await svc.approveVersion(admin, "ver2");
  assert.equal(version.status, "published");
  assert.equal(game.currentVersionId, "ver2");
  assert.equal(store.versions.find((v) => v.id === "ver1")!.status, "superseded");

  const rejected = await svc.rejectVersion(mod, "ver3", "broken map");
  assert.equal(rejected.status, "rejected");
  assert.equal(store.games.get("game2")!.status, "rejected");

  const down = await svc.takedownGame(mod, "game1", "copyright");
  assert.equal(down.status, "taken_down");
  assert.equal(down.currentVersionId, null);
  assert.equal(store.versions.find((v) => v.id === "ver2")!.status, "superseded");
  await assert.rejects(() => svc.takedownGame(mod, "game1"), /already taken down/);
});

test("feature flags validated, stats aggregated, audit written for every mutation", async () => {
  const { svc, admin, mod, store } = setup();
  const flags = await svc.getFeatureFlags(mod);
  assert.equal(flags.voice_enabled, true); // default
  assert.equal(flags.max_players_cap, 50);
  await svc.setFeatureFlag(admin, "voice_enabled", false);
  assert.equal((await svc.getFeatureFlags(admin)).voice_enabled, false);
  await assert.rejects(() => svc.setFeatureFlag(admin, "nope", true), /Unknown feature flag/);
  await assert.rejects(() => svc.setFeatureFlag(admin, "max_players_cap", 51), /1-50/);
  await assert.rejects(() => svc.setFeatureFlag(admin, "voice_enabled", "yes"), /boolean/);

  await svc.resolveReport(mod, "rep1");
  await svc.suspendUser(mod, "bad1");
  const stats = await svc.getStats(mod);
  assert.equal(stats.totalUsers, 4);
  assert.equal(stats.suspendedUsers, 1);
  assert.equal(stats.publishedGames, 1);
  assert.equal(stats.totalPlays, 120);
  assert.equal(stats.openReports, 0);
  assert.equal(stats.versionsInReview, 2);

  // flag.set + report.resolved + user.suspend = 3 audit entries with actors.
  assert.equal(store.audit.length, 3);
  assert.ok(store.audit.every((e) => e.actorId && e.createdAt === "2026-01-03T00:00:00.000Z"));
  const byMod = await svc.listAudit(admin, { actorId: "mod1" });
  assert.equal(byMod.length, 2);
  assert.equal(store.moderation.length, 2);
});

test("handler: 401 unauthenticated, 403 non-staff, 200 moderator, sections by role", async () => {
  const { svc, admin, mod, player } = setup();
  const call = (actor: Actor | null, path: string, method = "GET", body?: unknown) =>
    handleAdminRequest(new Request(`http://x${path}`, {
      method, body: body ? JSON.stringify(body) : undefined,
      headers: { "content-type": "application/json" },
    }), { service: svc, authenticate: async () => actor });

  assert.equal((await call(null, "/api/admin/stats")).status, 401);
  assert.equal((await call(player, "/api/admin/stats")).status, 403);
  assert.equal((await call(mod, "/api/admin/stats")).status, 200);
  assert.equal((await call(mod, "/api/admin/flags/voice_enabled", "POST", { value: false })).status, 403);
  assert.equal((await call(admin, "/api/admin/flags/voice_enabled", "POST", { value: false })).status, 200);
  assert.equal((await call(admin, "/api/admin/reports/rep1/resolve", "POST", { note: "ok" })).status, 200);
  assert.equal((await call(admin, "/api/admin/nope")).status, 404);

  assert.ok(!visibleSections(mod).some((s) => s.id === "flags"));
  assert.ok(visibleSections(admin).some((s) => s.id === "flags"));
  assert.equal(visibleSections(player).length, 0);
  assert.equal(visibleSections(null).length, 0);
});
