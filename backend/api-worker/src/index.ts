/**
 * GameVerse API Worker (Phase 1).
 * Auth, profile, developer enablement, character selection, game create/list.
 * Identity always comes from the verified session — never from client-supplied ids.
 */
import {
  validateEmail, validatePassword, validateUsername, validateGameTitle,
  isCharacterType, PLATFORM, validateManifest, PROTECTED_PACKAGE_PATHS,
} from "../../../packages/shared-types/src/index.ts";
import { hashPassword, verifyPassword, newSessionToken, hashToken, newId } from "./auth.ts";

export interface Env {
  DB: D1Database;
  ALLOWED_ORIGIN?: string;
  /** R2 package storage (bucket gameverse-packages). Optional: when the
   *  binding/bucket is absent every package path falls back to the D1
   *  scene_json payload, so the Worker never breaks without R2. */
  PACKAGES?: R2Bucket;
}

const SESSION_DAYS = 30;

function json(data: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json", ...extra },
  });
}
const fail = (status: number, error: string) => json({ ok: false, error }, status);

async function body(req: Request): Promise<Record<string, unknown>> {
  try {
    const v = await req.json();
    return typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

interface UserRow {
  id: string; email: string; username: string; password_hash: string;
  character_type: string | null; developer_enabled: number; is_admin: number;
  suspended_at: string | null; created_at: string; avatar_url: string | null;
}

function publicUser(u: UserRow) {
  return {
    id: u.id, username: u.username, email: u.email, avatarUrl: u.avatar_url,
    characterType: u.character_type, developerEnabled: u.developer_enabled === 1,
    isAdmin: u.is_admin === 1, createdAt: u.created_at,
  };
}

async function currentUser(req: Request, env: Env): Promise<UserRow | null> {
  const auth = req.headers.get("authorization");
  const cookie = req.headers.get("cookie") ?? "";
  const cookieToken = /(?:^|;\s*)gv_session=([^;]+)/.exec(cookie)?.[1];
  const token = auth?.startsWith("Bearer ") ? auth.slice(7) : cookieToken;
  if (!token) return null;
  const row = await env.DB.prepare(
    `SELECT u.*, p.avatar_url FROM sessions s
     JOIN users u ON u.id = s.user_id
     LEFT JOIN user_profiles p ON p.user_id = u.id
     WHERE s.token_hash = ? AND s.expires_at > datetime('now')`,
  ).bind(await hashToken(token)).first<UserRow>();
  return row ?? null;
}

async function startSession(env: Env, userId: string): Promise<string> {
  const token = newSessionToken();
  const expires = new Date(Date.now() + SESSION_DAYS * 86400_000).toISOString();
  await env.DB.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)")
    .bind(await hashToken(token), userId, expires).run();
  return token;
}

function sessionCookie(token: string, req: Request): string {
  const secure = new URL(req.url).protocol === "https:" ? "; Secure" : "";
  return `gv_session=${token}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}${secure}`;
}

// ---------------------------------------------------------------------------
// Developer game deployment.
// Owner rule: NO game is built into the Android app. Every playable game is
// deployed from a developer account as a version (manifest + scene JSON),
// then published; the app only fetches published scenes from the API.
// ---------------------------------------------------------------------------
const MAX_SCENE_BYTES = 2 * 1024 * 1024; // long courses (e.g. 1400-platform parkour)
const VERSION_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const bounded = (v: number, max: number) => Math.abs(v) <= max;

export function validateScene(scene: unknown): string | null {
  if (typeof scene !== "object" || scene === null || Array.isArray(scene)) {
    return "scene must be an object";
  }
  const o = scene as Record<string, unknown>;
  // format "3d" = third-person 3D scene v3; absent/"2d" = legacy 2D scene.
  const is3d = o.format === "3d";
  if (o.format !== undefined && o.format !== "3d" && o.format !== "2d") {
    return 'scene.format must be "3d" or "2d"';
  }
  const point = (v: unknown): v is Record<string, unknown> =>
    typeof v === "object" && v !== null && !Array.isArray(v)
    && isNum((v as Record<string, unknown>).x)
    && isNum((v as Record<string, unknown>).y)
    && bounded((v as Record<string, unknown>).x as number, 1e6)
    && bounded((v as Record<string, unknown>).y as number, 1e6)
    && (!is3d || (isNum((v as Record<string, unknown>).z)
      && bounded((v as Record<string, unknown>).z as number, 1e6)));
  const pointShape = is3d ? "{x, y, z}" : "{x, y}";
  if (!point(o.spawn)) return `scene.spawn must be ${pointShape} finite numbers`;
  if (!Array.isArray(o.platforms) || o.platforms.length < 1 || o.platforms.length > 5000) {
    return "scene.platforms must be an array of 1-5000 platforms";
  }
  for (const [i, raw] of o.platforms.entries()) {
    const p = raw as Record<string, unknown>;
    const bad = !p || !isNum(p.x) || !isNum(p.y) || !isNum(p.w) || !isNum(p.h)
      || !bounded(p.x, 1e6) || !bounded(p.y, 1e6)
      || p.w <= 0 || p.h <= 0 || p.w > 100000 || p.h > 100000
      || (is3d && (!isNum(p.z) || !isNum(p.d) || !bounded(p.z, 1e6)
        || p.d <= 0 || p.d > 100000))
      || (p.color !== undefined && (typeof p.color !== "string" || p.color.length > 32));
    if (bad) {
      return is3d
        ? `scene.platforms[${i}] must be {x, y, z, w, d, h} with 0 < w,d,h <= 100000`
        : `scene.platforms[${i}] must be {x, y, w, h} with 0 < w,h <= 100000`;
    }
  }
  const checkpoints = o.checkpoints ?? [];
  if (!Array.isArray(checkpoints) || checkpoints.length > 200) {
    return "scene.checkpoints must be an array of at most 200 checkpoints";
  }
  for (const [i, raw] of checkpoints.entries()) {
    if (!point(raw)) return `scene.checkpoints[${i}] must be ${pointShape} finite numbers`;
  }
  const f = o.finish as Record<string, unknown> | undefined;
  if (!f || !isNum(f.x) || !isNum(f.y) || !isNum(f.w) || !isNum(f.h)
    || !bounded(f.x, 1e6) || !bounded(f.y, 1e6)
    || f.w <= 0 || f.h <= 0 || f.w > 100000 || f.h > 100000
    || (is3d && (!isNum(f.z) || !isNum(f.d) || !bounded(f.z, 1e6)
      || f.d <= 0 || f.d > 100000))) {
    return is3d
      ? "scene.finish must be {x, y, z, w, d, h} with 0 < w,d,h <= 100000"
      : "scene.finish must be {x, y, w, h} with 0 < w,h <= 100000";
  }
  if (o.voidY !== undefined && (!isNum(o.voidY) || !bounded(o.voidY, 1e6))) {
    return "scene.voidY must be a finite number";
  }
  return null;
}

export function validateDeployManifest(manifest: unknown, gameTitle: string): string | null {
  if (manifest === undefined || manifest === null) return null; // auto-built by client
  if (typeof manifest !== "object" || Array.isArray(manifest)) return "manifest must be an object";
  const m = manifest as Record<string, unknown>;
  if (m.offlineSupported !== undefined && typeof m.offlineSupported !== "boolean") {
    return "manifest.offlineSupported must be a boolean";
  }
  if (m.title !== undefined && m.title !== gameTitle) {
    return "manifest.title must match the game title";
  }
  if (m.maxPlayers !== undefined
    && (typeof m.maxPlayers !== "number" || m.maxPlayers < 1 || m.maxPlayers > PLATFORM.maxPlayersPerRoom)) {
    return `manifest.maxPlayers must be 1-${PLATFORM.maxPlayersPerRoom}`;
  }
  // Protected Boy/Girl system can never be replaced by a developer deploy.
  const cs = m.characterSystem as Record<string, unknown> | undefined;
  if (cs !== undefined) {
    if (typeof cs !== "object" || cs === null) return "manifest.characterSystem must be an object";
    if (cs.protected !== undefined && cs.protected !== true) {
      return "The Boy/Girl character system is protected and cannot be unprotected";
    }
    if (cs.characters !== undefined
      && (!Array.isArray(cs.characters)
        || cs.characters.some((c) => c !== "boy" && c !== "girl"))) {
      return "manifest.characterSystem.characters may only contain 'boy' and 'girl'";
    }
    for (const key of ["movement", "animation", "model", "rig", "controller"]) {
      const v = cs[key];
      if (v !== undefined && v !== "platform-controlled") {
        return `manifest.characterSystem.${key} is platform-controlled and cannot be replaced`;
      }
    }
  }
  // Any string anywhere in the manifest pointing at protected paths is rejected.
  const stack: unknown[] = [m];
  while (stack.length) {
    const v = stack.pop();
    if (typeof v === "string") {
      const lower = v.toLowerCase();
      if (PROTECTED_PACKAGE_PATHS.some((p) => lower.includes(p))) {
        return `Protected platform asset may not be replaced: ${v}`;
      }
    } else if (Array.isArray(v)) stack.push(...v);
    else if (typeof v === "object" && v !== null) stack.push(...Object.values(v));
  }
  // Full package manifests (formatVersion 1) get the shared validator too.
  if (m.formatVersion !== undefined) {
    const problems = validateManifest(m);
    if (problems.length) return problems.join("; ");
  }
  return null;
}

interface GameRow {
  id: string; developer_id: string; title: string; status: string;
  current_version_id: string | null; max_players: number;
}

// ---------------------------------------------------------------------------
// Hybrid local game runtime: downloadable packages.
// The app downloads the published version's scene payload, verifies its
// SHA-256 against the manifest, caches it locally and can play offline;
// multiplayer/economy remain server-authoritative when online. Only a
// published game whose current version is published is ever downloadable —
// draft/in_review/rejected/superseded payloads are never served as "latest".
// ---------------------------------------------------------------------------
export const ENGINE_VERSION = "1.0.0";
export const RUNTIME_VERSION = "1.0.0";

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

interface PackageVersionRow {
  id: string; game_id: string; version: string; status: string;
  scene_json: string | null; content_hash: string | null;
  package_size: number | null; engine_version: string | null;
  min_runtime_version: string | null; offline_supported: number | null;
  published_at: string | null;
}

/**
 * Backfill content_hash/package_size for versions deployed before migration
 * 0006 (or otherwise missing them). The hash is over the exact scene_json
 * string bytes — the same bytes GET .../package/download serves — so the
 * app can verify the downloaded payload byte for byte.
 */
async function ensurePackageMeta(env: Env, v: PackageVersionRow): Promise<PackageVersionRow> {
  if (v.scene_json && (!v.content_hash || v.package_size === null || v.package_size === undefined)) {
    v.content_hash = await sha256Hex(v.scene_json);
    v.package_size = new TextEncoder().encode(v.scene_json).length;
    await env.DB.prepare(
      "UPDATE game_versions SET content_hash = ?, package_size = ? WHERE id = ?",
    ).bind(v.content_hash, v.package_size, v.id).run();
  }
  return v;
}

export function buildPackageManifest(game: GameRow, v: PackageVersionRow) {
  return {
    gameId: game.id,
    name: game.title,
    developerId: game.developer_id,
    packageVersion: v.version,
    engineVersion: v.engine_version ?? ENGINE_VERSION,
    minimumRuntimeVersion: v.min_runtime_version ?? RUNTIME_VERSION,
    entryScene: "scenes/main.scene",
    assets: [] as string[],
    scripts: [] as string[],
    permissions: [] as string[],
    packageSize: v.package_size
      ?? (v.scene_json ? new TextEncoder().encode(v.scene_json).length : 0),
    contentHash: v.content_hash,
    publishedAt: v.published_at ?? null,
    offlineSupported: v.offline_supported !== 0,
    downloadUrl: `/api/games/${game.id}/package/download`,
  };
}

interface PublishedPackage {
  game: GameRow;
  version: PackageVersionRow & { scene_json: string };
  manifest: ReturnType<typeof buildPackageManifest>;
}

/** Published game + published current version with a payload, else null. */
async function publishedPackage(env: Env, gameId: string): Promise<PublishedPackage | null> {
  const game = await env.DB.prepare("SELECT * FROM games WHERE id = ?")
    .bind(gameId).first<GameRow>();
  if (!game || game.status !== "published" || !game.current_version_id) return null;
  const version = await env.DB.prepare("SELECT * FROM game_versions WHERE id = ?")
    .bind(game.current_version_id).first<PackageVersionRow>();
  if (!version || version.game_id !== game.id || version.status !== "published"
      || !version.scene_json) {
    return null;
  }
  await ensurePackageMeta(env, version);
  return {
    game,
    version: version as PackageVersionRow & { scene_json: string },
    manifest: buildPackageManifest(game, version),
  };
}


// ---- R2 package storage (optional, D1 fallback) ---------------------------
export function packageR2Key(gameId: string, version: string): string {
  return `games/${gameId}/${version}/package.json`;
}

/** Best-effort R2 write; missing binding or R2 errors never fail a request. */
export async function putPackageToR2(
  env: Env, gameId: string, version: string, payload: string,
): Promise<boolean> {
  if (!env.PACKAGES) return false;
  try {
    await env.PACKAGES.put(packageR2Key(gameId, version), payload, {
      httpMetadata: { contentType: "application/json" },
    });
    return true;
  } catch (e) {
    console.error("R2 package put failed", e);
    return false;
  }
}

/** Parse a single HTTP Range (bytes=start-end | start- | -suffix). */
export function parseRange(
  header: string | null, total: number,
): { start: number; end: number } | "invalid" | null {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || (m[1] === "" && m[2] === "") || total <= 0) return "invalid";
  let start: number; let end: number;
  if (m[1] === "") { // suffix: last N bytes
    const n = Number(m[2]);
    if (n <= 0) return "invalid";
    start = Math.max(0, total - n); end = total - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === "" ? total - 1 : Math.min(Number(m[2]), total - 1);
  }
  if (start > end || start >= total) return "invalid";
  return { start, end };
}

export const MAX_SAVE_BYTES = 64 * 1024;

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    const path = url.pathname;
    // Website origin plus the Capacitor Android app origins
    // (androidScheme "https" => https://localhost; iOS/legacy => capacitor://localhost).
    const allowedOrigins = new Set([
      env.ALLOWED_ORIGIN ?? "*",
      "https://localhost",
      "capacitor://localhost",
      "http://localhost",
    ]);
    const requestOrigin = req.headers.get("origin") ?? "";
    const origin = allowedOrigins.has(requestOrigin)
      ? requestOrigin
      : (env.ALLOWED_ORIGIN ?? "*");
    const cors: Record<string, string> = {
      "access-control-allow-origin": origin,
      "access-control-allow-credentials": "true",
      "access-control-allow-headers": "content-type, authorization, range",
      "access-control-expose-headers": "content-range, accept-ranges, content-length, x-content-sha256, x-package-version",
      "access-control-allow-methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
      vary: "origin",
    };
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    const reply = (r: Response) => {
      for (const [k, v] of Object.entries(cors)) r.headers.set(k, v);
      return r;
    };

    try {
      if (path === "/api/health" && req.method === "GET") {
        return reply(json({ ok: true, service: "gameverse-api", version: "0.1.0" }));
      }

      if (path === "/api/auth/register" && req.method === "POST") {
        const b = await body(req);
        const err = validateEmail(b.email) ?? validateUsername(b.username) ?? validatePassword(b.password);
        if (err) return reply(fail(400, err));
        const id = newId();
        try {
          await env.DB.batch([
            env.DB.prepare(
              "INSERT INTO users (id, email, username, password_hash) VALUES (?, ?, ?, ?)",
            ).bind(id, String(b.email).trim(), String(b.username), await hashPassword(String(b.password))),
            env.DB.prepare("INSERT INTO user_profiles (user_id) VALUES (?)").bind(id),
            env.DB.prepare("INSERT INTO user_roles (user_id, role) VALUES (?, 'player')").bind(id),
          ]);
        } catch (e) {
          if (String(e).includes("UNIQUE")) return reply(fail(409, "Email or username is already taken"));
          throw e;
        }
        const token = await startSession(env, id);
        const user = await currentUser(new Request(req.url, { headers: { authorization: `Bearer ${token}` } }), env);
        return reply(json({ ok: true, token, user: user ? publicUser(user) : null }, 201,
          { "set-cookie": sessionCookie(token, req) }));
      }

      if (path === "/api/auth/login" && req.method === "POST") {
        const b = await body(req);
        const email = typeof b.email === "string" ? b.email.trim() : "";
        const ip = req.headers.get("cf-connecting-ip") ?? "";
        const recent = await env.DB.prepare(
          `SELECT COUNT(*) AS n FROM login_attempts
           WHERE email = ? AND success = 0 AND created_at > datetime('now', '-15 minutes')`,
        ).bind(email).first<{ n: number }>();
        if ((recent?.n ?? 0) >= 10) return reply(fail(429, "Too many failed logins. Try again in 15 minutes."));
        const user = await env.DB.prepare(
          "SELECT u.*, p.avatar_url FROM users u LEFT JOIN user_profiles p ON p.user_id = u.id WHERE u.email = ?",
        ).bind(email).first<UserRow>();
        const ok = user !== null && typeof b.password === "string"
          && await verifyPassword(b.password, user.password_hash);
        await env.DB.prepare("INSERT INTO login_attempts (id, email, ip, success) VALUES (?, ?, ?, ?)")
          .bind(newId(), email, ip, ok ? 1 : 0).run();
        if (!ok || !user) return reply(fail(401, "Invalid email or password"));
        if (user.suspended_at) return reply(fail(403, "This account is suspended"));
        const token = await startSession(env, user.id);
        return reply(json({ ok: true, token, user: publicUser(user) }, 200,
          { "set-cookie": sessionCookie(token, req) }));
      }

      if (path === "/api/auth/logout" && req.method === "POST") {
        const auth = req.headers.get("authorization");
        const cookieToken = /(?:^|;\s*)gv_session=([^;]+)/.exec(req.headers.get("cookie") ?? "")?.[1];
        const token = auth?.startsWith("Bearer ") ? auth.slice(7) : cookieToken;
        if (token) {
          await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?")
            .bind(await hashToken(token)).run();
        }
        return reply(json({ ok: true }, 200,
          { "set-cookie": "gv_session=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0" }));
      }

      if (path === "/api/me" && req.method === "GET") {
        const user = await currentUser(req, env);
        if (!user) return reply(fail(401, "Not signed in"));
        return reply(json({ ok: true, user: publicUser(user) }));
      }

      if (path === "/api/me/developer" && req.method === "POST") {
        const user = await currentUser(req, env);
        if (!user) return reply(fail(401, "Not signed in"));
        await env.DB.batch([
          env.DB.prepare("UPDATE users SET developer_enabled = 1 WHERE id = ?").bind(user.id),
          env.DB.prepare("INSERT OR IGNORE INTO user_roles (user_id, role) VALUES (?, 'developer')").bind(user.id),
        ]);
        return reply(json({ ok: true, developerEnabled: true }));
      }

      if (path === "/api/me/character" && req.method === "POST") {
        const user = await currentUser(req, env);
        if (!user) return reply(fail(401, "Not signed in"));
        const b = await body(req);
        if (!isCharacterType(b.characterType)) return reply(fail(400, "characterType must be 'boy' or 'girl'"));
        await env.DB.prepare("UPDATE users SET character_type = ? WHERE id = ?")
          .bind(b.characterType, user.id).run();
        return reply(json({ ok: true, characterType: b.characterType }));
      }

      if (path === "/api/games" && req.method === "GET") {
        // Public discovery: published games only.
        const { results } = await env.DB.prepare(
          `SELECT g.id, g.developer_id, u.username AS developer_username, g.title,
                  g.description, g.category, g.thumbnail_url, g.status, g.max_players,
                  g.play_count, g.created_at, g.updated_at, v.version AS current_version
           FROM games g JOIN users u ON u.id = g.developer_id
           LEFT JOIN game_versions v ON v.id = g.current_version_id
           WHERE g.status = 'published' ORDER BY g.play_count DESC LIMIT 100`,
        ).all();
        return reply(json({ ok: true, games: results }));
      }

      if (path === "/api/games" && req.method === "POST") {
        const user = await currentUser(req, env);
        if (!user) return reply(fail(401, "Not signed in"));
        if (user.developer_enabled !== 1) return reply(fail(403, "Enable developer access first"));
        const b = await body(req);
        const err = validateGameTitle(b.title);
        if (err) return reply(fail(400, err));
        const maxPlayers = typeof b.maxPlayers === "number" ? b.maxPlayers : 20;
        if (maxPlayers < 1 || maxPlayers > PLATFORM.maxPlayersPerRoom) {
          return reply(fail(400, `maxPlayers must be 1-${PLATFORM.maxPlayersPerRoom}`));
        }
        const id = newId();
        await env.DB.prepare(
          `INSERT INTO games (id, developer_id, title, description, category, max_players)
           VALUES (?, ?, ?, ?, ?, ?)`,
        ).bind(id, user.id, String(b.title).trim(),
          typeof b.description === "string" ? b.description.slice(0, 2000) : "",
          typeof b.category === "string" ? b.category : "adventure", maxPlayers).run();
        return reply(json({ ok: true, game: { id, status: "draft" } }, 201));
      }

      if (path === "/api/developer/games" && req.method === "GET") {
        const user = await currentUser(req, env);
        if (!user) return reply(fail(401, "Not signed in"));
        const { results } = await env.DB.prepare(
          `SELECT g.*, v.version AS current_version FROM games g
           LEFT JOIN game_versions v ON v.id = g.current_version_id
           WHERE g.developer_id = ? ORDER BY g.updated_at DESC`,
        ).bind(user.id).all();
        return reply(json({ ok: true, games: results }));
      }

      // ---- Published-game management (owner only) -------------------------
      const manageMatch = /^\/api\/developer\/games\/([^/]+)(?:\/(unpublish|republish))?$/.exec(path);
      if (manageMatch && ((req.method === "PATCH" || req.method === "DELETE") && !manageMatch[2]
          || req.method === "POST" && manageMatch[2])) {
        const user = await currentUser(req, env);
        if (!user) return reply(fail(401, "Not signed in"));
        if (user.developer_enabled !== 1) return reply(fail(403, "Enable developer access first"));
        const game = await env.DB.prepare("SELECT * FROM games WHERE id = ?")
          .bind(manageMatch[1]).first<GameRow & Record<string, unknown>>();
        if (!game) return reply(fail(404, "Game not found"));
        if (game.developer_id !== user.id) {
          return reply(fail(403, "You can only manage your own games"));
        }
        const fetchGame = () => env.DB.prepare(
          `SELECT g.*, v.version AS current_version FROM games g
           LEFT JOIN game_versions v ON v.id = g.current_version_id WHERE g.id = ?`,
        ).bind(game.id).first();

        if (req.method === "PATCH") {
          const b = await body(req);
          const sets: string[] = []; const vals: unknown[] = [];
          if (b.title !== undefined) {
            if (typeof b.title !== "string" || b.title.trim().length < 3 || b.title.trim().length > 80) {
              return reply(fail(400, "Title must be 3-80 characters"));
            }
            sets.push("title = ?"); vals.push(b.title.trim());
          }
          if (b.description !== undefined) {
            if (typeof b.description !== "string" || b.description.length > 2000) {
              return reply(fail(400, "Description must be at most 2000 characters"));
            }
            sets.push("description = ?"); vals.push(b.description);
          }
          if (b.category !== undefined) {
            const categories = ["adventure", "obby", "roleplay", "racing", "tycoon",
              "horror", "simulator", "puzzle", "sports", "other"];
            if (typeof b.category !== "string" || !categories.includes(b.category)) {
              return reply(fail(400, `Category must be one of: ${categories.join(", ")}`));
            }
            sets.push("category = ?"); vals.push(b.category);
          }
          if (b.maxPlayers !== undefined) {
            if (typeof b.maxPlayers !== "number" || !Number.isInteger(b.maxPlayers)
                || b.maxPlayers < 1 || b.maxPlayers > PLATFORM.maxPlayersPerRoom) {
              return reply(fail(400, `maxPlayers must be 1-${PLATFORM.maxPlayersPerRoom}`));
            }
            sets.push("max_players = ?"); vals.push(b.maxPlayers);
          }
          if (b.thumbnailUrl !== undefined) {
            if (b.thumbnailUrl === null || b.thumbnailUrl === "") {
              sets.push("thumbnail_url = ?"); vals.push(null);
            } else if (typeof b.thumbnailUrl === "string" && b.thumbnailUrl.length <= 2048
                && /^https:\/\/[^\s]+$/.test(b.thumbnailUrl)) {
              sets.push("thumbnail_url = ?"); vals.push(b.thumbnailUrl);
            } else {
              return reply(fail(400, "thumbnailUrl must be an https URL or empty"));
            }
          }
          if (!sets.length) return reply(fail(400, "Nothing to update"));
          await env.DB.prepare(
            `UPDATE games SET ${sets.join(", ")}, updated_at = datetime('now') WHERE id = ?`,
          ).bind(...vals, game.id).run();
          return reply(json({ ok: true, game: await fetchGame() }));
        }

        if (manageMatch[2] === "unpublish") {
          if (game.status === "taken_down") {
            return reply(fail(403, "This game was taken down by moderation"));
          }
          // Keep current_version_id so republish restores the same version.
          await env.DB.prepare(
            "UPDATE games SET status = 'draft', updated_at = datetime('now') WHERE id = ?",
          ).bind(game.id).run();
          return reply(json({ ok: true, game: await fetchGame() }));
        }

        if (manageMatch[2] === "republish") {
          if (game.status === "taken_down") {
            return reply(fail(403, "This game was taken down by moderation"));
          }
          if (game.status === "published") {
            return reply(json({ ok: true, game: await fetchGame() }));
          }
          if (!game.current_version_id) {
            return reply(fail(409,
              "No published version yet — deploy a version and publish it first"));
          }
          const version = await env.DB.prepare(
            "SELECT id, game_id, version, status FROM game_versions WHERE id = ?",
          ).bind(game.current_version_id)
            .first<{ id: string; game_id: string; version: string; status: string }>();
          if (!version || version.game_id !== game.id
              || (version.status !== "published" && version.status !== "superseded")) {
            return reply(fail(409,
              "No published version yet — deploy a version and publish it first"));
          }
          await env.DB.batch([
            env.DB.prepare(
              "UPDATE game_versions SET status = 'superseded' WHERE game_id = ? AND status = 'published' AND id != ?",
            ).bind(game.id, version.id),
            env.DB.prepare(
              "UPDATE game_versions SET status = 'published', published_at = datetime('now') WHERE id = ?",
            ).bind(version.id),
            env.DB.prepare(
              "UPDATE games SET status = 'published', updated_at = datetime('now') WHERE id = ?",
            ).bind(game.id),
          ]);
          return reply(json({ ok: true, game: await fetchGame() }));
        }

        // DELETE: economy ledger/history must never be deleted. Tables with
        // non-cascade game_id FKs (game_coin_ledger, game_purchase_orders,
        // developer_earnings_ledger, economy_fraud_flags, game_sessions) and
        // non-zero player coin wallets block deletion — unpublish instead.
        const blockers = await env.DB.prepare(
          `SELECT
             (SELECT COUNT(*) FROM game_coin_ledger WHERE game_id = ?) +
             (SELECT COUNT(*) FROM game_purchase_orders WHERE game_id = ?) +
             (SELECT COUNT(*) FROM developer_earnings_ledger WHERE game_id = ?) +
             (SELECT COUNT(*) FROM economy_fraud_flags WHERE game_id = ?) +
             (SELECT COUNT(*) FROM game_sessions WHERE game_id = ?) +
             (SELECT COUNT(*) FROM game_wallets WHERE game_id = ? AND balance != 0)
             AS n`,
        ).bind(game.id, game.id, game.id, game.id, game.id, game.id)
          .first<{ n: number }>();
        if ((blockers?.n ?? 0) > 0) {
          return reply(fail(409,
            "This game has economy/player history that must be kept, so it cannot be deleted. Unpublish it instead to hide it from players."));
        }
        // Remaining references cascade (versions, assets, settings, packages,
        // shop items, library); delete versions explicitly too for safety.
        await env.DB.batch([
          env.DB.prepare("DELETE FROM game_versions WHERE game_id = ?").bind(game.id),
          env.DB.prepare("DELETE FROM games WHERE id = ?").bind(game.id),
        ]);
        return reply(json({ ok: true, deleted: game.id }));
      }


      const deployMatch = /^\/api\/developer\/games\/([^/]+)\/versions$/.exec(path);
      if (deployMatch && (req.method === "POST" || req.method === "GET")) {
        const user = await currentUser(req, env);
        if (!user) return reply(fail(401, "Not signed in"));
        if (user.developer_enabled !== 1) return reply(fail(403, "Enable developer access first"));
        const game = await env.DB.prepare("SELECT * FROM games WHERE id = ?")
          .bind(deployMatch[1]).first<GameRow>();
        if (!game) return reply(fail(404, "Game not found"));
        if (game.developer_id !== user.id) return reply(fail(403, "You can only deploy versions of your own games"));
        if (req.method === "GET") {
          const { results } = await env.DB.prepare(
            `SELECT id, game_id, version, status, created_at, published_at,
                    content_hash, package_size, offline_supported, engine_version
             FROM game_versions WHERE game_id = ? ORDER BY created_at DESC`,
          ).bind(game.id).all();
          return reply(json({ ok: true, versions: results }));
        }
        const b = await body(req);
        if (typeof b.version !== "string" || !VERSION_RE.test(b.version)) {
          return reply(fail(400, "version must look like 1.0.0"));
        }
        const sceneJson = JSON.stringify(b.scene ?? null);
        const sceneBytes = new TextEncoder().encode(sceneJson).length;
        if (sceneBytes > MAX_SCENE_BYTES) {
          return reply(fail(413, "scene JSON is over 2MB"));
        }
        const sceneErr = validateScene(b.scene);
        if (sceneErr) return reply(fail(400, sceneErr));
        const manifestErr = validateDeployManifest(b.manifest, game.title);
        if (manifestErr) return reply(fail(400, manifestErr));
        const manifest = (b.manifest as Record<string, unknown> | undefined) ?? {
          title: game.title, version: b.version, maxPlayers: game.max_players,
          characterSystem: { protected: true, characters: ["boy", "girl"],
            movement: "platform-controlled", animation: "platform-controlled" },
        };
        const versionId = newId();
        // Package metadata for the hybrid local runtime. content_hash is
        // the SHA-256 of the exact scene_json bytes the app will download.
        // NOTE: the first five bind args keep their historical order
        // (id, game_id, version, manifest_json, scene_json); package
        // columns are appended after them.
        const contentHash = await sha256Hex(sceneJson);
        const offlineSupported = manifest.offlineSupported === false ? 0 : 1;
        const releaseNotes = typeof manifest.releaseNotes === "string"
          ? manifest.releaseNotes.slice(0, 2000) : null;
        try {
          await env.DB.prepare(
            `INSERT INTO game_versions
               (id, game_id, version, manifest_json, scene_json, status,
                content_hash, package_size, engine_version,
                min_runtime_version, offline_supported, release_notes)
             VALUES (?, ?, ?, ?, ?, 'in_review', ?, ?, ?, ?, ?, ?)`,
          ).bind(versionId, game.id, b.version, JSON.stringify(manifest), sceneJson,
            contentHash, sceneBytes, ENGINE_VERSION, RUNTIME_VERSION,
            offlineSupported, releaseNotes).run();
        } catch (e) {
          if (String(e).includes("UNIQUE")) {
            return reply(fail(409, `Version ${b.version} already exists for this game`));
          }
          throw e;
        }
        await putPackageToR2(env, game.id, b.version, sceneJson);
        return reply(json({ ok: true, version: {
          id: versionId, version: b.version, status: "in_review",
          contentHash, packageSize: sceneBytes,
          offlineSupported: offlineSupported === 1,
        } }, 201));
      }

      const publishMatch = /^\/api\/developer\/games\/([^/]+)\/publish$/.exec(path);
      if (publishMatch && req.method === "POST") {
        const user = await currentUser(req, env);
        if (!user) return reply(fail(401, "Not signed in"));
        if (user.developer_enabled !== 1) return reply(fail(403, "Enable developer access first"));
        const game = await env.DB.prepare("SELECT * FROM games WHERE id = ?")
          .bind(publishMatch[1]).first<GameRow>();
        if (!game) return reply(fail(404, "Game not found"));
        if (game.developer_id !== user.id) return reply(fail(403, "You can only publish your own games"));
        if (game.status === "taken_down") return reply(fail(403, "This game was taken down by moderation"));
        const b = await body(req);
        if (typeof b.versionId !== "string" || !b.versionId) {
          return reply(fail(400, "versionId is required"));
        }
        const version = await env.DB.prepare(
          "SELECT id, game_id, version, status, scene_json FROM game_versions WHERE id = ?",
        ).bind(b.versionId).first<{ id: string; game_id: string; version: string;
          status: string; scene_json: string | null }>();
        if (!version || version.game_id !== game.id) {
          return reply(fail(404, "Version not found for this game"));
        }
        if (version.status === "rejected") return reply(fail(403, "This version was rejected by moderation"));
        // Owner self-publish for now; admin review/takedown exists separately
        // (Phase 8) and can still reject versions or take the game down.
        await env.DB.batch([
          env.DB.prepare(
            "UPDATE game_versions SET status = 'superseded' WHERE game_id = ? AND status = 'published' AND id != ?",
          ).bind(game.id, version.id),
          env.DB.prepare(
            "UPDATE game_versions SET status = 'published', published_at = datetime('now') WHERE id = ?",
          ).bind(version.id),
          env.DB.prepare(
            "UPDATE games SET status = 'published', current_version_id = ?, updated_at = datetime('now') WHERE id = ?",
          ).bind(version.id, game.id),
        ]);
        if (version.scene_json) {
          await putPackageToR2(env, game.id, version.version, version.scene_json);
        }
        return reply(json({ ok: true, game: { id: game.id, status: "published" },
          version: { id: version.id, version: version.version, status: "published" } }));
      }

      const sceneMatch = /^\/api\/games\/([^/]+)\/scene$/.exec(path);
      if (sceneMatch && req.method === "GET") {
        // The app plays only what a developer deployed AND published.
        const row = await env.DB.prepare(
          `SELECT g.id, g.title, v.version, v.manifest_json, v.scene_json
           FROM games g JOIN game_versions v ON v.id = g.current_version_id
           WHERE g.id = ? AND g.status = 'published' AND v.status = 'published'`,
        ).bind(sceneMatch[1]).first<{ id: string; title: string; version: string;
          manifest_json: string | null; scene_json: string | null }>();
        if (!row || !row.scene_json) return reply(fail(404, "Game not found or not published"));
        return reply(json({ ok: true,
          game: { id: row.id, title: row.title, version: row.version },
          manifest: row.manifest_json ? JSON.parse(row.manifest_json) : null,
          scene: JSON.parse(row.scene_json) }));
      }

      // ---- Hybrid local runtime: packages, downloads, installs ----------
      const packageMatch =
        /^\/api\/games\/([^/]+)\/package\/(latest|manifest|download|versions)$/.exec(path);
      if (packageMatch && req.method === "GET") {
        const pkg = await publishedPackage(env, packageMatch[1]);
        if (!pkg) return reply(fail(404, "Game not found or not published"));
        if (packageMatch[2] === "download") {
          // Raw payload the app caches locally; hash is over these bytes.
          // Served from R2 when present, else the D1 scene_json (which is
          // then lazily backfilled into R2). Supports Range for the app's
          // pause/resume download manager.
          const total = pkg.manifest.packageSize
            || new TextEncoder().encode(pkg.version.scene_json).length;
          const range = parseRange(req.headers.get("range"), total);
          const baseHeaders: Record<string, string> = {
            "content-type": "application/json",
            "accept-ranges": "bytes",
            "x-content-sha256": pkg.manifest.contentHash ?? "",
            "x-package-version": pkg.version.version,
          };
          if (range === "invalid") {
            return reply(new Response(null, { status: 416, headers: {
              ...baseHeaders, "content-range": `bytes */${total}`,
            } }));
          }
          const start = range ? range.start : 0;
          const end = range ? range.end : total - 1;
          const length = end - start + 1;
          const headers: Record<string, string> = {
            ...baseHeaders, "content-length": String(length),
          };
          if (range) headers["content-range"] = `bytes ${start}-${end}/${total}`;
          const status = range ? 206 : 200;
          if (env.PACKAGES) {
            try {
              const obj = await env.PACKAGES.get(
                packageR2Key(pkg.game.id, pkg.version.version),
                range ? { range: { offset: start, length } } : undefined);
              if (obj) return reply(new Response(obj.body, { status, headers }));
            } catch (e) {
              console.error("R2 package get failed, falling back to D1", e);
            }
            // Lazy backfill so the next download is served from R2.
            await putPackageToR2(env, pkg.game.id, pkg.version.version,
              pkg.version.scene_json);
          }
          const bytes = new TextEncoder().encode(pkg.version.scene_json);
          return reply(new Response(bytes.slice(start, end + 1), { status, headers }));
        }
        if (packageMatch[2] === "versions") {
          // Public history: published/superseded only — never in_review,
          // rejected or draft versions.
          const { results } = await env.DB.prepare(
            `SELECT id, game_id, version, status, scene_json, content_hash,
                    package_size, offline_supported, published_at
             FROM game_versions
             WHERE game_id = ? AND status IN ('published', 'superseded')
             ORDER BY published_at DESC, created_at DESC`,
          ).bind(pkg.game.id).all<PackageVersionRow>();
          const versions = [];
          for (const v of results) {
            await ensurePackageMeta(env, v);
            versions.push({
              id: v.id, version: v.version, status: v.status,
              publishedAt: v.published_at ?? null,
              contentHash: v.content_hash, packageSize: v.package_size,
              offlineSupported: v.offline_supported !== 0,
            });
          }
          return reply(json({ ok: true, versions }));
        }
        // latest | manifest
        return reply(json({ ok: true, manifest: pkg.manifest }));
      }

      const downloadSessionMatch = /^\/api\/games\/([^/]+)\/download-session$/.exec(path);
      if (downloadSessionMatch && req.method === "POST") {
        const user = await currentUser(req, env);
        if (!user) return reply(fail(401, "Not signed in"));
        const pkg = await publishedPackage(env, downloadSessionMatch[1]);
        if (!pkg) return reply(fail(404, "Game not found or not published"));
        const downloadId = newId();
        const expiresAt = new Date(Date.now() + 3600_000).toISOString();
        await env.DB.prepare(
          `INSERT INTO game_download_sessions
             (id, user_id, game_id, version_id, status, expires_at)
           VALUES (?, ?, ?, ?, 'created', ?)`,
        ).bind(downloadId, user.id, pkg.game.id, pkg.version.id, expiresAt).run();
        return reply(json({ ok: true, downloadId, expiresAt,
          manifest: pkg.manifest, downloadUrl: pkg.manifest.downloadUrl }, 201));
      }

      const installRecordMatch = /^\/api\/games\/([^/]+)\/install-record$/.exec(path);
      if (installRecordMatch && req.method === "POST") {
        const user = await currentUser(req, env);
        if (!user) return reply(fail(401, "Not signed in"));
        const game = await env.DB.prepare("SELECT * FROM games WHERE id = ?")
          .bind(installRecordMatch[1]).first<GameRow>();
        if (!game) return reply(fail(404, "Game not found"));
        const b = await body(req);
        if (typeof b.version !== "string" || !b.version) {
          return reply(fail(400, "version is required"));
        }
        if (b.packageSize !== undefined
            && (typeof b.packageSize !== "number" || !Number.isInteger(b.packageSize)
              || b.packageSize < 0 || b.packageSize > 64 * 1024 * 1024)) {
          return reply(fail(400, "packageSize must be a non-negative integer"));
        }
        const version = await env.DB.prepare(
          "SELECT * FROM game_versions WHERE game_id = ? AND version = ?",
        ).bind(game.id, b.version).first<PackageVersionRow>();
        if (!version || (version.status !== "published" && version.status !== "superseded")) {
          return reply(fail(400, "version is not a published version of this game"));
        }
        await ensurePackageMeta(env, version);
        const packageSize = typeof b.packageSize === "number"
          ? b.packageSize : version.package_size;
        await env.DB.prepare(
          `INSERT INTO player_installed_games
             (user_id, game_id, version, package_size, installed_at, last_played_at)
           VALUES (?, ?, ?, ?, datetime('now'), datetime('now'))
           ON CONFLICT(user_id, game_id) DO UPDATE SET
             version = excluded.version,
             package_size = excluded.package_size,
             last_played_at = excluded.last_played_at`,
        ).bind(user.id, game.id, version.version, packageSize).run();
        return reply(json({ ok: true, installed: {
          gameId: game.id, version: version.version, packageSize,
        } }));
      }

      if (path === "/api/player/installed-games" && req.method === "GET") {
        const user = await currentUser(req, env);
        if (!user) return reply(fail(401, "Not signed in"));
        const { results } = await env.DB.prepare(
          `SELECT p.game_id, p.version, p.package_size, p.installed_at,
                  p.last_played_at, g.title, g.status AS game_status,
                  v.version AS current_version
           FROM player_installed_games p
           JOIN games g ON g.id = p.game_id
           LEFT JOIN game_versions v ON v.id = g.current_version_id
           WHERE p.user_id = ?
           ORDER BY p.last_played_at DESC`,
        ).bind(user.id).all<{
          game_id: string; version: string; package_size: number | null;
          installed_at: string; last_played_at: string | null; title: string;
          game_status: string; current_version: string | null;
        }>();
        return reply(json({ ok: true, installedGames: results.map((r) => ({
          gameId: r.game_id, title: r.title, gameStatus: r.game_status,
          version: r.version, currentVersion: r.current_version,
          updateAvailable: r.current_version !== null && r.current_version !== r.version,
          packageSize: r.package_size, installedAt: r.installed_at,
          lastPlayedAt: r.last_played_at,
        })) }));
      }

      const installedDeleteMatch =
        /^\/api\/player\/installed-games\/([^/]+)$/.exec(path);
      if (installedDeleteMatch && req.method === "DELETE") {
        const user = await currentUser(req, env);
        if (!user) return reply(fail(401, "Not signed in"));
        await env.DB.prepare(
          "DELETE FROM player_installed_games WHERE user_id = ? AND game_id = ?",
        ).bind(user.id, installedDeleteMatch[1]).run();
        return reply(json({ ok: true, deleted: installedDeleteMatch[1] }));
      }

      const updatesMatch = /^\/api\/games\/([^/]+)\/updates$/.exec(path);
      if (updatesMatch && req.method === "GET") {
        const pkg = await publishedPackage(env, updatesMatch[1]);
        if (!pkg) return reply(fail(404, "Game not found or not published"));
        const installedVersion = url.searchParams.get("installedVersion");
        return reply(json({ ok: true,
          updateAvailable: installedVersion !== pkg.version.version,
          installedVersion, latestVersion: pkg.version.version,
          manifest: pkg.manifest }));
      }

      const rollbackMatch = /^\/api\/developer\/games\/([^/]+)\/rollback$/.exec(path);
      if (rollbackMatch && req.method === "POST") {
        const user = await currentUser(req, env);
        if (!user) return reply(fail(401, "Not signed in"));
        if (user.developer_enabled !== 1) return reply(fail(403, "Enable developer access first"));
        const game = await env.DB.prepare("SELECT * FROM games WHERE id = ?")
          .bind(rollbackMatch[1]).first<GameRow>();
        if (!game) return reply(fail(404, "Game not found"));
        if (game.developer_id !== user.id) {
          return reply(fail(403, "You can only roll back your own games"));
        }
        if (game.status === "taken_down") {
          return reply(fail(403, "This game was taken down by moderation"));
        }
        const b = await body(req);
        if (typeof b.versionId !== "string" || !b.versionId) {
          return reply(fail(400, "versionId is required"));
        }
        const version = await env.DB.prepare(
          "SELECT id, game_id, version, status, scene_json FROM game_versions WHERE id = ?",
        ).bind(b.versionId)
          .first<{ id: string; game_id: string; version: string; status: string;
            scene_json: string | null }>();
        if (!version || version.game_id !== game.id) {
          return reply(fail(404, "Version not found for this game"));
        }
        // Only a version that was once live can become live again.
        if (version.status !== "published" && version.status !== "superseded") {
          return reply(fail(409,
            "Only a previously published version can be rolled back to"));
        }
        await env.DB.batch([
          env.DB.prepare(
            "UPDATE game_versions SET status = 'superseded' WHERE game_id = ? AND status = 'published' AND id != ?",
          ).bind(game.id, version.id),
          env.DB.prepare(
            "UPDATE game_versions SET status = 'published', published_at = datetime('now') WHERE id = ?",
          ).bind(version.id),
          env.DB.prepare(
            "UPDATE games SET status = 'published', current_version_id = ?, updated_at = datetime('now') WHERE id = ?",
          ).bind(version.id, game.id),
          env.DB.prepare(
            `INSERT INTO package_validation_logs (id, game_id, version_id, result, detail)
             VALUES (?, ?, ?, 'rollback', ?)`,
          ).bind(newId(), game.id, version.id, `Rolled back to ${version.version}`),
        ]);
        if (version.scene_json) {
          await putPackageToR2(env, game.id, version.version, version.scene_json);
        }
        return reply(json({ ok: true,
          game: { id: game.id, status: "published", currentVersionId: version.id },
          version: { id: version.id, version: version.version, status: "published" } }));
      }

      // ---- Cloud saves (checkpoint progress; economy never saved here) --
      const saveMatch = /^\/api\/player\/games\/([^/]+)\/save$/.exec(path);
      if (saveMatch && (req.method === "GET" || req.method === "PUT")) {
        const user = await currentUser(req, env);
        if (!user) return reply(fail(401, "Not signed in"));
        const game = await env.DB.prepare("SELECT id FROM games WHERE id = ?")
          .bind(saveMatch[1]).first<{ id: string }>();
        if (!game) return reply(fail(404, "Game not found"));
        const existing = await env.DB.prepare(
          "SELECT save_json, version, updated_at FROM player_game_saves WHERE user_id = ? AND game_id = ?",
        ).bind(user.id, game.id)
          .first<{ save_json: string; version: number; updated_at: string }>();
        if (req.method === "GET") {
          if (!existing) {
            return reply(json({ ok: true, save: null, version: 0, updatedAt: null }));
          }
          let save: unknown = null;
          try { save = JSON.parse(existing.save_json); } catch { save = null; }
          return reply(json({ ok: true, save, version: existing.version,
            updatedAt: existing.updated_at }));
        }
        const b = await body(req);
        if (b.save === undefined || typeof b.save !== "object" || b.save === null
            || Array.isArray(b.save)) {
          return reply(fail(400, "save must be a JSON object"));
        }
        const baseVersion = b.baseVersion === undefined ? 0 : b.baseVersion;
        if (typeof baseVersion !== "number" || !Number.isInteger(baseVersion)
            || baseVersion < 0) {
          return reply(fail(400, "baseVersion must be a non-negative integer"));
        }
        const saveJson = JSON.stringify(b.save);
        if (new TextEncoder().encode(saveJson).length > MAX_SAVE_BYTES) {
          return reply(fail(413, "Save is over the 64KB limit"));
        }
        const currentVersion = existing?.version ?? 0;
        if (baseVersion !== currentVersion) {
          return reply(json({ ok: false,
            error: "Save conflict: a newer save exists on the server",
            currentVersion, updatedAt: existing?.updated_at ?? null }, 409));
        }
        const nextVersion = currentVersion + 1;
        await env.DB.prepare(
          `INSERT INTO player_game_saves (user_id, game_id, save_json, version, updated_at)
           VALUES (?, ?, ?, ?, datetime('now'))
           ON CONFLICT(user_id, game_id) DO UPDATE SET
             save_json = excluded.save_json, version = excluded.version,
             updated_at = excluded.updated_at`,
        ).bind(user.id, game.id, saveJson, nextVersion).run();
        return reply(json({ ok: true, version: nextVersion }));
      }

      return reply(fail(404, "Not found"));
    } catch (e) {
      console.error(e);
      return reply(fail(500, "Internal error"));
    }
  },
};
