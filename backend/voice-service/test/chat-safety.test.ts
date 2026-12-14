import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ChatSafetyService, createReport, escapeHtml, findBlockedWords,
} from "../src/chat-safety.ts";

test("clean message allowed, HTML escaped", () => {
  const svc = new ChatSafetyService();
  const v = svc.evaluate({ userId: "u1", text: "hello <b>room</b>", nowMs: 0 });
  assert.equal(v.allowed, true);
  assert.equal(v.action, "allow");
  assert.equal(v.html, "hello &lt;b&gt;room&lt;/b&gt;");
  assert.equal(escapeHtml(`a&"'`), "a&amp;&quot;&#39;");
});

test("profanity masked in standard mode, incl. leetspeak and spaced forms", () => {
  const svc = new ChatSafetyService();
  assert.deepEqual(findBlockedWords("oh sh1t"), ["shit"]);
  assert.deepEqual(findBlockedWords("s h i t"), ["shit"]);
  const v = svc.evaluate({ userId: "u1", text: "oh shit friend", nowMs: 0 });
  assert.equal(v.action, "mask");
  assert.ok(!v.text.includes("shit"));
  const spaced = svc.evaluate({ userId: "u2", text: "s h i t", nowMs: 0 });
  assert.equal(spaced.action, "mask");
  assert.ok(!spaced.text.includes("s h i t"));
});

test("restricted mode rejects profanity, links and personal info", () => {
  const svc = new ChatSafetyService();
  const bad = svc.evaluate({ userId: "kid", text: "shit", mode: "restricted", nowMs: 0 });
  assert.equal(bad.allowed, false);
  const link = svc.evaluate({
    userId: "kid", text: "visit example.com now", mode: "restricted", nowMs: 1000,
  });
  assert.equal(link.allowed, false);
  assert.equal(link.flags.link, true);
  const email = svc.evaluate({
    userId: "kid", text: "mail me at a@b.com", mode: "restricted", nowMs: 2000,
  });
  assert.equal(email.allowed, false);
  assert.equal(email.flags.personalInfo, true);
  const ok = svc.evaluate({ userId: "kid", text: "nice game!", mode: "restricted", nowMs: 11_000 });
  assert.equal(ok.allowed, true);
});

test("standard mode flags links, masks personal info", () => {
  const svc = new ChatSafetyService();
  const link = svc.evaluate({ userId: "u1", text: "see https://example.com/x", nowMs: 0 });
  assert.equal(link.allowed, true);
  assert.equal(link.flags.link, true);
  const phone = svc.evaluate({ userId: "u2", text: "call +880 1712-345678", nowMs: 0 });
  assert.equal(phone.action, "mask");
  assert.ok(phone.text.includes("[hidden]"));
  assert.ok(!phone.text.includes("1712"));
});

test("spam: repeats, shouting flag, rate limit (stricter when restricted)", () => {
  const svc = new ChatSafetyService();
  assert.equal(svc.evaluate({ userId: "u1", text: "buy coins", nowMs: 0 }).allowed, true);
  assert.equal(svc.evaluate({ userId: "u1", text: "buy coins", nowMs: 1000 }).allowed, true);
  const third = svc.evaluate({ userId: "u1", text: "buy coins", nowMs: 2000 });
  assert.equal(third.allowed, false);
  assert.equal(third.flags.spam, true);

  const caps = svc.evaluate({ userId: "u2", text: "THIS IS REALLY LOUD NOW", nowMs: 0 });
  assert.equal(caps.flags.caps, true);

  const fast = new ChatSafetyService({ rateLimit: 6 });
  for (let i = 0; i < 6; i++) {
    assert.equal(fast.evaluate({ userId: "u", text: `msg ${i}`, nowMs: i * 100 }).allowed, true);
  }
  const limited = fast.evaluate({ userId: "u", text: "one more", nowMs: 700 });
  assert.equal(limited.allowed, false);
  assert.equal(limited.flags.rateLimited, true);

  const restricted = new ChatSafetyService({ rateLimit: 6 });
  for (let i = 0; i < 3; i++) {
    assert.equal(
      restricted.evaluate({ userId: "k", text: `hi ${i}`, mode: "restricted", nowMs: i * 100 }).allowed,
      true,
    );
  }
  assert.equal(
    restricted.evaluate({ userId: "k", text: "hi again", mode: "restricted", nowMs: 400 }).allowed,
    false,
  );
});

test("invalid messages rejected", () => {
  const svc = new ChatSafetyService();
  assert.equal(svc.evaluate({ userId: "u", text: "   ", nowMs: 0 }).allowed, false);
  assert.equal(svc.evaluate({ userId: "u", text: "x".repeat(301), nowMs: 0 }).allowed, false);
  assert.equal(svc.evaluate({ userId: "u", text: 42, nowMs: 0 }).allowed, false);
});

test("block list and report model", () => {
  const svc = new ChatSafetyService();
  assert.equal(svc.canMessage("a", "b"), true);
  svc.blocks.block("a", "b");
  assert.equal(svc.canMessage("a", "b"), false);
  assert.equal(svc.canMessage("b", "a"), false); // either direction
  svc.blocks.unblock("a", "b");
  assert.equal(svc.canMessage("a", "b"), true);

  const report = createReport({
    id: "r1", reporterId: "a", targetType: "chat", targetId: "msg9",
    reason: "harassment in room chat", evidence: "bad words",
    now: new Date("2026-12-15T00:00:00Z"),
  });
  assert.equal(report.status, "open");
  assert.equal(report.createdAt, "2026-12-15T00:00:00.000Z");
  assert.throws(() => createReport({
    id: "r2", reporterId: "a", targetType: "user", targetId: "a", reason: "self",
  }));
});
