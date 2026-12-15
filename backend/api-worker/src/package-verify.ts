/**
 * Client-safe package verification contract.
 *
 * Current server scheme (security-hardening.ts): the package signature is
 * HMAC-SHA256 over the hex content hash, keyed by PACKAGE_SIGNING_SECRET.
 * That secret can NEVER ship in the Android client — anything embedded in
 * an APK is extractable, and whoever extracts it could forge signatures
 * for arbitrary packages. So today the client can verify integrity
 * (recompute the SHA-256 content hash) but cannot verify authenticity.
 *
 * This module is the contract both sides code against during the
 * asymmetric migration:
 *   1. Server generates an Ed25519 keypair. Private key stays a Worker
 *      secret; the 32-byte public key is embedded in the client (safe:
 *      it can only verify).
 *   2. Server signs the hex content hash (same payload as the HMAC
 *      scheme) and serves the 64-byte signature hex-encoded alongside
 *      the package, dual-signing with HMAC during the transition.
 *   3. Client runs verifyPackageClient with mode "optional" first
 *      (hash must match; a present signature must verify), then flips to
 *      "required" once every published package is signed — after which a
 *      missing/unverifiable signature is a hard failure.
 * verifyEd25519PackageSignature below is the reference verifier (WebCrypto
 * Ed25519); the native client implements the same check with the embedded
 * public key. A custom `signatureVerifier` can be injected instead.
 *
 * Policy, fail closed:
 *  - Content-hash mismatch always fails, in both modes.
 *  - A present but malformed signature always fails (tamper signal),
 *    even in optional mode.
 *  - A present, well-formed signature with a verifier available must
 *    verify, in both modes.
 *  - Missing signature: fails in "required", passes hash-only in
 *    "optional" with signatureStatus "missing" (caller must not claim
 *    authenticity was checked).
 *  - Present signature but no verifier available (e.g. only an HMAC
 *    signature exists): fails in "required" as "unverifiable", passes
 *    hash-only in "optional" with signatureStatus "unverifiable".
 */
import {
  SHA256_HEX_RE, constantTimeEqual, sha256HexBytes,
} from "./security-hardening.ts";

export type PackageSignatureMode = "required" | "optional";
export type PackageSignatureStatus =
  | "verified" | "missing" | "malformed" | "invalid" | "unverifiable";

export interface PackageVerifyResult {
  ok: boolean;
  hashOk: boolean;
  /** Recomputed SHA-256 hex of the supplied content. */
  contentHash: string;
  signatureStatus: PackageSignatureStatus;
  reason?: string;
}

export type PackageSignatureVerifier = (
  contentHash: string,
  signature: string,
) => Promise<boolean>;

const HEX_RE = /^[0-9a-f]+$/;

/** Well-formed signature shape: even-length hex, 32-512 bytes. Covers the
 *  current 32-byte HMAC hex and the 64-byte Ed25519 hex. */
export function isWellFormedPackageSignature(signature: unknown): boolean {
  return typeof signature === "string"
    && signature.length >= 64 && signature.length <= 1024
    && signature.length % 2 === 0
    && HEX_RE.test(signature.toLowerCase());
}

/**
 * Synchronous presence policy, for a client pre-check before downloading:
 * decides whether the signature situation can possibly pass, without
 * verifying anything. `verifierAvailable` is false when the client has no
 * public key / verifier for the signature scheme being served.
 */
export function signaturePolicyDecision(input: {
  mode: PackageSignatureMode;
  signature?: string | null;
  verifierAvailable: boolean;
}): { allowed: boolean; status: PackageSignatureStatus; reason?: string } {
  const { mode, signature, verifierAvailable } = input;
  if (signature === undefined || signature === null || signature === "") {
    return mode === "required"
      ? { allowed: false, status: "missing", reason: "package signature is required but missing" }
      : { allowed: true, status: "missing" };
  }
  if (!isWellFormedPackageSignature(signature)) {
    return { allowed: false, status: "malformed", reason: "package signature is malformed" };
  }
  if (!verifierAvailable) {
    return mode === "required"
      ? {
          allowed: false, status: "unverifiable",
          reason: "package signature cannot be verified on this client "
            + "(HMAC signatures need the server secret; asymmetric signing required)",
        }
      : { allowed: true, status: "unverifiable" };
  }
  // Well-formed and verifiable: allowed pending actual verification.
  return { allowed: true, status: "verified" };
}

/**
 * Full client-side check: recompute the content hash, compare it with the
 * expected (server-published) hash, then apply the signature policy.
 * `data` is the exact package bytes (or scene JSON string) that were
 * hashed server-side.
 */
export async function verifyPackageClient(input: {
  data: string | Uint8Array;
  expectedContentHash: unknown;
  signature?: string | null;
  mode: PackageSignatureMode;
  signatureVerifier?: PackageSignatureVerifier;
}): Promise<PackageVerifyResult> {
  const contentHash = await sha256HexBytes(input.data);
  const expected = typeof input.expectedContentHash === "string"
    ? input.expectedContentHash.toLowerCase() : "";
  const hashOk = SHA256_HEX_RE.test(expected)
    && constantTimeEqual(contentHash, expected);

  const policy = signaturePolicyDecision({
    mode: input.mode,
    signature: input.signature,
    verifierAvailable: typeof input.signatureVerifier === "function",
  });

  if (!hashOk) {
    return {
      ok: false, hashOk, contentHash, signatureStatus: policy.status,
      reason: "content hash mismatch: package bytes do not match the published hash",
    };
  }
  if (!policy.allowed) {
    return {
      ok: false, hashOk, contentHash, signatureStatus: policy.status,
      reason: policy.reason,
    };
  }
  if (policy.status === "missing" || policy.status === "unverifiable") {
    // Optional mode, hash-only pass. Status tells the caller authenticity
    // was NOT established.
    return { ok: true, hashOk, contentHash, signatureStatus: policy.status };
  }
  // Present + well-formed + verifier available: it must actually verify.
  let verified = false;
  try {
    verified = await input.signatureVerifier!(
      contentHash, (input.signature as string).toLowerCase(),
    );
  } catch {
    verified = false;
  }
  return verified
    ? { ok: true, hashOk, contentHash, signatureStatus: "verified" }
    : {
        ok: false, hashOk, contentHash, signatureStatus: "invalid",
        reason: "package signature verification failed",
      };
}

// ---------------------------------------------------------------------------
// Reference asymmetric verifier: Ed25519 over the hex content hash.
// Public key: 32 raw bytes, hex. Signature: 64 bytes, hex. Fail closed on
// any malformed input or unsupported runtime.
// ---------------------------------------------------------------------------

function hexToBytes(hex: string): Uint8Array | null {
  if (hex.length % 2 !== 0 || !HEX_RE.test(hex)) return null;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export async function verifyEd25519PackageSignature(
  publicKeyHex: unknown,
  contentHash: unknown,
  signatureHex: unknown,
): Promise<boolean> {
  if (typeof publicKeyHex !== "string" || typeof contentHash !== "string"
    || typeof signatureHex !== "string") return false;
  const hash = contentHash.toLowerCase();
  if (!SHA256_HEX_RE.test(hash)) return false;
  const publicKey = hexToBytes(publicKeyHex.toLowerCase());
  const signature = hexToBytes(signatureHex.toLowerCase());
  if (!publicKey || publicKey.length !== 32) return false;
  if (!signature || signature.length !== 64) return false;
  try {
    const key = await crypto.subtle.importKey(
      "raw", publicKey as BufferSource, { name: "Ed25519" }, false, ["verify"],
    );
    return await crypto.subtle.verify(
      { name: "Ed25519" }, key, signature as BufferSource,
      new TextEncoder().encode(hash) as BufferSource,
    );
  } catch {
    return false;
  }
}

/** Bind a public key into the verifier shape verifyPackageClient expects. */
export function ed25519PackageVerifier(
  publicKeyHex: string,
): PackageSignatureVerifier {
  return (contentHash, signature) =>
    verifyEd25519PackageSignature(publicKeyHex, contentHash, signature);
}

// ---------------------------------------------------------------------------
// Server-side Ed25519 signing (dual-sign alongside the HMAC signature).
//
// Env (Worker secrets/vars — set with `wrangler secret put`, never commit
// values; none are set by this code):
//   PACKAGE_ED25519_PRIVATE_KEY_PKCS8_B64  base64 PKCS#8 DER Ed25519
//                                          private key (SECRET)
//   PACKAGE_ED25519_PUBLIC_KEY_HEX         32-byte raw public key, hex
//                                          (safe to serve; clients pin it)
// The signed payload is the lowercase hex content hash, exactly like the
// HMAC scheme, so verifyEd25519PackageSignature above verifies it.
// Signing fails soft to null (unset/invalid key, malformed hash,
// unsupported runtime): the manifest then carries signatureEd25519: null
// and must not claim asymmetric authenticity. The private key is only
// ever imported into WebCrypto as non-extractable and never returned,
// logged or included in any response.
// ---------------------------------------------------------------------------

function bytesToHex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Normalised 32-byte public key hex, or null when unset/malformed. */
export function normalizeEd25519PublicKeyHex(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const hex = value.trim().toLowerCase();
  return /^[0-9a-f]{64}$/.test(hex) ? hex : null;
}

/**
 * Sign the hex content hash with the PKCS#8 (base64) Ed25519 private key.
 * Returns the 64-byte signature hex-encoded, or null when the key is
 * unset/invalid or the hash is malformed.
 */
export async function signEd25519PackageHash(
  privateKeyPkcs8B64: unknown,
  contentHash: unknown,
): Promise<string | null> {
  if (typeof privateKeyPkcs8B64 !== "string" || !privateKeyPkcs8B64.trim()) {
    return null;
  }
  if (typeof contentHash !== "string") return null;
  const hash = contentHash.toLowerCase();
  if (!SHA256_HEX_RE.test(hash)) return null;
  try {
    const compact = privateKeyPkcs8B64.replace(/\s+/g, "");
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(compact) || compact.length % 4 !== 0) {
      return null;
    }
    const bin = atob(compact);
    const der = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) der[i] = bin.charCodeAt(i);
    const key = await crypto.subtle.importKey(
      "pkcs8", der as BufferSource, { name: "Ed25519" }, false, ["sign"],
    );
    const signature = await crypto.subtle.sign(
      { name: "Ed25519" }, key,
      new TextEncoder().encode(hash) as BufferSource,
    );
    const hex = bytesToHex(new Uint8Array(signature));
    return hex.length === 128 ? hex : null;
  } catch {
    return null;
  }
}
