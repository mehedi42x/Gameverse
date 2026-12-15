/**
 * Password hashing and session tokens using WebCrypto only, so the same code
 * runs in Cloudflare Workers and Node tests.
 *
 * Passwords: PBKDF2-HMAC-SHA256 with a per-user random salt. (Argon2id is not
 * available in the Workers runtime; PBKDF2 with a high iteration count is the
 * supported, reviewed alternative. The stored format is versioned so the
 * algorithm can be migrated later.)
 * Sessions: opaque random tokens; only their SHA-256 hash is stored in D1.
 */

const ITERATIONS = 100_000; // Cloudflare Workers PBKDF2 cap

function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

function fromBase64(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"],
  );
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations: ITERATIONS }, key, 256,
  );
  return `pbkdf2-sha256$${ITERATIONS}$${toBase64(salt)}$${toBase64(new Uint8Array(bits))}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split("$");
  if (parts.length !== 4 || parts[0] !== "pbkdf2-sha256") return false;
  const iterations = Number(parts[1]);
  // Cap iterations/sizes: a malformed stored hash must not DoS verify.
  if (!Number.isInteger(iterations) || iterations < 10_000 || iterations > 600_000) return false;
  let salt: Uint8Array, expected: Uint8Array;
  try { salt = fromBase64(parts[2]); expected = fromBase64(parts[3]); }
  catch { return false; }
  if (salt.length < 8 || salt.length > 64 || expected.length < 16 || expected.length > 64) return false;
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"],
  );
  const bits = new Uint8Array(await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, expected.length * 8,
  ));
  if (bits.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < bits.length; i++) diff |= bits[i] ^ expected[i];
  return diff === 0;
}

export function newSessionToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function hashToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function newId(): string {
  return crypto.randomUUID();
}
