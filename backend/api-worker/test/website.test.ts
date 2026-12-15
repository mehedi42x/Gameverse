import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.ts";
import { hashPassword, hashToken, verifyPassword } from "../src/auth.ts";

// Minimal in-memory D1 fake covering exactly the SQL the website routes
// (reports, releases, profiles, account, support, admin) use.
function fakeDb() {
  const users = new Map<string, any>();
  const sessions = new Map<string, any>(); // token_hash -> row
  const games = new Map<string, any>();
  const versions = new Map<string, any>();
  const reports: any[] = [];
  const tickets: any[] = [];
  const releases: any[] = [];
  const resetTokens: any[] = [];
  const audit: any[] = [];
  let tick = 0;
  const now = () => `2026-12-15T00:00:${String(++tick).padStart(2, "0")}Z`;

  const stmt = (sql: string) => ({
    args: [] as any[],
    bind(...a: any[]) { this.args = a; return this; },
    async first() {
      const a = this.args;
      if (sql.includes("FROM sessions s")) { // currentUser
        const s = sessions.get(a[0] as string);
        const u = s ? users.get(s.user_id) : null;
        if (!u || u.suspended_at) return null;
        return { ...u, avatar_url: null };
      }
      if (sql.includes("AS published_games")) { // admin stats
        const count = (rows: any[], f: (r: any) => boolean) => rows.filter(f).length;
        return {
          users: users.size,
          developers: count([...users.values()], (u) => u.developer_enabled === 1),
          published_games: count([...games.values()], (g) => g.status === "published"),
          draft_games: count([...games.values()], (g) => g.status === "draft"),
          open_reports: count(reports, (r) => r.status === "open"),
          open_tickets: count(tickets, (t) => t.status === "open"),
        };
      }
      if (sql.includes("FROM apk_releases")) {
        return releases.filter((r) => r.release_status === "approved")
          .sort((x, y) => y.created_at.localeCompare(x.created_at))[0] ?? null;
      }
      if (sql.includes("u.username = ?")) { // public profile
        const u = [...users.values()].find(
          (x) => x.username.toLowerCase() === String(a[0]).toLowerCase());
        if (!u || u.suspended_at) return null;
        return { username: u.username,
          display_name: u.display_name ?? u.profile_display_name ?? null,
          bio: u.bio ?? u.profile_bio ?? null,
          character_type: u.character_type,
          developer_enabled: u.developer_enabled,
          created_at: u.created_at, avatar_url: null };
      }
      if (sql.includes("WHERE u.id = ?")) { // profile refetch
        const u = users.get(a[0]);
        return u ? { ...u, avatar_url: null } : null;
      }
      if (sql.includes("FROM password_reset_tokens")) {
        return resetTokens.find((t) => t.token_hash === a[0]) ?? null;
      }
      if (sql.includes("FROM users WHERE email")) {
        const u = [...users.values()].find(
          (x) => x.email.toLowerCase() === String(a[0]).toLowerCase());
        return u ? { id: u.id, suspended_at: u.suspended_at } : null;
      }
      if (sql.includes("SELECT token_hash FROM sessions")) {
        const s = sessions.get(a[1] as string);
        return s && s.user_id === a[0] ? { token_hash: a[1] } : null;
      }
      if (sql.includes("developer_username")) { // public game detail
        const g = games.get(a[0]);
        if (!g || g.status !== "published") return null;
        const v = g.current_version_id ? versions.get(g.current_version_id) : null;
        return { ...g, developer_username: users.get(g.developer_id)?.username,
          current_version: v?.version ?? null };
      }
      if (sql.includes("SELECT id FROM games WHERE id")) {
        const g = games.get(a[0]);
        return g ? { id: g.id } : null;
      }
      if (sql.includes("SELECT * FROM games WHERE id")) return games.get(a[0]) ?? null;
      if (sql.includes("SELECT id, username FROM users WHERE id")) {
        const u = users.get(a[0]);
        return u ? { id: u.id, username: u.username } : null;
      }
      if (sql.includes("FROM game_reports WHERE id")) {
        const r = reports.find((x) => x.id === a[0]);
        return r ? { id: r.id, status: r.status } : null;
      }
      throw new Error("unhandled first: " + sql);
    },
    async all() {
      const a = this.args;
      if (sql.includes("FROM apk_releases")) {
        return { results: releases
          .filter((r) => r.release_status === "approved")
          .sort((x, y) => y.created_at.localeCompare(x.created_at)) };
      }
      if (sql.includes("FROM sessions WHERE user_id")) {
        return { results: [...sessions.entries()]
          .filter(([, s]) => s.user_id === a[0])
          .map(([id, s]) => ({ id, created_at: s.created_at,
            expires_at: s.expires_at, last_seen_at: s.last_seen_at })) };
      }
      if (sql.includes("FROM support_tickets WHERE user_id")) {
        return { results: tickets.filter((t) => t.user_id === a[0]) };
      }
      if (sql.includes("FROM users") && sql.includes("LIKE")) { // admin users
        const q = String(a[0]).replace(/^%|%$/g, "").replace(/\\(.)/g, "$1")
          .toLowerCase();
        return { results: [...users.values()]
          .filter((u) => u.username.toLowerCase().includes(q)
            || u.email.toLowerCase().includes(q))
          .map((u) => ({ id: u.id, username: u.username, email: u.email,
            character_type: u.character_type,
            developer_enabled: u.developer_enabled, is_admin: u.is_admin,
            suspended_at: u.suspended_at, created_at: u.created_at })) };
      }
      if (sql.includes("FROM game_reports r")) { // admin reports
        return { results: reports
          .filter((r) => a[0] === null || r.status === a[0])
          .map((r) => ({ ...r,
            reporter_username: users.get(r.user_id)?.username,
            game_title: games.get(r.game_id)?.title })) };
      }
      if (sql.includes("FROM audit_logs")) return { results: [...audit].reverse() };
      throw new Error("unhandled all: " + sql);
    },
    async run() {
      const a = this.args;
      if (sql.startsWith("INSERT INTO game_reports")) {
        reports.push({ id: a[0], user_id: a[1], game_id: a[2], reason: a[3],
          details: a[4], status: "open", created_at: now() });
      } else if (sql.startsWith("INSERT INTO support_tickets")) {
        tickets.push({ id: a[0], user_id: a[1], subject: a[2],
          category: a[3], message: a[4], status: "open", created_at: now() });
      } else if (sql.startsWith("INSERT INTO password_reset_tokens")) {
        resetTokens.push({ id: a[0], user_id: a[1], token_hash: a[2],
          expires_at: a[3], used_at: null, created_at: now() });
      } else if (sql.startsWith("INSERT INTO audit_logs")) {
        audit.push({ id: a[0], actor_id: a[1], action: a[2],
          target_type: a[3], target_id: a[4], detail: a[5],
          created_at: now() });
      } else if (sql.startsWith("INSERT INTO user_profiles")) {
        const u = users.get(a[0]);
        u.profile_display_name = a[1]; u.profile_bio = a[2];
      } else if (sql.startsWith("UPDATE users SET display_name")) {
        const u = users.get(a[3]);
        u.display_name = a[0]; u.bio = a[1]; u.character_type = a[2];
      } else if (sql.startsWith("UPDATE users SET password_hash")) {
        users.get(a[1]).password_hash = a[0];
      } else if (sql.startsWith("UPDATE users SET suspended_at")) {
        users.get(a[1]).suspended_at = a[0];
      } else if (sql.startsWith("UPDATE password_reset_tokens")
          && sql.includes("WHERE id = ?")) {
        const t = resetTokens.find((x) => x.id === a[0]);
        if (t) t.used_at = now();
      } else if (sql.startsWith("UPDATE password_reset_tokens")) {
        for (const t of resetTokens) {
          if (t.user_id === a[0] && !t.used_at) t.used_at = now();
        }
      } else if (sql.startsWith("DELETE FROM sessions")
          && sql.includes("token_hash != ?")) {
        for (const [h, s] of sessions) {
          if (s.user_id === a[0] && h !== a[1]) sessions.delete(h);
        }
      } else if (sql.startsWith("DELETE FROM sessions")
          && sql.includes("token_hash = ?")) {
        if (sessions.get(a[1])?.user_id === a[0]) sessions.delete(a[1]);
      } else if (sql.startsWith("DELETE FROM sessions")) {
        for (const [h, s] of sessions) {
          if (s.user_id === a[0]) sessions.delete(h);
        }
      } else if (sql.startsWith("UPDATE games SET status = ?")) {
        games.get(a[1]).status = a[0];
      } else if (sql.startsWith("UPDATE game_reports SET status = 'resolved'")) {
        const r = reports.find((x) => x.id === a[0]);
        if (r) r.status = "resolved";
      } else {
        throw new Error("unhandled run: " + sql);
      }
      return { success: true };
    },
  });
  return {
    users, sessions, games, versions, reports, tickets, releases,
    resetTokens, audit,
    prepare: (sql: string) => stmt(sql),
    batch: async (stmts: any[]) => { for (const s of stmts) await s.run(); },
  };
}

const PASSWORD = "Str0ngPassw0rd";

async function setup() {
  const db = fakeDb();
  const passwordHash = await hashPassword(PASSWORD);
  const mkUser = async (id: string, username: string, extra: any = {}) => {
    db.users.set(id, { id, email: `${username}@x.com`, username,
      password_hash: passwordHash, character_type: "boy",
      developer_enabled: 0, is_admin: 0, suspended_at: null,
      created_at: "2026-01-01T00:00:00Z", display_name: null, bio: null,
      profile_display_name: null, profile_bio: null, ...extra });
    const token = `token-${id}`;
    db.sessions.set(await hashToken(token), { user_id: id,
      created_at: "2026-12-01T00:00:00Z",
      expires_at: "2026-12-31T00:00:00Z", last_seen_at: null });
    return token;
  };
  const mehedi = await mkUser("u1", "Mehedi", { developer_enabled: 1,
    profile_display_name: "Mehedi Display", profile_bio: "hello bio" });
  // A second, older session for u1 (change-password must revoke it).
  db.sessions.set(await hashToken("token-u1-old"), { user_id: "u1",
    created_at: "2026-11-01T00:00:00Z", expires_at: "2026-12-31T00:00:00Z",
    last_seen_at: null });
  const player = await mkUser("u2", "player2", { character_type: "girl" });
  const admin = await mkUser("u3", "admin1", { is_admin: 1 });
  db.versions.set("v1", { id: "v1", game_id: "g1", version: "3.0.0",
    status: "published" });
  db.games.set("g1", { id: "g1", developer_id: "u1", title: "Sky Parkour",
    description: "obby", category: "obby", thumbnail_url: null,
    status: "published", current_version_id: "v1", max_players: 50,
    play_count: 7, created_at: "2026-12-01", updated_at: "2026-12-02" });
  db.games.set("g2", { id: "g2", developer_id: "u1", title: "Fresh Draft",
    description: "", category: "adventure", thumbnail_url: null,
    status: "draft", current_version_id: null, max_players: 20,
    play_count: 0, created_at: "2026-12-01", updated_at: "2026-12-02" });
  db.releases.push(
    { id: "apk-debug-latest", version: "debug-latest", version_code: null,
      file_url: "https://github.com/mehedi42x/Gameverse/releases/download/apk-latest/GameVerse-debug.apk",
      file_size: 9962831, release_notes: "Debug build for testing. Not Play Store signed.",
      min_android: "Android 7.0+", release_status: "approved",
      created_at: "2026-12-15T00:00:00Z" },
    { id: "apk-draft", version: "9.9.9", version_code: 99,
      file_url: "https://example.com/draft.apk", file_size: 1,
      release_notes: null, min_android: null, release_status: "draft",
      created_at: "2026-12-16T00:00:00Z" },
  );
  const env = { DB: db as any, ALLOWED_ORIGIN: "https://example.com" };
  const call = async (method: string, path: string, token?: string, body?: unknown) => {
    const res = await worker.fetch(new Request(`https://api.test${path}`, {
      method,
      headers: { "content-type": "application/json",
        ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    }), env);
    return { status: res.status, data: await res.json() as any };
  };
  return { db, mehedi, player, admin, call };
}

test("report: auth required, reason enum validated, stored open", async () => {
  const { db, player, call } = await setup();
  assert.equal((await call("POST", "/api/games/g1/report", undefined,
    { reason: "spam" })).status, 401);
  assert.equal((await call("POST", "/api/games/g1/report", player,
    { reason: "rude" })).status, 400);
  assert.equal((await call("POST", "/api/games/nope/report", player,
    { reason: "spam" })).status, 404);
  const ok = await call("POST", "/api/games/g1/report", player,
    { reason: "cheating", details: "flying hacks" });
  assert.equal(ok.status, 201);
  assert.equal(ok.data.report.status, "open");
  assert.equal(db.reports.length, 1);
  assert.equal(db.reports[0].user_id, "u2");
  assert.equal(db.reports[0].details, "flying hacks");
});

test("releases: latest and list expose approved only", async () => {
  const { call } = await setup();
  const latest = await call("GET", "/api/releases/latest");
  assert.equal(latest.status, 200);
  assert.equal(latest.data.release.version, "debug-latest");
  assert.match(latest.data.release.file_url, /GameVerse-debug\.apk$/);
  assert.equal(latest.data.release.file_size, 9962831);
  assert.equal(latest.data.release.min_android, "Android 7.0+");
  const list = await call("GET", "/api/releases");
  assert.equal(list.data.releases.length, 1); // draft 9.9.9 hidden
});

test("public profile: no email, coalesces profile fields; game detail published only", async () => {
  const { call } = await setup();
  const prof = await call("GET", "/api/users/mehedi"); // case-insensitive
  assert.equal(prof.status, 200);
  assert.equal(prof.data.user.username, "Mehedi");
  assert.equal(prof.data.user.display_name, "Mehedi Display");
  assert.equal(prof.data.user.bio, "hello bio");
  assert.equal(prof.data.user.character_type, "boy");
  assert.equal(prof.data.user.developerEnabled, true);
  assert.equal(prof.data.user.joined, "2026-01-01T00:00:00Z");
  assert.ok(!("email" in prof.data.user));
  assert.ok(!JSON.stringify(prof.data).includes("@x.com"));
  assert.equal((await call("GET", "/api/users/ghost")).status, 404);

  const game = await call("GET", "/api/games/g1");
  assert.equal(game.status, 200);
  assert.equal(game.data.game.developer_username, "Mehedi");
  assert.equal(game.data.game.current_version, "3.0.0");
  assert.equal((await call("GET", "/api/games/g2")).status, 404); // draft
});

test("profile patch: validation, syncs users + user_profiles, shows publicly", async () => {
  const { db, mehedi, call } = await setup();
  assert.equal((await call("PATCH", "/api/me/profile", undefined,
    { bio: "x" })).status, 401);
  for (const bad of [{}, { characterType: "robot" }, { bio: "x".repeat(501) },
    { displayName: "x".repeat(51) }, { displayName: 42 }]) {
    assert.equal((await call("PATCH", "/api/me/profile", mehedi, bad)).status,
      400, JSON.stringify(bad));
  }
  const ok = await call("PATCH", "/api/me/profile", mehedi,
    { displayName: "  Mehedi GV ", bio: "Building GameVerse", characterType: "girl" });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.user.displayName, "Mehedi GV");
  assert.equal(ok.data.user.bio, "Building GameVerse");
  assert.equal(ok.data.user.characterType, "girl");
  assert.equal(db.users.get("u1").profile_display_name, "Mehedi GV");
  assert.equal(db.users.get("u1").profile_bio, "Building GameVerse");
  const prof = await call("GET", "/api/users/Mehedi");
  assert.equal(prof.data.user.display_name, "Mehedi GV");
});

test("change password: wrong current rejected, right one revokes other sessions", async () => {
  const { db, mehedi, call } = await setup();
  assert.equal((await call("POST", "/api/auth/change-password", mehedi,
    { currentPassword: "Wr0ngPassw0rd", newPassword: "NewPassw0rd99" })).status, 401);
  assert.equal((await call("POST", "/api/auth/change-password", mehedi,
    { currentPassword: PASSWORD, newPassword: "weak" })).status, 400);
  const ok = await call("POST", "/api/auth/change-password", mehedi,
    { currentPassword: PASSWORD, newPassword: "NewPassw0rd99" });
  assert.equal(ok.status, 200);
  assert.equal(await verifyPassword("NewPassw0rd99",
    db.users.get("u1").password_hash), true);
  // Current session survives, the older one is revoked.
  assert.equal((await call("GET", "/api/me", mehedi)).status, 200);
  assert.equal((await call("GET", "/api/me", "token-u1-old")).status, 401);
});

test("sessions: list marks current, revoke own only", async () => {
  const { mehedi, player, call } = await setup();
  assert.equal((await call("GET", "/api/auth/sessions")).status, 401);
  const list = await call("GET", "/api/auth/sessions", mehedi);
  assert.equal(list.status, 200);
  assert.equal(list.data.sessions.length, 2);
  assert.equal(list.data.sessions.filter((s: any) => s.current).length, 1);
  const other = list.data.sessions.find((s: any) => !s.current);
  // Another user cannot revoke it; unknown id 404s.
  assert.equal((await call("DELETE", `/api/auth/sessions/${other.id}`,
    player)).status, 404);
  assert.equal((await call("DELETE", "/api/auth/sessions/nope",
    mehedi)).status, 404);
  assert.equal((await call("DELETE", `/api/auth/sessions/${other.id}`,
    mehedi)).status, 200);
  assert.equal((await call("GET", "/api/me", "token-u1-old")).status, 401);
});

test("forgot is generic and never returns a token; reset flow works once", async () => {
  const { db, player, call } = await setup();
  const unknown = await call("POST", "/api/auth/forgot-password", undefined,
    { email: "ghost@x.com" });
  assert.equal(unknown.status, 200);
  assert.equal(db.resetTokens.length, 0);
  const known = await call("POST", "/api/auth/forgot-password", undefined,
    { email: "player2@x.com" });
  assert.equal(known.status, 200);
  assert.equal(known.data.message, unknown.data.message); // no enumeration
  assert.ok(!("token" in known.data));
  assert.equal(db.resetTokens.length, 1);
  assert.equal(db.resetTokens[0].user_id, "u2");
  assert.match(db.resetTokens[0].token_hash, /^[0-9a-f]{64}$/);

  assert.equal((await call("POST", "/api/auth/reset-password", undefined,
    { token: "bogus", newPassword: "ResetPassw0rd1" })).status, 400);
  // Known-token insert, as the (future) email link would carry it.
  db.resetTokens.push({ id: "rt1", user_id: "u2",
    token_hash: await hashToken("known-reset-token"),
    expires_at: new Date(Date.now() + 3600_000).toISOString(),
    used_at: null, created_at: "now" });
  const ok = await call("POST", "/api/auth/reset-password", undefined,
    { token: "known-reset-token", newPassword: "ResetPassw0rd1" });
  assert.equal(ok.status, 200);
  assert.equal(await verifyPassword("ResetPassw0rd1",
    db.users.get("u2").password_hash), true);
  assert.equal((await call("GET", "/api/me", player)).status, 401); // sessions revoked
  // Single use, and expired tokens are rejected.
  assert.equal((await call("POST", "/api/auth/reset-password", undefined,
    { token: "known-reset-token", newPassword: "ResetPassw0rd2" })).status, 400);
  db.resetTokens.push({ id: "rt2", user_id: "u2",
    token_hash: await hashToken("expired-token"),
    expires_at: new Date(Date.now() - 1000).toISOString(),
    used_at: null, created_at: "now" });
  assert.equal((await call("POST", "/api/auth/reset-password", undefined,
    { token: "expired-token", newPassword: "ResetPassw0rd2" })).status, 400);
});

test("support tickets: create validated, list is own only", async () => {
  const { mehedi, player, call } = await setup();
  assert.equal((await call("POST", "/api/support/tickets", undefined,
    { subject: "Help me", category: "account", message: "locked out" })).status, 401);
  assert.equal((await call("POST", "/api/support/tickets", player,
    { subject: "Help me", category: "billing", message: "x" })).status, 400);
  assert.equal((await call("POST", "/api/support/tickets", player,
    { subject: "hi", category: "account", message: "x" })).status, 400);
  const ok = await call("POST", "/api/support/tickets", player,
    { subject: "Cannot log in", category: "account", message: "locked out" });
  assert.equal(ok.status, 201);
  assert.equal(ok.data.ticket.status, "open");
  const mine = await call("GET", "/api/support/tickets", player);
  assert.equal(mine.data.tickets.length, 1);
  assert.equal(mine.data.tickets[0].subject, "Cannot log in");
  const theirs = await call("GET", "/api/support/tickets", mehedi);
  assert.equal(theirs.data.tickets.length, 0);
});

test("admin: forbidden for non-admin; stats, suspend, moderate, resolve, audit", async () => {
  const { db, mehedi, player, admin, call } = await setup();
  assert.equal((await call("GET", "/api/admin/stats")).status, 401);
  assert.equal((await call("GET", "/api/admin/stats", player)).status, 403);
  assert.equal((await call("GET", "/api/admin/users", mehedi)).status, 403);
  assert.equal((await call("POST", "/api/admin/users/u2/suspend", player,
    { suspended: true })).status, 403);

  await call("POST", "/api/games/g1/report", player, { reason: "spam" });
  await call("POST", "/api/support/tickets", player,
    { subject: "Need help", category: "technical", message: "crash" });
  const stats = await call("GET", "/api/admin/stats", admin);
  assert.equal(stats.status, 200);
  assert.deepEqual(stats.data.stats, { users: 3, developers: 1,
    publishedGames: 1, draftGames: 1, openReports: 1, openTickets: 1 });

  const found = await call("GET", "/api/admin/users?search=player", admin);
  assert.equal(found.data.users.length, 1);
  assert.equal(found.data.users[0].username, "player2");
  assert.equal(found.data.users[0].status, "active");

  // Suspend: sessions revoked, profile hidden, self-suspend refused.
  assert.equal((await call("POST", "/api/admin/users/u3/suspend", admin,
    { suspended: true })).status, 400);
  assert.equal((await call("POST", "/api/admin/users/nope/suspend", admin,
    { suspended: true })).status, 404);
  const susp = await call("POST", "/api/admin/users/u2/suspend", admin,
    { suspended: true });
  assert.equal(susp.data.user.status, "suspended");
  assert.equal((await call("GET", "/api/me", player)).status, 401);
  assert.equal((await call("GET", "/api/users/player2")).status, 404);
  const unsusp = await call("POST", "/api/admin/users/u2/suspend", admin,
    { suspended: false });
  assert.equal(unsusp.data.user.status, "active");
  assert.equal((await call("GET", "/api/users/player2")).status, 200);

  // Moderate: suspend takes the game down, restore republishes it.
  assert.equal((await call("POST", "/api/admin/games/g1/moderate", admin,
    { action: "delete" })).status, 400);
  const down = await call("POST", "/api/admin/games/g1/moderate", admin,
    { action: "suspend" });
  assert.equal(down.data.game.status, "taken_down");
  assert.equal((await call("GET", "/api/games/g1")).status, 404);
  const up = await call("POST", "/api/admin/games/g1/moderate", admin,
    { action: "restore" });
  assert.equal(up.data.game.status, "published");
  assert.equal((await call("GET", "/api/games/g1")).status, 200);

  // Reports list + resolve, and every admin action is audit-logged.
  const reports = await call("GET", "/api/admin/reports", admin);
  assert.equal(reports.data.reports.length, 1);
  assert.equal(reports.data.reports[0].reporter_username, "player2");
  assert.equal(reports.data.reports[0].game_title, "Sky Parkour");
  const resolved = await call("POST",
    `/api/admin/reports/${reports.data.reports[0].id}/resolve`, admin, {});
  assert.equal(resolved.data.report.status, "resolved");
  assert.equal(db.reports[0].status, "resolved");
  const audit = await call("GET", "/api/admin/audit", admin);
  const actions = audit.data.logs.map((l: any) => l.action);
  for (const expected of ["admin.user.suspend", "admin.user.unsuspend",
    "admin.game.suspend", "admin.game.restore", "admin.report.resolve"]) {
    assert.ok(actions.includes(expected), `audit missing ${expected}`);
  }
});
