/**
 * Spatial/proximity audio. Gain + pan math is pure and testable without an
 * AudioContext; the WebAudio wrapper is a thin layer over it.
 * Voice rules are platform-fixed: proximity only, hearing distance from
 * shared-types PLATFORM (via proximityVolume).
 */
import { proximityVolume, distance } from "../../../packages/shared-types/src/index.ts";
import type { Vec3 } from "../../../packages/shared-types/src/index.ts";
import { clamp } from "../../core/src/index.ts";

export interface GainOptions { masterVolume?: number; muted?: boolean; playerMuted?: boolean }
/** Final gain for a speaker at `distanceUnits` from the listener, in [0, 1]. */
export function spatialGain(distanceUnits: number, opts: GainOptions = {}): number {
  if (opts.muted || opts.playerMuted) return 0;
  const master = clamp(opts.masterVolume ?? 1, 0, 1);
  return proximityVolume(distanceUnits) * master;
}
export function gainBetween(listener: Vec3, speaker: Vec3, opts: GainOptions = {}): number {
  return spatialGain(distance(listener, speaker), opts);
}
/** Stereo pan in [-1, 1] for a speaker relative to listener facing (yaw, 0 = -Z). */
export function stereoPan(listener: Vec3, speaker: Vec3, listenerYaw: number): number {
  const dx = speaker.x - listener.x;
  const dz = speaker.z - listener.z;
  if (Math.hypot(dx, dz) < 1e-6) return 0;
  const angleToSpeaker = Math.atan2(-dx, -dz); // same convention as character yaw
  let relative = listenerYaw - angleToSpeaker; // speaker to the right => pan +1
  while (relative > Math.PI) relative -= 2 * Math.PI;
  while (relative < -Math.PI) relative += 2 * Math.PI;
  return clamp(Math.sin(relative), -1, 1);
}

/** Master/mute/per-player mute state with pure gain computation. */
export class AudioMixer {
  masterVolume = 1;
  muted = false;
  private playerMuted = new Set<string>();
  setMasterVolume(v: number): void { this.masterVolume = clamp(v, 0, 1); }
  setPlayerMuted(playerId: string, muted: boolean): void {
    if (muted) this.playerMuted.add(playerId); else this.playerMuted.delete(playerId);
  }
  isPlayerMuted(playerId: string): boolean { return this.playerMuted.has(playerId); }
  gainFor(playerId: string, distanceUnits: number): number {
    return spatialGain(distanceUnits, {
      masterVolume: this.masterVolume, muted: this.muted,
      playerMuted: this.playerMuted.has(playerId),
    });
  }
}

/**
 * Thin WebAudio layer. Returns nulls when no AudioContext is available
 * (e.g. Node tests, unsupported WebView) instead of throwing.
 */
export class WebAudioEngine {
  readonly mixer = new AudioMixer();
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private voices = new Map<string, { gain: GainNode; pan: StereoPannerNode }>();

  get available(): boolean {
    return typeof globalThis !== "undefined" && "AudioContext" in globalThis;
  }
  /** Must be called from a user gesture in browsers. False if unavailable. */
  init(): boolean {
    if (this.ctx) return true;
    if (!this.available) return false;
    const Ctor = (globalThis as { AudioContext: typeof AudioContext }).AudioContext;
    this.ctx = new Ctor();
    this.master = this.ctx.createGain();
    this.master.gain.value = this.mixer.muted ? 0 : this.mixer.masterVolume;
    this.master.connect(this.ctx.destination);
    return true;
  }
  setMasterVolume(v: number): void {
    this.mixer.setMasterVolume(v);
    if (this.master && this.ctx) {
      this.master.gain.setTargetAtTime(this.mixer.muted ? 0 : this.mixer.masterVolume, this.ctx.currentTime, 0.03);
    }
  }
  setMuted(muted: boolean): void {
    this.mixer.muted = muted;
    this.setMasterVolume(this.mixer.masterVolume);
  }
  /** Input node to connect a remote voice stream to; null if not initialized. */
  voiceInput(playerId: string): GainNode | null {
    if (!this.ctx || !this.master) return null;
    let voice = this.voices.get(playerId);
    if (!voice) {
      const gain = this.ctx.createGain();
      const pan = this.ctx.createStereoPanner();
      gain.connect(pan); pan.connect(this.master);
      voice = { gain, pan };
      this.voices.set(playerId, voice);
    }
    return voice.gain;
  }
  /** Update a voice's proximity gain/pan from world positions. */
  updateVoice(playerId: string, listener: Vec3, speaker: Vec3, listenerYaw: number): number {
    const gain = this.mixer.gainFor(playerId, distance(listener, speaker));
    const voice = this.voices.get(playerId);
    if (voice && this.ctx) {
      voice.gain.gain.setTargetAtTime(gain, this.ctx.currentTime, 0.05);
      voice.pan.pan.setTargetAtTime(stereoPan(listener, speaker, listenerYaw), this.ctx.currentTime, 0.05);
    }
    return gain;
  }
  removeVoice(playerId: string): void {
    const voice = this.voices.get(playerId);
    if (voice) { voice.gain.disconnect(); voice.pan.disconnect(); this.voices.delete(playerId); }
  }
  async dispose(): Promise<void> {
    for (const id of [...this.voices.keys()]) this.removeVoice(id);
    if (this.ctx) { await this.ctx.close(); this.ctx = null; this.master = null; }
  }
}
