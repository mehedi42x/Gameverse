// GameVerse Admin — standalone webpage (admin.html), separate from the
// public website SPA. Own login gate: a valid session whose account has
// isAdmin is required; everyone else gets a login form or access-denied.
import React, { useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  api, economyApi, getToken, ApiError,
  type ApiAdminStats, type ApiAdminUser, type ApiGame, type ApiUser,
  type AdminOverview, type LooseRow,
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

type Section = "dashboard" | "users" | "games" | "reports" | "audit" | "economy";
const SECTIONS: Array<{ id: Section; label: string; icon: string }> = [
  { id: "dashboard", label: "Dashboard", icon: "M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z" },
  { id: "users", label: "Users", icon: "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM22 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8" },
  { id: "games", label: "Games moderation", icon: "M6 12h4M8 10v4M15 13h.01M18 11h.01M17.3 5H6.7a4.7 4.7 0 0 0-4.6 5.6l1 5A3 3 0 0 0 6 18c.8 0 1.5-.3 2-.9L9.4 15h5.2l1.4 2.1c.5.6 1.2.9 2 .9a3 3 0 0 0 2.9-2.4l1-5A4.7 4.7 0 0 0 17.3 5z" },
  { id: "reports", label: "Reports", icon: "M4 22V4c4-2 8 2 12 0v10c-4 2-8-2-12 0" },
  { id: "audit", label: "Audit log", icon: "M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01" },
  { id: "economy", label: "Economy", icon: "M12 2v20M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6" },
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
        {section === "reports" && <Reports />}
        {section === "audit" && <Audit />}
        {section === "economy" && <Economy />}
      </main>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <React.StrictMode><AdminApp /></React.StrictMode>,
);
