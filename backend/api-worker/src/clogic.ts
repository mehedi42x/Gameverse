// GameVerse C logic: safe C subset -> sandboxed bytecode.
// Developers write game logic ONLY in C inside GameVerse Studio.
// This is NOT full C: no pointers, no file/network/syscalls, no
// preprocessor beyond #include "gv.h", no structs/unions, no goto.
// The bytecode VM (app + tests) only reaches capability APIs (gv_*).
export interface CError { line: number; message: string }
export interface CFlag { line: number; kind: string; severity: "block" | "warn"; detail: string }
export type Instr = [string, ...(number | string)[]];
export interface CFunction { params: number; locals: number; code: Instr[] }
export interface CProgram {
  format: "gv-c-bytecode"; version: 1;
  globals: number; globalInit: Instr[];
  functions: Record<string, CFunction>;
  strings: string[];
}
export interface CompileResult {
  ok: boolean; errors: CError[]; flags: CFlag[];
  program: CProgram | null; stats: { lines: number; functions: number; instructions: number };
}

/** Capability API exposed to C code (gv.h). name -> [minArgs,maxArgs,returnsValue] */
export const GV_API: Record<string, [number, number, boolean]> = {
  gv_message: [1, 1, false], gv_score: [0, 0, true], gv_add_score: [1, 1, false],
  gv_lives: [0, 0, true], gv_heal: [1, 1, false], gv_damage: [1, 1, false],
  gv_win: [0, 0, false], gv_lose: [0, 0, false],
  gv_teleport: [3, 3, false],
  gv_player_x: [0, 0, true], gv_player_y: [0, 0, true], gv_player_z: [0, 0, true],
  gv_time: [0, 0, true], gv_random: [1, 1, true],
  gv_play_sound: [1, 1, false], gv_collected: [0, 0, true],
  gv_abs: [1, 1, true], gv_min: [2, 2, true], gv_max: [2, 2, true],
  gv_sqrt: [1, 1, true], gv_sin: [1, 1, true], gv_cos: [1, 1, true],
};
export const GV_HEADER = `/* gv.h - GameVerse C SDK (capability API only) */
void gv_message(const char *text);
int gv_score(void); void gv_add_score(int n);
int gv_lives(void); void gv_heal(int n); void gv_damage(int n);
void gv_win(void); void gv_lose(void);
void gv_teleport(float x, float y, float z);
float gv_player_x(void); float gv_player_y(void); float gv_player_z(void);
float gv_time(void); int gv_random(int max);
void gv_play_sound(const char *name); int gv_collected(void);
float gv_abs(float x); float gv_min(float a, float b); float gv_max(float a, float b);
float gv_sqrt(float x); float gv_sin(float x); float gv_cos(float x);
/* Events you may define: gv_on_start, gv_on_update(float dt),
   gv_on_touch(int id), gv_on_collect(int id), gv_on_win, gv_on_lose */
`;

const BANNED = new Set(("system exec execl execv popen fork clone socket connect bind listen accept " +
  "fopen fclose fread fwrite open close read write unlink remove rename mkdir rmdir " +
  "malloc calloc realloc free memcpy memmove memset strcpy strcat sprintf vsprintf gets " +
  "scanf printf fprintf puts getenv setenv dlopen dlsym mmap mprotect ptrace kill signal " +
  "asm __asm__ goto setjmp longjmp abort exit _exit pthread_create curl wget eval").split(" "));
const KEYWORDS = new Set("int float double void char const static if else while for return break continue sizeof struct union enum typedef unsigned long short signed volatile extern do switch case default".split(" "));
export const MAX_C_SOURCE = 65536;

interface Tok { t: string; v: string; line: number }
function lex(src: string, errors: CError[], flags: CFlag[]): Tok[] {
  const toks: Tok[] = []; let i = 0, line = 1;
  const push = (t: string, v: string) => toks.push({ t, v, line });
  while (i < src.length) {
    const c = src[i];
    if (c === "\n") { line++; i++; continue; }
    if (/\s/.test(c)) { i++; continue; }
    if (c === "/" && src[i + 1] === "/") { while (i < src.length && src[i] !== "\n") i++; continue; }
    if (c === "/" && src[i + 1] === "*") {
      const start = line; i += 2;
      while (i < src.length && !(src[i] === "*" && src[i + 1] === "/")) { if (src[i] === "\n") line++; i++; }
      if (i >= src.length) errors.push({ line: start, message: "Unterminated /* comment" });
      i += 2; continue;
    }
    if (c === "#") { // preprocessor: only #include "gv.h"
      let j = i; while (j < src.length && src[j] !== "\n") j++;
      const text = src.slice(i, j).trim();
      if (!/^#\s*include\s*"gv\.h"$/.test(text)) {
        flags.push({ line, kind: "preprocessor", severity: "block",
          detail: `Only #include "gv.h" is allowed, got: ${text.slice(0, 60)}` });
        errors.push({ line, message: `Only #include "gv.h" is allowed` });
      }
      i = j; continue;
    }
    if (c === '"') {
      let j = i + 1, s = "";
      while (j < src.length && src[j] !== '"') {
        if (src[j] === "\\") { s += src[j + 1] === "n" ? "\n" : src[j + 1] ?? ""; j += 2; }
        else { s += src[j]; j++; }
      }
      if (j >= src.length) errors.push({ line, message: "Unterminated string" });
      if (s.length > 200) flags.push({ line, kind: "obfuscation", severity: "warn", detail: "Very long string literal" });
      push("str", s); i = j + 1; continue;
    }
    if (/[0-9]/.test(c) || (c === "." && /[0-9]/.test(src[i + 1] ?? ""))) {
      let j = i; while (j < src.length && /[0-9a-fA-FxX._eE+-]/.test(src[j]) &&
        !(("+-".includes(src[j])) && !/[eE]/.test(src[j - 1]))) j++;
      push("num", src.slice(i, j)); i = j; continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      let j = i; while (j < src.length && /[A-Za-z0-9_]/.test(src[j])) j++;
      const w = src.slice(i, j);
      push(KEYWORDS.has(w) ? "kw" : "id", w); i = j; continue;
    }
    const three = src.slice(i, i + 3), two = src.slice(i, i + 2);
    if (["<<=", ">>="].includes(three)) { push("op", three); i += 3; continue; }
    if (["==","!=","<=",">=","&&","||","++","--","+=","-=","*=","/=","%=","<<",">>","->"].includes(two)) {
      push("op", two); i += 2; continue;
    }
    if ("+-*/%<>=!&|^~?:;,(){}[]".includes(c)) { push("op", c); i++; continue; }
    errors.push({ line, message: `Unexpected character '${c}'` }); i++;
  }
  toks.push({ t: "eof", v: "", line });
  return toks;
}

/** Static malware / abnormal scan (runs even if compile fails). */
export function scanC(source: string): CFlag[] {
  const flags: CFlag[] = []; const errors: CError[] = [];
  const toks = lex(source, errors, flags);
  for (let k = 0; k < toks.length; k++) {
    const tk = toks[k];
    if ((tk.t === "id" || tk.t === "kw") && BANNED.has(tk.v))
      flags.push({ line: tk.line, kind: "banned-api", severity: "block", detail: `'${tk.v}' is not allowed in GameVerse C` });
    if (tk.t === "op" && tk.v === "->")
      flags.push({ line: tk.line, kind: "pointer", severity: "block", detail: "Pointers are not allowed" });
    // while(1)/for(;;) with no break/return in body -> resource abuse
    if (tk.t === "kw" && (tk.v === "while" || tk.v === "for")) {
      const seg = toks.slice(k, k + 6).map((x) => x.v).join("");
      if (/^while\(1\)/.test(seg) || /^for\(;;\)/.test(seg)) {
        // scan following block for break/return
        let depth = 0, hasExit = false, started = false;
        for (let m = k; m < Math.min(toks.length, k + 400); m++) {
          if (toks[m].v === "{") { depth++; started = true; }
          if (toks[m].v === "}") { depth--; if (started && depth === 0) break; }
          if (toks[m].v === "break" || toks[m].v === "return") hasExit = true;
        }
        if (!hasExit) flags.push({ line: tk.line, kind: "infinite-loop", severity: "block",
          detail: "Infinite loop without break/return" });
      }
    }
  }
  // obfuscation heuristics
  const hexEscapes = (source.match(/\\x[0-9a-fA-F]{2}/g) ?? []).length;
  if (hexEscapes > 8) flags.push({ line: 1, kind: "obfuscation", severity: "block", detail: `${hexEscapes} hex escapes (obfuscated payload?)` });
  const longIds = toks.filter((t) => t.t === "id" && t.v.length > 40).length;
  if (longIds > 3) flags.push({ line: 1, kind: "obfuscation", severity: "warn", detail: "Many very long identifiers" });
  if (source.length > MAX_C_SOURCE) flags.push({ line: 1, kind: "resource", severity: "block", detail: "Source over 64KB" });
  return flags;
}

class Parser {
  pos = 0; errors: CError[] = []; strings: string[] = [];
  globals = new Map<string, number>(); globalInit: Instr[] = [];
  functions = new Map<string, { params: string[]; body: Tok[]; line: number }>();
  toks: Tok[]; constructor(toks: Tok[]) { this.toks = toks; }
  peek(o = 0) { return this.toks[Math.min(this.pos + o, this.toks.length - 1)]; }
  next() { return this.toks[this.pos++]; }
  err(tk: Tok, m: string) { this.errors.push({ line: tk.line, message: m }); }
  expect(v: string): boolean {
    if (this.peek().v === v) { this.pos++; return true; }
    this.err(this.peek(), `Expected '${v}', got '${this.peek().v || "end of file"}'`); return false;
  }
  isType(tk: Tok) { return tk.t === "kw" && ["int","float","double","void","char","const","static","unsigned","long","short","bool"].includes(tk.v); }
  parseType(): string {
    let ty = "";
    while (this.isType(this.peek())) { const v = this.next().v; if (!["const","static"].includes(v)) ty = v; }
    if (this.peek().v === "*") { this.err(this.peek(), "Pointers are not allowed in GameVerse C"); this.next(); }
    return ty || "int";
  }
  parseProgram() {
    while (this.peek().t !== "eof") {
      const startLine = this.peek().line;
      const ty = this.parseType();
      if (this.peek().t !== "id") { this.err(this.peek(), "Expected a name"); this.next(); continue; }
      const name = this.next().v;
      if (this.peek().v === "(") { // function
        this.next(); const params: string[] = [];
        if (this.peek().v !== ")") {
          for (;;) {
            if (this.peek().v === "void" && this.peek(1).v === ")") { this.next(); break; }
            this.parseType();
            if (this.peek().t === "id") params.push(this.next().v); else params.push(`_p${params.length}`);
            if (this.peek().v === ",") { this.next(); continue; } break;
          }
        }
        this.expect(")");
        if (this.peek().v === ";") { this.next(); continue; } // prototype
        if (this.peek().v !== "{") { this.err(this.peek(), `Expected '{' for function ${name}`); continue; }
        let depth = 0; const body: Tok[] = [];
        do { const tk = this.next(); if (tk.v === "{") depth++; if (tk.v === "}") depth--;
          if (depth > 0 || tk.v !== "}") body.push(tk); } while (depth > 0 && this.peek().t !== "eof");
        if (body[0]?.v === "{") body.shift();
        body.push({ t: "eof", v: "", line: startLine });
        if (this.functions.has(name)) this.err({ t:"id", v:name, line:startLine }, `Duplicate function ${name}`);
        this.functions.set(name, { params, body, line: startLine });
        void ty;
      } else { // global variable(s)
        for (;;) {
          const cur = this.globals.size;
          if (!this.globals.has(name)) this.globals.set(name, cur);
          if (this.peek().v === "=") {
            this.next();
            const sub = new FnCompiler(this, [], new Map(this.globals));
            sub.toks = this.toks; sub.pos = this.pos;
            sub.expr(); this.pos = sub.pos;
            this.globalInit.push(...sub.code, ["gstore", this.globals.get(name)!]);
            this.errors.push(...sub.errors);
          }
          if (this.peek().v === ",") { this.next();
            if (this.peek().t === "id") { const n2 = this.next().v;
              if (!this.globals.has(n2)) this.globals.set(n2, this.globals.size); continue; } }
          break;
        }
        this.expect(";");
      }
    }
  }
}

class FnCompiler {
  pos = 0; code: Instr[] = []; errors: CError[] = [];
  locals = new Map<string, number>(); maxLocals = 0;
  loops: { breaks: number[]; continues: number[]; continueTarget: number }[] = [];
  prog: Parser; globals: Map<string, number>;
  constructor(prog: Parser, params: string[], globals: Map<string, number>) {
    this.prog = prog; this.globals = globals;
    params.forEach((p, i) => this.locals.set(p, i));
    this.maxLocals = params.length;
  }
  toks: Tok[] = [];
  peek(o = 0) { return this.toks[Math.min(this.pos + o, this.toks.length - 1)]; }
  next() { return this.toks[this.pos++]; }
  err(tk: Tok, m: string) { this.errors.push({ line: tk.line, message: m }); }
  expect(v: string) { if (this.peek().v === v) { this.pos++; return true; }
    this.err(this.peek(), `Expected '${v}', got '${this.peek().v || "end"}'`); return false; }
  emit(...ins: (string | number)[]) { this.code.push(ins as Instr); return this.code.length - 1; }
  alloc(name: string) { if (!this.locals.has(name)) this.locals.set(name, this.maxLocals++);
    return this.locals.get(name)!; }

  block() {
    this.expect("{");
    while (this.peek().v !== "}" && this.peek().t !== "eof") this.statement();
    this.expect("}");
  }
  statement() {
    const tk = this.peek();
    if (tk.v === "{") return this.block();
    if (tk.v === ";") { this.next(); return; }
    if (tk.t === "kw" && ["int","float","double","char","const","static","unsigned","long","short"].includes(tk.v)) {
      // declaration
      while (this.peek().t === "kw" && ["int","float","double","char","const","static","unsigned","long","short"].includes(this.peek().v)) this.next();
      for (;;) {
        if (this.peek().v === "*") { this.err(this.peek(), "Pointers are not allowed"); this.next(); }
        if (this.peek().t !== "id") { this.err(this.peek(), "Expected variable name"); break; }
        const name = this.next().v; const slot = this.alloc(name);
        if (this.peek().v === "[") { this.err(this.peek(), "Arrays are not supported yet in GameVerse C");
          while (this.peek().v !== "]" && this.peek().t !== "eof") this.next(); this.next(); }
        if (this.peek().v === "=") { this.next(); this.expr(); this.emit("store", slot); }
        else this.emit("const", 0), this.emit("store", slot);
        if (this.peek().v === ",") { this.next(); continue; } break;
      }
      this.expect(";"); return;
    }
    if (tk.v === "if") {
      this.next(); this.expect("("); this.expr(); this.expect(")");
      const jf = this.emit("jmpf", 0); this.statement();
      if (this.peek().v === "else") { this.next(); const j = this.emit("jmp", 0);
        this.code[jf][1] = this.code.length; this.statement(); this.code[j][1] = this.code.length; }
      else this.code[jf][1] = this.code.length;
      return;
    }
    if (tk.v === "while") {
      this.next(); const start = this.code.length;
      this.expect("("); this.expr(); this.expect(")");
      const jf = this.emit("jmpf", 0);
      const loop = { breaks: [] as number[], continues: [] as number[], continueTarget: start };
      this.loops.push(loop); this.statement(); this.loops.pop();
      this.emit("jmp", start); this.code[jf][1] = this.code.length;
      loop.breaks.forEach((b) => this.code[b][1] = this.code.length);
      return;
    }
    if (tk.v === "for") {
      this.next(); this.expect("(");
      if (this.peek().v !== ";") {
        if (this.peek().t === "kw") { // decl without consuming final ;
          const save = this.pos; this.statement(); void save;
        } else { this.expr(); this.emit("pop"); this.expect(";"); }
      } else this.next();
      const start = this.code.length;
      if (this.peek().v !== ";") this.expr(); else this.emit("const", 1);
      this.expect(";");
      const jf = this.emit("jmpf", 0);
      const jbody = this.emit("jmp", 0);
      const incStart = this.code.length;
      if (this.peek().v !== ")") { this.expr(); this.emit("pop"); }
      this.expect(")"); this.emit("jmp", start);
      this.code[jbody][1] = this.code.length;
      const loop = { breaks: [] as number[], continues: [] as number[], continueTarget: incStart };
      this.loops.push(loop); this.statement(); this.loops.pop();
      this.emit("jmp", incStart); this.code[jf][1] = this.code.length;
      loop.breaks.forEach((b) => this.code[b][1] = this.code.length);
      return;
    }
    if (tk.v === "return") {
      this.next();
      if (this.peek().v !== ";") this.expr(); else this.emit("const", 0);
      this.expect(";"); this.emit("ret"); return;
    }
    if (tk.v === "break" || tk.v === "continue") {
      this.next(); this.expect(";");
      const loop = this.loops[this.loops.length - 1];
      if (!loop) { this.err(tk, `'${tk.v}' outside a loop`); return; }
      if (tk.v === "continue") this.emit("jmp", loop.continueTarget);
      else loop.breaks.push(this.emit("jmp", 0));
      return;
    }
    this.expr(); this.emit("pop"); this.expect(";");
  }
  // expression grammar (assignment lowest)
  expr() { this.assign(); }
  assign() {
    if (this.peek().t === "id" && ["=","+=","-=","*=","/=","%="].includes(this.peek(1).v)) {
      const name = this.next().v; const op = this.next().v;
      const isLocal = this.locals.has(name), isGlobal = this.globals.has(name);
      if (!isLocal && !isGlobal) this.err(this.peek(), `Unknown variable '${name}'`);
      if (op !== "=") this.emit(isLocal ? "load" : "gload", isLocal ? this.locals.get(name)! : this.globals.get(name) ?? 0);
      this.assign();
      if (op !== "=") this.emit({ "+=":"add","-=":"sub","*=":"mul","/=":"div","%=":"mod" }[op]!);
      this.emit("dup");
      this.emit(isLocal ? "store" : "gstore", isLocal ? this.locals.get(name)! : this.globals.get(name) ?? 0);
      return;
    }
    this.ternary();
  }
  ternary() {
    this.binary(0);
    if (this.peek().v === "?") {
      this.next(); const jf = this.emit("jmpf", 0);
      this.expr(); const j = this.emit("jmp", 0);
      this.code[jf][1] = this.code.length; this.expect(":"); this.ternary();
      this.code[j][1] = this.code.length;
    }
  }
  binary(level: number) {
    const levels: Record<string, string>[] = [
      { "||": "or" }, { "&&": "and" }, { "|": "bor" }, { "^": "bxor" }, { "&": "band" },
      { "==": "eq", "!=": "ne" }, { "<": "lt", ">": "gt", "<=": "le", ">=": "ge" },
      { "<<": "shl", ">>": "shr" }, { "+": "add", "-": "sub" },
      { "*": "mul", "/": "div", "%": "mod" },
    ];
    if (level >= levels.length) return this.unary();
    this.binary(level + 1);
    while (levels[level][this.peek().v]) {
      const op = levels[level][this.next().v];
      this.binary(level + 1); this.emit(op);
    }
  }
  unary() {
    const tk = this.peek();
    if (["-","!","~"].includes(tk.v)) { this.next(); this.unary();
      this.emit(tk.v === "-" ? "neg" : tk.v === "!" ? "not" : "bnot"); return; }
    if (tk.v === "++" || tk.v === "--") {
      this.next(); const name = this.peek().t === "id" ? this.next().v : "";
      const isLocal = this.locals.has(name);
      this.emit(isLocal ? "load" : "gload", isLocal ? this.locals.get(name)! : this.globals.get(name) ?? 0);
      this.emit("const", 1); this.emit(tk.v === "++" ? "add" : "sub"); this.emit("dup");
      this.emit(isLocal ? "store" : "gstore", isLocal ? this.locals.get(name)! : this.globals.get(name) ?? 0);
      return;
    }
    if (tk.v === "&" || tk.v === "*") { this.err(tk, "Pointers are not allowed in GameVerse C"); this.next(); this.unary(); return; }
    this.postfix();
  }
  postfix() {
    if (this.peek().t === "id" && (this.peek(1).v === "++" || this.peek(1).v === "--")) {
      const name = this.next().v; const op = this.next().v;
      const isLocal = this.locals.has(name);
      const slot = isLocal ? this.locals.get(name)! : this.globals.get(name) ?? 0;
      this.emit(isLocal ? "load" : "gload", slot); this.emit("dup");
      this.emit("const", 1); this.emit(op === "++" ? "add" : "sub");
      this.emit(isLocal ? "store" : "gstore", slot);
      return;
    }
    this.primary();
  }
  primary() {
    const tk = this.next();
    if (tk.t === "num") { this.emit("const", Number(tk.v.replace(/[fFlL]$/, "")) || 0); return; }
    if (tk.t === "str") { const idx = this.prog.strings.length; this.prog.strings.push(tk.v);
      this.emit("str", idx); return; }
    if (tk.v === "(") {
      // cast? (int)x
      if (this.peek().t === "kw" && this.peek(1).v === ")") { this.next(); this.next(); this.unary(); return; }
      this.expr(); this.expect(")"); return;
    }
    if (tk.t === "id") {
      if (this.peek().v === "(") { // call
        this.next(); let argc = 0;
        if (this.peek().v !== ")") { for (;;) { this.expr(); argc++;
          if (this.peek().v === ",") { this.next(); continue; } break; } }
        this.expect(")");
        if (GV_API[tk.v]) {
          const [min, max] = GV_API[tk.v];
          if (argc < min || argc > max) this.err(tk, `${tk.v} expects ${min === max ? min : min + "-" + max} argument(s), got ${argc}`);
          this.emit("api", tk.v, argc);
        } else if (this.prog.functions.has(tk.v)) {
          const want = this.prog.functions.get(tk.v)!.params.length;
          if (argc !== want) this.err(tk, `${tk.v} expects ${want} argument(s), got ${argc}`);
          this.emit("call", tk.v, argc);
        } else if (BANNED.has(tk.v)) {
          this.err(tk, `'${tk.v}' is banned in GameVerse C`); this.emit("const", 0);
        } else { this.err(tk, `Unknown function '${tk.v}' (only gv_* API and your own functions)`); this.emit("const", 0); }
        return;
      }
      if (this.locals.has(tk.v)) { this.emit("load", this.locals.get(tk.v)!); return; }
      if (this.globals.has(tk.v)) { this.emit("gload", this.globals.get(tk.v)!); return; }
      this.err(tk, `Unknown variable '${tk.v}'`); this.emit("const", 0); return;
    }
    this.err(tk, `Unexpected '${tk.v || "end of file"}'`);
    this.emit("const", 0);
  }
}

export function compileC(source: string): CompileResult {
  const lines = source.split("\n").length;
  const flags = scanC(source);
  const errors: CError[] = [];
  if (typeof source !== "string" || !source.trim())
    return { ok: false, errors: [{ line: 1, message: "C source is empty" }], flags, program: null,
      stats: { lines, functions: 0, instructions: 0 } };
  const lexErrors: CError[] = []; const lexFlags: CFlag[] = [];
  const toks = lex(source, lexErrors, lexFlags);
  errors.push(...lexErrors);
  const parser = new Parser(toks); parser.parseProgram();
  errors.push(...parser.errors);
  const functions: Record<string, CFunction> = {}; let instructions = 0;
  for (const [name, fn] of parser.functions) {
    const fc = new FnCompiler(parser, fn.params, parser.globals);
    fc.toks = fn.body;
    // body toks exclude outer braces; compile statements until eof
    while (fc.peek().t !== "eof") fc.statement();
    fc.emit("const", 0); fc.emit("ret");
    errors.push(...fc.errors);
    functions[name] = { params: fn.params.length, locals: fc.maxLocals, code: fc.code };
    instructions += fc.code.length;
    if (fc.code.length > 4000) flags.push({ line: fn.line, kind: "resource", severity: "block", detail: `Function ${name} too large` });
  }
  if (parser.functions.size > 64) flags.push({ line: 1, kind: "resource", severity: "block", detail: "More than 64 functions" });
  const blocked = flags.some((f) => f.severity === "block");
  const ok = errors.length === 0 && !blocked;
  return { ok, errors: errors.slice(0, 50), flags,
    program: ok ? { format: "gv-c-bytecode", version: 1, globals: parser.globals.size,
      globalInit: parser.globalInit, functions, strings: parser.strings } : null,
    stats: { lines, functions: parser.functions.size, instructions } };
}

/** Sandboxed VM. api(name,args)->value|undefined. Step + call-depth limits. */
export function runC(program: CProgram, entry: string, args: number[],
  api: (name: string, args: (number | string)[]) => number | void,
  limits = { steps: 200000, depth: 32 }): number {
  const globals = new Array(program.globals).fill(0);
  const exec = (code: Instr[], locals: (number | string)[], depth: number): number => {
    const stack: (number | string)[] = []; let pc = 0, steps = 0;
    const num = (v: number | string) => typeof v === "number" ? v : 0;
    while (pc < code.length) {
      if (++steps > limits.steps) throw new Error("C logic step limit exceeded");
      const [op, a, b] = code[pc++];
      switch (op) {
        case "const": stack.push(a as number); break;
        case "str": stack.push(program.strings[a as number] ?? ""); break;
        case "load": stack.push(locals[a as number] ?? 0); break;
        case "store": locals[a as number] = stack.pop() ?? 0; break;
        case "gload": stack.push(globals[a as number] ?? 0); break;
        case "gstore": globals[a as number] = num(stack.pop() ?? 0); break;
        case "dup": stack.push(stack[stack.length - 1] ?? 0); break;
        case "pop": stack.pop(); break;
        case "jmp": pc = a as number; break;
        case "jmpf": if (!num(stack.pop() ?? 0)) pc = a as number; break;
        case "ret": return num(stack.pop() ?? 0);
        case "neg": stack.push(-num(stack.pop() ?? 0)); break;
        case "not": stack.push(num(stack.pop() ?? 0) ? 0 : 1); break;
        case "bnot": stack.push(~num(stack.pop() ?? 0)); break;
        case "call": {
          if (depth >= limits.depth) throw new Error("C logic call depth limit");
          const fn = program.functions[a as string];
          const callArgs = stack.splice(stack.length - (b as number), b as number);
          const loc = new Array(Math.max(fn.locals, callArgs.length)).fill(0);
          callArgs.forEach((v, i) => loc[i] = v);
          stack.push(exec(fn.code, loc, depth + 1)); break;
        }
        case "api": {
          const callArgs = stack.splice(stack.length - (b as number), b as number);
          stack.push(api(a as string, callArgs) ?? 0); break;
        }
        default: {
          const y = num(stack.pop() ?? 0), x = num(stack.pop() ?? 0);
          const r: Record<string, number> = {
            add: x + y, sub: x - y, mul: x * y, div: y === 0 ? 0 : x / y,
            mod: y === 0 ? 0 : x % y, eq: x === y ? 1 : 0, ne: x !== y ? 1 : 0,
            lt: x < y ? 1 : 0, gt: x > y ? 1 : 0, le: x <= y ? 1 : 0, ge: x >= y ? 1 : 0,
            and: x && y ? 1 : 0, or: x || y ? 1 : 0, band: x & y, bor: x | y, bxor: x ^ y,
            shl: x << y, shr: x >> y };
          stack.push(r[op] ?? 0);
        }
      }
    }
    return 0;
  };
  if (program.globalInit.length) exec([...program.globalInit, ["const", 0], ["ret"]], [], 0);
  const fn = program.functions[entry];
  if (!fn) return 0;
  const loc = new Array(Math.max(fn.locals, args.length)).fill(0);
  args.forEach((v, i) => loc[i] = v);
  return exec(fn.code, loc, 0);
}

/** External asset import validation (models/textures/sound only, no code). */
const ASSET_RULES: Record<string, { kind: string; max: number }> = {
  glb: { kind: "model", max: 25_000_000 }, gltf: { kind: "model", max: 10_000_000 },
  obj: { kind: "model", max: 10_000_000 }, fbx: { kind: "model", max: 25_000_000 },
  png: { kind: "texture", max: 8_000_000 }, jpg: { kind: "texture", max: 8_000_000 },
  jpeg: { kind: "texture", max: 8_000_000 }, webp: { kind: "texture", max: 8_000_000 },
  wav: { kind: "sound", max: 10_000_000 }, mp3: { kind: "sound", max: 10_000_000 },
  ogg: { kind: "sound", max: 10_000_000 },
};
export function validateAsset(name: string, size: number): { ok: boolean; kind?: string; error?: string } {
  const ext = (name.split(".").pop() ?? "").toLowerCase();
  if (["exe","dll","so","dylib","js","mjs","ts","c","h","cpp","py","sh","bat","wasm","zip","apk","html"].includes(ext))
    return { ok: false, error: `.${ext} files are code/executables — logic must be C written in Studio; only model/texture/sound assets may be imported` };
  const rule = ASSET_RULES[ext];
  if (!rule) return { ok: false, error: `Unsupported asset type .${ext} (allowed: glb/gltf/obj/fbx, png/jpg/webp, wav/mp3/ogg)` };
  if (!Number.isFinite(size) || size <= 0 || size > rule.max)
    return { ok: false, error: `${name} size must be 1..${rule.max} bytes` };
  if (/[\\/]|\.\./.test(name)) return { ok: false, error: "Asset name must not contain paths" };
  return { ok: true, kind: rule.kind };
}

/* ---- C++20 developer mode (Phase 4/5 transition) ----
   Studio C++ surface over the same sandboxed bytecode: #include "gv/sdk.hpp",
   gv::sdk::message/add_score/... , bool/auto/constexpr, using namespace.
   Honest scope: safe C++ subset, NOT full ISO C++ -> WASM yet (no classes
   with vtables, templates, exceptions, STL containers, pointers/references
   to host memory). Target pipeline remains C++20 -> restricted WASM. */
export const GV_CPP_HEADER = `/* gv/sdk.hpp - GameVerse C++20 SDK (capability API only) */
namespace gv::sdk {
void message(const char*); int score(); void add_score(int);
int lives(); void heal(int); void damage(int); void win(); void lose();
void teleport(float,float,float); float player_x(); float player_y(); float player_z();
float time(); int random_int(int); int collected_count(); void play_sound(const char*);
}
extern "C" { void gv_on_start(); void gv_on_update(float); void gv_on_collect(int); void gv_on_touch(int); }
`;
const CPP_SDK_MAP: Record<string, string> = {
  message: "gv_message", score: "gv_score", add_score: "gv_add_score",
  lives: "gv_lives", heal: "gv_heal", damage: "gv_damage", win: "gv_win",
  lose: "gv_lose", teleport: "gv_teleport", player_x: "gv_player_x",
  player_y: "gv_player_y", player_z: "gv_player_z", time: "gv_time",
  time_seconds: "gv_time", random_int: "gv_random",
  collected_count: "gv_collected", play_sound: "gv_play_sound",
};
export function compileCpp(source: string): CompileResult {
  const flags: CFlag[] = [];
  const lines = source.split("\n");
  const usingSdk = /using\s+namespace\s+gv::sdk\s*;/.test(source);
  const out: string[] = [];
  lines.forEach((raw, i) => {
    let s = raw;
    if (/^\s*#\s*include\s*[<"]/.test(s)) {
      if (/^\s*#\s*include\s*"gv\/sdk\.hpp"\s*$/.test(s)) { out.push('#include "gv.h"'); return; }
      flags.push({ line: i + 1, kind: "preprocessor", severity: "block",
        detail: 'Only #include "gv/sdk.hpp" is allowed in GameVerse C++' });
      out.push(""); return;
    }
    if (/^\s*using\s+namespace\s+gv::sdk\s*;/.test(s)) { out.push(""); return; }
    if (/\b(class|template|virtual|throw|try|catch|new|delete|reinterpret_cast|const_cast|dynamic_cast|std::)\b/.test(s))
      flags.push({ line: i + 1, kind: "unsupported-cpp", severity: "block",
        detail: "Classes/templates/exceptions/STL/new are not in the safe C++ subset yet" });
    s = s.replace(/extern\s+"C"\s*\{?/g, "").replace(/^\s*}\s*\/\/\s*extern.*$/, "");
    s = s.replace(/\bgv::sdk::([a-z_]+)/g, (_m, n) => CPP_SDK_MAP[n] ?? `gv_unknown_${n}`);
    if (usingSdk) for (const [bare, mapped] of Object.entries(CPP_SDK_MAP))
      s = s.replace(new RegExp(`\\b${bare}\\s*\\(`, "g"), `${mapped}(`);
    s = s.replace(/\bconstexpr\b/g, "const").replace(/\bauto\b/g, "int")
         .replace(/\bbool\b/g, "int").replace(/\btrue\b/g, "1").replace(/\bfalse\b/g, "0")
         .replace(/\bnullptr\b/g, "0");
    out.push(s);
  });
  const r = compileC(out.join("\n"));
  const allFlags = [...flags, ...r.flags];
  const ok = r.ok && !flags.some((f) => f.severity === "block");
  return { ...r, ok, flags: allFlags, program: ok ? r.program : null };
}

/* ---- Visual scripting graph -> same sandboxed bytecode IR (Phase 6) ---- */
export interface VisualNode { id: string; type: string; value?: number; text?: string;
  x?: number; y?: number; z?: number }
export interface VisualGraph { nodes: VisualNode[];
  edges: { from: string; to: string; port?: string }[] }
const VISUAL_EVENTS: Record<string, string> = {
  on_start: "gv_on_start", on_update: "gv_on_update",
  on_collect: "gv_on_collect", on_touch: "gv_on_touch",
};
export function compileVisual(graph: VisualGraph): CompileResult {
  const errors: CError[] = []; const flags: CFlag[] = [];
  const fail = (message: string): CompileResult => ({ ok: false,
    errors: [{ line: 1, message }], flags, program: null,
    stats: { lines: 0, functions: 0, instructions: 0 } });
  if (!graph || !Array.isArray(graph.nodes) || !Array.isArray(graph.edges))
    return fail("Visual graph must have nodes[] and edges[]");
  if (graph.nodes.length === 0 || graph.nodes.length > 200)
    return fail("Visual graph must have 1..200 nodes");
  const byId = new Map<string, VisualNode>();
  for (const n of graph.nodes) {
    if (!n.id || byId.has(n.id)) return fail(`Duplicate/empty node id ${n.id}`);
    if (String(n.text ?? "").length > 200) return fail(`Node ${n.id} text too long`);
    byId.set(n.id, n);
  }
  const outEdges = new Map<string, Map<string, string>>();
  for (const e of graph.edges) {
    if (!byId.has(e.from) || !byId.has(e.to)) return fail(`Dangling edge ${e.from}->${e.to}`);
    const port = e.port ?? "next";
    if (!["next", "true", "false"].includes(port)) return fail(`Bad port ${port}`);
    if (VISUAL_EVENTS[byId.get(e.to)!.type]) return fail(`Edge into event node ${e.to}`);
    if (!outEdges.has(e.from)) outEdges.set(e.from, new Map());
    if (outEdges.get(e.from)!.has(port)) return fail(`Duplicate ${port} edge from ${e.from}`);
    outEdges.get(e.from)!.set(port, e.to);
  }
  const strings: string[] = [];
  const strIdx = (s: string) => { strings.push(s); return strings.length - 1; };
  const emit = (id: string, code: Instr[], path: Set<string>, depth: number): boolean => {
    if (depth > 64) { errors.push({ line: 1, message: "Graph chain too deep" }); return false; }
    if (path.has(id)) { errors.push({ line: 1, message: `Cycle at node ${id}` }); return false; }
    path.add(id);
    const n = byId.get(id)!;
    const next = (port: string) => outEdges.get(id)?.get(port) ?? "";
    const val = Math.max(-100000, Math.min(100000, Math.round(Number(n.value ?? 0)) || 0));
    let ok = true;
    switch (n.type) {
      case "add_score": code.push(["const", val], ["api", "gv_add_score", 1], ["pop"]); break;
      case "message": code.push(["str", strIdx(String(n.text ?? ""))], ["api", "gv_message", 1], ["pop"]); break;
      case "heal": code.push(["const", val], ["api", "gv_heal", 1], ["pop"]); break;
      case "damage": code.push(["const", val], ["api", "gv_damage", 1], ["pop"]); break;
      case "win": code.push(["api", "gv_win", 0], ["pop"]); break;
      case "lose": code.push(["api", "gv_lose", 0], ["pop"]); break;
      case "play_sound": code.push(["str", strIdx(String(n.text ?? ""))], ["api", "gv_play_sound", 1], ["pop"]); break;
      case "teleport":
        code.push(["const", Number(n.x ?? 0)], ["const", Number(n.y ?? 0)],
          ["const", Number(n.z ?? 0)], ["api", "gv_teleport", 3], ["pop"]); break;
      case "branch_score_ge": {
        code.push(["api", "gv_score", 0], ["const", val], ["ge"]);
        const jf = code.length; code.push(["jmpf", 0]);
        const t = next("true"), f = next("false");
        if (!t && !f) { errors.push({ line: 1, message: `Branch ${id} has no true/false edge` }); return false; }
        if (t) ok = emit(t, code, path, depth + 1);
        const jmp = code.length; code.push(["jmp", 0]);
        code[jf][1] = code.length;
        if (ok && f) ok = emit(f, code, path, depth + 1);
        code[jmp][1] = code.length;
        path.delete(id); return ok;
      }
      default:
        errors.push({ line: 1, message: `Unknown node type ${n.type}` }); return false;
    }
    const nx = next("next");
    if (ok && nx) ok = emit(nx, code, path, depth + 1);
    path.delete(id);
    return ok;
  };
  const functions: Record<string, CFunction> = {}; let instructions = 0; let anyEvent = false;
  for (const n of graph.nodes) {
    const ev = VISUAL_EVENTS[n.type]; if (!ev) continue;
    anyEvent = true;
    const code: Instr[] = [];
    const first = outEdges.get(n.id)?.get("next") ?? "";
    if (first && !emit(first, code, new Set(), 0))
      return { ok: false, errors, flags, program: null,
        stats: { lines: 0, functions: 0, instructions: 0 } };
    code.push(["const", 0], ["ret"]);
    functions[ev] = { params: ev === "gv_on_start" ? 0 : 1, locals: 1, code };
    instructions += code.length;
  }
  if (!anyEvent) return fail("Visual graph has no event node");
  return { ok: true, errors: [], flags,
    program: { format: "gv-c-bytecode", version: 1, globals: 0, globalInit: [], functions, strings },
    stats: { lines: graph.nodes.length, functions: Object.keys(functions).length, instructions } };
}
