/**
 * TOTP multi-factor authentication (RFC 4226 HOTP / RFC 6238 TOTP).
 *
 * Pure and testable: WebCrypto only (HMAC-SHA1 for TOTP, SHA-256 for
 * recovery-code hashes), no DB / Cloudflare APIs, time is injected. The
 * same code runs in the Worker and in Node tests.
 *
 * Storage contract (migration 0016, table `mfa_secrets`): the base32
 * secret itself must be stored server-side — TOTP verification needs the
 * shared secret, unlike a password which can be one-way hashed. Protect
 * it with database access control; envelope-encrypting it with a Worker
 * secret is a future hardening step. Recovery codes are the opposite:
 * only their SHA-256 hashes are stored, the plaintext is shown once.
 *
 * Replay protection: verifyTotp returns the matched counter. Callers
 * MUST persist it (`last_used_counter`) and reject any later code whose
 * counter is <= the stored one, otherwise a code stays reusable for its
 * whole ±1-step acceptance window.
 */
import { constantTimeEqual, sha256HexBytes } from "./security-hardening.ts";

export const TOTP_DIGITS = 6;
export const TOTP_PERIOD_SEC = 30;
/** 160-bit secret, the RFC 4226 recommended minimum key length. */
export const TOTP_SECRET_BYTES = 20;
export const RECOVERY_CODE_COUNT = 10;

// ---------------------------------------------------------------------------
// Base32 (RFC 4648, alphabet A-Z2-7, no padding in our stored form)
// ---------------------------------------------------------------------------

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32Encode(bytes: Uint8Array): string {
  let out = "";
  let bits = 0;
  let value = 0;
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

/**
 * Decode base32. Tolerant of the forms authenticator apps / users produce
 * (lowercase, spaces, hyphens, trailing `=` padding); anything else —
 * invalid characters, impossible lengths — returns null (fail closed).
 */
export function base32Decode(input: unknown): Uint8Array | null {
  if (typeof input !== "string") return null;
  const clean = input.toUpperCase().replace(/[\s-]/g, "").replace(/=+$/, "");
  if (clean.length === 0) return null;
  // Valid unpadded base32 lengths mod 8 are 0, 2, 4, 5, 7.
  if ([1, 3, 6].includes(clean.length % 8)) return null;
  const out: number[] = [];
  let bits = 0;
  let value = 0;
  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) return null;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return new Uint8Array(out);
}

// ---------------------------------------------------------------------------
// Secret generation + otpauth URI
// ---------------------------------------------------------------------------

/** New random TOTP secret as unpadded base32 (32 chars for 20 bytes). */
export function generateTotpSecret(byteLength = TOTP_SECRET_BYTES): string {
  if (!Number.isInteger(byteLength) || byteLength < 16 || byteLength > 64) {
    throw new Error("TOTP secret must be 16-64 bytes");
  }
  return base32Encode(crypto.getRandomValues(new Uint8Array(byteLength)));
}

export interface OtpAuthUriOptions {
  secret: string;
  /** Account label shown in the authenticator app (username or email). */
  account: string;
  issuer?: string;
  digits?: number;
  periodSec?: number;
}

/** `otpauth://totp/<issuer>:<account>?secret=...&issuer=...` for QR codes. */
export function otpauthUri(opts: OtpAuthUriOptions): string {
  const issuer = opts.issuer ?? "GameVerse";
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(opts.account)}`;
  const params = new URLSearchParams({
    secret: opts.secret,
    issuer,
    algorithm: "SHA1",
    digits: String(opts.digits ?? TOTP_DIGITS),
    period: String(opts.periodSec ?? TOTP_PERIOD_SEC),
  });
  return `otpauth://totp/${label}?${params.toString()}`;
}

// ---------------------------------------------------------------------------
// HOTP / TOTP core
// ---------------------------------------------------------------------------

export interface TotpOptions {
  digits?: number; // 6 (default) or 8
  periodSec?: number; // 30 (default)
}

function secretBytes(secret: string | Uint8Array): Uint8Array | null {
  if (secret instanceof Uint8Array) return secret.length >= 10 ? secret : null;
  const bytes = base32Decode(secret);
  return bytes && bytes.length >= 10 ? bytes : null;
}

/** RFC 4226 HOTP for one counter value. Throws on a malformed secret. */
export async function hotpCode(
  secret: string | Uint8Array,
  counter: number,
  digits = TOTP_DIGITS,
): Promise<string> {
  const keyBytes = secretBytes(secret);
  if (!keyBytes) throw new Error("invalid TOTP secret");
  if (!Number.isSafeInteger(counter) || counter < 0) {
    throw new Error("invalid HOTP counter");
  }
  if (digits !== 6 && digits !== 8) throw new Error("TOTP digits must be 6 or 8");
  // 8-byte big-endian counter (BigInt so post-2038 counters stay exact).
  const msg = new Uint8Array(8);
  let c = BigInt(counter);
  for (let i = 7; i >= 0; i--) {
    msg[i] = Number(c & 0xffn);
    c >>= 8n;
  }
  const key = await crypto.subtle.importKey(
    "raw", keyBytes as BufferSource, { name: "HMAC", hash: "SHA-1" }, false, ["sign"],
  );
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, msg as BufferSource));
  // Dynamic truncation (RFC 4226 §5.3).
  const offset = mac[mac.length - 1] & 0x0f;
  const binary = ((mac[offset] & 0x7f) << 24)
    | ((mac[offset + 1] & 0xff) << 16)
    | ((mac[offset + 2] & 0xff) << 8)
    | (mac[offset + 3] & 0xff);
  return String(binary % 10 ** digits).padStart(digits, "0");
}

/** TOTP code for a moment in time (server time — never trust client time). */
export async function totpCode(
  secret: string | Uint8Array,
  timeMs = Date.now(),
  opts: TotpOptions = {},
): Promise<string> {
  const periodSec = opts.periodSec ?? TOTP_PERIOD_SEC;
  const counter = Math.floor(timeMs / 1000 / periodSec);
  return hotpCode(secret, counter, opts.digits ?? TOTP_DIGITS);
}

export type TotpVerifyResult =
  | { ok: true; counter: number; offset: number }
  | { ok: false };

/**
 * Verify a user-supplied code against the current step ± `window` steps
 * (default ±1, i.e. up to ~90s of clock skew). Malformed codes/secrets
 * fail closed. On success `counter` is the matched step: persist it and
 * reject counters <= the last accepted one (replay protection, see the
 * file header). Every candidate step is always checked, so timing does
 * not reveal which step matched.
 */
export async function verifyTotp(
  secret: string | Uint8Array,
  code: unknown,
  timeMs = Date.now(),
  opts: TotpOptions & { window?: number } = {},
): Promise<TotpVerifyResult> {
  const digits = opts.digits ?? TOTP_DIGITS;
  const periodSec = opts.periodSec ?? TOTP_PERIOD_SEC;
  const window = opts.window ?? 1;
  if (!Number.isInteger(window) || window < 0 || window > 2) return { ok: false };
  if (typeof code !== "string") return { ok: false };
  const normalized = code.replace(/[\s-]/g, "");
  if (!new RegExp(`^\\d{${digits}}$`).test(normalized)) return { ok: false };
  if (!secretBytes(secret)) return { ok: false };
  const current = Math.floor(timeMs / 1000 / periodSec);
  let matched: TotpVerifyResult = { ok: false };
  for (let offset = -window; offset <= window; offset++) {
    const counter = current + offset;
    if (counter < 0) continue;
    const expected = await hotpCode(secret, counter, digits);
    if (constantTimeEqual(expected, normalized) && !matched.ok) {
      matched = { ok: true, counter, offset };
    }
  }
  return matched;
}

// ---------------------------------------------------------------------------
// Recovery codes (single-use, stored only as SHA-256 hashes)
// ---------------------------------------------------------------------------

// 32 unambiguous symbols (no 0/O/1/I/L) — 12 chars = 60 bits per code.
const RECOVERY_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

/** Plaintext recovery codes, e.g. `K7QX-9MDP-4RTW`. Show once, store hashes. */
export function generateRecoveryCodes(count = RECOVERY_CODE_COUNT): string[] {
  if (!Number.isInteger(count) || count < 1 || count > 20) {
    throw new Error("recovery code count must be 1-20");
  }
  const codes: string[] = [];
  while (codes.length < count) {
    // Rejection-sample bytes so every symbol is equiprobable (256 % 32 = 0
    // here, but keep the guard if the alphabet ever changes size).
    const chars: string[] = [];
    while (chars.length < 12) {
      for (const b of crypto.getRandomValues(new Uint8Array(24))) {
        if (b < 256 - (256 % RECOVERY_ALPHABET.length)) {
          chars.push(RECOVERY_ALPHABET[b % RECOVERY_ALPHABET.length]);
          if (chars.length === 12) break;
        }
      }
    }
    const code = `${chars.slice(0, 4).join("")}-${chars.slice(4, 8).join("")}`
      + `-${chars.slice(8, 12).join("")}`;
    if (!codes.includes(code)) codes.push(code);
  }
  return codes;
}

/** Canonical form for hashing: uppercase, separators removed. */
export function normalizeRecoveryCode(code: unknown): string | null {
  if (typeof code !== "string") return null;
  const clean = code.toUpperCase().replace(/[\s-]/g, "");
  return /^[A-Z2-9]{12}$/.test(clean) ? clean : null;
}

/** SHA-256 hex of the normalized code; null for malformed input. */
export async function hashRecoveryCode(code: unknown): Promise<string | null> {
  const normalized = normalizeRecoveryCode(code);
  return normalized ? sha256HexBytes(normalized) : null;
}

export async function hashRecoveryCodes(codes: string[]): Promise<string[]> {
  const hashes: string[] = [];
  for (const code of codes) {
    const hash = await hashRecoveryCode(code);
    if (!hash) throw new Error("generated recovery code failed to hash");
    hashes.push(hash);
  }
  return hashes;
}

/**
 * Check a recovery code against stored hashes. Returns the matched index
 * or -1. Compares against every hash (no early exit) so timing does not
 * reveal which code matched.
 */
export async function verifyRecoveryCode(
  code: unknown,
  storedHashes: readonly string[],
): Promise<number> {
  const hash = await hashRecoveryCode(code);
  if (!hash) return -1;
  let matched = -1;
  for (let i = 0; i < storedHashes.length; i++) {
    if (typeof storedHashes[i] === "string"
      && constantTimeEqual(storedHashes[i].toLowerCase(), hash) && matched === -1) {
      matched = i;
    }
  }
  return matched;
}

/**
 * Verify + consume: on success returns the hash list with the used code
 * removed — the caller MUST persist `remainingHashes` in the same write
 * that grants access, or the code stays reusable.
 */
export async function consumeRecoveryCode(
  code: unknown,
  storedHashes: readonly string[],
): Promise<{ ok: true; remainingHashes: string[] } | { ok: false }> {
  const index = await verifyRecoveryCode(code, storedHashes);
  if (index === -1) return { ok: false };
  return {
    ok: true,
    remainingHashes: storedHashes.filter((_, i) => i !== index),
  };
}
