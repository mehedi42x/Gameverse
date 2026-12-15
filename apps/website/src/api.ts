const API = (import.meta.env.VITE_API_URL as string | undefined) ?? "https://gameverse-api.vid0.workers.dev";

export interface ApiUser {
  id: string; username: string; email: string; avatarUrl: string | null;
  characterType: "boy" | "girl" | null; developerEnabled: boolean;
  isAdmin: boolean; createdAt: string;
}

export interface ApiVersion {
  id: string; game_id: string; version: string; status: string;
  created_at?: string; published_at?: string | null;
}

export interface ApiGame {
  id: string; title: string; description: string; category: string;
  developer_username?: string; max_players: number; play_count: number;
  status: string; current_version?: string | null;
}

// Session token in localStorage + Bearer header: the API is on a different
// site (workers.dev) than the website (pages.dev), so cross-site cookies
// are blocked by browsers and cannot carry the session.
const TOKEN_KEY = "gv_token";
export const getToken = () => localStorage.getItem(TOKEN_KEY);
const setToken = (t: string | null) => t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY);

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = getToken();
  const res = await fetch(`${API}${path}`, {
    ...init,
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}), ...(init.headers ?? {}) },
  });
  const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string; token?: string } & T;
  if (data.token) setToken(data.token);
  if (!res.ok || data.ok === false) throw new Error(data.error ?? `Request failed (${res.status})`);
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
};
