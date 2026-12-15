import { test } from "node:test";
import assert from "node:assert/strict";
import { clampLobbyCapacity, declaredLobbyCapacity } from "../src/index.ts";

// Phase 8-13 QA gap: developer-controlled lobby capacity (tasks 143-156)
// was covered end-to-end via lobby.test.ts, but the exported validation
// helpers had no direct malformed-input coverage. A bad scene/manifest
// must never yield capacity 0, >50, or NaN (would break matchmaking).

test("clampLobbyCapacity: valid values pass, bounds clamp to 1..50", () => {
  assert.equal(clampLobbyCapacity(1), 1);
  assert.equal(clampLobbyCapacity(6), 6); // FarmVerse developer setting
  assert.equal(clampLobbyCapacity(50), 50);
  assert.equal(clampLobbyCapacity(51), 50);
  assert.equal(clampLobbyCapacity(10_000), 50);
  assert.equal(clampLobbyCapacity(0), 1);
  assert.equal(clampLobbyCapacity(-5), 1);
  assert.equal(clampLobbyCapacity(6.9), 6); // floored, not rounded up
});

test("clampLobbyCapacity: non-finite / non-number input falls back to 1", () => {
  for (const bad of [NaN, Infinity, -Infinity, "6", null, undefined, {}, [], true]) {
    assert.equal(clampLobbyCapacity(bad), 1, String(bad));
  }
});

test("declaredLobbyCapacity: scene wins over manifest, both clamped", () => {
  const scene = JSON.stringify({ farming: { multiplayer: { maxPlayers: 6 } } });
  const manifest = JSON.stringify({ maxPlayers: 12 });
  assert.equal(declaredLobbyCapacity(scene, manifest), 6);
  assert.equal(declaredLobbyCapacity(null, manifest), 12);
  assert.equal(declaredLobbyCapacity(null, JSON.stringify({ maxPlayers: 999 })), 50);
});

test("declaredLobbyCapacity: malformed/invalid declarations return null", () => {
  assert.equal(declaredLobbyCapacity("{not json", "{also not"), null);
  assert.equal(declaredLobbyCapacity(null, null), null);
  assert.equal(declaredLobbyCapacity("{}", "{}"), null);
  // Strings/floats/zero are not valid declarations (no silent coercion);
  // caller then falls back to games.max_players.
  for (const bad of ["6", 6.5, 0, -1, null]) {
    const scene = JSON.stringify({ farming: { multiplayer: { maxPlayers: bad } } });
    assert.equal(declaredLobbyCapacity(scene, null), null, String(bad));
  }
  // Invalid scene value still falls through to a valid manifest value.
  const badScene = JSON.stringify({ farming: { multiplayer: { maxPlayers: "6" } } });
  assert.equal(declaredLobbyCapacity(badScene, JSON.stringify({ maxPlayers: 4 })), 4);
});
