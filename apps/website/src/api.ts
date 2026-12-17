const API = (import.meta.env.VITE_API_URL as string | undefined) ?? "https://gameverse-api.vid0.workers.dev";

export interface ApiUser {
  id: string; username: string; email: string; avatarUrl: string | null;
  characterType: "boy" | "girl" | null; developerEnabled: boolean;
  isAdmin: boolean; createdAt: string;
  displayName?: string | null; bio?: string | null;
}

export interface ApiVersion {
  id: string; game_id: string; version: string; status: string;
  created_at?: string; published_at?: string | null;
  // Hybrid local runtime package metadata (present once the backend
  // computes it at deploy/publish time; older versions may omit these).
  content_hash?: string | null; package_size?: number | null;
  offline_supported?: boolean | number | null; engine_version?: string | null;
}

export interface ApiGame {
  id: string; title: string; description: string; category: string;
  developer_username?: string; thumbnail_url?: string | null; max_players: number; play_count: number;
  status: string; current_version?: string | null;
  created_at?: string; updated_at?: string;
}

export interface ApiRelease {
  version: string; file_url: string; file_size?: number | null;
  release_notes?: string | null; min_android?: string | null; created_at?: string;
}
export interface ApiPublicUser {
  username: string; display_name?: string | null; bio?: string | null;
  character_type?: "boy" | "girl" | null; created_at?: string;
  developer_enabled?: boolean | number;
}
export interface ApiSession { id: string; created_at?: string; expires_at?: string; }
export type LooseRow = Record<string, string | number | boolean | null | undefined>;
export interface ApiSupportTicket extends LooseRow {
  id: string; subject?: string; category?: string; message?: string;
  status?: string; created_at?: string;
}
export interface ApiAdminStats {
  users: number; developers: number; publishedGames: number;
  draftGames: number; openReports: number; openTickets: number;
}
export interface ApiAdminUser extends LooseRow {
  id: string; username: string; email: string;
  is_admin?: boolean | number; developer_enabled?: boolean | number; status?: string;
}

// Session token in localStorage + Bearer header: the API is on a different
// site (workers.dev) than the website (pages.dev), so cross-site cookies
// are blocked by browsers and cannot carry the session.
const TOKEN_KEY = "gv_token";
export const getToken = () => localStorage.getItem(TOKEN_KEY);
const setToken = (t: string | null) => t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY);

// Single backend: economy routes are served by gameverse-api itself
// (the standalone gameverse-economy Worker is deprecated).
const ECONOMY = API;

export class ApiError extends Error {
  code?: string; status?: number;
  /** Full parsed response body, so flags like mfaRequired survive. */
  payload?: Record<string, unknown>;
  constructor(message: string, code?: string, status?: number,
      payload?: Record<string, unknown>) {
    super(message); this.code = code; this.status = status; this.payload = payload;
  }
}

export interface MfaEnrollResult {
  enabled: boolean; secret: string; otpauthUri: string;
  recoveryCodes: string[]; message?: string;
}
export interface ApiNotification {
  id: string; title?: string; body?: string; message?: string;
  type?: string; kind?: string; read?: boolean | number;
  read_at?: string | null; is_read?: boolean | number;
  created_at?: string; link?: string | null; url?: string | null;
  [key: string]: unknown;
}
export interface ApiAsset {
  id?: string; name: string; content_type?: string; contentType?: string;
  size?: number; kind?: string; url?: string | null; created_at?: string;
  [key: string]: unknown;
}
// Developer source-code audit (Studio auditor panel). Field spellings are
// tolerated in both camelCase and snake_case; the UI renders every value
// as plain text, never HTML. `queued_disabled` means the submission was
// recorded but no auditor is configured to run it yet — it is NOT a pass.
// Job statuses (backend auditor.ts): queued_disabled | queued |
// dispatched | dispatch_failed | running | completed | failed.
export interface ApiAuditFinding {
  id?: string; severity?: string; title?: string; message?: string;
  detail?: string; description?: string; file?: string; path?: string;
  file_path?: string; line?: number; start_line?: number;
  rule?: string; rule_id?: string; tool?: string; category?: string;
  fingerprint?: string;
  [key: string]: unknown;
}
/** One scanner/build step as reported by the auditor callback. */
export interface ApiAuditTool {
  name?: string; status?: string; // completed | skipped | failed
  exit_code?: number; exitCode?: number; reason?: string;
  version?: string; finding_count?: number; findingCount?: number;
  [key: string]: unknown;
}
export interface ApiAuditReport {
  id: string; jobId?: string; game_id?: string; gameId?: string;
  status?: string; error?: string | null;
  source_url?: string; sourceUrl?: string;
  /** Archive submissions (backend publicAuditJob): sourceName is the
   *  original file name; sourceUrl is then an internal reference. */
  archiveName?: string; archive_name?: string;
  sourceName?: string | null; sourceFormat?: string | null;
  sourceSizeBytes?: number | null; sourceSha256?: string | null;
  hasArchive?: boolean;
  sourceKind?: string; source_kind?: string;
  verdict?: string | null; // PASS | FAIL | INCOMPLETE, when reported
  /** Version this audit was bound to for the publish gate (0022). */
  versionId?: string | null; versionContentHash?: string | null;
  severityCounts?: Record<string, number> | null;
  severity_counts?: Record<string, number> | null;
  summary?: string | Record<string, unknown> | null;
  markdown?: string | null; report_markdown?: string | null;
  reportMarkdown?: string | null;
  findings?: ApiAuditFinding[] | string[] | string | null;
  tools?: ApiAuditTool[] | null;
  hasReport?: boolean; reportId?: string | null;
  reportStatus?: string | null;
  created_at?: string; createdAt?: string;
  updated_at?: string; updatedAt?: string;
  dispatched_at?: string | null; dispatchedAt?: string | null;
  completed_at?: string | null; completedAt?: string | null;
  [key: string]: unknown;
}
export interface ApiAuditSubmitResult {
  ok?: boolean; status?: string; message?: string; id?: string;
  /** false = auditor not configured; job is queued_disabled, not audited. */
  enabled?: boolean; dispatched?: boolean;
  report?: ApiAuditReport; audit?: ApiAuditReport;
  job?: ApiAuditReport;
  [key: string]: unknown;
}
/** Archive submit: POST .../audit/submit
 *  { archiveBase64, archiveName } (backend auditor.ts contract).
 *  dataBase64 here is the raw .zip/.tar.gz bytes, base64-encoded; the
 *  Studio client caps the file at 10 MB before encoding. The backend
 *  re-validates decoded size/magic bytes — the client cap is UX only. */
export interface ApiAuditArchive {
  name: string; size: number; contentType?: string; dataBase64: string;
}
/** Admin publish-approval queue row (migration 0022). A developer
 *  publish request for a new version only queues one of these (after a
 *  bound PASS audit); an admin approve performs the publish. */
export interface ApiPublishReview {
  id: string; gameId: string; gameTitle?: string | null;
  versionId: string; version?: string | null;
  versionStatus?: string | null;
  developerId: string; developerUsername?: string | null;
  auditJobId?: string | null; auditStatus?: string | null;
  auditVerdict?: string | null; auditSummary?: string | null;
  versionContentHash?: string;
  status: string; // pending | approved | rejected
  decisionNote?: string | null;
  requestedAt?: string; decidedBy?: string | null;
  decidedAt?: string | null;
  [key: string]: unknown;
}

async function call<T>(path: string, init: RequestInit = {}, base = API): Promise<T> {
  const token = getToken();
  const res = await fetch(`${base}${path}`, {
    ...init,
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}), ...(init.headers ?? {}) },
  });
  const data = (await res.json().catch(() => ({}))) as
    { ok?: boolean; error?: string; code?: string; token?: string } & T;
  if (data.token) setToken(data.token);
  if (!res.ok || data.ok === false) {
    throw new ApiError(data.error ?? `Request failed (${res.status})`, data.code,
      res.status, data as Record<string, unknown>);
  }
  return data;
}

export const api = {
  me: () => call<{ user: ApiUser }>("/api/me"),
  register: (email: string, username: string, password: string) =>
    call<{ user: ApiUser }>("/api/auth/register", { method: "POST", body: JSON.stringify({ email, username, password }) }),
  login: (email: string, password: string,
      proof?: { mfaCode?: string; recoveryCode?: string }) =>
    call<{ user: ApiUser }>("/api/auth/login", { method: "POST",
      body: JSON.stringify({ email, password,
        ...(proof?.mfaCode ? { mfaCode: proof.mfaCode } : {}),
        ...(proof?.recoveryCode ? { recoveryCode: proof.recoveryCode } : {}) }) }),
  // MFA (TOTP). Every step re-checks the current password server-side.
  // The enroll secret/recovery codes are returned once — callers must
  // keep them in memory only, never localStorage.
  mfaEnroll: (password: string) =>
    call<MfaEnrollResult>("/api/auth/mfa/enroll",
      { method: "POST", body: JSON.stringify({ password }) }),
  mfaVerify: (password: string, code: string) =>
    call<{ enabled: boolean; alreadyEnabled?: boolean }>("/api/auth/mfa/verify",
      { method: "POST", body: JSON.stringify({ password, code }) }),
  mfaDisable: (password: string, proof?: { code?: string; recoveryCode?: string }) =>
    call<{ enabled: boolean }>("/api/auth/mfa/disable",
      { method: "POST", body: JSON.stringify({ password,
        ...(proof?.code ? { code: proof.code } : {}),
        ...(proof?.recoveryCode ? { recoveryCode: proof.recoveryCode } : {}) }) }),
  // Notifications (assumed contract; UI degrades to an honest empty
  // state on 404/503 until the backend route is live).
  notifications: (limit = 30, offset = 0) =>
    call<{ notifications?: ApiNotification[]; items?: ApiNotification[] }>(
      `/api/notifications?limit=${limit}&offset=${offset}`),
  notificationsUnreadCount: () =>
    call<{ unread?: number; unreadCount?: number; count?: number }>(
      "/api/notifications/unread-count"),
  notificationRead: (id: string) =>
    call(`/api/notifications/${encodeURIComponent(id)}/read`,
      { method: "POST", body: "{}" }),
  notificationsReadAll: () =>
    call("/api/notifications/read-all", { method: "POST", body: "{}" }),
  // Developer game assets (assumed contract; small files as base64 JSON).
  listAssets: (gameId: string) =>
    call<{ assets?: ApiAsset[]; items?: ApiAsset[] }>(
      `/api/developer/games/${encodeURIComponent(gameId)}/assets`),
  uploadAsset: (gameId: string, asset: {
      name: string; contentType?: string; dataBase64: string }) =>
    call<{ asset?: ApiAsset; assets?: ApiAsset[] }>(
      `/api/developer/games/${encodeURIComponent(gameId)}/assets`,
      { method: "POST", body: JSON.stringify(asset) }),
  // Source-code audit: submit a GitHub repo/archive URL — or an uploaded
  // .zip/.tar.gz archive as base64 JSON — for the selected game, then
  // list/read its audit reports. Owner-only on the backend; the session
  // token rides along via call() like every other developer route.
  // `enabled: false` in any response means the auditor is not configured
  // yet: submissions are recorded queued_disabled and nothing is audited.
  auditStatus: () =>
    call<{ enabled?: boolean }>("/api/developer/audit/status"),
  submitAudit: (gameId: string, sourceUrl: string, versionId?: string) =>
    call<ApiAuditSubmitResult>(
      `/api/developer/games/${encodeURIComponent(gameId)}/audit/submit`,
      { method: "POST", body: JSON.stringify(
        { sourceUrl, ...(versionId ? { versionId } : {}) }) }),
  submitAuditArchive: (gameId: string, archive: ApiAuditArchive,
      versionId?: string) =>
    call<ApiAuditSubmitResult>(
      `/api/developer/games/${encodeURIComponent(gameId)}/audit/submit`,
      { method: "POST", body: JSON.stringify({
        archiveBase64: archive.dataBase64, archiveName: archive.name,
        ...(versionId ? { versionId } : {}) }) }),
  auditReports: (gameId: string) =>
    call<{ reports?: ApiAuditReport[]; items?: ApiAuditReport[];
      enabled?: boolean; unavailable?: boolean; error?: string }>(
      `/api/developer/games/${encodeURIComponent(gameId)}/audit/reports`),
  // Single-job detail: same shape as a list item plus reportMarkdown.
  auditReport: (gameId: string, jobId: string) =>
    call<{ enabled?: boolean; job?: ApiAuditReport;
      report?: ApiAuditReport }>(
      `/api/developer/games/${encodeURIComponent(gameId)}/audit/reports/${encodeURIComponent(jobId)}`),
  logout: async () => { try { return await call("/api/auth/logout", { method: "POST", body: "{}" }); } finally { setToken(null); } },
  enableDeveloper: () => call("/api/me/developer", { method: "POST", body: "{}" }),
  setCharacter: (characterType: "boy" | "girl") =>
    call("/api/me/character", { method: "POST", body: JSON.stringify({ characterType }) }),
  games: () => call<{ games: ApiGame[] }>("/api/games"),
  myGames: () => call<{ games: ApiGame[] }>("/api/developer/games"),
  createGame: (title: string, description: string, category: string) =>
    call<{ game: { id: string; status: string } }>("/api/games", {
      method: "POST", body: JSON.stringify({ title, description, category }),
    }),
  myVersions: (gameId: string) =>
    call<{ versions: ApiVersion[] }>(`/api/developer/games/${encodeURIComponent(gameId)}/versions`),
  deployVersion: (gameId: string, version: string, manifest: unknown, scene: unknown,
      clogic?: { source?: string; language?: string; graph?: unknown }) =>
    call<{ version: ApiVersion }>(`/api/developer/games/${encodeURIComponent(gameId)}/versions`, {
      method: "POST", body: JSON.stringify({ version, manifest, scene, clogic }),
    }),
  compileC: (gameId: string, source: string, language = "c", graph?: unknown) =>
    call<{ ok: boolean; language?: string; errors: {line:number;message:string}[];
      flags: {line:number;kind:string;severity:string;detail:string}[];
      stats: {lines:number;functions:number;instructions:number} }>(
      `/api/developer/games/${encodeURIComponent(gameId)}/clogic/compile`,
      { method: "POST", body: JSON.stringify({ source, language, graph }) }),
  validateAssets: (gameId: string, assets: {name:string;size:number}[]) =>
    call<{ ok: boolean; results: {name:string;ok:boolean;kind?:string;error?:string}[] }>(
      `/api/developer/games/${encodeURIComponent(gameId)}/clogic/assets/validate`,
      { method: "POST", body: JSON.stringify({ assets }) }),
  // Publish gate (0022): for a never-published version this queues an
  // admin review (202, published:false) and needs a bound PASS audit
  // first (409 code audit_pass_required otherwise). Already-published
  // versions republish directly (published:true).
  publishVersion: (gameId: string, versionId: string) =>
    call<{ published?: boolean; status?: string; message?: string;
      review?: ApiPublishReview | null;
      game?: { id: string; status: string }; version: ApiVersion }>(
      `/api/developer/games/${encodeURIComponent(gameId)}/publish`,
      { method: "POST", body: JSON.stringify({ versionId }) }),
  publishReviews: (gameId: string) =>
    call<{ reviews: ApiPublishReview[]; unavailable?: boolean;
      error?: string }>(
      `/api/developer/games/${encodeURIComponent(gameId)}/publish-reviews`),
  // Roll the live game back to an earlier published/superseded version.
  // Owner-only on the backend; the app picks the change up via the
  // package manifest endpoint on next update check.
  rollbackVersion: (gameId: string, versionId: string) =>
    call<{ ok: boolean; game?: { id: string; status: string }; version?: ApiVersion }>(
      `/api/developer/games/${encodeURIComponent(gameId)}/rollback`,
      { method: "POST", body: JSON.stringify({ versionId }) }),
  updateGame: (gameId: string, patch: {
    title?: string; description?: string; category?: string;
    maxPlayers?: number; thumbnailUrl?: string | null;
  }) => call<{ game: ApiGame }>(`/api/developer/games/${encodeURIComponent(gameId)}`,
    { method: "PATCH", body: JSON.stringify(patch) }),
  unpublishGame: (gameId: string) =>
    call<{ game: ApiGame }>(`/api/developer/games/${encodeURIComponent(gameId)}/unpublish`,
      { method: "POST", body: "{}" }),
  republishGame: (gameId: string) =>
    call<{ game: ApiGame }>(`/api/developer/games/${encodeURIComponent(gameId)}/republish`,
      { method: "POST", body: "{}" }),
  deleteGame: (gameId: string) =>
    call<{ deleted: string }>(`/api/developer/games/${encodeURIComponent(gameId)}`, { method: "DELETE" }),

  // ---- Platform / profile / support / admin (newer endpoints; callers
  // must degrade gracefully — these throw ApiError with status 404 until
  // the backend route is live) -------------------------------------------
  game: (id: string) => call<{ game: ApiGame }>(`/api/games/${encodeURIComponent(id)}`),
  reportGame: (id: string, reason: string, details: string) =>
    call(`/api/games/${encodeURIComponent(id)}/report`,
      { method: "POST", body: JSON.stringify({ reason, details }) }),
  latestRelease: () => call<{ release: ApiRelease }>("/api/releases/latest"),
  publicUser: (username: string) =>
    call<{ user: ApiPublicUser }>(`/api/users/${encodeURIComponent(username)}`),
  updateProfile: (patch: { displayName?: string; bio?: string; characterType?: "boy" | "girl" }) =>
    call<{ user?: ApiUser }>("/api/me/profile",
      { method: "PATCH", body: JSON.stringify(patch) }),
  changePassword: (currentPassword: string, newPassword: string) =>
    call("/api/auth/change-password",
      { method: "POST", body: JSON.stringify({ currentPassword, newPassword }) }),
  sessions: () => call<{ sessions: ApiSession[] }>("/api/auth/sessions"),
  revokeSession: (id: string) =>
    call(`/api/auth/sessions/${encodeURIComponent(id)}`, { method: "DELETE" }),
  forgotPassword: (email: string) =>
    call("/api/auth/forgot-password",
      { method: "POST", body: JSON.stringify({ email }) }),
  resetPassword: (token: string, newPassword: string) =>
    call("/api/auth/reset-password",
      { method: "POST", body: JSON.stringify({ token, newPassword }) }),
  createTicket: (subject: string, category: string, message: string) =>
    call<{ ticket?: ApiSupportTicket }>("/api/support/tickets",
      { method: "POST", body: JSON.stringify({ subject, category, message }) }),
  myTickets: () => call<{ tickets: ApiSupportTicket[] }>("/api/support/tickets"),

  adminStats: () => call<{ stats: ApiAdminStats }>("/api/admin/stats"),
  adminUsers: (search = "") =>
    call<{ users: ApiAdminUser[] }>(`/api/admin/users?search=${encodeURIComponent(search)}`),
  adminSuspendUser: (id: string, suspended: boolean) =>
    call(`/api/admin/users/${encodeURIComponent(id)}/suspend`,
      { method: "POST", body: JSON.stringify({ suspended }) }),
  adminModerateGame: (id: string, action: "suspend" | "restore") =>
    call(`/api/admin/games/${encodeURIComponent(id)}/moderate`,
      { method: "POST", body: JSON.stringify({ action }) }),
  adminReports: () => call<{ reports: LooseRow[] }>("/api/admin/reports"),
  adminResolveReport: (id: string) =>
    call(`/api/admin/reports/${encodeURIComponent(id)}/resolve`,
      { method: "POST", body: "{}" }),
  adminAudit: () => call<{ logs: LooseRow[] }>("/api/admin/audit"),
  adminPublishReviews: (status = "pending") =>
    call<{ reviews: ApiPublishReview[]; unavailable?: boolean;
      error?: string }>(
      `/api/admin/publish-reviews?status=${encodeURIComponent(status)}`),
  adminPublishReview: (id: string) =>
    call<{ review: ApiPublishReview; report?: ApiAuditReport | null }>(
      `/api/admin/publish-reviews/${encodeURIComponent(id)}`),
  adminApprovePublish: (id: string, note = "") =>
    call<{ published: boolean; review: ApiPublishReview }>(
      `/api/admin/publish-reviews/${encodeURIComponent(id)}/approve`,
      { method: "POST", body: JSON.stringify({ note }) }),
  adminRejectPublish: (id: string, note = "") =>
    call<{ review: ApiPublishReview }>(
      `/api/admin/publish-reviews/${encodeURIComponent(id)}/reject`,
      { method: "POST", body: JSON.stringify({ note }) }),
  adminAuditJobs: () =>
    call<{ jobs: ApiAuditReport[]; enabled?: boolean;
      unavailable?: boolean; error?: string }>("/api/admin/audit-jobs"),
  adminAuditJob: (jobId: string) =>
    call<{ job: ApiAuditReport; report: ApiAuditReport }>(
      `/api/admin/audit-jobs/${encodeURIComponent(jobId)}`),

  // Security dashboard (Phase 14). Shapes mirror the handlers in
  // backend/api-worker/src/index.ts; `unavailable` lists data sources the
  // server could not read (e.g. table not migrated yet) so the UI can say
  // so instead of showing misleading zeroes.
  adminSecurityEvents: (severity = "", category = "", limit = 100) => {
    const q = new URLSearchParams();
    if (severity) q.set("severity", severity);
    if (category) q.set("category", category);
    q.set("limit", String(limit));
    return call<{ events: ApiSecurityEvent[]; unavailable?: string[] }>(
      `/api/admin/security/events?${q.toString()}`);
  },
  adminSecurityRisk: () => call<ApiSecurityRisk>("/api/admin/security/risk"),
  adminSecurityRetention: () =>
    call<ApiSecurityRetention>("/api/admin/security/retention"),
};

export interface ApiSecurityEvent {
  id: string; category: string; severity: string; action: string;
  actor_id?: string | null; target_type?: string | null;
  target_id?: string | null; detail?: string | null; created_at?: string;
}
export interface ApiSecurityRisk {
  risk: {
    score: number; level: string;
    bySeverity: Record<string, number>; eventCount: number;
  };
  blockedCodeScans: number;
  openFraudFlags: number;
  reconciliation: {
    ok: boolean; expected: number; actual: number; difference: number;
  } | null;
  unavailable: string[];
}
export interface ApiSecurityRetention {
  dryRun: boolean;
  statements: Array<{
    table: string; retainDays: number; cutoff: string; reason?: string;
  }>;
  protectedTables: string[];
}

// ---- GV Economy (same single backend + session token as the API) ----------
export type Row = Record<string, string | number | null>;
const eco = <T>(path: string, init: RequestInit = {}) => call<T>(path, init, ECONOMY);
const post = (body: unknown): RequestInit =>
  ({ method: "POST", body: JSON.stringify(body) });
export const idemKey = () =>
  (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`);

export interface Earnings {
  pendingMinor: number; availableMinor: number; withdrawnMinor: number;
  grossMinor: number; processingFeesMinor: number; platformFeesMinor: number;
  refundsMinor: number; chargebacksMinor: number; netMinor: number;
  byGame: Record<string, number>; ledger: Row[];
}
export interface AdminOverview {
  gvIssued: number; gvLiabilityUnspent: number; conversions: number;
  directPurchases: number; developerRevenueNetMinor: number; outstandingPayouts: number;
}

export const economyApi = {
  gvWallet: () => eco<{ wallet: Row }>("/api/economy/gv-wallet"),
  gvTransactions: () => eco<{ transactions: Row[] }>("/api/economy/gv-transactions"),
  gvPackages: () => eco<{ packages: Row[] }>("/api/economy/gv-packages"),
  gvPurchaseOrder: (packageId: string) =>
    eco<{ order: Row }>("/api/economy/gv-purchase-order", post({ packageId, idempotencyKey: idemKey() })),
  gameEconomy: (gameId: string) =>
    eco<{ settings: Row | null; packages: Row[] }>(`/api/games/${encodeURIComponent(gameId)}/economy`),
  gameWallet: (gameId: string) => eco<{ wallet: Row }>(`/api/games/${encodeURIComponent(gameId)}/wallet`),
  coinPackages: (gameId: string) =>
    eco<{ packages: Row[] }>(`/api/games/${encodeURIComponent(gameId)}/coin-packages`),
  coinPurchase: (gameId: string, packageId: string) =>
    eco<{ order: Row }>(`/api/games/${encodeURIComponent(gameId)}/coin-purchase`,
      post({ packageId, idempotencyKey: idemKey() })),
  gameTransactions: (gameId: string) =>
    eco<{ transactions: Row[] }>(`/api/games/${encodeURIComponent(gameId)}/transactions`),
  shop: (gameId: string) => eco<{ items: Row[] }>(`/api/games/${encodeURIComponent(gameId)}/shop`),
  shopPurchase: (gameId: string, itemId: string) =>
    eco<{ order: Row }>(`/api/games/${encodeURIComponent(gameId)}/shop/purchase`,
      post({ itemId, idempotencyKey: idemKey() })),
  updateSettings: (gameId: string, patch: Record<string, unknown>) =>
    eco<{ settings: Row }>(`/api/developer/games/${encodeURIComponent(gameId)}/economy/settings`,
      { method: "PUT", body: JSON.stringify(patch) }),
  setExchangeRate: (gameId: string, exchangeRate: number, reason: string) =>
    eco<{ history: Row }>(`/api/developer/games/${encodeURIComponent(gameId)}/economy/exchange-rate`,
      post({ exchangeRate, reason })),
  rateHistory: (gameId: string) =>
    eco<{ history: Row[] }>(`/api/developer/games/${encodeURIComponent(gameId)}/economy/history`),
  createCoinPackage: (gameId: string, gvCost: number, bonusG: number) =>
    eco<{ package: Row }>(`/api/developer/games/${encodeURIComponent(gameId)}/economy/packages`,
      post({ gvCost, bonusG })),
  ownShopItems: (gameId: string) =>
    eco<{ items: Row[] }>(`/api/developer/games/${encodeURIComponent(gameId)}/economy/shop-items`),
  createShopItem: (gameId: string, input: Record<string, unknown>) =>
    eco<{ item: Row }>(`/api/developer/games/${encodeURIComponent(gameId)}/economy/shop-items`, post(input)),
  earnings: () => eco<{ earnings: Earnings }>("/api/developer/earnings"),
  payouts: () => eco<{ payouts: Row[] }>("/api/developer/payouts"),
  payoutAccounts: () => eco<{ accounts: Row[] }>("/api/developer/payout-accounts"),
  addPayoutAccount: (method: string, accountReference: string) =>
    eco<{ account: Row }>("/api/developer/payout-accounts", post({ method, accountReference })),
  requestPayout: (payoutAccountId: string, amountMinor: number) =>
    eco<{ payout: Row }>("/api/developer/payouts/request",
      post({ payoutAccountId, amountMinor, idempotencyKey: idemKey() })),
  adminOverview: () => eco<{ overview: AdminOverview }>("/api/admin/economy/overview"),
};
