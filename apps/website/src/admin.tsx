// GameVerse Admin — standalone webpage (admin.html), separate from the
// public website SPA. Own login gate: a valid session whose account has
// isAdmin is required; everyone else gets a login form or access-denied.
import React, { useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  api, economyApi, getToken, ApiError,
  type ApiAdminStats, type ApiAdminUser, type ApiGame, type ApiUser,
  type AdminOverview, type LooseRow,
  type ApiSecurityEvent, type ApiSecurityRetention, type ApiSecurityRisk,
  type ApiPublishReview, type ApiAuditReport,
} from "./api";
import "./admin.css";

/* ---------------------------------------------------------------- helpers */

/** Friendly message; a 404 means the backend route is not live yet. */
function errMsg(e: unknown, what = "That feature"): string {
  const err = e as ApiError;
  if (err?.status === 404)
    return `${what} isn't available yet — the server endpoint isn't live. Please try again later.`;
  if (err?.status === 403)
    return `${what} was refused — this account doesn't have admin access on the server.`;
  return err?.message ?? "Something went wrong. Please try again.";
}
const truthy = (v: unknown) => v === true || v === 1 || v === "1";
const fmtNum = (v: number | undefined | null) =>
  v == null || Number.isNaN(v) ? "—" : v.toLocaleString();
const fmtMinor = (minor: number) => (minor / 100).toFixed(2);
const fmtDateTime = (v?: string | null) => {
  if (!v) return "";
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? String(v)
    : d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
};
function looseText(row: LooseRow, keys: string[]): string {
  return keys.map((k) => row[k]).filter((v) => v != null && v !== "")
    .map(String).join(" · ");
}

type Section = "dashboard" | "users" | "games" | "reviews" | "reports" | "audit" | "economy" | "security";
const SECTIONS: Array<{ id: Section; label: string; icon: string }> = [
  { id: "dashboard", label: "Dashboard", icon: "M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z" },
  { id: "users", label: "Users", icon: "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM22 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8" },
  { id: "games", label: "Games moderation", icon: "M6 12h4M8 10v4M15 13h.01M18 11h.01M17.3 5H6.7a4.7 4.7 0 0 0-4.6 5.6l1 5A3 3 0 0 0 6 18c.8 0 1.5-.3 2-.9L9.4 15h5.2l1.4 2.1c.5.6 1.2.9 2 .9a3 3 0 0 0 2.9-2.4l1-5A4.7 4.7 0 0 0 17.3 5z" },
  { id: "reviews", label: "Publish approvals", icon: "M9 12l2 2 4-4m5 2a9 9 0 1 1-18 0 9 9 0 0 1 18 0z" },
  { id: "reports", label: "Reports", icon: "M4 22V4c4-2 8 2 12 0v10c-4 2-8-2-12 0" },
  { id: "audit", label: "Audit log", icon: "M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01" },
  { id: "economy", label: "Economy", icon: "M12 2v20M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6" },
  { id: "security", label: "Security", icon: "M12 22s8-3.6 8-10V5l-8-3-8 3v7c0 6.4 8 10 8 10zM9 11.5l2 2 4-4.5" },
];
const sectionFromHash = (): Section => {
  const h = window.location.hash.replace("#", "") as Section;
  return SECTIONS.some((s) => s.id === h) ? h : "dashboard";
};

function Icon({ d }: { d: string }) {
  return (
    <svg className="adm-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}

function SectionHead({ title, sub, onRefresh, refreshing }: {
  title: string; sub: string; onRefresh?: () => void; refreshing?: boolean;
}) {
  return (
    <div className="adm-head">
      <div><h1>{title}</h1><p className="adm-muted">{sub}</p></div>
      {onRefresh && (
        <button className="adm-btn ghost" onClick={onRefresh} disabled={refreshing}>
          {refreshing ? "Refreshing…" : "Refresh"}
        </button>
      )}
    </div>
  );
}
const Loading = ({ what }: { what: string }) =>
  <p className="adm-muted" aria-busy="true">Loading {what}…</p>;
const ErrorBox = ({ msg, onRetry }: { msg: string; onRetry?: () => void }) => (
  <div className="adm-banner error" role="alert">
    <span>{msg}</span>
    {onRetry && <button className="adm-btn small ghost" onClick={onRetry}>Retry</button>}
  </div>
);
const Notice = ({ msg }: { msg: string }) =>
  msg ? <p className="adm-banner ok" role="status">{msg}</p> : null;
const Empty = ({ children }: { children: React.ReactNode }) =>
  <div className="adm-empty">{children}</div>;

/* ---------------------------------------------------------------- sections */

function Dashboard({ go }: { go: (s: Section) => void }) {
  const [stats, setStats] = useState<ApiAdminStats | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const load = useCallback(() => {
    setLoading(true);
    api.adminStats()
      .then((r) => { setStats(r.stats); setError(""); })
      .catch((e) => setError(errMsg(e, "Admin stats")))
      .finally(() => setLoading(false));
  }, []);
  useEffect(load, [load]);

  const cards: Array<{ label: string; value?: number; alert?: boolean; to?: Section }> =
    stats ? [
      { label: "Users", value: stats.users, to: "users" },
      { label: "Developers", value: stats.developers, to: "users" },
      { label: "Published games", value: stats.publishedGames, to: "games" },
      { label: "Draft games", value: stats.draftGames },
      { label: "Open reports", value: stats.openReports, alert: stats.openReports > 0, to: "reports" },
      { label: "Open tickets", value: stats.openTickets, alert: stats.openTickets > 0 },
    ] : [];
  return (
    <>
      <SectionHead title="Dashboard" sub="Platform overview at a glance."
        onRefresh={load} refreshing={loading} />
      {error && <ErrorBox msg={error} onRetry={load} />}
      {loading && !stats && !error && (
        <div className="adm-cards" aria-busy="true">
          {Array.from({ length: 6 }).map((_, i) =>
            <div className="adm-card adm-skel" key={i} />)}
        </div>
      )}
      {stats && (
        <div className="adm-cards">
          {cards.map((c) => (
            <article className={`adm-card${c.alert ? " alert" : ""}`} key={c.label}>
              <p className="adm-stat">{fmtNum(c.value)}</p>
              <p className="adm-muted">{c.label}</p>
              {c.to && (
                <button className="adm-link" onClick={() => go(c.to!)}>
                  Open {SECTIONS.find((s) => s.id === c.to)?.label} →
                </button>
              )}
            </article>
          ))}
        </div>
      )}
      {!loading && !stats && !error && <Empty>No stats returned by the server.</Empty>}
    </>
  );
}

function Users({ currentUserId }: { currentUserId: string }) {
  const [search, setSearch] = useState("");
  const [users, setUsers] = useState<ApiAdminUser[] | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState("");
  const load = useCallback((q: string) => {
    setLoading(true);
    api.adminUsers(q)
      .then((r) => { setUsers(r.users); setError(""); })
      .catch((e) => setError(errMsg(e, "Admin user list")))
      .finally(() => setLoading(false));
  }, []);
  useEffect(() => load(""), [load]);

  const isSuspended = (u: ApiAdminUser) =>
    u.status === "suspended" || truthy(u.suspended) || Boolean(u.suspended_at);
  const toggle = async (u: ApiAdminUser) => {
    const suspended = isSuspended(u);
    if (!suspended && !window.confirm(
      `Suspend ${u.username}? They will lose access until restored.`)) return;
    setNotice(""); setError(""); setBusyId(u.id);
    try {
      await api.adminSuspendUser(u.id, !suspended);
      setNotice(`${u.username} ${suspended ? "restored" : "suspended"}.`);
      load(search);
    } catch (e) { setError(errMsg(e, "User moderation")); }
    finally { setBusyId(""); }
  };
  return (
    <>
      <SectionHead title="Users" sub="Search accounts and suspend or restore access."
        onRefresh={() => load(search)} refreshing={loading} />
      <Notice msg={notice} />
      <form className="adm-toolbar"
        onSubmit={(e) => { e.preventDefault(); load(search); }}>
        <input type="search" aria-label="Search users"
          placeholder="Search username or email…" value={search}
          onChange={(e) => setSearch(e.target.value)} />
        <button className="adm-btn" type="submit" disabled={loading}>Search</button>
        {search && (
          <button className="adm-btn ghost" type="button"
            onClick={() => { setSearch(""); load(""); }}>Clear</button>
        )}
      </form>
      {error && <ErrorBox msg={error} onRetry={() => load(search)} />}
      {loading && users === null && !error && <Loading what="users" />}
      {users?.length === 0 && !loading && <Empty>No users found.</Empty>}
      <div className="adm-rows">
        {users?.map((u) => (
          <div className="adm-row" key={u.id}>
            <div className="adm-row-main">
              <p><strong>{u.username}</strong>
                {truthy(u.is_admin) && <span className="adm-badge accent">admin</span>}
                {truthy(u.developer_enabled) && <span className="adm-badge">developer</span>}
                {isSuspended(u) && <span className="adm-badge danger">suspended</span>}
                {u.id === currentUserId && <span className="adm-badge">you</span>}
              </p>
              <p className="adm-muted adm-small">{u.email}
                {typeof u.created_at === "string" && u.created_at
                  ? ` · joined ${fmtDateTime(u.created_at)}` : ""}</p>
              <p className="adm-mono adm-small adm-muted">{u.id}</p>
            </div>
            <button
              className={`adm-btn small ${isSuspended(u) ? "" : "danger"}`}
              disabled={busyId === u.id || u.id === currentUserId}
              title={u.id === currentUserId ? "You cannot suspend your own account" : undefined}
              onClick={() => toggle(u)}>
              {busyId === u.id ? "Working…" : isSuspended(u) ? "Restore" : "Suspend"}
            </button>
          </div>
        ))}
      </div>
    </>
  );
}

function Games() {
  const [games, setGames] = useState<ApiGame[] | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState("");
  const [restoreId, setRestoreId] = useState("");
  const [restoring, setRestoring] = useState(false);
  // Status after a moderation action in this session (a suspended game
  // drops out of the published list on the next reload).
  const [statusOverride, setStatusOverride] = useState<Record<string, string>>({});
  const load = useCallback(() => {
    setLoading(true);
    api.games()
      .then((r) => { setGames(r.games); setError(""); })
      .catch((e) => setError(errMsg(e, "Loading games")))
      .finally(() => setLoading(false));
  }, []);
  useEffect(load, [load]);

  const moderate = async (g: ApiGame, action: "suspend" | "restore") => {
    if (action === "suspend" && !window.confirm(
      `Suspend “${g.title}”? It will be removed from the published catalogue.`)) return;
    setNotice(""); setError(""); setBusyId(g.id);
    try {
      await api.adminModerateGame(g.id, action);
      setStatusOverride((s) => ({
        ...s, [g.id]: action === "suspend" ? "suspended" : "published",
      }));
      setNotice(`“${g.title}” ${action === "suspend" ? "suspended" : "restored"}.`);
    } catch (e) { setError(errMsg(e, "Game moderation")); }
    finally { setBusyId(""); }
  };
  const restoreById = async (e: React.FormEvent) => {
    e.preventDefault();
    const id = restoreId.trim();
    if (!id) return;
    setNotice(""); setError(""); setRestoring(true);
    try {
      await api.adminModerateGame(id, "restore");
      setStatusOverride((s) => ({ ...s, [id]: "published" }));
      setNotice(`Game ${id} restored.`);
      setRestoreId("");
      load();
    } catch (err) { setError(errMsg(err, "Restoring that game")); }
    finally { setRestoring(false); }
  };
  const copyId = async (id: string) => {
    try { await navigator.clipboard.writeText(id); setNotice(`Copied game ID ${id}.`); }
    catch { setNotice(`Game ID: ${id}`); }
  };
  return (
    <>
      <SectionHead title="Games moderation"
        sub="Published games from the catalogue. Suspended games leave this list — restore them by ID below."
        onRefresh={load} refreshing={loading} />
      <Notice msg={notice} />
      {error && <ErrorBox msg={error} onRetry={load} />}
      <form className="adm-toolbar" onSubmit={restoreById}>
        <input aria-label="Game ID to restore" placeholder="Game ID to restore…"
          value={restoreId} onChange={(e) => setRestoreId(e.target.value)} />
        <button className="adm-btn" type="submit" disabled={restoring || !restoreId.trim()}>
          {restoring ? "Restoring…" : "Restore by ID"}
        </button>
      </form>
      {loading && games === null && !error && <Loading what="published games" />}
      {games?.length === 0 && !loading && <Empty>No published games.</Empty>}
      <div className="adm-rows">
        {games?.map((g) => {
          const status = statusOverride[g.id] ?? g.status;
          return (
            <div className="adm-row" key={g.id}>
              <div className="adm-row-main">
                <p><strong>{g.title}</strong>
                  <span className={`adm-badge${status === "suspended" ? " danger" : " ok"}`}>
                    {status}</span></p>
                <p className="adm-muted adm-small">
                  {g.developer_username ? `by ${g.developer_username} · ` : ""}
                  {g.category} · {fmtNum(g.play_count)} plays
                  {g.current_version ? ` · v${g.current_version}` : ""}
                  {` · max ${fmtNum(g.max_players)} players`}</p>
                <p className="adm-mono adm-small adm-muted">{g.id}{" "}
                  <button className="adm-link" onClick={() => copyId(g.id)}>copy</button></p>
              </div>
              {status === "suspended"
                ? <button className="adm-btn small" disabled={busyId === g.id}
                    onClick={() => moderate(g, "restore")}>
                    {busyId === g.id ? "Working…" : "Restore"}</button>
                : <button className="adm-btn small danger" disabled={busyId === g.id}
                    onClick={() => moderate(g, "suspend")}>
                    {busyId === g.id ? "Working…" : "Suspend"}</button>}
            </div>
          );
        })}
      </div>
    </>
  );
}

function Reports() {
  const [reports, setReports] = useState<LooseRow[] | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState("");
  const [showResolved, setShowResolved] = useState(false);
  const load = useCallback(() => {
    setLoading(true);
    api.adminReports()
      .then((r) => { setReports(r.reports); setError(""); })
      .catch((e) => setError(errMsg(e, "Admin reports")))
      .finally(() => setLoading(false));
  }, []);
  useEffect(load, [load]);

  const isOpen = (r: LooseRow) => r.status !== "resolved" && r.status !== "closed";
  const visible = reports?.filter((r) => showResolved || isOpen(r)) ?? null;
  const resolve = async (r: LooseRow) => {
    const id = String(r.id);
    setNotice(""); setError(""); setBusyId(id);
    try {
      await api.adminResolveReport(id);
      setNotice("Report resolved.");
      load();
    } catch (e) { setError(errMsg(e, "Resolving reports")); }
    finally { setBusyId(""); }
  };
  return (
    <>
      <SectionHead title="Reports" sub="Player reports against published games."
        onRefresh={load} refreshing={loading} />
      <Notice msg={notice} />
      <label className="adm-check">
        <input type="checkbox" checked={showResolved}
          onChange={(e) => setShowResolved(e.target.checked)} />
        Show resolved / closed reports
      </label>
      {error && <ErrorBox msg={error} onRetry={load} />}
      {loading && reports === null && !error && <Loading what="reports" />}
      {visible?.length === 0 && !loading && (
        <Empty>{showResolved ? "No reports." : "No open reports."}</Empty>
      )}
      <div className="adm-rows">
        {visible?.map((r) => (
          <div className="adm-row" key={String(r.id)}>
            <div className="adm-row-main">
              <p><strong>{String(r.reason ?? "Report")}</strong>
                <span className={`adm-badge${isOpen(r) ? " danger" : " ok"}`}>
                  {String(r.status ?? "open")}</span></p>
              <p className="adm-muted adm-small">
                {looseText(r, ["game_title", "game_id", "reporter_username",
                  "reported_username", "target_type", "target_id"])}</p>
              {typeof r.details === "string" && r.details &&
                <p className="adm-small adm-prewrap">{r.details}</p>}
              <p className="adm-muted adm-small">
                {typeof r.created_at === "string" ? fmtDateTime(r.created_at) : ""}
                {" "}<span className="adm-mono">{String(r.id)}</span></p>
            </div>
            {isOpen(r) && (
              <button className="adm-btn small" disabled={busyId === String(r.id)}
                onClick={() => resolve(r)}>
                {busyId === String(r.id) ? "Working…" : "Resolve"}
              </button>
            )}
          </div>
        ))}
      </div>
    </>
  );
}

function PublishReviews() {
  const [reviews, setReviews] = useState<ApiPublishReview[] | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState("");
  const [showDecided, setShowDecided] = useState(false);
  const [unavailable, setUnavailable] = useState("");
  const [detail, setDetail] = useState<Record<string, ApiAuditReport | null>>({});
  const [notes, setNotes] = useState<Record<string, string>>({});
  const load = useCallback(() => {
    setLoading(true);
    api.adminPublishReviews(showDecided ? "all" : "pending")
      .then((r) => { setReviews(r.reviews); setError("");
        setUnavailable(r.unavailable ? (r.error ?? "Publish gate unavailable.") : ""); })
      .catch((e) => setError(errMsg(e, "Publish approvals")))
      .finally(() => setLoading(false));
  }, [showDecided]);
  useEffect(load, [load]);
  const decide = async (r: ApiPublishReview, action: "approve" | "reject") => {
    const label = `${r.gameTitle ?? r.gameId} v${r.version ?? ""}`;
    if (!window.confirm(action === "approve"
      ? `Approve and publish ${label} for players?`
      : `Reject ${label}? It stays unpublished.`)) return;
    setNotice(""); setError(""); setBusyId(r.id);
    try {
      if (action === "approve") await api.adminApprovePublish(r.id, notes[r.id] ?? "");
      else await api.adminRejectPublish(r.id, notes[r.id] ?? "");
      setNotice(action === "approve"
        ? `${label} approved and published.` : `${label} rejected.`);
      load();
    } catch (e) { setError(errMsg(e, "Publish decision")); }
    finally { setBusyId(""); }
  };
  const toggleDetail = async (r: ApiPublishReview) => {
    if (r.id in detail) {
      setDetail((d) => { const next = { ...d }; delete next[r.id]; return next; });
      return;
    }
    try {
      const d = await api.adminPublishReview(r.id);
      setDetail((prev) => ({ ...prev, [r.id]: d.report ?? null }));
    } catch (e) { setError(errMsg(e, "Audit report")); }
  };
  return (
    <>
      <SectionHead title="Publish approvals"
        sub="New versions publish only after a bound PASS source audit and your approval here."
        onRefresh={load} refreshing={loading} />
      <Notice msg={notice} />
      {unavailable && <p className="adm-banner error" role="status">{unavailable}</p>}
      <label className="adm-check">
        <input type="checkbox" checked={showDecided}
          onChange={(e) => setShowDecided(e.target.checked)} />
        Show approved / rejected too
      </label>
      {error && <ErrorBox msg={error} onRetry={load} />}
      {loading && reviews === null && !error && <Loading what="publish approvals" />}
      {reviews?.length === 0 && !loading && (
        <Empty>{showDecided ? "No publish reviews." : "No versions waiting for approval."}</Empty>
      )}
      <div className="adm-rows">
        {reviews?.map((r) => {
          const report = detail[r.id];
          const findings = Array.isArray(report?.findings) ? report.findings : [];
          return (
            <div className="adm-row" key={r.id}>
              <div className="adm-row-main">
                <p><strong>{r.gameTitle ?? r.gameId}</strong>
                  {r.version ? ` v${r.version}` : ""}
                  <span className={`adm-badge${r.status === "approved" ? " ok" : r.status === "rejected" ? " danger" : ""}`}>
                    {r.status}</span>
                  <span className={`adm-badge${r.auditVerdict === "PASS" ? " ok" : " danger"}`}>
                    audit {r.auditVerdict ?? r.auditStatus ?? "unknown"}</span></p>
                <p className="adm-muted adm-small">
                  by {r.developerUsername ?? r.developerId}
                  {r.requestedAt ? ` · requested ${fmtDateTime(r.requestedAt)}` : ""}
                  {r.decidedAt ? ` · decided ${fmtDateTime(r.decidedAt)}` : ""}</p>
                {r.auditSummary && <p className="adm-small adm-prewrap">{r.auditSummary}</p>}
                {r.decisionNote && <p className="adm-small">Note: {r.decisionNote}</p>}
                <p className="adm-mono adm-small adm-muted">
                  review {r.id} · version {r.versionId}
                  {r.auditJobId ? ` · audit ${r.auditJobId}` : ""}</p>
                {r.id in detail && (
                  report ? (
                    <div className="adm-small">
                      <p>Verdict: <strong>{report.verdict ?? "—"}</strong>
                        {" · "}{findings.length} finding(s)</p>
                      {typeof report.summary === "string" && report.summary &&
                        <p className="adm-prewrap">{report.summary}</p>}
                      {report.reportMarkdown &&
                        <pre className="adm-prewrap">{report.reportMarkdown}</pre>}
                    </div>
                  ) : <p className="adm-muted adm-small">No audit report attached.</p>
                )}
                {r.status === "pending" && (
                  <input aria-label={`Decision note for ${r.gameTitle ?? r.gameId}`}
                    placeholder="Decision note (shown to developer)…"
                    value={notes[r.id] ?? ""}
                    onChange={(e) => setNotes((n) => ({ ...n, [r.id]: e.target.value }))} />
                )}
              </div>
              <div>
                <button className="adm-btn small ghost" onClick={() => toggleDetail(r)}>
                  {r.id in detail ? "Hide report" : "Audit report"}</button>
                {r.status === "pending" && (<>
                  <button className="adm-btn small" disabled={busyId === r.id}
                    onClick={() => decide(r, "approve")}>
                    {busyId === r.id ? "Working…" : "Approve + publish"}</button>
                  <button className="adm-btn small danger" disabled={busyId === r.id}
                    onClick={() => decide(r, "reject")}>Reject</button>
                </>)}
              </div>
            </div>
          );
        })}
      </div>
    </>
  );
}

function Audit() {
  const [logs, setLogs] = useState<LooseRow[] | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const load = useCallback(() => {
    setLoading(true);
    api.adminAudit()
      .then((r) => { setLogs(r.logs); setError(""); })
      .catch((e) => setError(errMsg(e, "Audit log")))
      .finally(() => setLoading(false));
  }, []);
  useEffect(load, [load]);
  return (
    <>
      <SectionHead title="Audit log" sub="Recorded admin actions, newest first."
        onRefresh={load} refreshing={loading} />
      {error && <ErrorBox msg={error} onRetry={load} />}
      {loading && logs === null && !error && <Loading what="audit log" />}
      {logs?.length === 0 && !loading && <Empty>No audit entries.</Empty>}
      <div className="adm-rows">
        {logs?.slice(0, 200).map((l, i) => (
          <div className="adm-row" key={String(l.id ?? i)}>
            <div className="adm-row-main">
              <p><strong>{String(l.action ?? "action")}</strong>
                {l.target_type ? <span className="adm-badge">{String(l.target_type)}</span> : null}
              </p>
              <p className="adm-muted adm-small">
                {looseText(l, ["actor_username", "admin_username", "actor_id", "target_id", "details"])}
              </p>
              <p className="adm-muted adm-small">
                {typeof l.created_at === "string" ? fmtDateTime(l.created_at) : ""}
              </p>
            </div>
          </div>
        ))}
      </div>
      {logs && logs.length > 200 &&
        <p className="adm-muted adm-small">Showing the first 200 of {fmtNum(logs.length)} entries.</p>}
    </>
  );
}

function Economy() {
  const [data, setData] = useState<AdminOverview | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const load = useCallback(() => {
    setLoading(true);
    economyApi.adminOverview()
      .then((r) => { setData(r.overview); setError(""); })
      .catch((e) => setError(errMsg(e, "Economy overview")))
      .finally(() => setLoading(false));
  }, []);
  useEffect(load, [load]);

  const cards: Array<[string, string]> = data ? [
    ["GV issued", fmtNum(data.gvIssued)],
    ["Unspent GV liability", fmtNum(data.gvLiabilityUnspent)],
    ["GV → G conversions", fmtNum(data.conversions)],
    ["Direct GV purchases", fmtNum(data.directPurchases)],
    ["Developer revenue (net)", fmtMinor(data.developerRevenueNetMinor)],
    ["Outstanding payouts", fmtNum(data.outstandingPayouts)],
  ] : [];
  return (
    <>
      <SectionHead title="Economy overview"
        sub="GV Coin issuance, liability and developer payouts (read-only)."
        onRefresh={load} refreshing={loading} />
      {error && <ErrorBox msg={error} onRetry={load} />}
      {loading && !data && !error && <Loading what="economy overview" />}
      {data && (
        <div className="adm-cards">
          {cards.map(([label, value]) => (
            <article className="adm-card" key={label}>
              <p className="adm-stat">{value}</p>
              <p className="adm-muted">{label}</p>
            </article>
          ))}
        </div>
      )}
      <p className="adm-muted adm-small">
        Real-money purchases and live payouts stay disabled until a verified
        payment provider is approved; nothing here can mint GV Coin.
      </p>
    </>
  );
}


/* -------------------------------------------------------------- security */

// Filter values the backend accepts (SECURITY_SEVERITIES /
// SECURITY_CATEGORIES in backend/api-worker/src/security-hardening.ts).
const SECURITY_SEVERITIES = ["info", "low", "medium", "high", "critical"] as const;
const SECURITY_CATEGORIES = [
  "auth", "csrf", "package", "code_scan", "multiplayer", "economy",
  "admin", "rate_limit", "other",
] as const;

const severityBadge = (severity: string) =>
  severity === "critical" || severity === "high" ? " danger"
    : severity === "medium" ? " accent" : "";
const riskAlert = (level: string) => level === "high" || level === "critical";

/**
 * Read-only security dashboard over GET /api/admin/security/{events,risk,
 * retention}. Each panel loads and fails independently; `unavailable`
 * sources reported by the server are shown as such rather than as zeroes.
 * Retention is the server's dry-run plan only — executing deletion is not
 * offered here (the API requires an explicit DELETE_EXPIRED confirmation).
 */
function Security() {
  const [severity, setSeverity] = useState("");
  const [category, setCategory] = useState("");
  const [events, setEvents] = useState<ApiSecurityEvent[] | null>(null);
  const [eventsUnavailable, setEventsUnavailable] = useState<string[]>([]);
  const [eventsError, setEventsError] = useState("");
  const [eventsLoading, setEventsLoading] = useState(true);
  const [risk, setRisk] = useState<ApiSecurityRisk | null>(null);
  const [riskError, setRiskError] = useState("");
  const [riskLoading, setRiskLoading] = useState(true);
  const [retention, setRetention] = useState<ApiSecurityRetention | null>(null);
  const [retentionError, setRetentionError] = useState("");
  const [retentionLoading, setRetentionLoading] = useState(true);

  const loadEvents = useCallback((sev: string, cat: string) => {
    setEventsLoading(true);
    api.adminSecurityEvents(sev, cat)
      .then((r) => {
        setEvents(r.events ?? []);
        setEventsUnavailable(r.unavailable ?? []);
        setEventsError("");
      })
      .catch((e) => setEventsError(errMsg(e, "Security events")))
      .finally(() => setEventsLoading(false));
  }, []);
  const loadRisk = useCallback(() => {
    setRiskLoading(true);
    api.adminSecurityRisk()
      .then((r) => { setRisk(r); setRiskError(""); })
      .catch((e) => setRiskError(errMsg(e, "Security risk")))
      .finally(() => setRiskLoading(false));
  }, []);
  const loadRetention = useCallback(() => {
    setRetentionLoading(true);
    api.adminSecurityRetention()
      .then((r) => { setRetention(r); setRetentionError(""); })
      .catch((e) => setRetentionError(errMsg(e, "Retention plan")))
      .finally(() => setRetentionLoading(false));
  }, []);
  const loadAll = useCallback(() => {
    loadEvents(severity, category); loadRisk(); loadRetention();
  }, [loadEvents, loadRisk, loadRetention, severity, category]);
  useEffect(() => { loadEvents("", ""); loadRisk(); loadRetention(); },
    [loadEvents, loadRisk, loadRetention]);

  const unavailableNote = (sources: string[]) => sources.length > 0 && (
    <div className="adm-banner" role="status">
      <span>Some data is unavailable on the server ({sources.join(", ")}) —
        the figures below exclude it and may understate the real totals.</span>
    </div>
  );
  const selectStyle: React.CSSProperties = {
    padding: ".62rem .85rem", borderRadius: 10, background: "var(--adm-panel)",
    color: "var(--adm-text)", border: "1px solid var(--adm-border)", font: "inherit",
  };
  const subHead = (title: string) => (
    <h2 style={{ fontSize: "1.15rem", margin: "1.6rem 0 .7rem" }}>{title}</h2>
  );

  return (
    <>
      <SectionHead title="Security"
        sub="Security events, aggregate risk and the data-retention plan (read-only)."
        onRefresh={loadAll}
        refreshing={eventsLoading || riskLoading || retentionLoading} />

      {subHead("Risk overview")}
      {riskError && <ErrorBox msg={riskError} onRetry={loadRisk} />}
      {riskLoading && !risk && !riskError && <Loading what="security risk" />}
      {risk && (
        <>
          {unavailableNote(risk.unavailable ?? [])}
          <div className="adm-cards">
            <article className={`adm-card${riskAlert(risk.risk.level) ? " alert" : ""}`}>
              <p className="adm-stat">{fmtNum(risk.risk.score)}<span className="adm-muted">/100</span></p>
              <p className="adm-muted">Risk score · {risk.risk.level}
                {" "}({fmtNum(risk.risk.eventCount)} events, last 30 days)</p>
            </article>
            <article className={`adm-card${risk.blockedCodeScans > 0 ? " alert" : ""}`}>
              <p className="adm-stat">{fmtNum(risk.blockedCodeScans)}</p>
              <p className="adm-muted">Blocked code scans (7 days)</p>
            </article>
            <article className={`adm-card${risk.openFraudFlags > 0 ? " alert" : ""}`}>
              <p className="adm-stat">{fmtNum(risk.openFraudFlags)}</p>
              <p className="adm-muted">Open economy fraud flags</p>
            </article>
            <article className={`adm-card${risk.reconciliation && !risk.reconciliation.ok ? " alert" : ""}`}>
              <p className="adm-stat">
                {risk.reconciliation
                  ? (risk.reconciliation.ok ? "OK" : fmtNum(risk.reconciliation.difference))
                  : "—"}
              </p>
              <p className="adm-muted">
                {risk.reconciliation
                  ? `GV ledger reconciliation (ledger ${fmtNum(risk.reconciliation.expected)}`
                    + ` vs wallets ${fmtNum(risk.reconciliation.actual)})`
                  : "GV ledger reconciliation unavailable"}
              </p>
            </article>
          </div>
          <p className="adm-muted adm-small">
            Events by severity:{" "}
            {SECURITY_SEVERITIES
              .map((s) => `${s} ${fmtNum(risk.risk.bySeverity?.[s] ?? 0)}`)
              .join(" · ")}
          </p>
        </>
      )}
      {!riskLoading && !risk && !riskError &&
        <Empty>No risk data returned by the server.</Empty>}

      {subHead("Security events")}
      <form className="adm-toolbar" onSubmit={(e) => {
        e.preventDefault(); loadEvents(severity, category);
      }}>
        <select aria-label="Severity filter" style={selectStyle} value={severity}
          onChange={(e) => setSeverity(e.target.value)}>
          <option value="">All severities</option>
          {SECURITY_SEVERITIES.map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
        <select aria-label="Category filter" style={selectStyle} value={category}
          onChange={(e) => setCategory(e.target.value)}>
          <option value="">All categories</option>
          {SECURITY_CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
        <button className="adm-btn" type="submit" disabled={eventsLoading}>
          {eventsLoading ? "Loading…" : "Apply filters"}
        </button>
        {(severity || category) && (
          <button className="adm-btn ghost" type="button" onClick={() => {
            setSeverity(""); setCategory(""); loadEvents("", "");
          }}>Clear</button>
        )}
      </form>
      {eventsError && (
        <ErrorBox msg={eventsError} onRetry={() => loadEvents(severity, category)} />
      )}
      {unavailableNote(eventsUnavailable)}
      {eventsLoading && events === null && !eventsError &&
        <Loading what="security events" />}
      {events?.length === 0 && !eventsLoading && (
        <Empty>
          {eventsUnavailable.length > 0
            ? "Security events are not available on the server yet."
            : "No security events match these filters."}
        </Empty>
      )}
      <div className="adm-rows">
        {events?.map((ev) => (
          <div className="adm-row" key={ev.id}>
            <div className="adm-row-main">
              <p><strong>{ev.action}</strong>
                <span className={`adm-badge${severityBadge(ev.severity)}`}>
                  {ev.severity}</span>
                <span className="adm-badge">{ev.category}</span>
              </p>
              {(ev.target_type || ev.target_id || ev.actor_id) && (
                <p className="adm-muted adm-small adm-mono">
                  {[ev.target_type, ev.target_id].filter(Boolean).join(" ")}
                  {ev.actor_id ? ` · actor ${ev.actor_id}` : ""}
                </p>
              )}
              {ev.detail && <p className="adm-small adm-prewrap">{ev.detail}</p>}
              <p className="adm-muted adm-small">
                {ev.created_at ? fmtDateTime(ev.created_at) : ""}
              </p>
            </div>
          </div>
        ))}
      </div>

      {subHead("Data retention plan")}
      {retentionError && <ErrorBox msg={retentionError} onRetry={loadRetention} />}
      {retentionLoading && !retention && !retentionError &&
        <Loading what="retention plan" />}
      {retention && (
        <>
          <p className="adm-muted adm-small">
            Dry-run plan from the server — nothing has been deleted. Executing
            retention is deliberately not offered in this panel; the API
            requires an explicit confirmation and economy ledgers are never
            in the plan.
          </p>
          {retention.statements.length === 0
            ? <Empty>The server returned an empty retention plan.</Empty>
            : (
              <div className="adm-rows">
                {retention.statements.map((s) => (
                  <div className="adm-row" key={s.table}>
                    <div className="adm-row-main">
                      <p><strong className="adm-mono">{s.table}</strong>
                        <span className="adm-badge">
                          keep {fmtNum(s.retainDays)}d</span>
                      </p>
                      <p className="adm-muted adm-small">
                        Delete rows before {s.cutoff}
                        {s.reason ? ` · ${s.reason}` : ""}
                      </p>
                    </div>
                  </div>
                ))}
              </div>
            )}
          {retention.protectedTables.length > 0 && (
            <p className="adm-muted adm-small" style={{ marginTop: "1rem" }}>
              Protected (never deleted by retention):{" "}
              <span className="adm-mono">
                {retention.protectedTables.join(", ")}
              </span>
            </p>
          )}
        </>
      )}
      {!retentionLoading && !retention && !retentionError &&
        <Empty>No retention plan returned by the server.</Empty>}
    </>
  );
}

/* ------------------------------------------------------------- login gate */

type Gate =
  | { kind: "checking" }
  | { kind: "login"; error?: string }
  | { kind: "denied"; user: ApiUser }
  | { kind: "ready"; user: ApiUser };

function Brand() {
  return (
    <a className="adm-brand" href="/">
      <img src="/assets/logo.webp" alt="" />
      <span>GAME<em>VERSE</em><small>Admin</small></span>
    </a>
  );
}

function LoginGate({ initialError, onReady }: {
  initialError?: string;
  onReady: (gate: Gate) => void;
}) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState(initialError ?? "");
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(""); setBusy(true);
    try {
      await api.login(email.trim(), password);
      const { user } = await api.me();
      onReady(user.isAdmin ? { kind: "ready", user } : { kind: "denied", user });
    } catch (err) {
      setError(errMsg(err, "Log in"));
    } finally { setBusy(false); }
  };
  return (
    <main className="adm-gate">
      <form className="adm-gate-card" onSubmit={submit}>
        <Brand />
        <h1>Admin log in</h1>
        <p className="adm-muted">
          Sign in with an admin account. Your GameVerse account works here —
          access is granted only if it has admin rights.</p>
        {error && <div className="adm-banner error" role="alert">{error}</div>}
        <label>Email
          <input type="email" autoComplete="username" required value={email}
            onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" />
        </label>
        <label>Password
          <input type="password" autoComplete="current-password" required value={password}
            onChange={(e) => setPassword(e.target.value)} placeholder="Your password" />
        </label>
        <button className="adm-btn block" type="submit" disabled={busy}>
          {busy ? "Logging in…" : "Log in to Admin"}
        </button>
        <p className="adm-muted adm-small adm-center">
          <a href="/">← Back to the main site</a></p>
      </form>
    </main>
  );
}

function DeniedGate({ user, onLogout }: { user: ApiUser; onLogout: () => void }) {
  return (
    <main className="adm-gate">
      <div className="adm-gate-card">
        <Brand />
        <h1>403 — Access denied</h1>
        <p className="adm-muted">
          You're signed in as <strong>{user.username}</strong> ({user.email}),
          but this account doesn't have admin access. The admin panel is
          restricted to GameVerse administrators.</p>
        <div className="adm-gate-actions">
          <a className="adm-btn" href="/">Back to main site</a>
          <button className="adm-btn ghost" onClick={onLogout}>
            Log out &amp; switch account</button>
        </div>
      </div>
    </main>
  );
}

/* ------------------------------------------------------------------- app */

function AdminApp() {
  const [gate, setGate] = useState<Gate>({ kind: "checking" });
  const [section, setSection] = useState<Section>(sectionFromHash);

  useEffect(() => {
    if (!getToken()) { setGate({ kind: "login" }); return; }
    let live = true;
    api.me()
      .then(({ user }) => {
        if (live) setGate(user.isAdmin ? { kind: "ready", user } : { kind: "denied", user });
      })
      .catch((e) => {
        if (!live) return;
        const status = (e as ApiError)?.status;
        if (status === 401 || status === 403) {
          // Stale/invalid session: clear the token, then show the login form.
          api.logout().catch(() => {}).finally(() => {
            if (live) setGate({ kind: "login",
              error: "Your session expired. Please log in again." });
          });
        } else {
          setGate({ kind: "login", error: errMsg(e, "Checking your session") });
        }
      });
    return () => { live = false; };
  }, []);

  useEffect(() => {
    const onHash = () => setSection(sectionFromHash());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  const go = (s: Section) => {
    setSection(s);
    window.history.pushState(null, "", `#${s}`);
    window.scrollTo(0, 0);
  };
  const logout = async () => {
    try { await api.logout(); } catch { /* token is cleared regardless */ }
    setSection("dashboard");
    setGate({ kind: "login" });
  };

  if (gate.kind === "checking") {
    return (
      <main className="adm-gate">
        <div className="adm-gate-card adm-center" aria-busy="true">
          <Brand />
          <p className="adm-muted">Checking your session…</p>
        </div>
      </main>
    );
  }
  if (gate.kind === "login")
    return <LoginGate initialError={gate.error} onReady={setGate} />;
  if (gate.kind === "denied")
    return <DeniedGate user={gate.user} onLogout={logout} />;

  const { user } = gate;
  return (
    <div className="adm-shell">
      <aside className="adm-sidebar">
        <Brand />
        <nav className="adm-nav" aria-label="Admin sections">
          {SECTIONS.map((s) => (
            <button key={s.id} className={section === s.id ? "active" : ""}
              aria-current={section === s.id ? "page" : undefined}
              onClick={() => go(s.id)}>
              <Icon d={s.icon} />{s.label}
            </button>
          ))}
        </nav>
        <div className="adm-side-foot">
          <p className="adm-user">
            <span className="adm-avatar" aria-hidden="true">
              {user.username.slice(0, 1).toUpperCase()}</span>
            <span><strong>{user.username}</strong>
              <small>{user.email}</small></span>
          </p>
          <a className="adm-side-link" href="/">← Main site</a>
          <button className="adm-btn ghost block" onClick={logout}>Log out</button>
        </div>
      </aside>
      <main className="adm-main">
        {section === "dashboard" && <Dashboard go={go} />}
        {section === "users" && <Users currentUserId={user.id} />}
        {section === "games" && <Games />}
        {section === "reviews" && <PublishReviews />}
        {section === "reports" && <Reports />}
        {section === "audit" && <Audit />}
        {section === "economy" && <Economy />}
        {section === "security" && <Security />}
      </main>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <React.StrictMode><AdminApp /></React.StrictMode>,
);
