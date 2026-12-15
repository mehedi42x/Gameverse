import { test } from "node:test";
import assert from "node:assert/strict";
import {
  resolveAuditorConfig, auditorStatus, resolveAuditorCallbackUrl,
  validateAuditSourceUrl, buildAuditorDispatchRequest, dispatchAuditJob,
  verifyAuditorCallbackSecret, sanitizeAuditText, normalizeAuditCallback,
  publicAuditReport, MAX_AUDIT_REPORT_MARKDOWN, MAX_AUDIT_FINDINGS,
  type AuditJobReportRow,
} from "../src/auditor.ts";
import worker from "../src/index.ts";
import { hashToken } from "../src/auth.ts";

// ---------------------------------------------------------------------------
// Pure: source URL allowlist
// ---------------------------------------------------------------------------

test("sourceUrl: https GitHub hosts allowed, everything else rejected", () => {
  for (const ok of [
    "https://github.com/mehedi42x/Gameverse",
    "https://github.com/mehedi42x/Gameverse/archive/refs/heads/main.zip",
    "https://codeload.github.com/mehedi42x/Gameverse/zip/refs/heads/main",
    "https://raw.githubusercontent.com/mehedi42x/Gameverse/main/README.md",
  ]) {
    const r = validateAuditSourceUrl(ok);
    assert.equal(r.ok, true, ok);
    if (r.ok) assert.equal(r.url, ok);
  }
  // Fragment is stripped, never forwarded to the workflow.
  const frag = validateAuditSourceUrl("https://github.com/a/b#readme");
  assert.equal(frag.ok && frag.url, "https://github.com/a/b");
  for (const bad of [
    "http://github.com/a/b", // not https
    "https://evil.com/a/b",
    "https://github.com.evil.com/a/b", // suffix trick
    "https://evilgithub.com/a/b",
    "https://api.github.com/repos/a/b", // not on the allowlist
    "https://user:pass@github.com/a/b", // credentials
    "https://github.com:8443/a/b", // non-default port
    "https://github.com/", // no repo/file path
    "https://github.com",
    "not a url",
    "",
    "   ",
    `https://github.com/${"a".repeat(2100)}`,
  ]) {
    assert.equal(validateAuditSourceUrl(bad).ok, false, bad);
  }
  for (const bad of [undefined, null, 42, {}, []]) {
    assert.equal(validateAuditSourceUrl(bad).ok, false, String(bad));
  }
});

// ---------------------------------------------------------------------------
// Pure: config / status / callback URL
// ---------------------------------------------------------------------------

test("config: enabled only with BOTH secrets; status leaks nothing", () => {
  assert.equal(resolveAuditorConfig({}).enabled, false);
  assert.equal(resolveAuditorConfig(
    { GITHUB_AUDITOR_TOKEN: "tok" }).enabled, false);
  assert.equal(resolveAuditorConfig(
    { AUDITOR_CALLBACK_SECRET: "sec" }).enabled, false);
  assert.equal(resolveAuditorConfig(
    { GITHUB_AUDITOR_TOKEN: "  ", AUDITOR_CALLBACK_SECRET: "sec" }).enabled,
    false);
  const env = { GITHUB_AUDITOR_TOKEN: "tok-value",
    AUDITOR_CALLBACK_SECRET: "sec-value" };
  assert.equal(resolveAuditorConfig(env).enabled, true);
  assert.deepEqual(auditorStatus(env), { enabled: true });
  assert.deepEqual(auditorStatus({}), { enabled: false });
  const shown = JSON.stringify([auditorStatus(env),
    resolveAuditorConfig(env), resolveAuditorConfig({})]);
  assert.ok(!shown.includes("tok-value") && !shown.includes("sec-value"));
});

test("callbackUrl: env override wins, invalid override is null, else origin", () => {
  assert.equal(resolveAuditorCallbackUrl({}, "https://api.example.com"),
    "https://api.example.com/api/audit/callback");
  assert.equal(resolveAuditorCallbackUrl(
    { AUDITOR_CALLBACK_URL: "https://hooks.example.com/audit" },
    "https://api.example.com"),
    "https://hooks.example.com/audit");
  assert.equal(resolveAuditorCallbackUrl(
    { AUDITOR_CALLBACK_URL: "http://localhost:8787/api/audit/callback" },
    "https://api.example.com"),
    "http://localhost:8787/api/audit/callback");
  for (const bad of ["http://hooks.example.com/audit", "not a url",
    "https://user:pass@hooks.example.com/audit"]) {
    assert.equal(resolveAuditorCallbackUrl(
      { AUDITOR_CALLBACK_URL: bad }, "https://api.example.com"), null, bad);
  }
  assert.equal(resolveAuditorCallbackUrl({}, "not a url"), null);
});

// ---------------------------------------------------------------------------
// Pure: dispatch request builder + dispatch
// ---------------------------------------------------------------------------

const ENABLED_ENV = { GITHUB_AUDITOR_TOKEN: "gh-token",
  AUDITOR_CALLBACK_SECRET: "cb-secret" };
const DISPATCH_INPUT = {
  sourceUrl: "https://github.com/mehedi42x/Gameverse",
  jobId: "job-1",
  callbackUrl: "https://api.example.com/api/audit/callback",
};

test("dispatch request: workflow_dispatch shape, null while disabled", () => {
  assert.equal(buildAuditorDispatchRequest({}, DISPATCH_INPUT), null);
  assert.equal(buildAuditorDispatchRequest(
    { GITHUB_AUDITOR_TOKEN: "gh-token" }, DISPATCH_INPUT), null);
  const req = buildAuditorDispatchRequest(ENABLED_ENV, DISPATCH_INPUT);
  assert.ok(req);
  assert.equal(req.url,
    "https://api.github.com/repos/mehedi42x/GameVerse-Auditor"
    + "/actions/workflows/audit-source.yml/dispatches");
  assert.equal(req.init.method, "POST");
  assert.equal(req.init.headers.authorization, "Bearer gh-token");
  assert.equal(req.init.headers.accept, "application/vnd.github+json");
  assert.deepEqual(JSON.parse(req.init.body), {
    ref: "main",
    inputs: {
      source_url: DISPATCH_INPUT.sourceUrl,
      job_id: "job-1",
      callback_url: DISPATCH_INPUT.callbackUrl,
    },
  });
  // Callback secret is never part of the dispatch request.
  assert.ok(!JSON.stringify(req).includes("cb-secret"));
});

test("dispatch: disabled makes no network call; 2xx ok; else failure", async () => {
  let calls = 0;
  const fake = (status: number) => async () => {
    calls++;
    return { ok: status >= 200 && status < 300, status };
  };
  const disabled = await dispatchAuditJob({}, DISPATCH_INPUT, fake(204));
  assert.deepEqual([disabled.ok, !disabled.ok && disabled.disabled],
    [false, true]);
  assert.equal(calls, 0);

  assert.deepEqual(await dispatchAuditJob(ENABLED_ENV, DISPATCH_INPUT,
    fake(204)), { ok: true, status: 204 });

  const denied = await dispatchAuditJob(ENABLED_ENV, DISPATCH_INPUT,
    fake(403));
  assert.equal(denied.ok, false);
  if (!denied.ok) {
    assert.equal(denied.disabled, false);
    assert.equal(denied.status, 403);
    assert.ok(!denied.reason.includes("gh-token"));
  }

  const thrown = await dispatchAuditJob(ENABLED_ENV, DISPATCH_INPUT,
    async () => { throw new Error("network down gh-token"); });
  assert.equal(thrown.ok, false);
  if (!thrown.ok) assert.ok(!thrown.reason.includes("gh-token"));
});

// ---------------------------------------------------------------------------
// Pure: callback auth + payload sanitising
// ---------------------------------------------------------------------------

test("callback secret: 503 unset, 401 mismatch/missing, ok exact", () => {
  assert.deepEqual(verifyAuditorCallbackSecret({}, "anything"),
    { ok: false, status: 503,
      reason: "Auditor callback is not enabled"
        + " (AUDITOR_CALLBACK_SECRET is not set)" });
  assert.equal(verifyAuditorCallbackSecret(
    { AUDITOR_CALLBACK_SECRET: "  " }, "  ").ok, false);
  const env = { AUDITOR_CALLBACK_SECRET: "s3cret-value" };
  for (const bad of [null, undefined, "", "wrong", "s3cret-valu",
    "s3cret-value ", "S3CRET-VALUE"]) {
    const r = verifyAuditorCallbackSecret(env, bad);
    assert.equal(r.ok, false, String(bad));
    if (!r.ok) assert.equal(r.status, 401);
  }
  assert.deepEqual(verifyAuditorCallbackSecret(env, "s3cret-value"),
    { ok: true });
});

test("sanitize: control chars, secrets and active HTML stripped, capped", () => {
  const dirty = "ok\u0007 line\nnext\tBearer abc.def-123 "
    + "token=supersecret ghp_1234567890abcdefghij "
    + "github_pat_1234567890abcdefghij_klmnop "
    + "<script>alert(1)</script>after <iframe src=x></iframe>end";
  const clean = sanitizeAuditText(dirty, 10_000);
  assert.ok(clean.includes("ok  line\nnext\t"));
  assert.ok(!clean.includes("abc.def-123"));
  assert.ok(!clean.includes("supersecret"));
  assert.ok(!clean.includes("ghp_"));
  assert.ok(!clean.includes("github_pat_"));
  assert.ok(!clean.includes("<script") && !clean.includes("alert(1)"));
  assert.ok(!clean.includes("<iframe"));
  assert.ok(clean.includes("after") && clean.includes("end"));
  assert.equal(sanitizeAuditText("x".repeat(50), 10).length, 10);
  assert.equal(sanitizeAuditText(42, 10), "");
});

test("normalize callback: shape, aliases, caps, invalid rejected", () => {
  const ok = normalizeAuditCallback({
    jobId: "job-1", status: "completed", summary: "  All good  ",
    findings: [{ severity: "high", title: "token=leakme", count: 2 },
      "plain finding"],
    tools: ["codeql", { name: "cppcheck", version: "2.13" }],
    reportMarkdown: "# Report\n\nBearer abc.def",
  });
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.equal(ok.value.status, "completed");
    assert.equal(ok.value.summary, "All good");
    assert.equal(ok.value.findings.length, 2);
    assert.ok(!ok.value.findingsJson.includes("leakme"));
    assert.equal(ok.value.tools.length, 2);
    assert.ok(ok.value.reportMarkdown.startsWith("# Report"));
    assert.ok(!ok.value.reportMarkdown.includes("abc.def"));
  }
  // Aliases: snake_case fields + status synonyms.
  const alias = normalizeAuditCallback(
    { job_id: "j2", status: "SUCCESS", report_markdown: "hi" });
  assert.equal(alias.ok && alias.value.status, "completed");
  assert.equal(alias.ok && alias.value.reportMarkdown, "hi");
  assert.equal(normalizeAuditCallback(
    { jobId: "j", status: "in_progress" }).ok, true);
  assert.equal(normalizeAuditCallback(
    { jobId: "j", status: "error" }).ok, true);
  // Defaults for omitted optional fields.
  const minimal = normalizeAuditCallback({ jobId: "j", status: "failed" });
  assert.equal(minimal.ok && minimal.value.summary, "");
  assert.deepEqual(minimal.ok && minimal.value.findings, []);
  // Caps: markdown truncated, findings count + JSON bytes bounded.
  const huge = normalizeAuditCallback({
    jobId: "j", status: "completed",
    reportMarkdown: "x".repeat(MAX_AUDIT_REPORT_MARKDOWN + 5000),
    findings: Array.from({ length: MAX_AUDIT_FINDINGS + 50 },
      (_, i) => ({ i, blob: "y".repeat(1000) })),
    tools: Array.from({ length: 80 }, () => "tool"),
  });
  assert.equal(huge.ok, true);
  if (huge.ok) {
    assert.equal(huge.value.reportMarkdown.length,
      MAX_AUDIT_REPORT_MARKDOWN);
    assert.ok(huge.value.findings.length <= MAX_AUDIT_FINDINGS);
    assert.ok(new TextEncoder().encode(huge.value.findingsJson).length
      <= 64 * 1024);
    assert.equal(huge.value.tools.length, 50);
  }
  for (const bad of [
    null, "x", [], {},
    { status: "completed" },
    { jobId: "", status: "completed" },
    { jobId: "j" },
    { jobId: "j", status: "queued" },
    { jobId: "j", status: "completed", summary: 42 },
    { jobId: "j", status: "completed", findings: "nope" },
    { jobId: "j", status: "completed", tools: {} },
    { jobId: "j", status: "completed", reportMarkdown: 42 },
  ]) {
    assert.equal(normalizeAuditCallback(bad).ok, false, JSON.stringify(bad));
  }
});

test("publicAuditReport: markdown only on detail, corrupt JSON degrades", () => {
  const row: AuditJobReportRow = {
    id: "job-1", game_id: "g1", developer_id: "u1",
    source_url: "https://github.com/a/b", status: "completed",
    error: null, created_at: "t0", updated_at: "t1",
    dispatched_at: "t0", completed_at: "t1",
    report_id: "r1", report_status: "completed", summary: "done",
    findings_json: "not json", tools_json: '["codeql"]',
    report_markdown: "# Full", report_created_at: "t1",
    report_updated_at: "t1",
  };
  const list = publicAuditReport(row);
  assert.equal(list.hasReport, true);
  assert.deepEqual(list.findings, []);
  assert.deepEqual(list.tools, ["codeql"]);
  assert.ok(!("reportMarkdown" in list));
  assert.equal(publicAuditReport(row, { includeMarkdown: true })
    .reportMarkdown, "# Full");
  const noReport = publicAuditReport({ ...row, report_id: null,
    report_status: null, summary: null, findings_json: null,
    tools_json: null, report_markdown: null });
  assert.equal(noReport.hasReport, false);
  assert.equal(noReport.summary, "");
});

// ---------------------------------------------------------------------------
// Worker integration with an in-memory D1 fake
// ---------------------------------------------------------------------------

function fakeDb() {
  const users = new Map<string, any>();
  const sessions = new Map<string, string>();
  const games = new Map<string, any>();
  const jobs = new Map<string, any>();
  const reports = new Map<string, any>(); // by job_id
  const notifications: any[] = [];
  let clock = 0;
  let missingTables = false;
  const stamp = () => `2026-12-15 00:00:${String(++clock).padStart(2, "0")}`;
  const guardAudit = (sql: string) => {
    if (missingTables && /audit_jobs|audit_reports/.test(sql)) {
      throw new Error("no such table: audit_jobs");
    }
  };
  const joined = (job: any) => {
    const r = reports.get(job.id);
    return { ...job,
      report_id: r?.id ?? null, report_status: r?.status ?? null,
      summary: r?.summary ?? null, findings_json: r?.findings_json ?? null,
      tools_json: r?.tools_json ?? null,
      report_markdown: r?.report_markdown ?? null,
      report_created_at: r?.created_at ?? null,
      report_updated_at: r?.updated_at ?? null };
  };
  const stmt = (sql: string) => ({
    args: [] as any[],
    bind(...a: any[]) { this.args = a; return this; },
    async first() {
      guardAudit(sql);
      const a = this.args;
      if (sql.includes("FROM sessions")) {
        const uid = sessions.get(a[0] as string);
        return uid ? { ...users.get(uid), avatar_url: null } : null;
      }
      if (sql.includes("SELECT title FROM games")) {
        const g = games.get(a[0]);
        return g ? { title: g.title } : null;
      }
      if (sql.includes("SELECT * FROM games WHERE id")) {
        return games.get(a[0]) ?? null;
      }
      if (sql.includes("LEFT JOIN audit_reports")) {
        const job = jobs.get(a[1]);
        return job && job.game_id === a[0] ? joined(job) : null;
      }
      if (sql.includes("SELECT * FROM audit_jobs WHERE id")) {
        return jobs.get(a[0]) ?? null;
      }
      throw new Error("unhandled first: " + sql);
    },
    async all() {
      guardAudit(sql);
      const a = this.args;
      if (sql.includes("LEFT JOIN audit_reports")) {
        const rows = [...jobs.values()]
          .filter((j) => j.game_id === a[0])
          .sort((x, y) => y.created_at.localeCompare(x.created_at)
            || y.id.localeCompare(x.id))
          .slice(a[2], a[2] + a[1])
          .map(joined);
        return { results: rows };
      }
      throw new Error("unhandled all: " + sql);
    },
    async run() {
      guardAudit(sql);
      const a = this.args;
      if (sql.startsWith("INSERT INTO audit_jobs")) {
        jobs.set(a[0], { id: a[0], game_id: a[1], developer_id: a[2],
          source_url: a[3], status: a[4], error: null,
          created_at: stamp(), updated_at: stamp(),
          dispatched_at: null, completed_at: null });
      } else if (sql.startsWith("UPDATE audit_jobs")
        && sql.includes("dispatched_at")) {
        const job = jobs.get(a[3]);
        job.status = a[0]; job.error = a[1];
        if (a[2] === 1) job.dispatched_at = stamp();
        job.updated_at = stamp();
      } else if (sql.startsWith("UPDATE audit_jobs")
        && sql.includes("completed_at")) {
        const job = jobs.get(a[2]);
        job.status = a[0]; job.error = null;
        if (a[1] === 1) job.completed_at = stamp();
        job.updated_at = stamp();
      } else if (sql.startsWith("INSERT INTO audit_reports")) {
        const existing = reports.get(a[1]);
        reports.set(a[1], { id: existing?.id ?? a[0], job_id: a[1],
          game_id: a[2], developer_id: a[3], status: a[4],
          summary: a[5], findings_json: a[6], tools_json: a[7],
          report_markdown: a[8],
          created_at: existing?.created_at ?? stamp(),
          updated_at: stamp() });
      } else if (sql.startsWith("INSERT INTO notifications")) {
        notifications.push({ id: a[0], user_id: a[1], actor_id: a[2],
          type: a[3], title: a[4], body: a[5], data_json: a[6] });
      } else {
        throw new Error("unhandled run: " + sql);
      }
      return { success: true, meta: { changes: 1 } };
    },
  });
  return {
    users, sessions, games, jobs, reports, notifications,
    setMissingTables(v: boolean) { missingTables = v; },
    prepare: (sql: string) => stmt(sql),
    batch: async (stmts: any[]) => { for (const s of stmts) await s.run(); },
  };
}

async function setup() {
  const db = fakeDb();
  const mkUser = async (id: string, developer: boolean) => {
    db.users.set(id, { id, email: `${id}@x.com`, username: id,
      password_hash: "x", character_type: "boy",
      developer_enabled: developer ? 1 : 0, is_admin: 0,
      suspended_at: null, created_at: "now" });
    const token = `token-${id}`;
    db.sessions.set(await hashToken(token), id);
    return token;
  };
  const owner = await mkUser("u1", true);
  const other = await mkUser("u2", true);
  const plainOwner = await mkUser("u3", false);
  db.games.set("g1", { id: "g1", developer_id: "u1", title: "Sky Parkour",
    status: "published", current_version_id: "v1", max_players: 50 });
  db.games.set("g3", { id: "g3", developer_id: "u3", title: "Plain Game",
    status: "draft", current_version_id: null, max_players: 20 });
  const call = async (method: string, path: string, opts: {
    token?: string; body?: unknown; headers?: Record<string, string>;
    env?: Record<string, unknown>;
  } = {}) => {
    const env = { DB: db as any, ALLOWED_ORIGIN: "https://example.com",
      ...(opts.env ?? {}) };
    const res = await worker.fetch(new Request(`https://api.test${path}`, {
      method,
      headers: { "content-type": "application/json",
        ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
        ...(opts.headers ?? {}) },
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    }), env);
    return { status: res.status, data: await res.json() as any };
  };
  return { db, owner, other, plainOwner, call };
}

const SOURCE = { sourceUrl: "https://github.com/mehedi42x/Gameverse" };

test("status + submit disabled: queued_disabled, no dispatch claimed", async () => {
  const { db, owner, other, plainOwner, call } = await setup();
  assert.deepEqual((await call("GET", "/api/developer/audit/status")).data,
    { ok: true, enabled: false });
  assert.deepEqual((await call("GET", "/api/developer/audit/status",
    { env: ENABLED_ENV })).data, { ok: true, enabled: true });

  assert.equal((await call("POST", "/api/developer/games/g1/audit/submit",
    { body: SOURCE })).status, 401);
  assert.equal((await call("POST", "/api/developer/games/g3/audit/submit",
    { token: plainOwner, body: SOURCE })).status, 403); // not a developer
  assert.equal((await call("POST", "/api/developer/games/g1/audit/submit",
    { token: other, body: SOURCE })).status, 403); // not the owner
  assert.equal((await call("POST", "/api/developer/games/nope/audit/submit",
    { token: owner, body: SOURCE })).status, 404);
  assert.equal((await call("POST", "/api/developer/games/g1/audit/submit",
    { token: owner, body: { sourceUrl: "https://evil.com/x" } })).status,
    400);
  assert.equal(db.jobs.size, 0); // rejected submits create nothing

  const created = await call("POST", "/api/developer/games/g1/audit/submit",
    { token: owner, body: SOURCE });
  assert.equal(created.status, 201);
  assert.equal(created.data.enabled, false);
  assert.equal(created.data.dispatched, false);
  assert.equal(created.data.job.status, "queued_disabled");
  assert.equal(created.data.job.sourceUrl, SOURCE.sourceUrl);
  assert.equal(db.jobs.get(created.data.job.id).status, "queued_disabled");
});

test("submit enabled: dispatches workflow; GitHub failure is recorded", async () => {
  const { db, owner, call } = await setup();
  const originalFetch = globalThis.fetch;
  const seen: { url: string; init: any }[] = [];
  try {
    globalThis.fetch = (async (url: string, init: any) => {
      seen.push({ url, init });
      return { ok: true, status: 204 };
    }) as any;
    const created = await call("POST",
      "/api/developer/games/g1/audit/submit",
      { token: owner, body: SOURCE, env: ENABLED_ENV });
    assert.equal(created.status, 201);
    assert.equal(created.data.enabled, true);
    assert.equal(created.data.dispatched, true);
    assert.equal(created.data.job.status, "dispatched");
    assert.ok(created.data.job.dispatchedAt);
    assert.equal(seen.length, 1);
    assert.ok(seen[0].url.includes(
      "/repos/mehedi42x/GameVerse-Auditor/actions/workflows/"
      + "audit-source.yml/dispatches"));
    assert.equal(seen[0].init.headers.authorization, "Bearer gh-token");
    assert.deepEqual(JSON.parse(seen[0].init.body).inputs, {
      source_url: SOURCE.sourceUrl,
      job_id: created.data.job.id,
      callback_url: "https://api.test/api/audit/callback",
    });

    globalThis.fetch = (async () => ({ ok: false, status: 403 })) as any;
    const failed = await call("POST",
      "/api/developer/games/g1/audit/submit",
      { token: owner, body: SOURCE, env: ENABLED_ENV });
    assert.equal(failed.status, 201); // job exists, failure is on it
    assert.equal(failed.data.dispatched, false);
    assert.equal(failed.data.job.status, "dispatch_failed");
    assert.ok(failed.data.job.error.includes("403"));
    assert.ok(!JSON.stringify(failed.data).includes("gh-token"));
    assert.equal(db.jobs.get(failed.data.job.id).status, "dispatch_failed");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("callback: auth gates, stores report, notifies once, owner reads", async () => {
  const { db, owner, other, call } = await setup();
  const created = await call("POST", "/api/developer/games/g1/audit/submit",
    { token: owner, body: SOURCE });
  const jobId = created.data.job.id;
  const payload = { jobId, status: "completed", summary: "2 findings",
    findings: [{ severity: "high", title: "Unsafe eval" }],
    tools: ["codeql"], reportMarkdown: "# Audit\n\nDetails" };

  // No secret configured -> 503; wrong secret -> 401; unknown job -> 404.
  assert.equal((await call("POST", "/api/audit/callback",
    { body: payload, headers: { "x-auditor-secret": "cb-secret" } }))
    .status, 503);
  assert.equal((await call("POST", "/api/audit/callback",
    { body: payload, headers: { "x-auditor-secret": "wrong" },
      env: ENABLED_ENV })).status, 401);
  assert.equal((await call("POST", "/api/audit/callback",
    { body: { ...payload, jobId: "nope" },
      headers: { "x-auditor-secret": "cb-secret" },
      env: ENABLED_ENV })).status, 404);
  assert.equal((await call("POST", "/api/audit/callback",
    { body: { jobId, status: "bogus" },
      headers: { "x-auditor-secret": "cb-secret" },
      env: ENABLED_ENV })).status, 400);
  assert.equal(db.reports.size, 0);

  const done = await call("POST", "/api/audit/callback",
    { body: payload, headers: { "x-auditor-secret": "cb-secret" },
      env: ENABLED_ENV });
  assert.equal(done.status, 200);
  assert.deepEqual(done.data, { ok: true, jobId, status: "completed" });
  assert.equal(db.jobs.get(jobId).status, "completed");
  assert.ok(db.jobs.get(jobId).completed_at);
  assert.equal(db.notifications.length, 1);
  assert.equal(db.notifications[0].user_id, "u1");
  assert.equal(db.notifications[0].type, "system");
  assert.ok(db.notifications[0].title.includes("Sky Parkour"));
  assert.equal(JSON.parse(db.notifications[0].data_json).jobId, jobId);

  // Retried identical callback: idempotent, no second notification.
  assert.equal((await call("POST", "/api/audit/callback",
    { body: payload, headers: { "x-auditor-secret": "cb-secret" },
      env: ENABLED_ENV })).status, 200);
  assert.equal(db.reports.size, 1);
  assert.equal(db.notifications.length, 1);

  // Owner-only reads; list omits markdown, detail includes it.
  assert.equal((await call("GET", "/api/developer/games/g1/audit/reports"))
    .status, 401);
  assert.equal((await call("GET", "/api/developer/games/g1/audit/reports",
    { token: other })).status, 403);
  const list = await call("GET", "/api/developer/games/g1/audit/reports",
    { token: owner });
  assert.equal(list.status, 200);
  assert.equal(list.data.reports.length, 1);
  assert.equal(list.data.reports[0].jobId, jobId);
  assert.equal(list.data.reports[0].status, "completed");
  assert.equal(list.data.reports[0].summary, "2 findings");
  assert.deepEqual(list.data.reports[0].tools, ["codeql"]);
  assert.ok(!("reportMarkdown" in list.data.reports[0]));

  const detail = await call("GET",
    `/api/developer/games/g1/audit/reports/${jobId}`, { token: owner });
  assert.equal(detail.status, 200);
  assert.equal(detail.data.report.reportMarkdown, "# Audit\n\nDetails");
  assert.equal(detail.data.job.id, jobId);
  assert.equal((await call("GET",
    `/api/developer/games/g1/audit/reports/${jobId}`, { token: other }))
    .status, 403);
  assert.equal((await call("GET",
    "/api/developer/games/g1/audit/reports/nope", { token: owner })).status,
    404);
});

test("pre-migration degrade: submit/callback/detail 503, list empty", async () => {
  const { db, owner, call } = await setup();
  db.setMissingTables(true);
  assert.equal((await call("POST", "/api/developer/games/g1/audit/submit",
    { token: owner, body: SOURCE })).status, 503);
  const list = await call("GET", "/api/developer/games/g1/audit/reports",
    { token: owner });
  assert.equal(list.status, 200);
  assert.deepEqual(list.data.reports, []);
  assert.equal(list.data.unavailable, true);
  assert.equal((await call("GET",
    "/api/developer/games/g1/audit/reports/job-1", { token: owner })).status,
    503);
  assert.equal((await call("POST", "/api/audit/callback",
    { body: { jobId: "job-1", status: "completed" },
      headers: { "x-auditor-secret": "cb-secret" },
      env: ENABLED_ENV })).status, 503);
  // Status is env-only and keeps working pre-migration.
  assert.deepEqual((await call("GET", "/api/developer/audit/status",
    { env: ENABLED_ENV })).data, { ok: true, enabled: true });
});
