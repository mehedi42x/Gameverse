import { test } from "node:test";
import assert from "node:assert/strict";
import {
  resolveAuditorConfig, auditorStatus, resolveAuditorCallbackUrl,
  validateAuditSourceUrl, buildAuditorDispatchRequest, dispatchAuditJob,
  verifyAuditorCallbackSecret, verifyAuditorCallbackAuth,
  signAuditorCallback, sanitizeAuditText, normalizeAuditCallback,
  decodeAuditArchive, sniffAuditArchiveFormat, auditSourceR2Key,
  auditArchiveSha256, createAuditSourceDownloadToken,
  verifyAuditSourceDownloadToken, normalizeAuditorFindingRows,
  normalizeAuditorToolRows, normalizeAuditorArtifactRows,
  createAuditorAppJwt, getAuditorInstallationToken,
  clearAuditorInstallationTokenCache, classifyAuditorDispatchError,
  pkcs1ToPkcs8Der, parseAuditorAppPrivateKey, AUDITOR_ENV_VARS,
  AUDITOR_DETAILED_STATUSES, publicAuditReport,
  MAX_AUDIT_REPORT_MARKDOWN, MAX_AUDIT_FINDINGS,
  MAX_AUDIT_ARCHIVE_BYTES, type AuditJobReportRow,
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
  assert.deepEqual(auditorStatus(env), { enabled: true, authMethod: "token" });
  assert.deepEqual(auditorStatus({}), { enabled: false, authMethod: null });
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
      submission_id: "job-1",
      audit_job_id: "job-1",
      source_object_key: "",
      source_sha256: "",
      policy_version: "1",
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
    fake(204)), { ok: true, status: 204, attempts: 1,
      authMethod: "token" });

  const denied = await dispatchAuditJob(ENABLED_ENV, DISPATCH_INPUT,
    fake(403));
  assert.equal(denied.ok, false);
  if (!denied.ok) {
    assert.equal(denied.disabled, false);
    assert.equal(denied.status, 403);
    assert.equal(denied.category, "permission");
    assert.equal(denied.retryable, false);
    assert.equal(denied.attempts, 1); // non-retryable: no retry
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
  const callbacks: any[] = [];
  const idemKeys = new Map<string, any>();
  const findingRows: any[] = [];
  const toolRows: any[] = [];
  const artifactRows: any[] = [];
  let clock = 0;
  let missingTables = false;
  let missingExpanded = false;
  const stamp = () => `2026-12-15 00:00:${String(++clock).padStart(2, "0")}`;
  const guardAudit = (sql: string) => {
    if (missingTables && /audit_jobs|audit_reports/.test(sql)) {
      throw new Error("no such table: audit_jobs");
    }
    if (missingExpanded
      && /auditor_(callbacks|findings|tool_executions|artifacts|idempotency_keys)/
        .test(sql)) {
      throw new Error("no such table: auditor_callbacks");
    }
    if (missingExpanded && /source_kind|submission_id|status_detail|policy_version|dispatch_attempts|dispatch_error_category/
      .test(sql)) {
      throw new Error("no such column: source_kind");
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
      if (sql.includes("FROM auditor_callbacks")) {
        return callbacks.find((c) => c.fingerprint === a[0]
          || (a[1] !== null && c.nonce === a[1])) ?? null;
      }
      if (sql.includes("FROM auditor_idempotency_keys")) {
        return idemKeys.get(`${a[0]}|${a[1]}`) ?? null;
      }
      if (sql.includes("WHERE submission_id")) {
        return [...jobs.values()]
          .find((j) => j.submission_id === a[0]) ?? null;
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
          source_kind: sql.includes("source_kind") ? "archive" : "url",
          source_sha256: a[5] ?? null, source_r2_key: a[6] ?? null,
          source_name: a[7] ?? null, source_format: a[8] ?? null,
          source_size_bytes: a[9] ?? null,
          submission_id: a[10] ?? null, status_detail: a[11] ?? null,
          policy_version: a[12] ?? null, dispatch_attempts: 0,
          dispatch_error_category: null,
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
      } else if (sql.startsWith("UPDATE audit_jobs")) {
        const job = jobs.get(a[a.length - 1]);
        if (sql.includes("submission_id = ?")) {
          job.submission_id = a[0]; job.status_detail = a[1];
          job.policy_version = a[2];
        } else if (sql.includes("dispatch_attempts")) {
          job.status_detail = a[0]; job.dispatch_attempts = a[1];
          job.dispatch_error_category = a[2];
        } else if (sql.includes("status_detail = ?")) {
          job.status_detail = a[0];
        }
        job.updated_at = stamp();
      } else if (sql.startsWith("INSERT INTO audit_reports")) {
        const existing = reports.get(a[1]);
        reports.set(a[1], { id: existing?.id ?? a[0], job_id: a[1],
          game_id: a[2], developer_id: a[3], status: a[4],
          summary: a[5], findings_json: a[6], tools_json: a[7],
          report_markdown: a[8],
          created_at: existing?.created_at ?? stamp(),
          updated_at: stamp() });
      } else if (sql.startsWith("INSERT INTO auditor_callbacks")) {
        if (callbacks.some((c) => c.fingerprint === a[4]
          || (a[3] !== null && c.nonce === a[3]))) {
          throw new Error("UNIQUE constraint failed: auditor_callbacks");
        }
        callbacks.push({ id: a[0], job_id: a[1], auth_method: a[2],
          nonce: a[3], fingerprint: a[4], timestamp_ms: a[5],
          status: a[6] });
      } else if (sql.startsWith("INSERT INTO auditor_idempotency_keys")) {
        const key = `${a[1]}|${a[2]}`;
        if (idemKeys.has(key)) {
          throw new Error("UNIQUE constraint failed: idempotency");
        }
        idemKeys.set(key, { id: a[0], scope: a[1],
          idempotency_key: a[2], job_id: a[3],
          request_fingerprint: a[4], response_status: a[5] ?? null });
      } else if (sql.startsWith("DELETE FROM auditor_findings")) {
        for (let i = findingRows.length - 1; i >= 0; i--) {
          if (findingRows[i].job_id === a[0]) findingRows.splice(i, 1);
        }
      } else if (sql.startsWith("DELETE FROM auditor_tool_executions")) {
        for (let i = toolRows.length - 1; i >= 0; i--) {
          if (toolRows[i].job_id === a[0]) toolRows.splice(i, 1);
        }
      } else if (sql.startsWith("DELETE FROM auditor_artifacts")) {
        for (let i = artifactRows.length - 1; i >= 0; i--) {
          if (artifactRows[i].job_id === a[0]) artifactRows.splice(i, 1);
        }
      } else if (sql.startsWith("DELETE FROM auditor_callbacks")) {
        const i = callbacks.findIndex((c) => c.id === a[0]);
        if (i >= 0) callbacks.splice(i, 1);
      } else if (sql.startsWith("DELETE FROM auditor_idempotency_keys")) {
        for (const [k, v] of idemKeys) if (v.id === a[0]) idemKeys.delete(k);
      } else if (sql.includes("INSERT OR IGNORE INTO auditor_findings")) {
        if (!findingRows.some((f) => f.job_id === a[1]
          && f.fingerprint === a[2])) {
          findingRows.push({ id: a[0], job_id: a[1], fingerprint: a[2],
            tool: a[3], rule_id: a[4], severity: a[5], category: a[6],
            title: a[7], file_path: a[8], start_line: a[9],
            end_line: a[10], detail_json: a[11] });
        }
      } else if (sql.includes("INSERT OR IGNORE INTO auditor_tool_executions")) {
        if (!toolRows.some((t) => t.job_id === a[1]
          && t.tool_name === a[2])) {
          toolRows.push({ id: a[0], job_id: a[1], tool_name: a[2],
            status: a[3], exit_code: a[4], version: a[5], reason: a[6],
            finding_count: a[7], duration_ms: a[8], detail_json: a[9] });
        }
      } else if (sql.includes("INSERT OR IGNORE INTO auditor_artifacts")) {
        if (!artifactRows.some((x) => x.job_id === a[1]
          && x.name === a[2] && x.sha256 === a[5])) {
          artifactRows.push({ id: a[0], job_id: a[1], name: a[2],
            kind: a[3], url: a[4], sha256: a[5], size_bytes: a[6],
            detail_json: a[7] });
        }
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
    callbacks, idemKeys, findingRows, toolRows, artifactRows,
    setMissingTables(v: boolean) { missingTables = v; },
    setMissingExpanded(v: boolean) { missingExpanded = v; },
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
  const r2Objects = new Map<string, Uint8Array>();
  const r2 = {
    async put(key: string, bytes: Uint8Array) {
      r2Objects.set(key, new Uint8Array(bytes));
    },
    async get(key: string) {
      const bytes = r2Objects.get(key);
      return bytes ? { arrayBuffer: async () =>
        bytes.buffer.slice(bytes.byteOffset,
          bytes.byteOffset + bytes.byteLength) } : null;
    },
    async delete(key: string) { r2Objects.delete(key); },
  };
  const callRaw = async (method: string, path: string, opts: {
    token?: string; body?: unknown; rawBody?: string;
    headers?: Record<string, string>; env?: Record<string, unknown>;
  } = {}) => {
    const env = { DB: db as any, ALLOWED_ORIGIN: "https://example.com",
      ...(opts.env ?? {}) };
    return worker.fetch(new Request(`https://api.test${path}`, {
      method,
      headers: { "content-type": "application/json",
        ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
        ...(opts.headers ?? {}) },
      body: opts.rawBody ?? (opts.body === undefined
        ? undefined : JSON.stringify(opts.body)),
    }), env);
  };
  const call = async (...args: Parameters<typeof callRaw>) => {
    const res = await callRaw(...args);
    return { status: res.status, data: await res.json() as any };
  };
  return { db, owner, other, plainOwner, call, callRaw, r2, r2Objects };
}

const SOURCE = { sourceUrl: "https://github.com/mehedi42x/Gameverse" };

test("status + submit disabled: queued_disabled, no dispatch claimed", async () => {
  const { db, owner, other, plainOwner, call } = await setup();
  assert.deepEqual((await call("GET", "/api/developer/audit/status")).data,
    { ok: true, enabled: false, authMethod: null });
  assert.deepEqual((await call("GET", "/api/developer/audit/status",
    { env: ENABLED_ENV })).data,
    { ok: true, enabled: true, authMethod: "token" });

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
      submission_id: created.data.job.submissionId,
      audit_job_id: created.data.job.id,
      source_object_key: "",
      source_sha256: "",
      policy_version: "1",
      callback_url: "https://api.test/api/audit/callback",
    });
    assert.notEqual(created.data.job.submissionId, created.data.job.id);
    assert.equal(created.data.job.statusDetail, "dispatched");
    assert.equal(created.data.job.dispatchAttempts, 1);
    assert.equal(created.data.authMethod, "token");

    globalThis.fetch = (async () => ({ ok: false, status: 403 })) as any;
    const failed = await call("POST",
      "/api/developer/games/g1/audit/submit",
      { token: owner, body: SOURCE, env: ENABLED_ENV });
    assert.equal(failed.status, 201); // job exists, failure is on it
    assert.equal(failed.data.dispatched, false);
    assert.equal(failed.data.job.status, "dispatch_failed");
    assert.ok(failed.data.job.error.includes("[permission]"));
    assert.ok(failed.data.job.error.includes("403"));
    assert.equal(failed.data.job.dispatchErrorCategory, "permission");
    assert.equal(failed.data.job.statusDetail, "dispatch_failed");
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
  assert.deepEqual(done.data, { ok: true, jobId, status: "completed",
    authMethod: "legacy" });
  assert.equal(db.jobs.get(jobId).status, "completed");
  assert.ok(db.jobs.get(jobId).completed_at);
  assert.equal(db.notifications.length, 1);
  assert.equal(db.notifications[0].user_id, "u1");
  assert.equal(db.notifications[0].type, "system");
  assert.ok(db.notifications[0].title.includes("Sky Parkour"));
  assert.equal(JSON.parse(db.notifications[0].data_json).jobId, jobId);

  // Retried identical callback: replay claim makes it a duplicate
  // no-op, no second notification.
  const retry = await call("POST", "/api/audit/callback",
    { body: payload, headers: { "x-auditor-secret": "cb-secret" },
      env: ENABLED_ENV });
  assert.equal(retry.status, 200);
  assert.equal(retry.data.duplicate, true);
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
    { env: ENABLED_ENV })).data,
    { ok: true, enabled: true, authMethod: "token" });
});

// ---------------------------------------------------------------------------
// Expanded auditor (0021): archive decode/HMAC/download pure helpers
// ---------------------------------------------------------------------------

const ZIP_BYTES = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4, 5]);
const b64 = (bytes: Uint8Array) =>
  Buffer.from(bytes).toString("base64");

test("archive decode: magic formats, name agreement, caps", () => {
  assert.equal(sniffAuditArchiveFormat(ZIP_BYTES), "zip");
  assert.equal(sniffAuditArchiveFormat(
    new Uint8Array([0x1f, 0x8b, 8, 0])), "tar.gz");
  assert.equal(sniffAuditArchiveFormat(
    new TextEncoder().encode("BZh9....")), "tar.bz2");
  assert.equal(sniffAuditArchiveFormat(
    new Uint8Array([0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00, 0])), "tar.xz");
  const tar = new Uint8Array(512);
  tar.set(new TextEncoder().encode("ustar"), 257);
  assert.equal(sniffAuditArchiveFormat(tar), "tar");
  assert.equal(sniffAuditArchiveFormat(
    new TextEncoder().encode("not an archive")), null);

  const ok = decodeAuditArchive(b64(ZIP_BYTES), "../evil/source.zip");
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.equal(ok.name, "source.zip"); // traversal stripped
    assert.equal(ok.format, "zip");
    assert.deepEqual([...ok.bytes], [...ZIP_BYTES]);
  }
  const unnamed = decodeAuditArchive(b64(ZIP_BYTES));
  assert.equal(unnamed.ok && unnamed.name, "source.zip");
  // Extension/magic mismatch and non-archives are rejected.
  assert.equal(decodeAuditArchive(b64(ZIP_BYTES), "source.tar.gz").ok,
    false);
  assert.equal(decodeAuditArchive(
    b64(new TextEncoder().encode("hello world")), "x.zip").ok, false);
  assert.equal(decodeAuditArchive("!!!not-base64!!!", "x.zip").ok, false);
  assert.equal(decodeAuditArchive("", "x.zip").ok, false);
  // Decoded cap is a 413 (checked before decoding).
  const big = decodeAuditArchive(b64(ZIP_BYTES), "x.zip", 4);
  assert.equal(big.ok, false);
  if (!big.ok) assert.equal(big.status, 413);
  assert.equal(MAX_AUDIT_ARCHIVE_BYTES, 10 * 1024 * 1024);
  assert.equal(auditSourceR2Key("g/1", "job 1", "abc", "a b.zip"),
    "audit-source/g%2F1/job%201/abc-a_b.zip");
});

test("HMAC callback auth: window, legacy fallback, bad sig not rescued",
  async () => {
    const env = { AUDITOR_CALLBACK_SECRET: "cb-secret" };
    const raw = JSON.stringify({ jobId: "j", status: "completed" });
    const now = 1_800_000_000_000;
    const ts = String(Math.floor(now / 1000));
    const sig = await signAuditorCallback("cb-secret", ts, raw);
    assert.match(sig, /^sha256=[0-9a-f]{64}$/);
    assert.deepEqual(await verifyAuditorCallbackAuth(env,
      { signature: sig, timestamp: ts }, raw, now),
      { ok: true, authMethod: "hmac", timestampMs: now });
    // Millisecond timestamps accepted too.
    const sigMs = await signAuditorCallback("cb-secret", String(now), raw);
    assert.equal((await verifyAuditorCallbackAuth(env,
      { signature: sigMs, timestamp: String(now) }, raw, now)).ok, true);
    // Stale (>5min) and future timestamps rejected.
    const staleTs = String(Math.floor(now / 1000) - 301);
    const staleSig = await signAuditorCallback("cb-secret", staleTs, raw);
    assert.equal((await verifyAuditorCallbackAuth(env,
      { signature: staleSig, timestamp: staleTs }, raw, now)).ok, false);
    // Tampered body, missing timestamp, malformed signature.
    assert.equal((await verifyAuditorCallbackAuth(env,
      { signature: sig, timestamp: ts }, raw + " ", now)).ok, false);
    assert.equal((await verifyAuditorCallbackAuth(env,
      { signature: sig }, raw, now)).ok, false);
    assert.equal((await verifyAuditorCallbackAuth(env,
      { signature: "sha256=xyz", timestamp: ts }, raw, now)).ok, false);
    // A bad signature is NOT rescued by a valid legacy secret.
    assert.equal((await verifyAuditorCallbackAuth(env,
      { signature: `sha256=${"0".repeat(64)}`, timestamp: ts,
        legacySecret: "cb-secret" }, raw, now)).ok, false);
    // No signature -> legacy compat, recorded as such.
    assert.deepEqual(await verifyAuditorCallbackAuth(env,
      { legacySecret: "cb-secret" }, raw, now),
      { ok: true, authMethod: "legacy", timestampMs: null });
    assert.equal((await verifyAuditorCallbackAuth(env,
      { legacySecret: "wrong" }, raw, now)).ok, false);
    const unset = await verifyAuditorCallbackAuth({},
      { signature: sig, timestamp: ts }, raw, now);
    assert.equal(unset.ok, false);
    if (!unset.ok) assert.equal(unset.status, 503);
  });

test("download token: job-bound, expiring, tamper-proof", async () => {
  const now = 1_800_000_000_000;
  const token = await createAuditSourceDownloadToken(
    "cb-secret", "job-1", 3600, now);
  assert.equal(await verifyAuditSourceDownloadToken(
    "cb-secret", "job-1", token, now + 1000), true);
  assert.equal(await verifyAuditSourceDownloadToken(
    "cb-secret", "job-2", token, now + 1000), false); // other job
  assert.equal(await verifyAuditSourceDownloadToken(
    "wrong", "job-1", token, now + 1000), false);
  assert.equal(await verifyAuditSourceDownloadToken(
    "cb-secret", "job-1", token, now + 3601_000), false); // expired
  assert.equal(await verifyAuditSourceDownloadToken(
    "cb-secret", "job-1", token.replace(/.$/, "0"), now), false);
  assert.equal(await verifyAuditSourceDownloadToken(
    "cb-secret", "job-1", null, now), false);
  assert.equal(await verifyAuditSourceDownloadToken(
    undefined, "job-1", token, now), false);
});

test("expanded rows: findings/tools/artifacts normalised + deduped", () => {
  const findings = normalizeAuditorFindingRows([
    { tool: "cppcheck", rule_id: "nullPtr", severity: "HIGH",
      title: "Null deref", file_path: "src/a.cpp", start_line: 12,
      fingerprint: "fp1" },
    { tool: "cppcheck", rule_id: "nullPtr", severity: "high",
      title: "dup", fingerprint: "fp1" },
    "plain string finding",
    { severity: "bogus", title: "x" },
  ]);
  assert.equal(findings.length, 3);
  assert.equal(findings[0].severity, "high");
  assert.equal(findings[0].startLine, 12);
  assert.equal(findings[2].severity, "unknown");
  assert.ok(findings[1].fingerprint.includes("plain string finding"));

  const tools = normalizeAuditorToolRows([
    { name: "cppcheck", status: "completed", exit_code: 0,
      version: "2.13", finding_count: 3 },
    { name: "cppcheck", status: "failed" }, // dup name dropped
    "gitleaks",
    { name: "trivy", status: "weird" },
    { status: "completed" }, // nameless dropped
  ]);
  assert.deepEqual(tools.map((t) => [t.toolName, t.status]),
    [["cppcheck", "completed"], ["gitleaks", "unknown"],
     ["trivy", "unknown"]]);
  assert.equal(tools[0].exitCode, 0);

  const artifacts = normalizeAuditorArtifactRows([
    { name: "report.json", kind: "report",
      url: "https://example.com/r.json", sha256: "a".repeat(64),
      size_bytes: 10 },
    { name: "evil", url: "http://example.com/x" }, // non-https dropped
    { name: "report.json", sha256: "a".repeat(64) }, // dup dropped
    { url: "https://example.com/noname" }, // nameless dropped
  ]);
  assert.equal(artifacts.length, 2);
  assert.equal(artifacts[0].url, "https://example.com/r.json");
  assert.equal(artifacts[1].url, null);
  assert.equal(artifacts[1].sha256, "");
});

// ---------------------------------------------------------------------------
// Expanded auditor integration
// ---------------------------------------------------------------------------

test("archive submit disabled: R2 stored, sha recorded, key never shown",
  async () => {
    const { db, owner, call, r2, r2Objects } = await setup();
    const sha = await auditArchiveSha256(ZIP_BYTES);
    const created = await call("POST",
      "/api/developer/games/g1/audit/submit",
      { token: owner, env: { PACKAGES: r2 },
        body: { archiveBase64: b64(ZIP_BYTES), archiveName: "src.zip" } });
    assert.equal(created.status, 201);
    assert.equal(created.data.job.status, "queued_disabled");
    assert.equal(created.data.job.sourceKind, "archive");
    assert.equal(created.data.job.sourceSha256, sha);
    assert.equal(created.data.job.sourceName, "src.zip");
    assert.equal(created.data.job.sourceFormat, "zip");
    assert.equal(created.data.job.sourceSizeBytes, ZIP_BYTES.length);
    assert.equal(created.data.job.hasArchive, true);
    assert.ok(!JSON.stringify(created.data).includes("audit-source/"));
    const job = db.jobs.get(created.data.job.id);
    assert.equal(job.source_url, `/api/audit/source/${job.id}`);
    assert.equal(job.source_r2_key,
      `audit-source/g1/${job.id}/${sha}-src.zip`);
    assert.deepEqual([...(r2Objects.get(job.source_r2_key) ?? [])],
      [...ZIP_BYTES]);

    // Both/neither/invalid/no-R2 are honest errors, creating nothing.
    assert.equal((await call("POST",
      "/api/developer/games/g1/audit/submit",
      { token: owner, env: { PACKAGES: r2 },
        body: { sourceUrl: SOURCE.sourceUrl,
          archiveBase64: b64(ZIP_BYTES) } })).status, 400);
    assert.equal((await call("POST",
      "/api/developer/games/g1/audit/submit",
      { token: owner, env: { PACKAGES: r2 },
        body: { archiveBase64: b64(new TextEncoder().encode("nope")),
          archiveName: "x.zip" } })).status, 400);
    assert.equal((await call("POST",
      "/api/developer/games/g1/audit/submit",
      { token: owner,
        body: { archiveBase64: b64(ZIP_BYTES), archiveName: "x.zip" } }))
      .status, 503); // no PACKAGES binding
    assert.equal(db.jobs.size, 1);

    // Idempotency-Key retry returns the original job, no re-upload.
    const first = await call("POST",
      "/api/developer/games/g1/audit/submit",
      { token: owner, env: { PACKAGES: r2 },
        headers: { "idempotency-key": "submit-key-1234" },
        body: { archiveBase64: b64(ZIP_BYTES), archiveName: "src.zip" } });
    const again = await call("POST",
      "/api/developer/games/g1/audit/submit",
      { token: owner, env: { PACKAGES: r2 },
        headers: { "idempotency-key": "submit-key-1234" },
        body: { archiveBase64: b64(ZIP_BYTES), archiveName: "src.zip" } });
    assert.equal(first.status, 201);
    assert.equal(again.status, 200);
    assert.equal(again.data.deduplicated, true);
    assert.equal(again.data.job.id, first.data.job.id);
    assert.equal(db.jobs.size, 2);
  });

test("archive submit enabled: dispatch gets token URL; download verifies",
  async () => {
    const { owner, call, callRaw, r2 } = await setup();
    const originalFetch = globalThis.fetch;
    const seen: any[] = [];
    try {
      globalThis.fetch = (async (url: string, init: any) => {
        seen.push({ url, init });
        return { ok: true, status: 204 };
      }) as any;
      const created = await call("POST",
        "/api/developer/games/g1/audit/submit",
        { token: owner, env: { ...ENABLED_ENV, PACKAGES: r2 },
          body: { archiveBase64: b64(ZIP_BYTES),
            archiveName: "src.zip" } });
      assert.equal(created.status, 201);
      assert.equal(created.data.dispatched, true);
      const inputs = JSON.parse(seen[0].init.body).inputs;
      assert.equal(inputs.callback_url,
        "https://api.test/api/audit/callback");
      const sourceUrl = new URL(inputs.source_url);
      assert.equal(sourceUrl.origin, "https://api.test");
      assert.equal(sourceUrl.pathname,
        `/api/audit/source/${created.data.job.id}`);
      assert.ok(sourceUrl.searchParams.get("token"));
      assert.ok(!inputs.source_url.includes("audit-source/g1"));
      assert.equal(inputs.audit_job_id, created.data.job.id);
      assert.equal(inputs.submission_id, created.data.job.submissionId);
      assert.ok(inputs.source_object_key.startsWith(
        `audit-source/g1/${created.data.job.id}/`));
      assert.equal(inputs.source_sha256,
        created.data.job.sourceSha256);
      assert.equal(inputs.policy_version, "1");
      assert.ok(!JSON.stringify(created.data)
        .includes(sourceUrl.searchParams.get("token") as string));

      const env = { ...ENABLED_ENV, PACKAGES: r2 };
      const dl = await callRaw("GET",
        `${sourceUrl.pathname}?token=${sourceUrl.searchParams.get("token")}`,
        { env });
      assert.equal(dl.status, 200);
      assert.equal(dl.headers.get("content-type"), "application/zip");
      assert.equal(dl.headers.get("x-content-sha256"),
        created.data.job.sourceSha256);
      assert.deepEqual([...new Uint8Array(await dl.arrayBuffer())],
        [...ZIP_BYTES]);
      assert.equal((await callRaw("GET",
        `${sourceUrl.pathname}?token=9999999999.${"0".repeat(64)}`,
        { env })).status, 401);
      assert.equal((await callRaw("GET", sourceUrl.pathname,
        { env })).status, 401);
      assert.equal((await callRaw("GET",
        `${sourceUrl.pathname}?token=${sourceUrl.searchParams.get("token")}`,
        { env: { PACKAGES: r2 } })).status, 503); // no secret configured
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

test("archive submit pre-0021: 503 and R2 orphan cleaned up", async () => {
  const { db, owner, call, r2, r2Objects } = await setup();
  db.setMissingExpanded(true);
  const res = await call("POST", "/api/developer/games/g1/audit/submit",
    { token: owner, env: { PACKAGES: r2 },
      body: { archiveBase64: b64(ZIP_BYTES), archiveName: "src.zip" } });
  assert.equal(res.status, 503);
  assert.ok(res.data.error.includes("0021"));
  assert.equal(db.jobs.size, 0);
  assert.equal(r2Objects.size, 0);
  // URL submits still work pre-0021.
  const urlJob = await call("POST",
    "/api/developer/games/g1/audit/submit",
    { token: owner, body: SOURCE });
  assert.equal(urlJob.status, 201);
  assert.equal(urlJob.data.job.sourceKind, "url");
});

test("submit body cap: archive-sized allowed, oversized 413", async () => {
  const { owner, call } = await setup();
  // 4MB declared body would 413 on other routes; submit cap is ~14MB.
  const okCap = await call("POST",
    "/api/developer/games/g1/audit/submit",
    { token: owner, body: SOURCE,
      headers: { "content-length": "4000000" } });
  assert.equal(okCap.status, 201);
  const tooBig = await call("POST",
    "/api/developer/games/g1/audit/submit",
    { token: owner, body: SOURCE,
      headers: { "content-length": "20000000" } });
  assert.equal(tooBig.status, 413);
});

test("HMAC callback: expanded rows, replay duplicate, nonce 409",
  async () => {
    const { db, owner, call } = await setup();
    const created = await call("POST",
      "/api/developer/games/g1/audit/submit",
      { token: owner, body: SOURCE });
    const jobId = created.data.job.id;
    const payload = {
      jobId, status: "completed", verdict: "FAIL",
      summary: "1 high finding",
      findings: [{ tool: "cppcheck", rule_id: "nullPtr",
        severity: "high", title: "Null deref",
        file_path: "src/a.cpp", start_line: 12, fingerprint: "fp1" }],
      tools: [{ name: "cppcheck", status: "completed", exit_code: 0,
        version: "2.13", finding_count: 1 },
        { name: "gitleaks", status: "skipped", reason: "not installed" }],
      artifacts: [{ name: "report.json", kind: "report",
        sha256: "b".repeat(64), size_bytes: 42 }],
      reportMarkdown: "# Audit",
    };
    const raw = JSON.stringify(payload);
    const ts = String(Math.floor(Date.now() / 1000));
    const headers = {
      "x-auditor-signature": await signAuditorCallback("cb-secret", ts, raw),
      "x-auditor-timestamp": ts,
      "x-auditor-nonce": "nonce-12345678",
      "x-auditor-idempotency-key": "callback-key-1234",
    };
    const done = await call("POST", "/api/audit/callback",
      { rawBody: raw, headers, env: ENABLED_ENV });
    assert.equal(done.status, 200);
    assert.equal(done.data.authMethod, "hmac");
    assert.equal(done.data.verdict, "FAIL");
    assert.equal(db.callbacks.length, 1);
    assert.equal(db.callbacks[0].auth_method, "hmac");
    assert.equal(db.callbacks[0].nonce, "nonce-12345678");
    assert.equal(db.findingRows.length, 1);
    assert.equal(db.findingRows[0].severity, "high");
    assert.equal(db.findingRows[0].file_path, "src/a.cpp");
    assert.equal(db.toolRows.length, 2);
    assert.equal(db.toolRows[1].status, "skipped");
    assert.equal(db.artifactRows.length, 1);
    assert.equal(db.artifactRows[0].name, "report.json");
    assert.equal(db.notifications.length, 1);

    // Exact replay: duplicate no-op, rows/notification unchanged.
    const replay = await call("POST", "/api/audit/callback",
      { rawBody: raw, headers, env: ENABLED_ENV });
    assert.equal(replay.status, 200);
    assert.equal(replay.data.duplicate, true);
    assert.equal(db.findingRows.length, 1);
    assert.equal(db.notifications.length, 1);

    // Same nonce, different (validly signed) body: 409.
    const raw2 = JSON.stringify({ ...payload, summary: "changed" });
    const ts2 = String(Math.floor(Date.now() / 1000));
    const conflict = await call("POST", "/api/audit/callback",
      { rawBody: raw2, env: ENABLED_ENV, headers: {
        "x-auditor-signature":
          await signAuditorCallback("cb-secret", ts2, raw2),
        "x-auditor-timestamp": ts2,
        "x-auditor-nonce": "nonce-12345678" } });
    assert.equal(conflict.status, 409);

    // Stale timestamp and bad signature (even with legacy header): 401.
    const staleTs = String(Math.floor(Date.now() / 1000) - 3600);
    assert.equal((await call("POST", "/api/audit/callback",
      { rawBody: raw, env: ENABLED_ENV, headers: {
        "x-auditor-signature":
          await signAuditorCallback("cb-secret", staleTs, raw),
        "x-auditor-timestamp": staleTs } })).status, 401);
    assert.equal((await call("POST", "/api/audit/callback",
      { rawBody: raw, env: ENABLED_ENV, headers: {
        "x-auditor-signature": `sha256=${"0".repeat(64)}`,
        "x-auditor-timestamp": ts,
        "x-auditor-secret": "cb-secret" } })).status, 401);

    // A newer callback replaces expanded rows wholesale.
    const raw3 = JSON.stringify({ ...payload, summary: "clean now",
      verdict: "PASS", findings: [], artifacts: [] });
    const ts3 = String(Math.floor(Date.now() / 1000));
    const updated = await call("POST", "/api/audit/callback",
      { rawBody: raw3, env: ENABLED_ENV, headers: {
        "x-auditor-signature":
          await signAuditorCallback("cb-secret", ts3, raw3),
        "x-auditor-timestamp": ts3,
        "x-auditor-nonce": "nonce-87654321" } });
    assert.equal(updated.status, 200);
    assert.equal(db.findingRows.length, 0);
    assert.equal(db.artifactRows.length, 0);
    assert.equal(db.toolRows.length, 2);
    assert.equal(db.notifications.length, 1); // already completed
  });

test("callback pre-0021: legacy still works, expanded rows skipped",
  async () => {
    const { db, owner, call } = await setup();
    const created = await call("POST",
      "/api/developer/games/g1/audit/submit",
      { token: owner, body: SOURCE });
    db.setMissingExpanded(true);
    const done = await call("POST", "/api/audit/callback",
      { body: { jobId: created.data.job.id, status: "completed",
          findings: [{ title: "x" }], tools: ["cppcheck"] },
        headers: { "x-auditor-secret": "cb-secret" },
        env: ENABLED_ENV });
    assert.equal(done.status, 200);
    assert.equal(done.data.authMethod, "legacy");
    assert.equal(db.reports.size, 1);
    assert.equal(db.findingRows.length, 0);
  });

// ---------------------------------------------------------------------------
// GitHub App auth, dispatch retry/categories, detailed statuses
// ---------------------------------------------------------------------------

async function testRsaKeyPem(): Promise<{ pem: string;
  publicKey: CryptoKey }> {
  const pair = await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true, ["sign", "verify"]);
  const der = new Uint8Array(
    await crypto.subtle.exportKey("pkcs8", pair.privateKey));
  let bin = "";
  for (const b of der) bin += String.fromCharCode(b);
  const b64 = btoa(bin).replace(/(.{64})/g, "$1\n");
  return { pem: `-----BEGIN PRIVATE KEY-----\n${b64}\n`
    + "-----END PRIVATE KEY-----", publicKey: pair.publicKey };
}

test("config: GitHub App trio preferred, partial App disables", async () => {
  const { pem } = await testRsaKeyPem();
  const appEnv = { GITHUB_AUDITOR_APP_ID: "12345",
    GITHUB_AUDITOR_INSTALLATION_ID: "67890",
    GITHUB_AUDITOR_APP_PRIVATE_KEY: pem,
    AUDITOR_CALLBACK_SECRET: "cb-secret" };
  assert.deepEqual(resolveAuditorConfig(appEnv),
    { enabled: true, reason: "enabled", authMethod: "github_app" });
  // App wins over a legacy token when both are present.
  assert.equal(resolveAuditorConfig(
    { ...appEnv, GITHUB_AUDITOR_TOKEN: "tok" }).authMethod, "github_app");
  // Partial App config disables even with a legacy token present.
  const partial = resolveAuditorConfig(
    { GITHUB_AUDITOR_APP_ID: "12345", GITHUB_AUDITOR_TOKEN: "tok",
      AUDITOR_CALLBACK_SECRET: "cb-secret" });
  assert.equal(partial.enabled, false);
  assert.ok(partial.reason.includes("GITHUB_AUDITOR_INSTALLATION_ID"));
  assert.ok(!partial.reason.includes("tok"));
  assert.equal(resolveAuditorConfig(
    { ...appEnv, GITHUB_AUDITOR_APP_ID: "not-numeric" }).enabled, false);
  assert.ok(AUDITOR_ENV_VARS.includes("GITHUB_AUDITOR_APP_PRIVATE_KEY"));
  assert.ok(AUDITOR_ENV_VARS.includes("AUDITOR_POLICY_VERSION"));
});

test("GitHub App JWT: RS256, iss/iat/exp, verifiable signature", async () => {
  const { pem, publicKey } = await testRsaKeyPem();
  const env = { GITHUB_AUDITOR_APP_ID: "12345",
    GITHUB_AUDITOR_INSTALLATION_ID: "67890",
    GITHUB_AUDITOR_APP_PRIVATE_KEY: pem.replace(/\n/g, "\\n") };
  const now = 1_800_000_000_000;
  const made = await createAuditorAppJwt(env, now);
  assert.equal(made.ok, true);
  if (!made.ok) return;
  const [header, payload, signature] = made.jwt.split(".");
  const decode = (part: string) => JSON.parse(new TextDecoder().decode(
    Uint8Array.from(atob(part.replace(/-/g, "+").replace(/_/g, "/")),
      (c) => c.charCodeAt(0))));
  assert.deepEqual(decode(header), { alg: "RS256", typ: "JWT" });
  assert.deepEqual(decode(payload), { iat: now / 1000 - 60,
    exp: now / 1000 + 540, iss: "12345" });
  const sigBytes = Uint8Array.from(
    atob(signature.replace(/-/g, "+").replace(/_/g, "/")),
    (c) => c.charCodeAt(0));
  assert.equal(await crypto.subtle.verify("RSASSA-PKCS1-v1_5",
    publicKey, sigBytes as BufferSource,
    new TextEncoder().encode(`${header}.${payload}`) as BufferSource),
    true);
  // Bad key material fails honestly, without echoing it.
  const bad = await createAuditorAppJwt(
    { ...env, GITHUB_AUDITOR_APP_PRIVATE_KEY: "not a key" }, now);
  assert.equal(bad.ok, false);
  // PKCS#1 wrapping produces a SEQUENCE with rsaEncryption OID.
  const wrapped = pkcs1ToPkcs8Der(new Uint8Array([0x30, 0x03, 1, 2, 3]));
  assert.equal(wrapped[0], 0x30);
  assert.ok([...wrapped].join(",").includes("42,134,72,134,247,13,1,1,1"));
  const parsed = parseAuditorAppPrivateKey(
    "-----BEGIN RSA PRIVATE KEY-----\nMAID\n"
    + "-----END RSA PRIVATE KEY-----");
  assert.equal(parsed.ok, true);
});

test("installation token: exchanged once, cached, scoped, refresh on 401",
  async () => {
    const { pem } = await testRsaKeyPem();
    const env = { GITHUB_AUDITOR_APP_ID: "12345",
      GITHUB_AUDITOR_INSTALLATION_ID: "67890",
      GITHUB_AUDITOR_APP_PRIVATE_KEY: pem,
      AUDITOR_CALLBACK_SECRET: "cb-secret" };
    clearAuditorInstallationTokenCache();
    const calls: { url: string; init: any }[] = [];
    let dispatchStatus = 204;
    const fake = async (url: string, init: any) => {
      calls.push({ url, init });
      if (url.includes("/access_tokens")) {
        return { ok: true, status: 201, json: async () => ({
          token: `inst-token-${calls.length}`,
          expires_at: new Date(Date.now() + 3600_000).toISOString(),
        }) };
      }
      return { ok: dispatchStatus < 300, status: dispatchStatus };
    };
    const first = await dispatchAuditJob(env, DISPATCH_INPUT, fake as any,
      { sleep: async () => {} });
    assert.equal(first.ok, true);
    if (first.ok) assert.equal(first.authMethod, "github_app");
    const exchange = calls.find((c) => c.url.includes("/access_tokens"));
    assert.ok(exchange?.url.includes("/app/installations/67890/"));
    assert.deepEqual(JSON.parse(exchange?.init.body),
      { repositories: ["GameVerse-Auditor"],
        permissions: { actions: "write" } });
    assert.match(exchange?.init.headers.authorization,
      /^Bearer [\w-]+\.[\w-]+\.[\w-]+$/); // the App JWT
    const dispatch = calls.find((c) => c.url.includes("/dispatches"));
    assert.match(dispatch?.init.headers.authorization,
      /^Bearer inst-token-/);

    // Second dispatch reuses the cached installation token.
    calls.length = 0;
    assert.equal((await dispatchAuditJob(env, DISPATCH_INPUT, fake as any,
      { sleep: async () => {} })).ok, true);
    assert.equal(calls.filter((c) => c.url.includes("/access_tokens"))
      .length, 0);

    // A 401 clears the cache and retries with a fresh token.
    dispatchStatus = 401;
    const denied = await dispatchAuditJob(env, DISPATCH_INPUT,
      fake as any, { sleep: async () => {} });
    assert.equal(denied.ok, false);
    if (!denied.ok) {
      assert.equal(denied.category, "auth");
      assert.equal(denied.attempts, 2);
    }
    assert.ok(calls.some((c) => c.url.includes("/access_tokens")));

    // Direct token API reports cache hits.
    const direct = await getAuditorInstallationToken(env, fake as any);
    assert.equal(direct.ok && direct.cached, true);
    clearAuditorInstallationTokenCache();
  });

test("dispatch retry: 5xx/network retry, categories classified", async () => {
  const noSleep = { sleep: async () => {} };
  let n = 0;
  const flaky = async () => {
    n++;
    return n < 3 ? { ok: false, status: 502 } : { ok: true, status: 204 };
  };
  const recovered = await dispatchAuditJob(
    ENABLED_ENV, DISPATCH_INPUT, flaky as any, noSleep);
  assert.deepEqual(recovered, { ok: true, status: 204, attempts: 3,
    authMethod: "token" });

  n = 0;
  const down = async () => { n++; throw new Error("boom gh-token"); };
  const failed = await dispatchAuditJob(
    ENABLED_ENV, DISPATCH_INPUT, down as any, noSleep);
  assert.equal(failed.ok, false);
  if (!failed.ok) {
    assert.equal(failed.category, "network");
    assert.equal(failed.retryable, true);
    assert.equal(failed.attempts, 3);
    assert.ok(!failed.reason.includes("gh-token"));
  }
  // 422 validation is not retried.
  n = 0;
  const invalid = async () => { n++; return { ok: false, status: 422 }; };
  const rejected = await dispatchAuditJob(
    ENABLED_ENV, DISPATCH_INPUT, invalid as any, noSleep);
  assert.equal(n, 1);
  if (!rejected.ok) assert.equal(rejected.category, "validation");

  assert.deepEqual(classifyAuditorDispatchError(429),
    { category: "rate_limited", retryable: true });
  assert.deepEqual(classifyAuditorDispatchError(404),
    { category: "not_found", retryable: false });
  assert.deepEqual(classifyAuditorDispatchError(500),
    { category: "github_server", retryable: true });
  assert.deepEqual(classifyAuditorDispatchError(null),
    { category: "network", retryable: true });
});

test("detailed statuses: list + callback mapping to coarse status", () => {
  for (const status of ["queued", "dispatching", "dispatched",
    "downloading", "extracting", "scanning", "building", "reporting",
    "completed", "failed", "cancelled", "timed_out", "incomplete"]) {
    assert.ok((AUDITOR_DETAILED_STATUSES as readonly string[])
      .includes(status), status);
  }
  const scanning = normalizeAuditCallback(
    { jobId: "j", status: "scanning" });
  assert.equal(scanning.ok && scanning.value.status, "running");
  assert.equal(scanning.ok && scanning.value.statusDetail, "scanning");
  const cancelled = normalizeAuditCallback(
    { jobId: "j", status: "cancelled" });
  assert.equal(cancelled.ok && cancelled.value.status, "failed");
  assert.equal(cancelled.ok && cancelled.value.statusDetail, "cancelled");
  const incomplete = normalizeAuditCallback(
    { jobId: "j", status: "incomplete", verdict: "INCOMPLETE" });
  assert.equal(incomplete.ok && incomplete.value.status, "completed");
  assert.equal(incomplete.ok && incomplete.value.statusDetail,
    "incomplete");
});
