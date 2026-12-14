import { test } from "node:test";
import assert from "node:assert/strict";
import { spatialGain, gainBetween, stereoPan, AudioMixer, WebAudioEngine } from "../src/index.ts";
import { vec3 } from "../../core/src/index.ts";

test("proximity gain follows platform bands and master/mute", () => {
  assert.equal(spatialGain(3), 1);
  assert.equal(spatialGain(8), 0.7);
  assert.equal(spatialGain(25), 0);
  assert.equal(spatialGain(3, { masterVolume: 0.5 }), 0.5);
  assert.equal(spatialGain(3, { muted: true }), 0);
  assert.equal(spatialGain(3, { playerMuted: true }), 0);
  assert.equal(gainBetween(vec3(), vec3(0, 0, -3)), 1);
});
test("stereo pan left/right/center", () => {
  assert.ok(Math.abs(stereoPan(vec3(), vec3(0,0,-5), 0)) < 1e-9); // ahead
  assert.ok(stereoPan(vec3(), vec3(5,0,0), 0) > 0.99); // right when facing -Z
  assert.ok(stereoPan(vec3(), vec3(-5,0,0), 0) < -0.99);
  assert.ok(Math.abs(stereoPan(vec3(), vec3(5,0,0), 0) + stereoPan(vec3(), vec3(-5,0,0), 0)) < 1e-9);
});
test("mixer per-player mute; WebAudio absent in Node is handled", () => {
  const mixer = new AudioMixer();
  mixer.setPlayerMuted("p1", true);
  assert.equal(mixer.gainFor("p1", 2), 0);
  assert.equal(mixer.gainFor("p2", 2), 1);
  const engine = new WebAudioEngine();
  assert.equal(engine.available, false);
  assert.equal(engine.init(), false);
  assert.equal(engine.voiceInput("p1"), null);
});
