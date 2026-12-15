import { test } from "node:test";
import assert from "node:assert/strict";
import { compileC, runC, scanC, validateAsset } from "../src/clogic.ts";
import { rateLimited, SECURITY_HEADERS } from "../src/index.ts";

const SAMPLE = `#include "gv.h"
int coins = 0;
int bonus(int n) { return n * 2; }
void gv_on_start(void) { gv_message("Welcome!"); coins = 5; }
void gv_on_collect(int id) {
  coins = coins + bonus(1);
  gv_add_score(10);
  if (coins >= 7) { gv_win(); }
}
int total(int n) { int s = 0; for (int i = 0; i < n; i++) { s += i; } return s; }
`;

test("sample C game logic compiles and runs in sandbox", () => {
  const r = compileC(SAMPLE);
  assert.equal(r.ok, true, JSON.stringify(r.errors) + JSON.stringify(r.flags));
  const events: string[] = []; let score = 0;
  const api = (name: string, args: (number|string)[]) => {
    events.push(name);
    if (name === "gv_add_score") score += Number(args[0]);
    return 0;
  };
  runC(r.program!, "gv_on_start", [], api);
  runC(r.program!, "gv_on_collect", [1], api);
  // globals reset per runC in this harness; score proves API reached
  assert.equal(score, 10);
  assert.ok(events.includes("gv_message"));
  assert.equal(runC(r.program!, "total", [5], api), 10);
});

test("malware / banned APIs blocked", () => {
  for (const src of [
    `#include "gv.h"\nvoid gv_on_start(void){ system("rm -rf /"); }`,
    `#include <stdio.h>\nvoid gv_on_start(void){ fopen("/etc/passwd","r"); }`,
    `void gv_on_start(void){ while(1){} }`,
    `void gv_on_start(void){ int *p; *p = 1; }`,
    `void gv_on_start(void){ socket(1,2,3); }`,
  ]) {
    const r = compileC(src);
    assert.equal(r.ok, false, src);
    assert.ok(r.flags.some(f => f.severity === "block") || r.errors.length, src);
  }
  assert.ok(scanC(`void f(void){ exec("x"); }`).some(f => f.kind === "banned-api"));
});

test("compile errors carry line numbers", () => {
  const r = compileC(`#include "gv.h"\nvoid gv_on_start(void) {\n  unknown_fn();\n}`);
  assert.equal(r.ok, false);
  assert.equal(r.errors[0].line, 3);
});

test("asset import: models/textures/sound ok, code rejected", () => {
  assert.equal(validateAsset("tree.glb", 1000).ok, true);
  assert.equal(validateAsset("grass.png", 1000).kind, "texture");
  assert.equal(validateAsset("jump.mp3", 1000).kind, "sound");
  assert.equal(validateAsset("hack.exe", 1000).ok, false);
  assert.equal(validateAsset("logic.js", 1000).ok, false);
  assert.equal(validateAsset("big.glb", 999_000_000).ok, false);
});

test("security headers + rate limiter", () => {
  assert.match(SECURITY_HEADERS["content-security-policy"], /default-src 'none'/);
  assert.equal(SECURITY_HEADERS["x-content-type-options"], "nosniff");
  assert.equal(rateLimited("t1", 2, 60000, 1000), false);
  assert.equal(rateLimited("t1", 2, 60000, 1001), false);
  assert.equal(rateLimited("t1", 2, 60000, 1002), true);
});
