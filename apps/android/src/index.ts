/**
 * GameVerse Android app shell core (Phase 5).
 *
 * Screen routing, API client, token storage, microphone-permission flow,
 * lifecycle handling and deep links — the platform-independent logic the
 * Capacitor shell renders. Native plugins are injected behind interfaces so
 * this logic is testable in Node; nothing here claims a built APK.
 */
// ---------------------------------------------------------------------------
// Screens + router with auth guards
// ---------------------------------------------------------------------------

export type Screen =
  | "splash" | "login" | "register" | "home" | "discovery" | "game-details"
  | "library" | "profile" | "friends" | "notifications" | "settings"
  | "voice-settings" | "privacy" | "character-select" | "game";

export const PUBLIC_SCREENS: readonly Screen[] = [
  "splash", "login", "register", "home", "discovery", "game-details",
];
export const isPublicScreen = (s: Screen): boolean => PUBLIC_SCREENS.includes(s);

export interface NavigateResult {
  ok: boolean;
  screen: Screen;
  redirectedFrom?: Screen;
  reason?: string;
}

export class AppRouter {
  screen: Screen = "splash";
  private stack: Screen[] = [];
  private loggedIn = false;
  selectedGameId: string | null = null;

  setLoggedIn(value: boolean): void {
    this.loggedIn = value;
    if (!value && !isPublicScreen(this.screen)) {
      this.screen = "login";
      this.stack = [];
    }
  }
  get isLoggedIn(): boolean { return this.loggedIn; }

  navigate(to: Screen, params?: { gameId?: string }): NavigateResult {
    if (params?.gameId) this.selectedGameId = params.gameId;
    if ((to === "game-details" || to === "game") && !this.selectedGameId) {
      return { ok: false, screen: this.screen, reason: "No game selected" };
    }
    if (!this.loggedIn && !isPublicScreen(to)) {
      this.stack.push(this.screen);
      this.screen = "login";
      return { ok: false, screen: "login", redirectedFrom: to, reason: "Login required" };
    }
    if (this.loggedIn && (to === "login" || to === "register")) {
      this.stack.push(this.screen);
      this.screen = "home";
      return { ok: true, screen: "home", redirectedFrom: to, reason: "Already logged in" };
    }
    this.stack.push(this.screen);
    this.screen = to;
    return { ok: true, screen: to };
  }

  back(): Screen {
    const prev = this.stack.pop();
    if (prev && (this.loggedIn || isPublicScreen(prev))) this.screen = prev;
    else if (prev) this.screen = "login";
    return this.screen;
  }
}

// ---------------------------------------------------------------------------
// Deep links: gameverse://game/<id>, gameverse://home, gameverse://library
// ---------------------------------------------------------------------------

export type DeepLink =
  | { kind: "game"; gameId: string }
  | { kind: "screen"; screen: Screen }
  | { kind: "invalid"; reason: string };

const GAME_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

export function parseDeepLink(url: string): DeepLink {
  // Reject traversal before URL normalization can hide it (game/../etc).
  if (url.includes("..") || url.includes("\\")) {
    return { kind: "invalid", reason: "Unsafe deep link" };
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { kind: "invalid", reason: "Not a URL" };
  }
  if (parsed.protocol !== "gameverse:") {
    return { kind: "invalid", reason: "Not a gameverse:// link" };
  }
  const host = parsed.hostname;
  const parts = parsed.pathname.split("/").filter(Boolean);
  if (host === "game") {
    const id = parts[0] ?? "";
    if (parts.length !== 1 || !GAME_ID_RE.test(id)) {
      return { kind: "invalid", reason: "Invalid game id" };
    }
    return { kind: "game", gameId: id };
  }
  const screens: Record<string, Screen> = {
    home: "home", discovery: "discovery", library: "library",
    profile: "profile", friends: "friends", settings: "settings",
  };
  if (host in screens && parts.length === 0) return { kind: "screen", screen: screens[host] };
  return { kind: "invalid", reason: `Unknown deep link: ${host}` };
}

export function applyDeepLink(router: AppRouter, url: string): NavigateResult & { link: DeepLink } {
  const link = parseDeepLink(url);
  if (link.kind === "invalid") {
    return { ok: false, screen: router.screen, reason: link.reason, link };
  }
  if (link.kind === "game") {
    return { ...router.navigate("game-details", { gameId: link.gameId }), link };
  }
  return { ...router.navigate(link.screen), link };
}

// ---------------------------------------------------------------------------
// Secure token storage
// ---------------------------------------------------------------------------

export interface TokenStorage {
  getToken(): Promise<string | null>;
  setToken(token: string): Promise<void>;
  clearToken(): Promise<void>;
}

/** Test/dev implementation only. Never use for production sessions. */
export class InMemoryTokenStorage implements TokenStorage {
  private token: string | null = null;
  async getToken(): Promise<string | null> { return this.token; }
  async setToken(token: string): Promise<void> { this.token = token; }
  async clearToken(): Promise<void> { this.token = null; }
}

export interface PreferencesPlugin {
  get(options: { key: string }): Promise<{ value: string | null }>;
  set(options: { key: string; value: string }): Promise<void>;
  remove(options: { key: string }): Promise<void>;
}

/**
 * Production storage backed by the Capacitor Preferences plugin (injected by
 * the native shell). NOTE: Preferences is app-private storage, not a hardware
 * keystore; moving the session token to Android Keystore-backed storage is a
 * tracked hardening item. The token is never kept in plain localStorage.
 */
export class CapacitorTokenStorage implements TokenStorage {
  private readonly key = "gv_session_token";
  private readonly prefs: PreferencesPlugin;
  constructor(prefs: PreferencesPlugin) { this.prefs = prefs; }
  async getToken(): Promise<string | null> {
    return (await this.prefs.get({ key: this.key })).value;
  }
  async setToken(token: string): Promise<void> {
    await this.prefs.set({ key: this.key, value: token });
  }
  async clearToken(): Promise<void> {
    await this.prefs.remove({ key: this.key });
  }
}

// ---------------------------------------------------------------------------
// API client (Phase 1 API, Bearer token)
// ---------------------------------------------------------------------------

export interface ApiUser {
  id: string; username: string; email: string;
  characterType: "boy" | "girl" | null; developerEnabled: boolean;
}

export type FetchLike = (
  url: string, init?: { method?: string; headers?: Record<string, string>; body?: string },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
    this.name = "ApiError";
  }
}

export class GameVerseApi {
  private readonly baseUrl: string;
  private readonly storage: TokenStorage;
  private readonly fetchFn: FetchLike;
  constructor(baseUrl: string, storage: TokenStorage, fetchFn: FetchLike) {
    this.baseUrl = baseUrl;
    this.storage = storage;
    this.fetchFn = fetchFn;
  }

  private async call<T>(path: string, init?: { method?: string; body?: unknown }): Promise<T> {
    const token = await this.storage.getToken();
    const res = await this.fetchFn(`${this.baseUrl.replace(/\/$/, "")}${path}`, {
      method: init?.method ?? "GET",
      headers: {
        "content-type": "application/json",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      ...(init?.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    });
    const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string } & T;
    if (!res.ok || data.ok === false) {
      throw new ApiError(res.status, data.error ?? `Request failed (${res.status})`);
    }
    return data;
  }

  async register(email: string, username: string, password: string): Promise<ApiUser> {
    const r = await this.call<{ token: string; user: ApiUser }>("/api/auth/register",
      { method: "POST", body: { email, username, password } });
    await this.storage.setToken(r.token);
    return r.user;
  }
  async login(email: string, password: string): Promise<ApiUser> {
    const r = await this.call<{ token: string; user: ApiUser }>("/api/auth/login",
      { method: "POST", body: { email, password } });
    await this.storage.setToken(r.token);
    return r.user;
  }
  async logout(): Promise<void> {
    try { await this.call("/api/auth/logout", { method: "POST", body: {} }); }
    finally { await this.storage.clearToken(); }
  }
  async me(): Promise<ApiUser> {
    return (await this.call<{ user: ApiUser }>("/api/me")).user;
  }
  async setCharacter(characterType: "boy" | "girl"): Promise<void> {
    await this.call("/api/me/character", { method: "POST", body: { characterType } });
  }
  async games(): Promise<unknown[]> {
    return (await this.call<{ games: unknown[] }>("/api/games")).games;
  }
}

// ---------------------------------------------------------------------------
// Microphone permission: only ever requested after an explicit user action
// ---------------------------------------------------------------------------

export type MicPermission = "unknown" | "granted" | "denied";
export interface MicPermissionProvider {
  check(): Promise<MicPermission>;
  request(): Promise<MicPermission>;
}

export class MicrophoneGate {
  permission: MicPermission = "unknown";
  private readonly provider: MicPermissionProvider;
  constructor(provider: MicPermissionProvider) { this.provider = provider; }

  async refresh(): Promise<MicPermission> {
    this.permission = await this.provider.check();
    return this.permission;
  }

  /**
   * Request the microphone. Refuses unless the call came from an explicit
   * user action (e.g. tapping "Enable voice"); app start, joining a room or
   * opening settings must never trigger the system prompt by themselves.
   */
  async requestFromUserAction(explicitUserAction: boolean): Promise<MicPermission> {
    if (!explicitUserAction) {
      throw new Error("Microphone permission requires an explicit user action");
    }
    this.permission = await this.provider.request();
    return this.permission;
  }

  get canUseVoice(): boolean { return this.permission === "granted"; }
}

// ---------------------------------------------------------------------------
// Android lifecycle: backgrounding pauses the game, foregrounding resumes
// only if it was running before (never auto-resume a user pause).
// ---------------------------------------------------------------------------

export interface PausableGame {
  pause(): void;
  resume(): void;
  readonly state: string;
}

export class LifecycleHandler {
  private wasRunning = false;
  private readonly game: PausableGame;
  constructor(game: PausableGame) { this.game = game; }

  onAppStateChange(isActive: boolean): "paused" | "resumed" | "none" {
    if (!isActive) {
      this.wasRunning = this.game.state === "running";
      if (this.wasRunning) { this.game.pause(); return "paused"; }
      return "none";
    }
    if (this.wasRunning && this.game.state === "paused") {
      this.wasRunning = false;
      this.game.resume();
      return "resumed";
    }
    this.wasRunning = false;
    return "none";
  }
}
