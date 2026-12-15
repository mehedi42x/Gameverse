const API = (import.meta.env.VITE_API_URL as string | undefined) ?? "https://gameverse-api.vid0.workers.dev";

export interface ApiUser {
  id: string; username: string; email: string; avatarUrl: string | null;
  characterType: "boy" | "girl" | null; developerEnabled: boolean;
  isAdmin: boolean; createdAt: string;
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
}

// Session token in localStorage + Bearer header: the API is on a different
// site (workers.dev) than the website (pages.dev), so cross-site cookies
// are blocked by browsers and cannot carry the session.
const TOKEN_KEY = "gv_token";
export const getToken = () => localStorage.getItem(TOKEN_KEY);
const setToken = (t: string | null) => t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY);

const ECONOMY = (import.meta.env.VITE_ECONOMY_URL as string | undefined)
  ?? "https://gameverse-economy.vid0.workers.dev";

export class ApiError extends Error {
  code?: string; status?: number;
  constructor(message: string, code?: string, status?: number) {
    super(message); this.code = code; this.status = status;
  }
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
    throw new ApiError(data.error ?? `Request failed (${res.status})`, data.code, res.status);
  }
  return data;
}

export const api = {
  me: () => call<{ user: ApiUser }>("/api/me"),
  register: (email: string, username: string, password: string) =>
    call<{ user: ApiUser }>("/api/auth/register", { method: "POST", body: JSON.stringify({ email, username, password }) }),
  login: (email: string, password: string) =>
    call<{ user: ApiUser }>("/api/auth/login", { method: "POST", body: JSON.stringify({ email, password }) }),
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
    call<{ versions: ApiVersion[] }>(`/api/developer/games/${gameId}/versions`),
  deployVersion: (gameId: string, version: string, manifest: unknown, scene: unknown) =>
    call<{ version: ApiVersion }>(`/api/developer/games/${gameId}/versions`, {
      method: "POST", body: JSON.stringify({ version, manifest, scene }),
    }),
  publishVersion: (gameId: string, versionId: string) =>
    call<{ game: { id: string; status: string }; version: ApiVersion }>(
      `/api/developer/games/${gameId}/publish`,
      { method: "POST", body: JSON.stringify({ versionId }) }),
  // Roll the live game back to an earlier published/superseded version.
  // Owner-only on the backend; the app picks the change up via the
  // package manifest endpoint on next update check.
  rollbackVersion: (gameId: string, versionId: string) =>
    call<{ ok: boolean; game?: { id: string; status: string }; version?: ApiVersion }>(
      `/api/developer/games/${gameId}/rollback`,
      { method: "POST", body: JSON.stringify({ versionId }) }),
  updateGame: (gameId: string, patch: {
    title?: string; description?: string; category?: string;
    maxPlayers?: number; thumbnailUrl?: string | null;
  }) => call<{ game: ApiGame }>(`/api/developer/games/${gameId}`,
    { method: "PATCH", body: JSON.stringify(patch) }),
  unpublishGame: (gameId: string) =>
    call<{ game: ApiGame }>(`/api/developer/games/${gameId}/unpublish`,
      { method: "POST", body: "{}" }),
  republishGame: (gameId: string) =>
    call<{ game: ApiGame }>(`/api/developer/games/${gameId}/republish`,
      { method: "POST", body: "{}" }),
  deleteGame: (gameId: string) =>
    call<{ deleted: string }>(`/api/developer/games/${gameId}`, { method: "DELETE" }),
};

// ---- GV Economy (separate Worker, same session token) ---------------------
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
    eco<{ settings: Row | null; packages: Row[] }>(`/api/games/${gameId}/economy`),
  gameWallet: (gameId: string) => eco<{ wallet: Row }>(`/api/games/${gameId}/wallet`),
  coinPackages: (gameId: string) =>
    eco<{ packages: Row[] }>(`/api/games/${gameId}/coin-packages`),
  coinPurchase: (gameId: string, packageId: string) =>
    eco<{ order: Row }>(`/api/games/${gameId}/coin-purchase`,
      post({ packageId, idempotencyKey: idemKey() })),
  gameTransactions: (gameId: string) =>
    eco<{ transactions: Row[] }>(`/api/games/${gameId}/transactions`),
  shop: (gameId: string) => eco<{ items: Row[] }>(`/api/games/${gameId}/shop`),
  shopPurchase: (gameId: string, itemId: string) =>
    eco<{ order: Row }>(`/api/games/${gameId}/shop/purchase`,
      post({ itemId, idempotencyKey: idemKey() })),
  updateSettings: (gameId: string, patch: Record<string, unknown>) =>
    eco<{ settings: Row }>(`/api/developer/games/${gameId}/economy/settings`,
      { method: "PUT", body: JSON.stringify(patch) }),
  setExchangeRate: (gameId: string, exchangeRate: number, reason: string) =>
    eco<{ history: Row }>(`/api/developer/games/${gameId}/economy/exchange-rate`,
      post({ exchangeRate, reason })),
  rateHistory: (gameId: string) =>
    eco<{ history: Row[] }>(`/api/developer/games/${gameId}/economy/history`),
  createCoinPackage: (gameId: string, gvCost: number, bonusG: number) =>
    eco<{ package: Row }>(`/api/developer/games/${gameId}/economy/packages`,
      post({ gvCost, bonusG })),
  ownShopItems: (gameId: string) =>
    eco<{ items: Row[] }>(`/api/developer/games/${gameId}/economy/shop-items`),
  createShopItem: (gameId: string, input: Record<string, unknown>) =>
    eco<{ item: Row }>(`/api/developer/games/${gameId}/economy/shop-items`, post(input)),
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
