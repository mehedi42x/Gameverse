import { test } from "node:test";
import assert from "node:assert/strict";
import {
  characterLabel, createButton, createCard, createGameCard, escapeHtml,
  formatCount, formatPlayCount, formatPlayerCount, formatVersion,
  gameStatusLabel, initialsPlaceholder, truncateText,
  validateButtonProps, validateCardProps,
} from "../src/index.ts";
import type { GameSummary } from "../../shared-types/src/index.ts";

const game: GameSummary = {
  id: "game-1",
  developerId: "user-1",
  developerUsername: "mehedi",
  title: "Sky Obby Adventure",
  description: "Jump across floating islands with friends.",
  category: "obby",
  thumbnailUrl: null,
  status: "published",
  maxPlayers: 50,
  currentVersion: "1.2.0",
  playCount: 1500,
  createdAt: "2026-12-15T00:00:00Z",
  updatedAt: "2026-12-15T00:00:00Z",
};

test("formatting helpers", () => {
  assert.equal(formatPlayerCount(12, 50), "12/50");
  assert.equal(formatPlayerCount(99, 50), "50/50");
  assert.equal(formatPlayerCount(-3, 20), "0/20");
  assert.equal(formatPlayerCount(5, 500), "5/50"); // clamped to room maximum
  assert.equal(formatVersion("1.2.0"), "v1.2.0");
  assert.equal(formatVersion("v2.0.0"), "v2.0.0");
  assert.equal(formatVersion(null), "Unpublished");
  assert.equal(formatCount(999), "999");
  assert.equal(formatCount(1500), "1.5k");
  assert.equal(formatCount(2000), "2k");
  assert.equal(formatCount(2_300_000), "2.3M");
  assert.equal(formatPlayCount(1), "1 play");
  assert.equal(formatPlayCount(1500), "1.5k plays");
  assert.equal(truncateText("hello world", 8), "hello w…");
  assert.equal(truncateText("hi", 8), "hi");
  assert.equal(escapeHtml('<b>"x"</b>'), "&lt;b&gt;&quot;x&quot;&lt;/b&gt;");
  assert.equal(gameStatusLabel("in_review"), "In review");
  assert.equal(characterLabel("boy"), "Boy");
  assert.equal(characterLabel("girl"), "Girl");
  assert.equal(characterLabel(null), "Not chosen");
  assert.equal(initialsPlaceholder("Sky Obby Adventure"), "SO");
  assert.equal(initialsPlaceholder(""), "?");
});

test("button descriptor and validation", () => {
  assert.deepEqual(createButton({ label: " Play " }), {
    kind: "button", label: "Play", variant: "primary",
    disabled: false, ariaLabel: "Play",
  });
  assert.equal(createButton({ label: "Delete", variant: "danger", disabled: true }).variant, "danger");
  assert.ok(validateButtonProps({ label: "" }).length > 0);
  assert.ok(validateButtonProps({ label: "x", variant: "neon" }).length > 0);
  assert.throws(() => createButton({ label: "" }), /label/);
});

test("card descriptor with image fallback", () => {
  const card = createCard({ title: "Sky Obby", subtitle: "by mehedi" });
  assert.deepEqual(card.image, { type: "initials", text: "SO" });
  const withImage = createCard({
    title: "Sky Obby", imageUrl: "https://cdn.example.com/thumb.png",
  });
  assert.deepEqual(withImage.image, {
    type: "url", url: "https://cdn.example.com/thumb.png",
  });
  assert.ok(validateCardProps({ title: "x", imageUrl: "http://insecure.example.com/a.png" }).length > 0);
  assert.throws(() => createCard({ title: "" }), /title/);
});

test("game card enforces Android-only gameplay", () => {
  const web = createGameCard(game, "website", { currentPlayers: 12 });
  assert.equal(web.canPlay, true);
  assert.equal(web.action, "download-app");
  assert.equal(web.playersLabel, "12/50");
  assert.equal(web.versionLabel, "v1.2.0");
  assert.equal(web.playsLabel, "1.5k plays");
  assert.deepEqual(web.thumbnail, { type: "initials", text: "SO" });

  const androidNew = createGameCard(game, "android");
  assert.equal(androidNew.action, "download");
  const androidReady = createGameCard(game, "android", { downloaded: true });
  assert.equal(androidReady.action, "play");
});

test("unpublished games are not playable", () => {
  const draft = createGameCard(
    { ...game, status: "draft", currentVersion: null }, "android",
    { downloaded: true },
  );
  assert.equal(draft.canPlay, false);
  assert.equal(draft.action, "unavailable");
  assert.equal(draft.versionLabel, "Unpublished");
  assert.throws(
    () => createGameCard({ ...game, maxPlayers: 500 }, "android"),
    /maxPlayers/,
  );
});
