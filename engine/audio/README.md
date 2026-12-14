# engine/audio

Status: **implemented (Phase 2 core)** — source in `src/index.ts`, unit tests in `test/` where applicable. Run from repo root: `node --test engine/audio/test/*.test.ts` (renderer has no Node test; it needs a WebGL2 context).

Implemented: Pure proximity gain math using shared-types `proximityVolume`, stereo pan, `AudioMixer` (master volume, mute, per-player mute), and a thin `WebAudioEngine` (master gain, per-voice gain/panner nodes) that degrades to nulls without an AudioContext.

Pending: HRTF spatialization, sound effects/music buses, voice transport (Phase 7, Cloudflare Realtime SFU).
