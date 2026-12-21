import type { PointerEvent as ReactPointerEvent } from "react";
import {
  NODE_SPECS,
  type AnyFlowNode,
  type PortDef,
  type PortDirection,
  type PortKind,
} from "../../shared/graph.ts";

export const NODE_WIDTH = 244;
export const NODE_HEADER_HEIGHT = 44;
export const NODE_SUMMARY_HEIGHT = 42;
export const PORT_ROW_HEIGHT = 28;
export const PORTS_TOP = NODE_HEADER_HEIGHT + NODE_SUMMARY_HEIGHT; // 86

export type NodeRuntimeState = {
  status: "idle" | "running" | "fallback" | "done" | "error";
  detail?: string;
  durationMs?: number;
  usage?: { input: number; output: number };
  updatedAt: number;
};

type NodeCardProps = {
  node: AnyFlowNode;
  selected: boolean;
  inActiveGraph: boolean;
  runtime?: NodeRuntimeState;
  connectingFrom?: {
    nodeId: string;
    portId: string;
    direction: PortDirection;
    kind: PortKind;
  } | null;
  onPointerDownNode: (e: ReactPointerEvent, node: AnyFlowNode) => void;
  onStartConnect: (
    e: ReactPointerEvent,
    nodeId: string,
    port: PortDef,
    direction: PortDirection,
  ) => void;
  onFinishConnect: (
    nodeId: string,
    port: PortDef,
    direction: PortDirection,
  ) => void;
  onDeleteNode: (nodeId: string) => void;
};

const CATEGORY_STYLES = {
  llm: {
    bar: "from-sky-500 to-indigo-500",
    badge: "bg-sky-500/15 text-sky-300 border-sky-500/30",
    ring: "border-sky-400/70",
  },
  control: {
    bar: "from-violet-500 to-fuchsia-500",
    badge: "bg-violet-500/15 text-violet-300 border-violet-500/30",
    ring: "border-violet-400/70",
  },
  tool: {
    bar: "from-emerald-500 to-teal-400",
    badge: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
    ring: "border-emerald-400/70",
  },
  endpoint: {
    bar: "from-amber-400 to-orange-500",
    badge: "bg-amber-500/15 text-amber-300 border-amber-500/30",
    ring: "border-amber-400/80",
  },
} as const;

const summarizeNode = (node: AnyFlowNode): string => {
  switch (node.kind) {
    case "llm_anthropic":
      return node.config.simulateOutage
        ? `OUTAGE TEST · ${node.config.model}`
        : `${node.config.model} · ${node.config.maxTokens} tok`;
    case "llm_openai":
      return node.config.simulateOutage
        ? `OUTAGE TEST · ${node.config.model}`
        : `${node.config.model} · effort:${node.config.reasoningEffort}`;
    case "llm_gemini":
      return node.config.simulateOutage
        ? `OUTAGE TEST · ${node.config.model}`
        : `${node.config.model} · Interactions API`;
    case "llm_chat_completions":
      return node.config.simulateOutage
        ? `OUTAGE TEST · ${node.config.model}`
        : `${node.config.vendorName}/${node.config.model}`;
    case "agent_loop":
      return `maxTurns: ${node.config.maxTurns} · agentLoop()`;
    case "fallback":
      return "Primary -> Backup on error";
    case "system_prompt":
      return node.config.prompt.slice(0, 38) || "(empty system prompt)";
    case "tracer":
      return `traced() · tag: ${node.config.tag || "flow"}`;
    case "tool_clock":
      return `${node.config.name}() · ${node.config.timezone}`;
    case "tool_calculator":
      return `${node.config.name}(expression)`;
    case "tool_http_fetch":
      return `${node.config.name}(url) · max ${node.config.maxChars}c`;
    case "tool_custom_js":
      return `${node.config.name}() · JS sandbox`;
    case "tool_sub_agent":
      return `${node.config.name}(task) · nested agent`;
    case "endpoint_anthropic":
      return `POST /v1/messages · turns:${node.config.turns}`;
  }
};

export function NodeCard({
  node,
  selected,
  inActiveGraph,
  runtime,
  connectingFrom,
  onPointerDownNode,
  onStartConnect,
  onFinishConnect,
  onDeleteNode,
}: NodeCardProps) {
  const spec = NODE_SPECS[node.kind];
  const catStyle = CATEGORY_STYLES[spec.category];
  const rowCount = Math.max(spec.inputs.length, spec.outputs.length);
  const status = runtime?.status ?? "idle";

  const statusBorder =
    status === "running"
      ? "border-violet-400 node-running"
      : status === "fallback"
        ? "border-amber-400 shadow-[0_0_24px_rgba(245,158,11,0.35)]"
        : status === "error"
          ? "border-rose-500 shadow-[0_0_20px_rgba(244,63,94,0.35)]"
          : status === "done"
            ? "border-emerald-400/70 shadow-[0_0_18px_rgba(16,185,129,0.2)]"
            : selected
              ? `${catStyle.ring} shadow-[0_0_20px_rgba(139,92,246,0.18)]`
              : "border-slate-800 hover:border-slate-700";

  const isTargetCompatible = (port: PortDef, direction: PortDirection): boolean => {
    if (!connectingFrom) return false;
    if (connectingFrom.nodeId === node.id) return false;
    if (connectingFrom.direction === direction) return false;
    return connectingFrom.kind === port.kind;
  };

  return (
    <div
      style={{
        transform: `translate(${node.x}px, ${node.y}px)`,
        width: NODE_WIDTH,
      }}
      onPointerDown={(e) => onPointerDownNode(e, node)}
      className={`group/card absolute top-0 left-0 select-none rounded-xl border bg-[#111521]/95 backdrop-blur-md transition-shadow ${statusBorder} ${
        !inActiveGraph && node.kind !== "endpoint_anthropic" ? "opacity-75" : ""
      }`}
    >
      {/* Top gradient bar */}
      <div
        className={`h-1 w-full rounded-t-[11px] bg-gradient-to-r ${catStyle.bar}`}
      />

      {/* Header (fixed 44px) */}
      <div
        style={{ height: NODE_HEADER_HEIGHT - 4 }}
        className="flex items-center justify-between gap-2 border-b border-slate-800/80 px-3"
      >
        <div className="min-w-0 flex-1">
          <div className="truncate text-xs font-semibold text-slate-100">
            {node.label}
          </div>
        </div>
        <span
          className={`shrink-0 rounded border px-1.5 py-0.5 font-mono text-[9px] font-semibold ${catStyle.badge}`}
        >
          {spec.badge}
        </span>
        <button
          type="button"
          title="Delete node"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            onDeleteNode(node.id);
          }}
          className="hidden h-5 w-5 shrink-0 items-center justify-center rounded text-slate-500 hover:bg-rose-500/20 hover:text-rose-300 group-hover/card:flex"
        >
          ×
        </button>
      </div>

      {/* Summary block (fixed 42px) */}
      <div
        style={{ height: NODE_SUMMARY_HEIGHT }}
        className="flex flex-col justify-center border-b border-slate-800/60 px-3"
      >
        <div
          className={`truncate font-mono text-[10px] ${
            "simulateOutage" in node.config && node.config.simulateOutage
              ? "text-rose-400"
              : "text-slate-400"
          }`}
        >
          {summarizeNode(node)}
        </div>
        {status !== "idle" ? (
          <div className="mt-0.5 flex items-center justify-between gap-2 text-[10px]">
            <span
              className={`truncate font-medium ${
                status === "running"
                  ? "text-violet-300"
                  : status === "fallback"
                    ? "text-amber-300"
                    : status === "error"
                      ? "text-rose-400"
                      : "text-emerald-400"
              }`}
            >
              {status === "running"
                ? runtime?.detail || "Running…"
                : status === "fallback"
                  ? "Failover triggered"
                  : status === "error"
                    ? runtime?.detail || "Failed"
                    : runtime?.durationMs !== undefined
                      ? `Done · ${runtime.durationMs}ms`
                      : "Done"}
            </span>
            {runtime?.usage && (
              <span className="shrink-0 font-mono text-[9px] text-slate-400">
                {runtime.usage.input}→{runtime.usage.output}t
              </span>
            )}
          </div>
        ) : (
          <div className="mt-0.5 truncate text-[10px] text-slate-600">
            {spec.subtitle}
          </div>
        )}
      </div>

      {/* Ports section: fixed PORT_ROW_HEIGHT per row */}
      <div className="relative py-0">
        {Array.from({ length: rowCount }).map((_, idx) => {
          const inp = spec.inputs[idx];
          const out = spec.outputs[idx];
          const inpCompat = inp ? isTargetCompatible(inp, "in") : false;
          const outCompat = out ? isTargetCompatible(out, "out") : false;

          return (
            <div
              key={idx}
              style={{ height: PORT_ROW_HEIGHT }}
              className="relative flex items-center justify-between px-3 text-[11px]"
            >
              {inp ? (
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    aria-label={`Connect input ${inp.label}`}
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      onStartConnect(e, node.id, inp, "in");
                    }}
                    onPointerUp={(e) => {
                      e.stopPropagation();
                      onFinishConnect(node.id, inp, "in");
                    }}
                    className={`absolute -left-[7px] h-3.5 w-3.5 rounded-full border-2 bg-[#090b10] transition-transform hover:scale-125 ${
                      inp.kind === "tool"
                        ? "border-emerald-400"
                        : "border-violet-400"
                    } ${
                      inpCompat
                        ? "scale-135 ring-4 ring-white/25"
                        : connectingFrom
                          ? "opacity-45"
                          : ""
                    }`}
                  />
                  <span className="text-slate-300">
                    {inp.label}
                    {inp.multiple && (
                      <span className="ml-1 text-[9px] text-emerald-400/80">[]</span>
                    )}
                  </span>
                </div>
              ) : (
                <span />
              )}

              {out ? (
                <div className="flex items-center gap-1.5">
                  <span className="text-slate-300">{out.label}</span>
                  <button
                    type="button"
                    aria-label={`Connect output ${out.label}`}
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      onStartConnect(e, node.id, out, "out");
                    }}
                    onPointerUp={(e) => {
                      e.stopPropagation();
                      onFinishConnect(node.id, out, "out");
                    }}
                    className={`absolute -right-[7px] h-3.5 w-3.5 rounded-full border-2 bg-[#090b10] transition-transform hover:scale-125 ${
                      out.kind === "tool"
                        ? "border-emerald-400"
                        : "border-violet-400"
                    } ${
                      outCompat
                        ? "scale-135 ring-4 ring-white/25"
                        : connectingFrom
                          ? "opacity-45"
                          : ""
                    }`}
                  />
                </div>
              ) : (
                <span />
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
