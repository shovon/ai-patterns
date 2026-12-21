import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  foldSpan,
  type SpanEvent,
  type SpanForest,
} from "@ai-patterns/spans";
import type { SpanMetaDetail } from "../server/compiler.ts";
import {
  NODE_SPECS,
  PRESETS,
  createNode,
  type AnyFlowNode,
  type CompileStatus,
  type EnvStatus,
  type FlowGraph,
  type NodeKind,
  type TraceEvent,
} from "../shared/graph.ts";
import { ApiPanel } from "./components/ApiPanel.tsx";
import { Canvas } from "./components/Canvas.tsx";
import { ChatPlayground } from "./components/ChatPlayground.tsx";
import { Inspector } from "./components/Inspector.tsx";
import type { NodeRuntimeState } from "./components/NodeCard.tsx";
import { Palette } from "./components/Palette.tsx";

type RightTab = "chat" | "inspector" | "api" | "trace";

const INITIAL_STATUS: CompileStatus = {
  ok: true,
  errors: [],
  warnings: [],
  activeNodeIds: [],
  compiledAt: "",
};

const INITIAL_ENV: EnvStatus = {
  anthropic: false,
  openai: false,
  gemini: false,
  port: 4100,
};

const SESSION_STORAGE_KEY = "ai-patterns-flow-studio:session-id";
const SESSION_ID_RE = /^[a-z0-9][a-z0-9_-]{1,31}$/i;

const generateSessionId = (): string => {
  const alphabet = "abcdefghjkmnpqrstuvwxyz23456789";
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("");
};

const initSessionId = (): string => {
  if (typeof window === "undefined") return "default";
  const params = new URLSearchParams(window.location.search);
  const fromUrl = params.get("s")?.trim();
  if (fromUrl && SESSION_ID_RE.test(fromUrl)) {
    try {
      window.localStorage.setItem(SESSION_STORAGE_KEY, fromUrl);
    } catch {
      // Ignore storage failures in private browsing
    }
    return fromUrl;
  }
  try {
    const saved = window.localStorage.getItem(SESSION_STORAGE_KEY)?.trim();
    if (saved && SESSION_ID_RE.test(saved)) {
      const nextUrl = new URL(window.location.href);
      nextUrl.searchParams.set("s", saved);
      window.history.replaceState(null, "", nextUrl.toString());
      return saved;
    }
  } catch {
    // Ignore storage failures
  }
  const fresh = generateSessionId();
  try {
    window.localStorage.setItem(SESSION_STORAGE_KEY, fresh);
  } catch {
    // Ignore storage failures
  }
  const nextUrl = new URL(window.location.href);
  nextUrl.searchParams.set("s", fresh);
  window.history.replaceState(null, "", nextUrl.toString());
  return fresh;
};

export function App() {
  const [sessionId, setSessionId] = useState<string>(() => initSessionId());
  const [graph, setGraph] = useState<FlowGraph>(() => structuredClone(PRESETS[0].graph));
  const [status, setStatus] = useState<CompileStatus>(INITIAL_STATUS);
  const [env, setEnv] = useState<EnvStatus>(INITIAL_ENV);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [rightTab, setRightTab] = useState<RightTab>("chat");
  const [traces, setTraces] = useState<TraceEvent[]>([]);
  const [spanForest, setSpanForest] = useState<SpanForest<SpanMetaDetail>>(
    () => new Map(),
  );
  const [nodeStates, setNodeStates] = useState<Record<string, NodeRuntimeState>>({});
  const [fitTrigger, setFitTrigger] = useState(0);
  const [hydrated, setHydrated] = useState(false);

  const syncTimer = useRef<number | null>(null);

  // Load this browser's isolated session graph + env status + live SSE trace stream
  useEffect(() => {
    let active = true;
    setHydrated(false);
    setTraces([]);
    setSpanForest(new Map());
    setNodeStates({});
    const qs = `?s=${encodeURIComponent(sessionId)}`;

    Promise.all([
      fetch(`/api/graph${qs}`).then((r) => r.json()),
      fetch("/api/env").then((r) => r.json()),
    ])
      .then(([graphData, envData]) => {
        if (!active) return;
        if (graphData?.graph) setGraph(graphData.graph as FlowGraph);
        if (graphData?.status) setStatus(graphData.status as CompileStatus);
        if (envData) setEnv(envData as EnvStatus);
        setHydrated(true);
        setFitTrigger((n) => n + 1);
      })
      .catch(() => {
        if (active) setHydrated(true);
      });

    const es = new EventSource(`/api/events${qs}`);
    es.addEventListener("init", (e) => {
      try {
        const data = JSON.parse((e as MessageEvent).data) as {
          recentEvents?: TraceEvent[];
          recentSpans?: SpanEvent<SpanMetaDetail>[];
          status?: CompileStatus;
        };
        if (data.recentEvents) setTraces(data.recentEvents);
        if (data.recentSpans) {
          let next: SpanForest<SpanMetaDetail> = new Map();
          for (const ev of data.recentSpans) next = foldSpan(next, ev);
          setSpanForest(next);
        }
        if (data.status) setStatus(data.status);
      } catch {
        // Ignore parse error
      }
    });

    es.addEventListener("span", (e) => {
      try {
        const ev = JSON.parse((e as MessageEvent).data) as SpanEvent<SpanMetaDetail>;
        setSpanForest((prev) => foldSpan(prev, ev));
      } catch {
        // Ignore parse error
      }
    });

    es.addEventListener("trace", (e) => {
      try {
        const ev = JSON.parse((e as MessageEvent).data) as TraceEvent;
        setTraces((prev) => [...prev.slice(-149), ev]);
        setNodeStates((prev) => {
          const nextStatus: NodeRuntimeState["status"] =
            ev.phase === "start" || ev.phase === "chunk" || ev.phase === "tool_call"
              ? "running"
              : ev.phase === "fallback"
                ? "fallback"
                : ev.phase === "error"
                  ? "error"
                  : "done";
          return {
            ...prev,
            [ev.nodeId]: {
              status: nextStatus,
              detail: ev.detail ?? prev[ev.nodeId]?.detail,
              durationMs: ev.durationMs ?? prev[ev.nodeId]?.durationMs,
              usage: ev.usage ?? prev[ev.nodeId]?.usage,
              updatedAt: ev.timestamp,
            },
          };
        });
      } catch {
        // Ignore parse error
      }
    });

    return () => {
      active = false;
      es.close();
    };
  }, [sessionId]);

  // Push graph edits to THIS browser's isolated session so /s/:id/v1/messages hot-reloads
  const pushGraph = useCallback(
    (nextGraph: FlowGraph) => {
      if (syncTimer.current !== null) window.clearTimeout(syncTimer.current);
      syncTimer.current = window.setTimeout(() => {
        fetch(`/api/graph?s=${encodeURIComponent(sessionId)}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(nextGraph),
        })
          .then((r) => r.json())
          .then((data: { status?: CompileStatus }) => {
            if (data.status) setStatus(data.status);
          })
          .catch(() => {
            // Server unreachable
          });
      }, 80);
    },
    [sessionId],
  );

  const startFreshSession = () => {
    const fresh = generateSessionId();
    try {
      window.localStorage.setItem(SESSION_STORAGE_KEY, fresh);
    } catch {
      // Ignore storage failures
    }
    const nextUrl = new URL(window.location.href);
    nextUrl.searchParams.set("s", fresh);
    window.history.replaceState(null, "", nextUrl.toString());
    setSelectedNodeId(null);
    setSelectedEdgeId(null);
    setSessionId(fresh);
  };

  const mutateGraph = useCallback(
    (updater: (prev: FlowGraph) => FlowGraph) => {
      setGraph((prev) => {
        const next = updater(prev);
        if (hydrated) pushGraph(next);
        return next;
      });
    },
    [hydrated, pushGraph],
  );

  // Keyboard Delete/Backspace for selected node or edge
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (e.key === "Delete" || e.key === "Backspace") {
        if (selectedNodeId) {
          e.preventDefault();
          mutateGraph((g) => ({
            ...g,
            nodes: g.nodes.filter((n) => n.id !== selectedNodeId),
            edges: g.edges.filter(
              (ed) => ed.fromNode !== selectedNodeId && ed.toNode !== selectedNodeId,
            ),
          }));
          setSelectedNodeId(null);
        } else if (selectedEdgeId) {
          e.preventDefault();
          mutateGraph((g) => ({
            ...g,
            edges: g.edges.filter((ed) => ed.id !== selectedEdgeId),
          }));
          setSelectedEdgeId(null);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selectedNodeId, selectedEdgeId, mutateGraph]);

  const handleSelectNode = useCallback((id: string | null) => {
    setSelectedNodeId(id);
    if (id) setRightTab("inspector");
  }, []);

  const handleMoveNode = useCallback(
    (id: string, x: number, y: number) => {
      mutateGraph((g) => ({
        ...g,
        nodes: g.nodes.map((n) => (n.id === id ? { ...n, x, y } : n)),
      }));
    },
    [mutateGraph],
  );

  const handleDropNewNode = useCallback(
    (kind: NodeKind, x: number, y: number) => {
      const created = createNode(kind, x, y);
      mutateGraph((g) => ({ ...g, nodes: [...g.nodes, created] }));
      setSelectedNodeId(created.id);
      setRightTab("inspector");
    },
    [mutateGraph],
  );

  const handleClickAddNode = useCallback(
    (kind: NodeKind) => {
      const offset = (graph.nodes.length % 6) * 32;
      handleDropNewNode(kind, 220 + offset, 140 + offset);
    },
    [graph.nodes.length, handleDropNewNode],
  );

  const handleAddEdge = useCallback(
    (fromNode: string, fromPort: string, toNode: string, toPort: string) => {
      mutateGraph((g) => {
        const targetNode = g.nodes.find((n) => n.id === toNode);
        if (!targetNode) return g;
        const portSpec = NODE_SPECS[targetNode.kind].inputs.find(
          (p) => p.id === toPort,
        );
        // Duplicate check
        const exists = g.edges.some(
          (e) =>
            e.fromNode === fromNode &&
            e.fromPort === fromPort &&
            e.toNode === toNode &&
            e.toPort === toPort,
        );
        if (exists) return g;
        // Single-input ports replace their previous wire
        const filtered = portSpec?.multiple
          ? g.edges
          : g.edges.filter((e) => !(e.toNode === toNode && e.toPort === toPort));
        return {
          ...g,
          edges: [
            ...filtered,
            {
              id: `e_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
              fromNode,
              fromPort,
              toNode,
              toPort,
            },
          ],
        };
      });
    },
    [mutateGraph],
  );

  const handleDeleteNode = useCallback(
    (id: string) => {
      mutateGraph((g) => ({
        ...g,
        nodes: g.nodes.filter((n) => n.id !== id),
        edges: g.edges.filter((e) => e.fromNode !== id && e.toNode !== id),
      }));
      setSelectedNodeId((cur) => (cur === id ? null : cur));
    },
    [mutateGraph],
  );

  const handleDeleteEdge = useCallback(
    (id: string) => {
      mutateGraph((g) => ({
        ...g,
        edges: g.edges.filter((e) => e.id !== id),
      }));
      setSelectedEdgeId((cur) => (cur === id ? null : cur));
    },
    [mutateGraph],
  );

  const handleUpdateNode = useCallback(
    (updated: AnyFlowNode) => {
      mutateGraph((g) => ({
        ...g,
        nodes: g.nodes.map((n) => (n.id === updated.id ? updated : n)),
      }));
    },
    [mutateGraph],
  );

  const loadPreset = (presetId: string) => {
    const preset = PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    const cloned = structuredClone(preset.graph);
    setNodeStates({});
    setSelectedNodeId(null);
    setSelectedEdgeId(null);
    mutateGraph(() => cloned);
    setFitTrigger((n) => n + 1);
  };

  const selectedNode = useMemo(
    () => graph.nodes.find((n) => n.id === selectedNodeId) ?? null,
    [graph.nodes, selectedNodeId],
  );

  const endpointNode = useMemo(
    () => graph.nodes.find((n) => n.kind === "endpoint_anthropic"),
    [graph.nodes],
  );

  const activeNodeSet = useMemo(
    () => new Set(status.activeNodeIds),
    [status.activeNodeIds],
  );

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-[#090b10] text-slate-100">
      {/* ── Top Header Bar ── */}
      <header className="flex h-13 shrink-0 items-center justify-between gap-4 border-b border-slate-800/90 bg-[#0d1018] px-4">
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2">
            <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-gradient-to-br from-violet-500 to-amber-500 text-xs font-black text-white shadow">
              ai
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="text-sm font-bold tracking-tight text-white">
                  ai-patterns Flow Studio
                </span>
                <span className="rounded-full border border-violet-500/30 bg-violet-500/15 px-1.5 py-0.5 font-mono text-[9px] font-semibold text-violet-300">
                  HACKATHON DEMO
                </span>
              </div>
            </div>
          </div>

          <div className="h-5 w-px bg-slate-800" />

          {/* Preset switcher */}
          <div className="flex items-center gap-2">
            <span className="text-[11px] text-slate-500">Preset:</span>
            <select
              value={PRESETS.some((p) => p.id === graph.id) ? graph.id : ""}
              onChange={(e) => loadPreset(e.target.value)}
              className="rounded-lg border border-slate-700/80 bg-[#121725] px-2.5 py-1 text-xs font-medium text-slate-200 outline-none focus:border-violet-500"
            >
              {!PRESETS.some((p) => p.id === graph.id) && (
                <option value="">Custom Flow</option>
              )}
              {PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Live Endpoint Pill & Session Controls */}
        <div className="flex items-center gap-2">
          <div className="flex items-center overflow-hidden rounded-full border border-slate-700/80 bg-[#121725] text-[11px]">
            <span className="px-2.5 py-1 font-mono text-slate-300" title="Your browser's isolated workflow ID">
              ID: <span className="font-semibold text-violet-300">{sessionId}</span>
            </span>
            <button
              type="button"
              onClick={startFreshSession}
              title="Create a brand-new isolated workflow ID for this browser"
              className="border-l border-slate-700/80 px-2 py-1 text-[10px] text-slate-400 hover:bg-slate-800 hover:text-white"
            >
              New
            </button>
          </div>

          <button
            type="button"
            onClick={() => setRightTab("api")}
            className={`flex items-center gap-2 rounded-full border px-3 py-1 text-xs font-medium transition ${
              status.ok
                ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/15"
                : "border-rose-500/40 bg-rose-500/15 text-rose-300 hover:bg-rose-500/20"
            }`}
          >
            <span
              className={`h-2 w-2 rounded-full ${
                status.ok ? "animate-pulse bg-emerald-400" : "bg-rose-400"
              }`}
            />
            {status.ok ? (
              <span className="font-mono text-[11px]">
                LIVE · /s/{sessionId}/v1/messages
              </span>
            ) : (
              <span>
                {status.errors.length} Graph{" "}
                {status.errors.length === 1 ? "Error" : "Errors"}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => {
              setNodeStates({});
              mutateGraph(() => ({
                id: `custom_${Date.now()}`,
                name: "Blank Canvas",
                nodes: [createNode("endpoint_anthropic", 780, 220, "ep")],
                edges: [],
              }));
              setSelectedNodeId(null);
              setFitTrigger((n) => n + 1);
            }}
            className="rounded-lg border border-slate-800 bg-[#121725] px-2.5 py-1.5 text-xs text-slate-300 hover:border-slate-700 hover:text-white"
          >
            Clear
          </button>

          <button
            type="button"
            onClick={() => setRightTab("chat")}
            className="rounded-lg bg-violet-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-violet-500"
          >
            Test Flow
          </button>
        </div>
      </header>

      {/* ── Main 3-Column Studio Workspace ── */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <Palette env={env} onAddNode={handleClickAddNode} />

        {/* Center Canvas + Validation Overlay */}
        <div className="relative flex min-w-0 flex-1 flex-col overflow-hidden">
          {(status.errors.length > 0 || status.warnings.length > 0) && (
            <div className="pointer-events-auto absolute top-3 left-1/2 z-20 flex max-w-xl -translate-x-1/2 flex-col gap-1.5">
              {status.errors.map((err, i) => (
                <div
                  key={`err_${i}`}
                  className="rounded-lg border border-rose-500/40 bg-[#190d12]/95 px-3 py-1.5 text-xs text-rose-200 shadow-lg backdrop-blur"
                >
                  <span className="mr-1.5 font-semibold text-rose-400">Error:</span>
                  {err}
                </div>
              ))}
              {status.errors.length === 0 &&
                status.warnings.slice(0, 2).map((w, i) => (
                  <div
                    key={`warn_${i}`}
                    className="rounded-lg border border-amber-500/35 bg-[#19140c]/95 px-3 py-1.5 text-[11px] text-amber-200 shadow-lg backdrop-blur"
                  >
                    <span className="mr-1.5 font-semibold text-amber-400">Note:</span>
                    {w}
                  </div>
                ))}
            </div>
          )}

          <Canvas
            graph={graph}
            activeNodeIds={activeNodeSet}
            nodeStates={nodeStates}
            selectedNodeId={selectedNodeId}
            selectedEdgeId={selectedEdgeId}
            onSelectNode={handleSelectNode}
            onSelectEdge={setSelectedEdgeId}
            onMoveNode={handleMoveNode}
            onDropNewNode={handleDropNewNode}
            onAddEdge={handleAddEdge}
            onDeleteNode={handleDeleteNode}
            onDeleteEdge={handleDeleteEdge}
            fitTrigger={fitTrigger}
          />
        </div>

        {/* Right Dock: Chat / Inspector / API & Code / Trace */}
        <aside className="flex h-full w-[356px] shrink-0 flex-col border-l border-slate-800/90 bg-[#0d1018] xl:w-[396px]">
          <div className="grid grid-cols-4 border-b border-slate-800/90 bg-[#0a0d14]">
            {(
              [
                ["chat", "Chat"],
                ["inspector", "Inspector"],
                ["api", "API & TS"],
                ["trace", `Spans (${spanForest.size})`],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setRightTab(id)}
                className={`border-b-2 py-2.5 text-[11px] font-semibold transition ${
                  rightTab === id
                    ? "border-violet-400 bg-[#0d1018] text-white"
                    : "border-transparent text-slate-500 hover:text-slate-300"
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="min-h-0 flex-1 overflow-hidden">
            <div className={rightTab === "chat" ? "h-full" : "hidden"}>
              <ChatPlayground
                key={sessionId}
                sessionId={sessionId}
                status={status}
                advertisedModel={
                  endpointNode?.config.advertisedModel ?? "ai-patterns-flow"
                }
                onResetStates={() => setNodeStates({})}
              />
            </div>
            {rightTab === "inspector" && (
              <Inspector
                node={selectedNode}
                env={env}
                onUpdateNode={handleUpdateNode}
                onDeleteNode={handleDeleteNode}
              />
            )}
            {(rightTab === "api" || rightTab === "trace") && (
              <ApiPanel
                mode={rightTab}
                sessionId={sessionId}
                graph={graph}
                status={status}
                env={env}
                advertisedModel={
                  endpointNode?.config.advertisedModel ?? "ai-patterns-flow"
                }
                traces={traces}
                spanForest={spanForest}
                onSelectCanvasNode={(id) => handleSelectNode(id)}
                onClearTraces={() => {
                  setTraces([]);
                  setSpanForest(new Map());
                  setNodeStates({});
                }}
              />
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}
