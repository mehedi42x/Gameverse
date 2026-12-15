// GameVerse Studio — standalone visual editor webpage (studio.html).
// Edits scene format v3 (3D platforms/checkpoints/finish/spawn), deploys
// and publishes through the same single backend as website + app.
// Protected Boy/Girl character is platform-controlled and not editable.
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { api, getToken, type ApiGame, type ApiUser } from "./api";
import "./studio.css";

interface Platform { x: number; y: number; z: number; w: number; d: number; h: number; color?: string }
interface Point { x: number; y: number; z: number }
interface Scene {
  format: "3d"; spawn: Point; platforms: Platform[];
  checkpoints: Point[]; finish: Platform; voidY: number;
}
type Sel = { kind: "platform" | "checkpoint" | "spawn" | "finish"; index: number } | null;

const API = "https://gameverse-api.vid0.workers.dev";
const template = (): Scene => ({
  format: "3d", spawn: { x: 0, y: 11, z: -2 },
  platforms: [
    { x: 0, y: 8.8, z: 0, w: 9, d: 9, h: 1.2, color: "#7c3aed" },
    { x: 0, y: 9.3, z: 9, w: 5, d: 5, h: 1.2, color: "#2563eb" },
    { x: 5, y: 9.8, z: 16, w: 5, d: 5, h: 1.2, color: "#0891b2" },
    { x: 0, y: 10.3, z: 24, w: 6, d: 6, h: 1.2, color: "#16a34a" },
  ],
  checkpoints: [{ x: 0, y: 11.5, z: 9 }],
  finish: { x: 0, y: 10.3, z: 24, w: 4, d: 4, h: 3, color: "#f59e0b" },
  voidY: -20,
});
const clone = (s: Scene): Scene => JSON.parse(JSON.stringify(s)) as Scene;
const num = (v: unknown, d = 0) => (typeof v === "number" && Number.isFinite(v) ? v : d);

function normalize(raw: unknown): Scene | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  if (o.format !== "3d" || !Array.isArray(o.platforms)) return null;
  const pt = (v: unknown): Point => {
    const p = (v ?? {}) as Record<string, unknown>;
    return { x: num(p.x), y: num(p.y), z: num(p.z) };
  };
  const plat = (v: unknown): Platform => {
    const p = (v ?? {}) as Record<string, unknown>;
    return { x: num(p.x), y: num(p.y), z: num(p.z), w: Math.max(0.1, num(p.w, 4)),
      d: Math.max(0.1, num(p.d, 4)), h: Math.max(0.1, num(p.h, 1)),
      color: typeof p.color === "string" ? p.color : undefined };
  };
  return { format: "3d", spawn: pt(o.spawn), platforms: o.platforms.map(plat),
    checkpoints: Array.isArray(o.checkpoints) ? o.checkpoints.map(pt) : [],
    finish: plat(o.finish), voidY: num(o.voidY, -20) };
}
function validate(s: Scene): string[] {
  const e: string[] = [];
  if (s.platforms.length < 1) e.push("At least 1 platform is required.");
  if (s.platforms.length > 5000) e.push("Maximum 5000 platforms.");
  if (s.checkpoints.length > 200) e.push("Maximum 200 checkpoints.");
  s.platforms.forEach((p, i) => {
    if (!(p.w > 0 && p.d > 0 && p.h > 0)) e.push(`Platform ${i + 1}: size must be > 0.`);
    if ([p.x, p.y, p.z].some((v) => !Number.isFinite(v) || Math.abs(v) > 1e6))
      e.push(`Platform ${i + 1}: position out of bounds.`);
  });
  if (!s.finish || !(s.finish.w > 0)) e.push("Finish gate is required.");
  if (!s.spawn) e.push("Spawn point is required.");
  return e;
}
function nextVersion(v?: string | null): string {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(v ?? "");
  return m ? `${m[1]}.${m[2]}.${Number(m[3]) + 1}` : "1.0.0";
}

/* ------------------------------------------------------------ viewport */
interface Cam { yaw: number; pitch: number; zoom: number; cx: number; cy: number; tx: number; tz: number }
function project(cam: Cam, w: number, h: number, x: number, y: number, z: number) {
  const dx = x - cam.tx, dz = z - cam.tz;
  const c = Math.cos(cam.yaw), sn = Math.sin(cam.yaw);
  const rx = dx * c - dz * sn, rz = dx * sn + dz * c;
  const scale = cam.zoom;
  return { sx: w / 2 + cam.cx + rx * scale,
    sy: h / 2 + cam.cy + (rz * Math.sin(cam.pitch) - y * Math.cos(cam.pitch)) * scale,
    depth: rz };
}
function shade(hex: string, f: number): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex ?? "");
  if (!m) return hex || "#7c3aed";
  const n = parseInt(m[1], 16);
  const r = Math.min(255, ((n >> 16) & 255) * f), g = Math.min(255, ((n >> 8) & 255) * f),
    b = Math.min(255, (n & 255) * f);
  return `rgb(${r|0},${g|0},${b|0})`;
}

function Studio() {
  const [user, setUser] = useState<ApiUser | null>(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [email, setEmail] = useState(""); const [password, setPassword] = useState("");
  const [games, setGames] = useState<ApiGame[]>([]);
  const [gameId, setGameId] = useState("");
  const [scene, setScene] = useState<Scene>(template);
  const [sel, setSel] = useState<Sel>(null);
  const [snap, setSnap] = useState(true);
  const [version, setVersion] = useState("1.0.0");
  const [notice, setNotice] = useState(""); const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const undoRef = useRef<Scene[]>([]); const redoRef = useRef<Scene[]>([]);
  const [, force] = useState(0);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const camRef = useRef<Cam>({ yaw: 0.6, pitch: 0.9, zoom: 14, cx: 0, cy: 60, tx: 0, tz: 10 });
  const polysRef = useRef<Array<{ sel: Sel; pts: Array<{ sx: number; sy: number }> }>>([]);
  const dragRef = useRef<{ mode: string; x: number; y: number; moved: boolean } | null>(null);
  const playerRef = useRef({ x: 0, y: 12, z: -2, vy: 0, keys: {} as Record<string, boolean> });

  const game = games.find((g) => g.id === gameId);
  const errors = useMemo(() => validate(scene), [scene]);

  const commit = useCallback((next: Scene) => {
    undoRef.current.push(clone(scene)); if (undoRef.current.length > 60) undoRef.current.shift();
    redoRef.current = []; setScene(next); force((n) => n + 1);
  }, [scene]);
  const undo = () => { const p = undoRef.current.pop(); if (!p) return;
    redoRef.current.push(clone(scene)); setScene(p); force((n) => n + 1); };
  const redo = () => { const p = redoRef.current.pop(); if (!p) return;
    undoRef.current.push(clone(scene)); setScene(p); force((n) => n + 1); };

  useEffect(() => {
    if (!getToken()) { setAuthChecked(true); return; }
    api.me().then((r) => setUser(r.user)).catch(() => {}).finally(() => setAuthChecked(true));
  }, []);
  const loadGames = useCallback(async () => {
    const r = await api.myGames(); setGames(r.games);
    if (r.games.length && !gameId) setGameId(r.games[0].id);
  }, [gameId]);
  useEffect(() => { if (user?.developerEnabled) loadGames().catch((e) => setError((e as Error).message)); }, [user, loadGames]);

  // Load scene: local autosave first, else published scene, else template.
  useEffect(() => {
    if (!gameId) return;
    const g = games.find((x) => x.id === gameId);
    setVersion(nextVersion(g?.current_version));
    const saved = localStorage.getItem(`gv_studio_${gameId}`);
    if (saved) { const s = normalize(JSON.parse(saved)); if (s) { setScene(s); setSel(null); return; } }
    fetch(`${API}/api/games/${gameId}/scene`).then(async (r) => {
      if (!r.ok) throw new Error("none");
      const d = await r.json() as { scene?: unknown };
      const s = normalize(d.scene ?? d);
      setScene(s ?? template()); setSel(null);
      setNotice(s ? "Loaded published scene." : "No published 3D scene — started from template.");
    }).catch(() => { setScene(template()); setSel(null); setNotice("New scene from template."); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gameId]);
  useEffect(() => {
    if (gameId) localStorage.setItem(`gv_studio_${gameId}`, JSON.stringify(scene));
  }, [scene, gameId]);

  /* drawing */
  useEffect(() => {
    const cv = canvasRef.current; if (!cv) return;
    let raf = 0; let last = performance.now();
    const draw = (now: number) => {
      raf = requestAnimationFrame(draw);
      const dt = Math.min(0.05, (now - last) / 1000); last = now;
      const parent = cv.parentElement; if (!parent) return;
      const w = parent.clientWidth, h = parent.clientHeight;
      if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
      const ctx = cv.getContext("2d"); if (!ctx) return;
      const cam = camRef.current;
      ctx.fillStyle = "#0B0D17"; ctx.fillRect(0, 0, w, h);
      // grid
      ctx.strokeStyle = "rgba(139,92,246,.14)"; ctx.lineWidth = 1;
      for (let i = -20; i <= 20; i += 5) {
        let a = project(cam, w, h, cam.tx + i, 0, cam.tz - 25), b = project(cam, w, h, cam.tx + i, 0, cam.tz + 25);
        ctx.beginPath(); ctx.moveTo(a.sx, a.sy); ctx.lineTo(b.sx, b.sy); ctx.stroke();
        a = project(cam, w, h, cam.tx - 25, 0, cam.tz + i); b = project(cam, w, h, cam.tx + 25, 0, cam.tz + i);
        ctx.beginPath(); ctx.moveTo(a.sx, a.sy); ctx.lineTo(b.sx, b.sy); ctx.stroke();
      }
      const boxes: Array<{ p: Platform; sel: Sel; finish?: boolean }> = [
        ...scene.platforms.map((p, i) => ({ p, sel: { kind: "platform", index: i } as Sel })),
        { p: scene.finish, sel: { kind: "finish", index: 0 } as Sel, finish: true },
      ].sort((a, b) =>
        project(cam, w, h, a.p.x, 0, a.p.z).depth - project(cam, w, h, b.p.x, 0, b.p.z).depth);
      polysRef.current = [];
      const poly = (pts: Array<{ sx: number; sy: number }>, fill: string, stroke?: string) => {
        ctx.beginPath(); pts.forEach((q, i) => i ? ctx.lineTo(q.sx, q.sy) : ctx.moveTo(q.sx, q.sy));
        ctx.closePath(); ctx.fillStyle = fill; ctx.fill();
        if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = 2; ctx.stroke(); }
      };
      for (const { p, sel: s, finish } of boxes) {
        const x0 = p.x - p.w / 2, x1 = p.x + p.w / 2, z0 = p.z - p.d / 2, z1 = p.z + p.d / 2;
        const top = p.y + p.h, col = p.color || (finish ? "#f59e0b" : "#7c3aed");
        const T = [project(cam, w, h, x0, top, z0), project(cam, w, h, x1, top, z0),
          project(cam, w, h, x1, top, z1), project(cam, w, h, x0, top, z1)];
        const B = [project(cam, w, h, x0, p.y, z0), project(cam, w, h, x1, p.y, z0),
          project(cam, w, h, x1, p.y, z1), project(cam, w, h, x0, p.y, z1)];
        poly([T[3], T[2], B[2], B[3]], shade(col, 0.55));
        poly([T[1], T[2], B[2], B[1]], shade(col, 0.75));
        const isSel = sel && s && sel.kind === s.kind && sel.index === s.index;
        poly(T, shade(col, 1.15), isSel ? "#22D3EE" : undefined);
        polysRef.current.push({ sel: s, pts: T });
        if (finish) { const c = project(cam, w, h, p.x, top + 2, p.z);
          ctx.fillStyle = "#fbbf24"; ctx.font = "bold 13px sans-serif"; ctx.textAlign = "center";
          ctx.fillText("FINISH", c.sx, c.sy); }
      }
      const marker = (pt: Point, color: string, label: string) => {
        const q = project(cam, w, h, pt.x, pt.y, pt.z);
        ctx.fillStyle = color; ctx.beginPath(); ctx.arc(q.sx, q.sy, 7, 0, 7); ctx.fill();
        ctx.fillStyle = "#fff"; ctx.font = "11px sans-serif"; ctx.textAlign = "center";
        ctx.fillText(label, q.sx, q.sy - 12);
      };
      marker(scene.spawn, "#22c55e", "SPAWN");
      scene.checkpoints.forEach((c, i) => marker(c, "#22D3EE", `CP${i + 1}`));
      if (preview) {
        const pl = playerRef.current, k = pl.keys, sp = 8 * dt;
        if (k.w) pl.z += sp; if (k.s) pl.z -= sp; if (k.a) pl.x -= sp; if (k.d) pl.x += sp;
        pl.vy -= 22 * dt; pl.y += pl.vy * dt;
        let ground = scene.voidY;
        for (const p of scene.platforms)
          if (Math.abs(pl.x - p.x) <= p.w / 2 && Math.abs(pl.z - p.z) <= p.d / 2)
            ground = Math.max(ground, p.y + p.h);
        if (pl.y <= ground + 0.9) { pl.y = ground + 0.9; pl.vy = 0;
          if (k[" "]) pl.vy = 8.6; }
        if (pl.y < scene.voidY + 1) { pl.x = scene.spawn.x; pl.y = scene.spawn.y + 1; pl.z = scene.spawn.z; pl.vy = 0; }
        cam.tx = pl.x; cam.tz = pl.z;
        marker(pl, "#f472b6", "YOU (WASD+Space)");
      }
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [scene, sel, preview]);

  useEffect(() => {
    const down = (e: KeyboardEvent) => { playerRef.current.keys[e.key.toLowerCase()] = true;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") { e.preventDefault(); e.shiftKey ? redo() : undo(); } };
    const up = (e: KeyboardEvent) => { playerRef.current.keys[e.key.toLowerCase()] = false; };
    window.addEventListener("keydown", down); window.addEventListener("keyup", up);
    return () => { window.removeEventListener("keydown", down); window.removeEventListener("keyup", up); };
  });

  const inPoly = (x: number, y: number, pts: Array<{ sx: number; sy: number }>) => {
    let inside = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const xi = pts[i].sx, yi = pts[i].sy, xj = pts[j].sx, yj = pts[j].sy;
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    } return inside;
  };
  const onDown = (e: React.MouseEvent) => {
    const r = canvasRef.current!.getBoundingClientRect();
    const x = e.clientX - r.left, y = e.clientY - r.top;
    let hit: Sel = null;
    for (let i = polysRef.current.length - 1; i >= 0; i--)
      if (inPoly(x, y, polysRef.current[i].pts)) { hit = polysRef.current[i].sel; break; }
    if (hit && e.button === 0 && !e.shiftKey) { setSel(hit); dragRef.current = { mode: "move", x: e.clientX, y: e.clientY, moved: false }; }
    else dragRef.current = { mode: e.shiftKey ? "pan" : "orbit", x: e.clientX, y: e.clientY, moved: false };
  };
  const onMove = (e: React.MouseEvent) => {
    const d = dragRef.current; if (!d) return;
    const dx = e.clientX - d.x, dy = e.clientY - d.y; d.x = e.clientX; d.y = e.clientY;
    if (Math.abs(dx) + Math.abs(dy) > 0) d.moved = true;
    const cam = camRef.current;
    if (d.mode === "orbit") { cam.yaw += dx * 0.008; cam.pitch = Math.max(0.2, Math.min(1.4, cam.pitch + dy * 0.005)); }
    else if (d.mode === "pan") { cam.cx += dx; cam.cy += dy; }
    else if (d.mode === "move" && sel) {
      // screen delta -> XZ plane (approx inverse of projection)
      const s = cam.zoom, c = Math.cos(cam.yaw), sn = Math.sin(cam.yaw);
      const rx = dx / s, rz = dy / (s * Math.sin(cam.pitch));
      let wx = rx * c + rz * sn, wz = -rx * sn + rz * c;
      const next = clone(scene);
      const target = sel.kind === "platform" ? next.platforms[sel.index]
        : sel.kind === "finish" ? next.finish : null;
      if (target) { target.x += wx; target.z += wz;
        if (snap) { target.x = Math.round(target.x); target.z = Math.round(target.z); }
        setScene(next); }
    }
  };
  const onUp = () => {
    if (dragRef.current?.mode === "move" && dragRef.current.moved) {
      // record undo point: push current as redo-safe by committing clone
      undoRef.current.push(clone(scene)); force((n) => n + 1);
    }
    dragRef.current = null;
  };

  const selectedPlatform = sel?.kind === "platform" ? scene.platforms[sel.index]
    : sel?.kind === "finish" ? scene.finish : null;
  const editPlatform = (patch: Partial<Platform>) => {
    if (!sel) return; const next = clone(scene);
    if (sel.kind === "platform") Object.assign(next.platforms[sel.index], patch);
    else if (sel.kind === "finish") Object.assign(next.finish, patch);
    setScene(next);
  };
  const editPoint = (patch: Partial<Point>) => {
    if (!sel) return; const next = clone(scene);
    if (sel.kind === "spawn") Object.assign(next.spawn, patch);
    else if (sel.kind === "checkpoint") Object.assign(next.checkpoints[sel.index], patch);
    setScene(next);
  };
  const addPlatform = () => { const next = clone(scene);
    const last = next.platforms[next.platforms.length - 1];
    next.platforms.push({ x: last ? last.x : 0, y: last ? last.y + 0.5 : 9,
      z: last ? last.z + 8 : 8, w: 5, d: 5, h: 1.2, color: "#8B5CF6" });
    commit(next); setSel({ kind: "platform", index: next.platforms.length - 1 }); };
  const addCheckpoint = () => { const next = clone(scene);
    next.checkpoints.push({ x: 0, y: 12, z: next.checkpoints.length * 10 + 10 });
    commit(next); setSel({ kind: "checkpoint", index: next.checkpoints.length - 1 }); };
  const duplicate = () => { if (sel?.kind !== "platform") return; const next = clone(scene);
    const p = { ...next.platforms[sel.index] }; p.z += p.d + 2; next.platforms.push(p);
    commit(next); setSel({ kind: "platform", index: next.platforms.length - 1 }); };
  const remove = () => { if (!sel || sel.kind === "finish" || sel.kind === "spawn") return;
    const next = clone(scene);
    if (sel.kind === "platform") next.platforms.splice(sel.index, 1);
    else next.checkpoints.splice(sel.index, 1);
    commit(next); setSel(null); };

  const deploy = async (publish: boolean) => {
    if (!game) return;
    if (errors.length) { setError(errors.join(" ")); return; }
    setBusy(true); setError(""); setNotice("");
    try {
      const manifest = { title: game.title, version, maxPlayers: game.max_players,
        characterSystem: { protected: true, characters: ["boy", "girl"],
          movement: "platform-controlled", animation: "platform-controlled" } };
      const r = await api.deployVersion(game.id, version, manifest, scene);
      if (publish) await api.publishVersion(game.id, r.version.id);
      setNotice(publish ? `Version ${version} deployed + published! Players get it in the app.`
        : `Version ${version} deployed (in review). Publish from Developer dashboard.`);
      setVersion(nextVersion(version)); loadGames().catch(() => {});
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  const exportJson = () => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([JSON.stringify(scene, null, 2)], { type: "application/json" }));
    a.download = `${game?.title ?? "scene"}.scene.json`; a.click();
  };
  const importJson = (f: File | undefined) => { if (!f) return;
    f.text().then((t) => { const s = normalize(JSON.parse(t));
      if (s) { commit(s); setNotice("Scene imported."); } else setError("Not a valid 3D scene JSON."); })
      .catch(() => setError("Could not read that file.")); };

  if (!authChecked) return <div className="gate">Loading Studio…</div>;
  if (!user) return (
    <div className="gate"><div className="card">
      <h1>🎮 GameVerse Studio</h1><p>Log in with your GameVerse account.</p>
      <input placeholder="Email" value={email} onChange={(e) => setEmail(e.target.value)} />
      <input type="password" placeholder="Password" value={password}
        onChange={(e) => setPassword(e.target.value)} />
      {error && <p className="err">{error}</p>}
      <button className="primary" onClick={async () => { setError("");
        try { setUser((await api.login(email, password)).user); }
        catch (e) { setError((e as Error).message); } }}>Log in</button>
      <a href="/">← Back to website</a>
    </div></div>);
  if (!user.developerEnabled) return (
    <div className="gate"><div className="card">
      <h1>🎮 GameVerse Studio</h1>
      <p>Developer access is not enabled on <b>{user.username}</b> yet. Same account — no second account needed.</p>
      {error && <p className="err">{error}</p>}
      <button className="primary" onClick={async () => { try {
        await api.enableDeveloper(); setUser({ ...user, developerEnabled: true }); }
        catch (e) { setError((e as Error).message); } }}>Enable developer access</button>
    </div></div>);

  const numField = (label: string, value: number, on: (v: number) => void, step = 0.5) => (
    <label key={label}>{label}<input type="number" step={step} value={Number(value.toFixed(2))}
      onChange={(e) => on(Number(e.target.value))} /></label>);

  return (
    <div className="studio">
      <header>
        <b>🎮 GameVerse Studio</b>
        <select value={gameId} onChange={(e) => setGameId(e.target.value)}>
          {games.length === 0 && <option value="">No games yet</option>}
          {games.map((g) => <option key={g.id} value={g.id}>
            {g.title} ({g.status}{g.current_version ? ` v${g.current_version}` : ""})</option>)}
        </select>
        <input placeholder="New game title" value={newTitle} onChange={(e) => setNewTitle(e.target.value)} />
        <button onClick={async () => { if (!newTitle.trim()) return;
          try { const r = await api.createGame(newTitle.trim(), "", "obby");
            setNewTitle(""); await loadGames(); setGameId(r.game.id); setNotice("Draft created."); }
          catch (e) { setError((e as Error).message); } }}>+ Create</button>
        <span className="spacer" />
        <span className="muted">{user.username} · Boy/Girl protected by GameVerse</span>
        <a href="/developer">Dashboard</a><a href="/">Website</a>
      </header>
      <div className="toolbar">
        <button onClick={addPlatform}>+ Platform</button>
        <button onClick={addCheckpoint}>+ Checkpoint</button>
        <button onClick={duplicate} disabled={sel?.kind !== "platform"}>Duplicate</button>
        <button onClick={remove} disabled={!sel || sel.kind === "finish" || sel.kind === "spawn"}>Delete</button>
        <button onClick={undo} disabled={!undoRef.current.length}>↩ Undo</button>
        <button onClick={redo} disabled={!redoRef.current.length}>↪ Redo</button>
        <label className="check"><input type="checkbox" checked={snap}
          onChange={(e) => setSnap(e.target.checked)} /> Snap</label>
        <button className={preview ? "primary" : ""} onClick={() => {
          playerRef.current = { x: scene.spawn.x, y: scene.spawn.y + 1, z: scene.spawn.z, vy: 0, keys: {} };
          setPreview(!preview); }}>{preview ? "■ Stop test" : "▶ Test preview"}</button>
        <button onClick={() => { if (gameId) localStorage.setItem(`gv_studio_${gameId}`, JSON.stringify(scene));
          setNotice("Draft saved on this device (autosave on)."); }}>Save draft</button>
        <button onClick={exportJson}>Export JSON</button>
        <label className="filebtn">Import<input type="file" accept=".json" hidden
          onChange={(e) => importJson(e.target.files?.[0])} /></label>
        <span className="spacer" />
        <label>Version <input className="ver" value={version} onChange={(e) => setVersion(e.target.value)} /></label>
        <button disabled={busy || !game} onClick={() => deploy(false)}>Deploy</button>
        <button className="primary" disabled={busy || !game} onClick={() => deploy(true)}>
          {busy ? "Working…" : "Deploy + Publish"}</button>
      </div>
      {(notice || error || errors.length > 0) && <div className="msgs">
        {notice && <span className="ok">{notice}</span>}
        {error && <span className="err">{error}</span>}
        {errors.map((e) => <span key={e} className="err">⚠ {e}</span>)}
      </div>}
      <main>
        <aside className="left">
          <h3>Hierarchy</h3>
          <button className={sel?.kind === "spawn" ? "on" : ""} onClick={() => setSel({ kind: "spawn", index: 0 })}>🟢 Spawn</button>
          {scene.platforms.map((p, i) => (
            <button key={i} className={sel?.kind === "platform" && sel.index === i ? "on" : ""}
              onClick={() => setSel({ kind: "platform", index: i })}>
              <i style={{ background: p.color || "#7c3aed" }} /> Platform {i + 1}
              <small>{p.x.toFixed(0)},{p.y.toFixed(0)},{p.z.toFixed(0)}</small></button>))}
          {scene.checkpoints.map((c, i) => (
            <button key={`c${i}`} className={sel?.kind === "checkpoint" && sel.index === i ? "on" : ""}
              onClick={() => setSel({ kind: "checkpoint", index: i })}>🔵 Checkpoint {i + 1}</button>))}
          <button className={sel?.kind === "finish" ? "on" : ""} onClick={() => setSel({ kind: "finish", index: 0 })}>🏁 Finish</button>
          <p className="muted">{scene.platforms.length} platforms · {scene.checkpoints.length} checkpoints</p>
          <p className="muted">Drag platform to move · drag empty space to orbit · Shift+drag pan · wheel zoom</p>
        </aside>
        <section className="viewport">
          <canvas ref={canvasRef} onMouseDown={onDown} onMouseMove={onMove} onMouseUp={onUp}
            onMouseLeave={onUp}
            onWheel={(e) => { camRef.current.zoom = Math.max(3, Math.min(60,
              camRef.current.zoom * (e.deltaY < 0 ? 1.12 : 0.89))); }} />
          {preview && <div className="previewTag">TEST PREVIEW — WASD move · Space jump (simplified, real gameplay in Android app)</div>}
        </section>
        <aside className="right">
          <h3>Properties</h3>
          {!sel && <p className="muted">Select a platform, checkpoint, spawn or finish.</p>}
          {selectedPlatform && <>
            <p><b>{sel?.kind === "finish" ? "Finish gate" : `Platform ${(sel?.index ?? 0) + 1}`}</b></p>
            <div className="grid">
              {numField("X", selectedPlatform.x, (v) => editPlatform({ x: v }))}
              {numField("Y (base)", selectedPlatform.y, (v) => editPlatform({ y: v }))}
              {numField("Z", selectedPlatform.z, (v) => editPlatform({ z: v }))}
              {numField("Width", selectedPlatform.w, (v) => editPlatform({ w: Math.max(0.1, v) }))}
              {numField("Depth", selectedPlatform.d, (v) => editPlatform({ d: Math.max(0.1, v) }))}
              {numField("Height", selectedPlatform.h, (v) => editPlatform({ h: Math.max(0.1, v) }))}
            </div>
            <label>Color<input type="color" value={selectedPlatform.color || "#7c3aed"}
              onChange={(e) => editPlatform({ color: e.target.value })} /></label>
            <p className="muted">Top surface Y = {(selectedPlatform.y + selectedPlatform.h).toFixed(2)}</p>
          </>}
          {(sel?.kind === "spawn" || sel?.kind === "checkpoint") && <>
            <p><b>{sel.kind === "spawn" ? "Spawn" : `Checkpoint ${sel.index + 1}`}</b></p>
            <div className="grid">
              {numField("X", (sel.kind === "spawn" ? scene.spawn : scene.checkpoints[sel.index]).x, (v) => editPoint({ x: v }))}
              {numField("Y", (sel.kind === "spawn" ? scene.spawn : scene.checkpoints[sel.index]).y, (v) => editPoint({ y: v }))}
              {numField("Z", (sel.kind === "spawn" ? scene.spawn : scene.checkpoints[sel.index]).z, (v) => editPoint({ z: v }))}
            </div>
          </>}
          <h3>Scene</h3>
          <div className="grid">{numField("Void Y", scene.voidY, (v) => setScene({ ...scene, voidY: v }), 1)}</div>
          <button onClick={() => { if (confirm("Reset to template scene?")) commit(template()); }}>Reset template</button>
          <p className="muted">Character: protected Boy/Girl, platform movement/animation — developers cannot edit it.</p>
        </aside>
      </main>
    </div>
  );
}
createRoot(document.getElementById("root")!).render(<Studio />);
