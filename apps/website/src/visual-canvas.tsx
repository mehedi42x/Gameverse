// Visual scripting node canvas for GameVerse Studio.
//
// Graph contract (backend compileVisual): { nodes: [{ id, type, value?,
// text?, x?, y?, z? }], edges: [{ from, to, port? }] } where port is
// "next" | "true" | "false" and node x/y/z are TELEPORT coordinates.
// Canvas layout therefore lives in an extra ui: { x, y } field on each
// node, which the backend compiler ignores. Unknown extra fields on
// nodes/edges are preserved when the canvas edits the graph.
import { useMemo, useRef, useState } from "react";

export const VISUAL_NODE_TYPES = [
  "on_start", "on_update", "on_collect", "on_touch",
  "add_score", "heal", "damage", "branch_score_ge",
  "message", "play_sound", "win", "lose", "teleport",
] as const;
export const VISUAL_EVENTS = ["on_start", "on_update", "on_collect", "on_touch"];
const VALUE_TYPES = ["add_score", "heal", "damage", "branch_score_ge"];
const TEXT_TYPES = ["message", "play_sound"];

export interface VisualNode {
  id: string; type: string; value?: number; text?: string;
  x?: number; y?: number; z?: number;
  ui?: { x: number; y: number };
  [key: string]: unknown;
}
export interface VisualEdge {
  from: string; to: string; port?: string;
  [key: string]: unknown;
}
export interface VisualGraph { nodes: VisualNode[]; edges: VisualEdge[] }

export function parseVisualGraph(text: string): VisualGraph | null {
  try {
    const g = JSON.parse(text) as VisualGraph;
    if (!g || !Array.isArray(g.nodes) || !Array.isArray(g.edges)) return null;
    return g;
  } catch { return null; }
}

/** Default node for a palette type, laid out at ui position (ux, uy). */
export function makeVisualNode(type: string, id: string, ux: number, uy: number): VisualNode {
  const n: VisualNode = { id, type, ui: { x: ux, y: uy } };
  if (type === "add_score") n.value = 10;
  else if (type === "heal" || type === "damage") n.value = 1;
  else if (type === "branch_score_ge") n.value = 50;
  else if (type === "message") n.text = "Hello";
  else if (type === "play_sound") n.text = "coin";
  else if (type === "teleport") { n.x = 0; n.y = 0; n.z = 0; }
  return n;
}

const NW = 156, NH = 56;
const nodePos = (n: VisualNode, i: number) =>
  n.ui && Number.isFinite(n.ui.x) && Number.isFinite(n.ui.y)
    ? n.ui
    : { x: 30 + (i % 4) * 200, y: 30 + Math.floor(i / 4) * 110 };
const outPorts = (type: string): string[] =>
  type === "branch_score_ge" ? ["true", "false"] : ["next"];
const portY = (type: string, port: string) =>
  type === "branch_score_ge" ? (port === "true" ? NH * 0.32 : NH * 0.72) : NH / 2;
const paramSummary = (n: VisualNode): string => {
  if (VALUE_TYPES.includes(n.type)) return `value: ${n.value ?? 0}`;
  if (TEXT_TYPES.includes(n.type)) return `"${String(n.text ?? "").slice(0, 22)}"`;
  if (n.type === "teleport") return `→ ${n.x ?? 0}, ${n.y ?? 0}, ${n.z ?? 0}`;
  return n.id;
};

export default function VisualCanvas({ graphText, onChange, onShowJson }: {
  graphText: string;
  onChange: (text: string) => void;
  onShowJson: () => void;
}) {
  const graph = useMemo(() => parseVisualGraph(graphText), [graphText]);
  const [selected, setSelected] = useState<string>("");
  const [selectedEdge, setSelectedEdge] = useState(-1);
  const [connectFrom, setConnectFrom] = useState<{ id: string; port: string } | null>(null);
  const [view, setView] = useState({ x: 0, y: 0, k: 1 });
  const [note, setNote] = useState("");
  const svgRef = useRef<SVGSVGElement>(null);
  const dragRef = useRef<
    | { kind: "node"; id: string; dx: number; dy: number }
    | { kind: "pan"; sx: number; sy: number; vx: number; vy: number }
    | null>(null);

  if (!graph) {
    return (
      <div className="vcanvasBox">
        <p className="err">Visual graph JSON is invalid, so the canvas
          cannot draw it. Fix it in the JSON view.</p>
        <button onClick={onShowJson}>Open JSON view</button>
      </div>
    );
  }

  const emit = (g: VisualGraph) => onChange(JSON.stringify(g, null, 2));
  const clone = (): VisualGraph => JSON.parse(JSON.stringify(graph)) as VisualGraph;
  const posOf = (id: string) => {
    const i = graph.nodes.findIndex((n) => n.id === id);
    return i < 0 ? { x: 0, y: 0 } : nodePos(graph.nodes[i], i);
  };
  const toGraph = (e: React.PointerEvent) => {
    const r = svgRef.current?.getBoundingClientRect();
    if (!r) return { x: 0, y: 0 };
    return { x: (e.clientX - r.left - view.x) / view.k,
             y: (e.clientY - r.top - view.y) / view.k };
  };

  const completeConnect = (toId: string) => {
    if (!connectFrom) return;
    const target = graph.nodes.find((n) => n.id === toId);
    if (!target) return;
    if (VISUAL_EVENTS.includes(target.type)) {
      setNote(`Cannot connect into event node ${toId} — events are entry points.`);
      setConnectFrom(null); return;
    }
    if (connectFrom.id === toId) {
      setNote("A node cannot connect to itself."); setConnectFrom(null); return;
    }
    const g = clone();
    // One edge per (from, port): replace any existing one, as the
    // backend compiler rejects duplicate ports.
    g.edges = g.edges.filter(
      (e) => !(e.from === connectFrom.id && (e.port ?? "next") === connectFrom.port));
    g.edges.push(connectFrom.port === "next"
      ? { from: connectFrom.id, to: toId }
      : { from: connectFrom.id, to: toId, port: connectFrom.port });
    emit(g);
    setNote(`Connected ${connectFrom.id} (${connectFrom.port}) → ${toId}.`);
    setConnectFrom(null);
  };

  const onNodeDown = (e: React.PointerEvent, n: VisualNode, i: number) => {
    e.stopPropagation();
    if (connectFrom && connectFrom.id !== n.id) { completeConnect(n.id); return; }
    setSelected(n.id); setSelectedEdge(-1);
    const p = toGraph(e), pos = nodePos(n, i);
    dragRef.current = { kind: "node", id: n.id, dx: p.x - pos.x, dy: p.y - pos.y };
    (e.target as Element).setPointerCapture?.(e.pointerId);
  };
  const onMove = (e: React.PointerEvent) => {
    const d = dragRef.current;
    if (!d) return;
    if (d.kind === "pan") {
      setView((v) => ({ ...v, x: d.vx + (e.clientX - d.sx), y: d.vy + (e.clientY - d.sy) }));
      return;
    }
    const p = toGraph(e);
    const g = clone();
    const node = g.nodes.find((n) => n.id === d.id);
    if (!node) return;
    node.ui = { x: Math.round(p.x - d.dx), y: Math.round(p.y - d.dy) };
    emit(g);
  };
  const endDrag = () => { dragRef.current = null; };

  const deleteNode = (id: string) => {
    const g = clone();
    g.nodes = g.nodes.filter((n) => n.id !== id);
    g.edges = g.edges.filter((e) => e.from !== id && e.to !== id);
    emit(g); setSelected(""); setNote(`Deleted node ${id} and its edges.`);
  };
  const deleteEdge = (idx: number) => {
    const g = clone();
    g.edges.splice(idx, 1);
    emit(g); setSelectedEdge(-1);
  };
  const patchNode = (id: string, patch: Partial<VisualNode>) => {
    const g = clone();
    const node = g.nodes.find((n) => n.id === id);
    if (!node) return;
    Object.assign(node, patch);
    emit(g);
  };
  const renameNode = (oldId: string, newId: string) => {
    const id = newId.trim();
    if (!id || id === oldId) return;
    if (graph.nodes.some((n) => n.id === id)) {
      setNote(`Node id "${id}" is already used.`); return;
    }
    const g = clone();
    g.nodes.forEach((n) => { if (n.id === oldId) n.id = id; });
    g.edges.forEach((e) => {
      if (e.from === oldId) e.from = id;
      if (e.to === oldId) e.to = id;
    });
    emit(g); setSelected(id);
  };
  const setEdgePort = (idx: number, port: string) => {
    const g = clone();
    const edge = g.edges[idx];
    if (!edge) return;
    if (g.edges.some((e, i) => i !== idx && e.from === edge.from
        && (e.port ?? "next") === port)) {
      setNote(`Node ${edge.from} already has a "${port}" edge.`); return;
    }
    if (port === "next") delete edge.port; else edge.port = port;
    emit(g);
  };

  const sel = graph.nodes.find((n) => n.id === selected);
  const zoom = (f: number) =>
    setView((v) => ({ ...v, k: Math.min(2.5, Math.max(0.25, v.k * f)) }));

  return (
    <div className="vcanvasBox">
      <div className="row vcanvasBar">
        <button onClick={() => zoom(1.2)} aria-label="Zoom in">＋ Zoom</button>
        <button onClick={() => zoom(1 / 1.2)} aria-label="Zoom out">－ Zoom</button>
        <button onClick={() => setView({ x: 0, y: 0, k: 1 })}>Reset view</button>
        <span className="muted">
          Drag nodes to move · drag background to pan · click an output
          port (right side), then click the target node to connect ·
          branch nodes have true/false ports.
        </span>
      </div>
      {connectFrom && (
        <p className="ok">Connecting from <b>{connectFrom.id}</b> ({connectFrom.port})
          — click the target node, or{" "}
          <button onClick={() => setConnectFrom(null)}>cancel</button></p>
      )}
      {note && <p className="muted">{note}</p>}
      <svg ref={svgRef} className="vcanvas" role="img"
        aria-label="Visual logic node canvas"
        onPointerMove={onMove} onPointerUp={endDrag} onPointerLeave={endDrag}
        onPointerDown={(e) => {
          setSelected(""); setSelectedEdge(-1);
          dragRef.current = { kind: "pan", sx: e.clientX, sy: e.clientY,
            vx: view.x, vy: view.y };
        }}
        onWheel={(e) => zoom(e.deltaY < 0 ? 1.1 : 1 / 1.1)}>
        <defs>
          <marker id="gvArrow" viewBox="0 0 10 10" refX="9" refY="5"
            markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M0,0 L10,5 L0,10 z" fill="#A78BFA" />
          </marker>
        </defs>
        <g transform={`translate(${view.x},${view.y}) scale(${view.k})`}>
          {graph.edges.map((edge, idx) => {
            const from = graph.nodes.find((n) => n.id === edge.from);
            const to = graph.nodes.find((n) => n.id === edge.to);
            if (!from || !to) return null;
            const a = posOf(edge.from), b = posOf(edge.to);
            const x1 = a.x + NW, y1 = a.y + portY(from.type, edge.port ?? "next");
            const x2 = b.x, y2 = b.y + NH / 2;
            const mid = Math.max(30, Math.abs(x2 - x1) / 2);
            const d = `M${x1},${y1} C${x1 + mid},${y1} ${x2 - mid},${y2} ${x2},${y2}`;
            return (
              <g key={idx}>
                <path d={d} fill="none" stroke="transparent" strokeWidth={14}
                  style={{ cursor: "pointer" }}
                  onPointerDown={(e) => { e.stopPropagation();
                    setSelectedEdge(idx); setSelected(""); }} />
                <path d={d} fill="none" markerEnd="url(#gvArrow)"
                  stroke={idx === selectedEdge ? "#22D3EE" : "#8B5CF6"}
                  strokeWidth={idx === selectedEdge ? 3.5 : 2} />
                {edge.port && edge.port !== "next" && (
                  <text x={(x1 + x2) / 2} y={(y1 + y2) / 2 - 5}
                    fill={edge.port === "true" ? "#4ade80" : "#f87171"}
                    fontSize={12} textAnchor="middle">{edge.port}</text>
                )}
              </g>
            );
          })}
          {graph.nodes.map((n, i) => {
            const pos = nodePos(n, i);
            const isEvent = VISUAL_EVENTS.includes(n.type);
            const isSel = n.id === selected;
            return (
              <g key={n.id} transform={`translate(${pos.x},${pos.y})`}
                style={{ cursor: "grab" }}
                onPointerDown={(e) => onNodeDown(e, n, i)}>
                <rect width={NW} height={NH} rx={12}
                  fill={isEvent ? "#312e81" : "#1b2440"}
                  stroke={isSel ? "#22D3EE" : isEvent ? "#8B5CF6" : "#343c5c"}
                  strokeWidth={isSel ? 3 : 1.5} />
                <text x={12} y={23} fill="#F8FAFC" fontSize={14} fontWeight={700}>
                  {n.type}</text>
                <text x={12} y={43} fill="#A1A8BA" fontSize={12}>
                  {paramSummary(n)}</text>
                {!isEvent && (
                  <circle cx={0} cy={NH / 2} r={6} fill="#101426"
                    stroke="#22D3EE" strokeWidth={2} />
                )}
                {outPorts(n.type).map((port) => (
                  <g key={port}>
                    <circle cx={NW} cy={portY(n.type, port)} r={7}
                      fill={connectFrom?.id === n.id && connectFrom.port === port
                        ? "#22D3EE" : "#101426"}
                      stroke={port === "true" ? "#4ade80"
                        : port === "false" ? "#f87171" : "#A78BFA"}
                      strokeWidth={2} style={{ cursor: "crosshair" }}
                      onPointerDown={(e) => { e.stopPropagation();
                        setSelected(n.id);
                        setConnectFrom({ id: n.id, port });
                        setNote(""); }} />
                    {n.type === "branch_score_ge" && (
                      <text x={NW - 10} y={portY(n.type, port) + 4}
                        fill={port === "true" ? "#4ade80" : "#f87171"}
                        fontSize={11} textAnchor="end">{port}</text>
                    )}
                  </g>
                ))}
              </g>
            );
          })}
        </g>
      </svg>

      {sel && (
        <div className="vcanvasEdit">
          <b>{sel.id}</b>
          <label>Type
            <select value={sel.type} onChange={(e) => {
              const t = e.target.value;
              const fresh = makeVisualNode(t, sel.id,
                sel.ui?.x ?? 30, sel.ui?.y ?? 30);
              const g = clone();
              const node = g.nodes.find((n) => n.id === sel.id);
              if (!node) return;
              // Keep id + layout + unknown fields; reset type params.
              delete node.value; delete node.text;
              delete node.x; delete node.y; delete node.z;
              Object.assign(node, fresh);
              if (VISUAL_EVENTS.includes(t))
                g.edges = g.edges.filter((e) => e.to !== sel.id);
              if (t !== "branch_score_ge")
                g.edges.forEach((e) => { if (e.from === sel.id) delete e.port; });
              emit(g);
            }}>
              {VISUAL_NODE_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
            </select></label>
          <label>Id
            <input defaultValue={sel.id} key={sel.id}
              onBlur={(e) => renameNode(sel.id, e.target.value)} /></label>
          {VALUE_TYPES.includes(sel.type) && (
            <label>Value
              <input type="number" value={sel.value ?? 0}
                onChange={(e) => patchNode(sel.id,
                  { value: Number(e.target.value) || 0 })} /></label>
          )}
          {TEXT_TYPES.includes(sel.type) && (
            <label>{sel.type === "play_sound" ? "Sound name" : "Text"}
              <input value={sel.text ?? ""} maxLength={200}
                onChange={(e) => patchNode(sel.id, { text: e.target.value })} /></label>
          )}
          {sel.type === "teleport" && (["x", "y", "z"] as const).map((axis) => (
            <label key={axis}>Teleport {axis.toUpperCase()}
              <input type="number" step="0.5" value={sel[axis] ?? 0}
                onChange={(e) => patchNode(sel.id,
                  { [axis]: Number(e.target.value) || 0 })} /></label>
          ))}
          <button onClick={() => deleteNode(sel.id)}>Delete node</button>
        </div>
      )}

      {graph.edges.length > 0 && (
        <div className="vcanvasEdges">
          <b>Edges</b>
          {graph.edges.map((edge, idx) => (
            <div key={idx} className={idx === selectedEdge ? "vedge on" : "vedge"}>
              <span>{edge.from} → {edge.to}</span>
              {graph.nodes.find((n) => n.id === edge.from)?.type === "branch_score_ge" ? (
                <select value={edge.port ?? "true"} aria-label="Edge port"
                  onChange={(e) => setEdgePort(idx, e.target.value)}>
                  <option value="true">true</option>
                  <option value="false">false</option>
                </select>
              ) : <span className="muted">next</span>}
              <button onClick={() => deleteEdge(idx)}>Delete edge</button>
            </div>
          ))}
        </div>
      )}
      <p className="muted">Node positions are saved as <code>ui:{"{x,y}"}</code>{" "}
        layout only — teleport coordinates stay in the node&apos;s x/y/z
        fields and are edited above, never by dragging.</p>
    </div>
  );
}
