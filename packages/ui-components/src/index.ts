/**
 * GameVerse shared UI component descriptors and formatting helpers.
 *
 * Framework-agnostic on purpose: the website (React) and the Android app
 * shell render these plain descriptors with their own components, so labels,
 * validation and formatting stay identical across platforms. No React (or
 * any framework) dependency lives here.
 */
import { PLATFORM, isCharacterType } from "../../shared-types/src/index.ts";
import type { CharacterType, GameStatus, GameSummary } from "../../shared-types/src/index.ts";

// ---------------------------------------------------------------------------
// Formatting helpers
// ---------------------------------------------------------------------------

/** "12/50" player count, clamped to the room maximum. */
export function formatPlayerCount(current: number, max: number): string {
  const safeMax = Number.isFinite(max)
    ? Math.min(Math.max(Math.trunc(max), 1), PLATFORM.maxPlayersPerRoom)
    : PLATFORM.maxPlayersPerRoom;
  const safeCurrent = Number.isFinite(current)
    ? Math.min(Math.max(Math.trunc(current), 0), safeMax)
    : 0;
  return `${safeCurrent}/${safeMax}`;
}

/** "1.2.0" -> "v1.2.0"; null/empty -> "Unpublished". */
export function formatVersion(version: string | null | undefined): string {
  if (typeof version !== "string" || version.trim().length === 0) return "Unpublished";
  const v = version.trim();
  return v.startsWith("v") ? v : `v${v}`;
}

/** Compact counts: 999 -> "999", 1500 -> "1.5k", 2_300_000 -> "2.3M". */
export function formatCount(value: number): string {
  if (!Number.isFinite(value) || value < 0) return "0";
  const n = Math.trunc(value);
  if (n < 1000) return String(n);
  if (n < 1_000_000) return trimZero((n / 1000).toFixed(1)) + "k";
  return trimZero((n / 1_000_000).toFixed(1)) + "M";
}

function trimZero(s: string): string {
  return s.endsWith(".0") ? s.slice(0, -2) : s;
}

export function formatPlayCount(plays: number): string {
  return `${formatCount(plays)} ${plays === 1 ? "play" : "plays"}`;
}

/** Truncate with an ellipsis, never splitting past maxLength characters. */
export function truncateText(text: string, maxLength: number): string {
  if (maxLength < 1) return "";
  if (text.length <= maxLength) return text;
  if (maxLength === 1) return "…";
  return text.slice(0, maxLength - 1).trimEnd() + "…";
}

/** Escape user text for HTML contexts. Renderers should still prefer text nodes. */
export function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

const STATUS_LABELS: Record<GameStatus, string> = {
  draft: "Draft",
  in_review: "In review",
  published: "Published",
  rejected: "Rejected",
  taken_down: "Taken down",
};

export function gameStatusLabel(status: GameStatus): string {
  return STATUS_LABELS[status] ?? "Unknown";
}

export function characterLabel(type: CharacterType | null | undefined): string {
  if (!isCharacterType(type)) return "Not chosen";
  return type === "boy" ? "Boy" : "Girl";
}

/** Initials used as a thumbnail/avatar placeholder when there is no image. */
export function initialsPlaceholder(title: string): string {
  const words = title.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "?";
  return words.slice(0, 2).map((w) => w[0]!.toUpperCase()).join("");
}

// ---------------------------------------------------------------------------
// Button
// ---------------------------------------------------------------------------

export type ButtonVariant = "primary" | "secondary" | "danger" | "ghost";
export const BUTTON_VARIANTS: readonly ButtonVariant[] = [
  "primary", "secondary", "danger", "ghost",
];

export interface ButtonProps {
  label: string;
  variant?: ButtonVariant;
  disabled?: boolean;
  ariaLabel?: string;
}

export interface ButtonDescriptor {
  kind: "button";
  label: string;
  variant: ButtonVariant;
  disabled: boolean;
  ariaLabel: string;
}

export function validateButtonProps(props: unknown): string[] {
  const problems: string[] = [];
  if (typeof props !== "object" || props === null) return ["Button props must be an object"];
  const o = props as Record<string, unknown>;
  if (typeof o.label !== "string" || o.label.trim().length === 0 || o.label.length > 40) {
    problems.push("label must be 1-40 characters");
  }
  if (o.variant !== undefined && !BUTTON_VARIANTS.includes(o.variant as ButtonVariant)) {
    problems.push(`variant must be one of: ${BUTTON_VARIANTS.join(", ")}`);
  }
  if (o.disabled !== undefined && typeof o.disabled !== "boolean") {
    problems.push("disabled must be a boolean");
  }
  if (o.ariaLabel !== undefined &&
      (typeof o.ariaLabel !== "string" || o.ariaLabel.length > 80)) {
    problems.push("ariaLabel must be at most 80 characters");
  }
  return problems;
}

export function createButton(props: ButtonProps): ButtonDescriptor {
  const problems = validateButtonProps(props);
  if (problems.length > 0) throw new Error(problems.join("; "));
  const label = props.label.trim();
  return {
    kind: "button",
    label,
    variant: props.variant ?? "primary",
    disabled: props.disabled ?? false,
    ariaLabel: props.ariaLabel?.trim() || label,
  };
}

// ---------------------------------------------------------------------------
// Card
// ---------------------------------------------------------------------------

export interface CardProps {
  title: string;
  subtitle?: string;
  body?: string;
  imageUrl?: string | null;
}

export interface CardDescriptor {
  kind: "card";
  title: string;
  subtitle: string | null;
  body: string | null;
  image: { type: "url"; url: string } | { type: "initials"; text: string };
}

export function validateCardProps(props: unknown): string[] {
  const problems: string[] = [];
  if (typeof props !== "object" || props === null) return ["Card props must be an object"];
  const o = props as Record<string, unknown>;
  if (typeof o.title !== "string" || o.title.trim().length === 0 || o.title.length > 80) {
    problems.push("title must be 1-80 characters");
  }
  if (o.subtitle !== undefined && (typeof o.subtitle !== "string" || o.subtitle.length > 120)) {
    problems.push("subtitle must be at most 120 characters");
  }
  if (o.body !== undefined && (typeof o.body !== "string" || o.body.length > 500)) {
    problems.push("body must be at most 500 characters");
  }
  if (o.imageUrl !== undefined && o.imageUrl !== null &&
      (typeof o.imageUrl !== "string" || !/^https:\/\//.test(o.imageUrl))) {
    problems.push("imageUrl must be an https URL or null");
  }
  return problems;
}

export function createCard(props: CardProps): CardDescriptor {
  const problems = validateCardProps(props);
  if (problems.length > 0) throw new Error(problems.join("; "));
  const title = props.title.trim();
  return {
    kind: "card",
    title,
    subtitle: props.subtitle?.trim() || null,
    body: props.body?.trim() || null,
    image: props.imageUrl
      ? { type: "url", url: props.imageUrl }
      : { type: "initials", text: initialsPlaceholder(title) },
  };
}

// ---------------------------------------------------------------------------
// Game card (discovery / library)
// ---------------------------------------------------------------------------

export interface GameCardOptions {
  /** Players currently in rooms for this game, if known. */
  currentPlayers?: number;
  /** Whether the package is already downloaded on this device (Android). */
  downloaded?: boolean;
}

export interface GameCardDescriptor {
  kind: "game-card";
  gameId: string;
  title: string;
  developerUsername: string;
  description: string;
  category: string;
  thumbnail: { type: "url"; url: string } | { type: "initials"; text: string };
  statusLabel: string;
  versionLabel: string;
  playersLabel: string;
  playsLabel: string;
  /** True only for a published game with a published version. */
  canPlay: boolean;
  /** Primary action the UI should offer. Gameplay itself is Android-only;
   *  the website renders "download-app" instead of "play". */
  action: "play" | "download" | "download-app" | "unavailable";
  actionLabel: string;
}

export function validateGameSummary(game: unknown): string[] {
  const problems: string[] = [];
  if (typeof game !== "object" || game === null) return ["Game must be an object"];
  const o = game as Record<string, unknown>;
  for (const key of ["id", "developerId", "developerUsername", "title", "category"]) {
    if (typeof o[key] !== "string" || (o[key] as string).length === 0) {
      problems.push(`${key} is required`);
    }
  }
  if (typeof o.maxPlayers !== "number" || o.maxPlayers < 1 ||
      o.maxPlayers > PLATFORM.maxPlayersPerRoom) {
    problems.push(`maxPlayers must be 1-${PLATFORM.maxPlayersPerRoom}`);
  }
  if (typeof o.playCount !== "number" || o.playCount < 0) {
    problems.push("playCount must be >= 0");
  }
  if (!Object.keys(STATUS_LABELS).includes(o.status as string)) {
    problems.push("status is not a known game status");
  }
  return problems;
}

/**
 * Build a game-card descriptor. `surface` enforces the platform rule that
 * games are played in the Android app, never on the website: on the website
 * a playable game offers the app download instead of a Play button.
 */
export function createGameCard(
  game: GameSummary,
  surface: "website" | "android",
  options: GameCardOptions = {},
): GameCardDescriptor {
  const problems = validateGameSummary(game);
  if (problems.length > 0) throw new Error(problems.join("; "));
  const canPlay = game.status === "published" && game.currentVersion !== null;
  let action: GameCardDescriptor["action"];
  let actionLabel: string;
  if (!canPlay) {
    action = "unavailable";
    actionLabel = gameStatusLabel(game.status);
  } else if (surface === "website") {
    action = "download-app";
    actionLabel = "Get the Android app to play";
  } else if (options.downloaded) {
    action = "play";
    actionLabel = "Play";
  } else {
    action = "download";
    actionLabel = "Download";
  }
  return {
    kind: "game-card",
    gameId: game.id,
    title: game.title,
    developerUsername: game.developerUsername,
    description: truncateText(game.description ?? "", 140),
    category: game.category,
    thumbnail: game.thumbnailUrl
      ? { type: "url", url: game.thumbnailUrl }
      : { type: "initials", text: initialsPlaceholder(game.title) },
    statusLabel: gameStatusLabel(game.status),
    versionLabel: formatVersion(game.currentVersion),
    playersLabel: formatPlayerCount(options.currentPlayers ?? 0, game.maxPlayers),
    playsLabel: formatPlayCount(game.playCount),
    canPlay,
    action,
    actionLabel,
  };
}
