/**
 * Proximity voice subscription manager (pure, deterministic).
 *
 * Input positions MUST be server-verified (from the room Durable Object),
 * never client-reported. For each listener we compute which speakers to
 * subscribe/unsubscribe using the platform hysteresis (subscribe <= 18 units,
 * unsubscribe > 22 units), excluding blocked/muted pairs, and capping the
 * number of simultaneous subscriptions per listener to the nearest N so a
 * 50-player room cannot force 49 audio subscriptions on every client.
 */
import {
  distance, proximityVolume, shouldSubscribeVoice, type Vec3,
} from "../../../packages/shared-types/src/index.ts";

export interface PlayerPosition {
  userId: string;
  position: Vec3;
  /** False when the player has voice disabled / no mic permission. */
  voiceEnabled?: boolean;
}

export interface SpeakerSubscription {
  speakerId: string;
  distance: number;
  /** 0..1 from proximityVolume; 0 beyond hearing distance (20) in the hysteresis band. */
  volume: number;
}

export interface ListenerDiff {
  listenerId: string;
  /** Newly subscribed speakers (nearest first). */
  subscribe: SpeakerSubscription[];
  /** Speaker ids to unsubscribe from (sorted). */
  unsubscribe: string[];
  /** Full active subscription set after this update (nearest first). */
  active: SpeakerSubscription[];
}

export interface ProximityOptions {
  /** Max simultaneous subscriptions per listener. Default 12. */
  cap?: number;
  /** Directional keys from pairKey(blocker, blocked). Either direction excludes the pair. */
  blocked?: ReadonlySet<string>;
  /** Directional keys from pairKey(listener, mutedSpeaker). */
  muted?: ReadonlySet<string>;
}

export const DEFAULT_SUBSCRIPTION_CAP = 12;

/** Directional pair key, e.g. pairKey("a", "b") = "a->b". */
export function pairKey(fromUserId: string, toUserId: string): string {
  return `${fromUserId}->${toUserId}`;
}

function isExcluded(listenerId: string, speakerId: string, opts: ProximityOptions): boolean {
  if (opts.muted?.has(pairKey(listenerId, speakerId))) return true;
  if (opts.blocked?.has(pairKey(listenerId, speakerId))) return true;
  if (opts.blocked?.has(pairKey(speakerId, listenerId))) return true;
  return false;
}

/**
 * Compute subscription diffs for every listener.
 * `previous` maps listenerId -> set of currently subscribed speakerIds.
 * Output order is deterministic: listeners sorted by id, speakers by
 * (distance, speakerId).
 */
export function computeSubscriptions(
  players: readonly PlayerPosition[],
  previous: ReadonlyMap<string, ReadonlySet<string>>,
  opts: ProximityOptions = {},
): Map<string, ListenerDiff> {
  const cap = Math.max(0, Math.floor(opts.cap ?? DEFAULT_SUBSCRIPTION_CAP));
  const sorted = [...players].sort((a, b) => a.userId.localeCompare(b.userId));
  const result = new Map<string, ListenerDiff>();

  for (const listener of sorted) {
    const prev = previous.get(listener.userId) ?? new Set<string>();
    const candidates: SpeakerSubscription[] = [];
    for (const speaker of sorted) {
      if (speaker.userId === listener.userId) continue;
      if (speaker.voiceEnabled === false) continue;
      if (isExcluded(listener.userId, speaker.userId, opts)) continue;
      const d = distance(listener.position, speaker.position);
      if (!shouldSubscribeVoice(d, prev.has(speaker.userId))) continue;
      candidates.push({ speakerId: speaker.userId, distance: d, volume: proximityVolume(d) });
    }
    candidates.sort((a, b) => a.distance - b.distance || a.speakerId.localeCompare(b.speakerId));
    const active = candidates.slice(0, cap);
    const activeIds = new Set(active.map((s) => s.speakerId));
    result.set(listener.userId, {
      listenerId: listener.userId,
      subscribe: active.filter((s) => !prev.has(s.speakerId)),
      unsubscribe: [...prev].filter((id) => !activeIds.has(id)).sort(),
      active,
    });
  }
  return result;
}

/** Stateful wrapper that remembers the previous subscription sets. */
export class ProximityManager {
  private previous = new Map<string, Set<string>>();
  private readonly opts: ProximityOptions;

  constructor(opts: ProximityOptions = {}) {
    this.opts = opts;
  }

  update(
    players: readonly PlayerPosition[],
    opts: ProximityOptions = {},
  ): Map<string, ListenerDiff> {
    const merged: ProximityOptions = { ...this.opts, ...opts };
    const diffs = computeSubscriptions(players, this.previous, merged);
    const next = new Map<string, Set<string>>();
    for (const [listenerId, diff] of diffs) {
      next.set(listenerId, new Set(diff.active.map((s) => s.speakerId)));
    }
    this.previous = next;
    return diffs;
  }

  /** Current active speaker ids for a listener. */
  activeFor(listenerId: string): string[] {
    return [...(this.previous.get(listenerId) ?? [])].sort();
  }

  removePlayer(userId: string): void {
    this.previous.delete(userId);
    for (const set of this.previous.values()) set.delete(userId);
  }

  reset(): void {
    this.previous.clear();
  }
}
