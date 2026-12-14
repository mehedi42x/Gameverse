/**
 * GameVerse API Worker (Phase 1).
 * Auth, profile, developer enablement, character selection, game create/list.
 * Identity always comes from the verified session — never from client-supplied ids.
 */
import {
  validateEmail, validatePassword, validateUsername, validateGameTitle,
  isCharacterType, PLATFORM,
} from "../../../packages/shared-types/src/index.ts";
import { hashPassword, verifyPassword, newSessionToken, hashToken, newId } from "./auth.ts";

export interface Env {
  DB: D1Database;
  ALLOWED_ORIGIN?: string;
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

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    const path = url.pathname;
    const origin = env.ALLOWED_ORIGIN ?? "*";
    const cors: Record<string, string> = {
      "access-control-allow-origin": origin,
      "access-control-allow-credentials": "true",
      "access-control-allow-headers": "content-type, authorization",
      "access-control-allow-methods": "GET, POST, PATCH, DELETE, OPTIONS",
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
          "SELECT * FROM games WHERE developer_id = ? ORDER BY updated_at DESC",
        ).bind(user.id).all();
        return reply(json({ ok: true, games: results }));
      }

      return reply(fail(404, "Not found"));
    } catch (e) {
      console.error(e);
      return reply(fail(500, "Internal error"));
    }
  },
};
