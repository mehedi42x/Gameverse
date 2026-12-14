/**
 * Animation state machine over the protected character states. Transitions
 * are validated by shared-types; blending cross-fades weights over time.
 * NOTE: no animation clips/rigs exist yet — this drives state + weights
 * that a future clip player will consume (see README).
 */
import { isValidCharacterTransition } from "../../../packages/shared-types/src/index.ts";
import type { CharacterState } from "../../../packages/shared-types/src/index.ts";

export type { CharacterState };
const ALL_STATES: CharacterState[] = [
  "idle","walk","run","jump","fall","land","crouch","swim","climb","death","respawn",
];

export interface MotionSample {
  horizontalSpeed: number;
  verticalVelocity: number;
  grounded: boolean;
  crouching?: boolean;
  dead?: boolean;
  swimming?: boolean;
  climbing?: boolean;
}
/** Pick the desired state from movement (pure). */
export function stateFromMotion(m: MotionSample): CharacterState {
  if (m.dead) return "death";
  if (m.swimming) return "swim";
  if (m.climbing) return "climb";
  if (!m.grounded) return m.verticalVelocity > 0.5 ? "jump" : "fall";
  if (m.crouching) return "crouch";
  if (m.horizontalSpeed > 6) return "run";
  if (m.horizontalSpeed > 0.3) return "walk";
  return "idle";
}

/** Shortest valid transition path (BFS), or null if unreachable. */
export function transitionPath(from: CharacterState, to: CharacterState): CharacterState[] | null {
  if (from === to) return [from];
  const queue: CharacterState[][] = [[from]];
  const seen = new Set<CharacterState>([from]);
  while (queue.length) {
    const path = queue.shift()!;
    for (const next of ALL_STATES) {
      if (seen.has(next) || !isValidCharacterTransition(path[path.length - 1], next)) continue;
      const extended = [...path, next];
      if (next === to) return extended;
      seen.add(next);
      queue.push(extended);
    }
  }
  return null;
}

export class AnimationStateMachine {
  current: CharacterState = "idle";
  previous: CharacterState = "idle";
  blendDuration: number;
  private blendElapsed: number;
  private queued: CharacterState | null = null;
  constructor(blendDuration = 0.18) {
    this.blendDuration = blendDuration;
    this.blendElapsed = blendDuration; // start fully blended
  }
  get blending(): boolean { return this.blendElapsed < this.blendDuration; }
  /** Strict transition: rejected (returns false) if the platform forbids it. */
  transitionTo(next: CharacterState): boolean {
    if (next === this.current) return true;
    if (!isValidCharacterTransition(this.current, next)) return false;
    this.previous = this.current;
    this.current = next;
    this.blendElapsed = 0;
    return true;
  }
  /**
   * Drive from movement. If the desired state is not directly reachable,
   * walk the shortest valid path one step per blend (e.g. death -> respawn
   * -> idle), so protected transition rules are never violated.
   */
  updateFromMotion(m: MotionSample): CharacterState {
    const desired = stateFromMotion(m);
    if (desired === this.current) { this.queued = null; return this.current; }
    if (this.transitionTo(desired)) { this.queued = null; return this.current; }
    const path = transitionPath(this.current, desired);
    if (path && path.length > 1) {
      this.queued = desired;
      this.transitionTo(path[1]);
    }
    return this.current;
  }
  update(dt: number): void {
    if (this.blending) this.blendElapsed = Math.min(this.blendDuration, this.blendElapsed + dt);
    if (!this.blending && this.queued && this.queued !== this.current) {
      const target = this.queued;
      this.queued = null;
      if (!this.transitionTo(target)) {
        const path = transitionPath(this.current, target);
        if (path && path.length > 1) { this.queued = target; this.transitionTo(path[1]); }
      }
    }
  }
  /** Cross-fade weights summing to 1. */
  weights(): Partial<Record<CharacterState, number>> {
    if (!this.blending || this.previous === this.current) return { [this.current]: 1 };
    const t = this.blendDuration <= 0 ? 1 : this.blendElapsed / this.blendDuration;
    return { [this.previous]: 1 - t, [this.current]: t };
  }
}
