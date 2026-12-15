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

import { compileCpp, compileVisual } from "../src/clogic.ts";
test("C++20 SDK mode compiles to sandboxed bytecode, malware blocked", () => {
  const src = `#include "gv/sdk.hpp"\nusing namespace gv::sdk;\nint coins = 0;\nextern "C" void gv_on_start() { message("Hi"); }\nextern "C" void gv_on_collect(int id) { coins += 1; add_score(10); if (coins >= 3) { win(); } }\n`;
  const r = compileCpp(src);
  assert.equal(r.ok, true, JSON.stringify(r.errors) + JSON.stringify(r.flags));
  let score = 0;
  runC(r.program!, "gv_on_collect", [1], (n, a) => { if (n === "gv_add_score") score += Number(a[0]); return 0; });
  assert.equal(score, 10);
  assert.equal(compileCpp(`#include <fstream>\nvoid gv_on_start() {}`).ok, false);
  assert.equal(compileCpp(`#include "gv/sdk.hpp"\nvoid gv_on_start() { system("x"); }`).ok, false);
  assert.equal(compileCpp(`#include "gv/sdk.hpp"\nclass Evil {};`).ok, false);
});
test("visual graph compiles to IR bytecode and runs, invalid graphs rejected", () => {
  const graph = { nodes: [
      { id: "e", type: "on_collect" }, { id: "a", type: "add_score", value: 10 },
      { id: "b", type: "branch_score_ge", value: 50 }, { id: "w", type: "win" },
      { id: "m", type: "message", text: "Keep going" }],
    edges: [{ from: "e", to: "a" }, { from: "a", to: "b" },
      { from: "b", to: "w", port: "true" }, { from: "b", to: "m", port: "false" }] };
  const r = compileVisual(graph);
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  let score = 40; const seen: string[] = [];
  runC(r.program!, "gv_on_collect", [1], (n, a) => {
    seen.push(n); if (n === "gv_add_score") score += Number(a[0]);
    return n === "gv_score" ? score : 0; });
  assert.equal(score, 50); assert.ok(seen.includes("gv_win"));
  assert.equal(compileVisual({ nodes: [{ id: "a", type: "add_score", value: 1 }], edges: [] }).ok, false);
  assert.equal(compileVisual({ nodes: [{ id: "e", type: "on_start" }],
    edges: [{ from: "e", to: "nope" }] }).ok, false);
});
