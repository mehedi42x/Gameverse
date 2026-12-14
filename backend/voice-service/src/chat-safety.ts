/**
 * Room text-chat safety pipeline.
 *
 * IMPORTANT: word-list filtering is only a first layer, not complete
 * moderation. It will miss novel abuse and can false-positive; human
 * moderation, block/report and audit tooling (Phase 8) remain required,
 * especially because younger users may use the platform.
 *
 * Messages are always rendered as text, never HTML — `html` in the result
 * is the escaped form for any surface that must embed it in markup.
 */
import { validateChatMessage } from "../../../packages/shared-types/src/index.ts";

export type ChatMode = "standard" | "restricted";
export type ChatAction = "allow" | "mask" | "reject";

export interface ChatFlags {
  profanity: boolean;
  link: boolean;
  personalInfo: boolean;
  spam: boolean;
  caps: boolean;
  rateLimited: boolean;
}

export interface ChatVerdict {
  allowed: boolean;
  action: ChatAction;
  reasons: string[];
  /** Text safe to show (masked when action is "mask", empty when rejected). */
  text: string;
  /** HTML-escaped form of `text`. */
  html: string;
  flags: ChatFlags;
}

/** Small starter list; production should load a maintained, reviewed list. */
export const DEFAULT_BLOCKED_WORDS: readonly string[] = [
  "fuck", "shit", "bitch", "bastard", "asshole", "dickhead", "whore", "slut",
];

const LEET: Record<string, string> = {
  "0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "7": "t", "@": "a", "$": "s", "!": "i",
};

/** Lowercase, undo common leetspeak, strip everything but a-z. */
export function normalizeForFilter(text: string): string {
  let out = "";
  for (const ch of text.toLowerCase()) {
    const mapped = LEET[ch] ?? ch;
    if (mapped >= "a" && mapped <= "z") out += mapped;
  }
  return out;
}

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

const LINK_RE = /(https?:\/\/|www\.)\S+|\b[a-z0-9-]+\.(com|net|org|io|gg|xyz|info|me|co|app|dev|site|online)\b/i;
const EMAIL_RE = /[^\s@]+@[^\s@]+\.[^\s@]{2,}/;
const PHONE_RE = /(?:\+?\d[\s().-]?){7,}\d/;

export function containsLink(text: string): boolean {
  return LINK_RE.test(text);
}

export function containsPersonalInfo(text: string): boolean {
  return EMAIL_RE.test(text) || PHONE_RE.test(text);
}

function capsRatio(text: string): number {
  const letters = text.replace(/[^A-Za-z]/g, "");
  if (letters.length < 10) return 0;
  const upper = letters.replace(/[^A-Z]/g, "").length;
  return upper / letters.length;
}

/**
 * Find blocked words, including leetspeak ("sh1t") and spaced-out forms
 * ("s h i t"). Returns the matched blocked words.
 */
export function findBlockedWords(
  text: string,
  blockedWords: readonly string[] = DEFAULT_BLOCKED_WORDS,
): string[] {
  const compact = normalizeForFilter(text);
  return blockedWords.filter((w) => compact.includes(normalizeForFilter(w)));
}

/** Mask blocked words token-by-token, including spaced single letters. */
export function maskBlockedWords(
  text: string,
  blockedWords: readonly string[] = DEFAULT_BLOCKED_WORDS,
): string {
  const words = blockedWords.map(normalizeForFilter).filter(Boolean);
  const tokens = text.split(/(\s+)/);
  const masked = tokens.map((token) => {
    if (/^\s+$/.test(token) || token === "") return token;
    const norm = normalizeForFilter(token);
    return words.some((w) => norm.includes(w)) ? "*".repeat(Math.max(3, token.length)) : token;
  });
  // Spaced-out form: consecutive single-letter tokens spelling a blocked word.
  const letters: Array<{ index: number; ch: string }> = [];
  masked.forEach((token, index) => {
    const norm = normalizeForFilter(token);
    if (norm.length === 1) letters.push({ index, ch: norm });
  });
  const joined = letters.map((l) => l.ch).join("");
  for (const w of words) {
    let at = joined.indexOf(w);
    while (at !== -1) {
      for (let i = at; i < at + w.length; i++) masked[letters[i].index] = "*";
      at = joined.indexOf(w, at + 1);
    }
  }
  return masked.join("");
}

function maskPersonalInfo(text: string): string {
  return text.replace(new RegExp(EMAIL_RE, "g"), "[hidden]")
    .replace(new RegExp(PHONE_RE, "g"), "[hidden]");
}

/** Sliding-window per-user rate limiter. Time is injected for testability. */
export class RateLimiter {
  private hits = new Map<string, number[]>();
  private readonly limit: number;
  private readonly windowMs: number;

  constructor(limit = 6, windowMs = 10_000) {
    this.limit = limit;
    this.windowMs = windowMs;
  }

  /** Returns true when the action is allowed (and records it). */
  tryAcquire(userId: string, nowMs: number): boolean {
    const cutoff = nowMs - this.windowMs;
    const recent = (this.hits.get(userId) ?? []).filter((t) => t > cutoff);
    if (recent.length >= this.limit) {
      this.hits.set(userId, recent);
      return false;
    }
    recent.push(nowMs);
    this.hits.set(userId, recent);
    return true;
  }
}

/** Directional block list: if either side blocked the other, no contact. */
export class BlockList {
  private blocks = new Map<string, Set<string>>();

  block(userId: string, blockedId: string): void {
    if (userId === blockedId) return;
    const set = this.blocks.get(userId) ?? new Set<string>();
    set.add(blockedId);
    this.blocks.set(userId, set);
  }

  unblock(userId: string, blockedId: string): void {
    this.blocks.get(userId)?.delete(blockedId);
  }

  hasBlocked(userId: string, otherId: string): boolean {
    return this.blocks.get(userId)?.has(otherId) ?? false;
  }

  /** True when either direction has a block. */
  isBlockedBetween(a: string, b: string): boolean {
    return this.hasBlocked(a, b) || this.hasBlocked(b, a);
  }

  blockedBy(userId: string): string[] {
    return [...(this.blocks.get(userId) ?? [])].sort();
  }
}

export type ReportTargetType = "user" | "game" | "chat";

export interface ModerationReport {
  id: string;
  reporterId: string;
  targetType: ReportTargetType;
  targetId: string;
  reason: string;
  evidence: string | null;
  status: "open";
  createdAt: string;
}

export function createReport(input: {
  id: string;
  reporterId: string;
  targetType: ReportTargetType;
  targetId: string;
  reason: string;
  evidence?: string;
  now?: Date;
}): ModerationReport {
  if (!input.reporterId || !input.targetId) throw new Error("reporterId and targetId are required");
  if (input.reporterId === input.targetId && input.targetType === "user") {
    throw new Error("You cannot report yourself");
  }
  const reason = input.reason.trim();
  if (reason.length < 3 || reason.length > 500) throw new Error("Reason must be 3-500 characters");
  return {
    id: input.id,
    reporterId: input.reporterId,
    targetType: input.targetType,
    targetId: input.targetId,
    reason,
    evidence: input.evidence ? input.evidence.slice(0, 1000) : null,
    status: "open",
    createdAt: (input.now ?? new Date()).toISOString(),
  };
}

export interface ChatSafetyOptions {
  blockedWords?: readonly string[];
  /** Messages per 10s in standard mode. Restricted mode uses half (min 2). */
  rateLimit?: number;
  /** Same normalized message this many times in the window counts as spam. */
  repeatLimit?: number;
}

interface HistoryEntry { normalized: string; atMs: number }

/**
 * Stateful chat pipeline: validation -> block check (per recipient handled by
 * caller via BlockList) -> rate limit -> spam -> profanity/link/personal-info
 * policy by age mode.
 *
 * Policy:
 * - standard: profanity + personal info are masked; links allowed but flagged.
 * - restricted (younger users): profanity, links and personal info are
 *   rejected; rate limit is halved.
 * - spam (repeats, shouting) and rate-limit breaches are always rejected.
 */
export class ChatSafetyService {
  readonly blocks = new BlockList();
  private readonly blockedWords: readonly string[];
  private readonly standardLimiter: RateLimiter;
  private readonly restrictedLimiter: RateLimiter;
  private readonly repeatLimit: number;
  private history = new Map<string, HistoryEntry[]>();

  constructor(opts: ChatSafetyOptions = {}) {
    this.blockedWords = opts.blockedWords ?? DEFAULT_BLOCKED_WORDS;
    const limit = opts.rateLimit ?? 6;
    this.standardLimiter = new RateLimiter(limit, 10_000);
    this.restrictedLimiter = new RateLimiter(Math.max(2, Math.floor(limit / 2)), 10_000);
    this.repeatLimit = opts.repeatLimit ?? 3;
  }

  evaluate(input: {
    userId: string;
    text: unknown;
    mode?: ChatMode;
    nowMs?: number;
  }): ChatVerdict {
    const mode = input.mode ?? "standard";
    const nowMs = input.nowMs ?? Date.now();
    const flags: ChatFlags = {
      profanity: false, link: false, personalInfo: false,
      spam: false, caps: false, rateLimited: false,
    };
    const reject = (reasons: string[]): ChatVerdict => ({
      allowed: false, action: "reject", reasons, text: "", html: "", flags,
    });

    const invalid = validateChatMessage(input.text);
    if (invalid) return reject([invalid]);
    const raw = (input.text as string).trim();

    const limiter = mode === "restricted" ? this.restrictedLimiter : this.standardLimiter;
    if (!limiter.tryAcquire(input.userId, nowMs)) {
      flags.rateLimited = true;
      return reject(["You are sending messages too fast"]);
    }

    // Repeat-spam detection over a 60s window.
    const normalized = normalizeForFilter(raw);
    const recent = (this.history.get(input.userId) ?? []).filter((h) => nowMs - h.atMs < 60_000);
    const repeats = recent.filter((h) => h.normalized === normalized && normalized.length > 0).length;
    recent.push({ normalized, atMs: nowMs });
    this.history.set(input.userId, recent);
    if (repeats + 1 >= this.repeatLimit) {
      flags.spam = true;
      return reject(["Repeated messages are not allowed"]);
    }
    if (/(.)\1{9,}/.test(raw)) {
      flags.spam = true;
      return reject(["Message looks like spam"]);
    }

    flags.caps = capsRatio(raw) > 0.7;
    flags.profanity = findBlockedWords(raw, this.blockedWords).length > 0;
    flags.link = containsLink(raw);
    flags.personalInfo = containsPersonalInfo(raw);

    const reasons: string[] = [];
    if (mode === "restricted") {
      if (flags.profanity) reasons.push("Language is not allowed in restricted mode");
      if (flags.link) reasons.push("Links are not allowed in restricted mode");
      if (flags.personalInfo) reasons.push("Sharing personal information is not allowed");
      if (reasons.length > 0) return reject(reasons);
    }

    let text = raw;
    let action: ChatAction = "allow";
    if (flags.profanity) {
      text = maskBlockedWords(text, this.blockedWords);
      action = "mask";
      reasons.push("Profanity masked");
    }
    if (flags.personalInfo) {
      text = maskPersonalInfo(text);
      action = "mask";
      reasons.push("Personal information hidden");
    }
    if (flags.link) reasons.push("Contains a link");
    if (flags.caps) reasons.push("Mostly capital letters");

    return { allowed: true, action, reasons, text, html: escapeHtml(text), flags };
  }

  /** Whether sender may message recipient (block check, either direction). */
  canMessage(senderId: string, recipientId: string): boolean {
    return !this.blocks.isBlockedBetween(senderId, recipientId);
  }
}
