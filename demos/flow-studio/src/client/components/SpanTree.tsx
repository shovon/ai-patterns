import { useMemo, useState } from "react";
import { isText, isToolCall } from "@ai-patterns/conversation";
import {
  breadcrumb,
  spanEnd,
  spanResult,
  toRoseTree,
  type RoseNode,
  type SpanForest,
  type SpanNode,
} from "@ai-patterns/spans";
import type { SpanMetaDetail } from "../../server/compiler.ts";

type SpanTreeProps = {
  forest: SpanForest<SpanMetaDetail>;
  onSelectCanvasNode?: (nodeId: string) => void;
};

const KIND_STYLE = {
  scope: {
    pill: "bg-violet-500/15 text-violet-300 border-violet-500/30",
    bar: "bg-violet-400/75",
    label: "SCOPE",
  },
  provider: {
    pill: "bg-sky-500/15 text-sky-300 border-sky-500/30",
    bar: "bg-sky-400/85",
    label: "LLM",
  },
  tool: {
    pill: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
    bar: "bg-emerald-400/85",
    label: "TOOL",
  },
} as const;

const formatDuration = (node: SpanNode<SpanMetaDetail>, now: number): string => {
  const end = node.endedAt ?? now;
  const ms = Math.max(0, end - node.startedAt);
  if (ms >= 1000) return `${(ms / 1000).toFixed(2)}s`;
  return `${ms}ms`;
};

const extractToolOutputText = (node: SpanNode<SpanMetaDetail>): string | undefined => {
  const res = spanResult(node);
  if (!res) return undefined;
  return res.content
    .filter(isText)
    .map((p) => p.text)
    .join("\n");
};

function RoseBranch({
  branch,
  depth,
  rootStart,
  rootDuration,
  forest,
  now,
  selectedId,
  onSelect,
  onSelectCanvasNode,
}: {
  branch: RoseNode<SpanMetaDetail>;
  depth: number;
  rootStart: number;
  rootDuration: number;
  forest: SpanForest<SpanMetaDetail>;
  now: number;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onSelectCanvasNode?: (nodeId: string) => void;
}) {
  const [collapsed, setCollapsed] = useState(false);
  const { node, children } = branch;
  const style = KIND_STYLE[node.kind];
  const end = spanEnd(node);
  const isSelected = selectedId === node.id;

  const spanEndTime = node.endedAt ?? now;
  const leftPct = Math.max(
    0,
    Math.min(100, ((node.startedAt - rootStart) / rootDuration) * 100),
  );
  const widthPct = Math.max(
    2,
    Math.min(100 - leftPct, ((spanEndTime - node.startedAt) / rootDuration) * 100),
  );

  const notes = node.details
    .map((d) => d.note)
    .filter((n): n is string => Boolean(n));
  const canvasNodeId = node.details.find((d) => d.nodeId)?.nodeId;
  const toolCalls = node.chunks.filter(isToolCall);
  const toolOutput = node.kind === "tool" ? extractToolOutputText(node) : undefined;

  const statusDot =
    node.status === "running"
      ? "bg-violet-400 animate-pulse"
      : node.status === "error"
        ? "bg-rose-400"
        : node.status === "cancelled"
          ? "bg-amber-400"
          : "bg-emerald-400";

  return (
    <div>
      <div
        onClick={() => onSelect(isSelected ? "" : node.id)}
        style={{ paddingLeft: `${depth * 14 + 6}px` }}
        className={`group flex cursor-pointer items-center gap-1.5 rounded-md py-1 pr-2 transition ${
          isSelected
            ? "bg-violet-500/15 ring-1 ring-violet-500/40"
            : "hover:bg-slate-800/60"
        }`}
      >
        {children.length > 0 ? (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setCollapsed((c) => !c);
            }}
            className="flex h-4 w-4 shrink-0 items-center justify-center rounded text-[10px] text-slate-400 hover:bg-slate-700/70 hover:text-white"
            aria-label={collapsed ? "Expand span" : "Collapse span"}
          >
            {collapsed ? "▸" : "▾"}
          </button>
        ) : (
          <span className="inline-block h-4 w-4 shrink-0 text-center text-[10px] text-slate-700">
            ·
          </span>
        )}

        <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${statusDot}`} />

        <span
          className={`shrink-0 rounded border px-1 py-0.25 font-mono text-[8px] font-semibold ${style.pill}`}
        >
          {style.label}
        </span>

        <span className="min-w-0 flex-1 truncate text-[11px] font-medium text-slate-200">
          {node.name}
        </span>

        {/* Mini waterfall bar */}
        <div className="relative hidden h-1.5 w-16 shrink-0 overflow-hidden rounded-full bg-slate-800/90 sm:block">
          <div
            style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
            className={`absolute top-0 bottom-0 rounded-full ${
              node.status === "error" ? "bg-rose-500" : style.bar
            }`}
          />
        </div>

        <span className="shrink-0 font-mono text-[9px] text-slate-400">
          {formatDuration(node, now)}
        </span>
      </div>

      {/* Expandable span detail drawer */}
      {isSelected && (
        <div
          style={{ marginLeft: `${depth * 14 + 22}px` }}
          className="mt-1 mb-2 space-y-1.5 rounded-lg border border-slate-800 bg-[#0a0d15] p-2.5 font-mono text-[10px] text-slate-300"
        >
          <div className="flex items-center justify-between gap-2 text-[9px] text-slate-500">
            <span className="truncate">
              {breadcrumb(forest, node.id).join(" › ")}
            </span>
            {canvasNodeId && onSelectCanvasNode && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onSelectCanvasNode(canvasNodeId);
                }}
                className="shrink-0 rounded border border-violet-500/30 bg-violet-500/10 px-1.5 py-0.5 text-[9px] text-violet-300 hover:bg-violet-500/20"
              >
                Inspect node
              </button>
            )}
          </div>

          {end?.usage && (
            <div className="text-[10px] text-sky-300">
              usage: {end.usage.input} in → {end.usage.output} out
              {end.model ? ` · model: ${end.model}` : ""}
            </div>
          )}

          {notes.length > 0 && (
            <div className="rounded border border-amber-500/30 bg-amber-500/10 px-2 py-1 text-amber-200">
              {notes.join(" · ")}
            </div>
          )}

          {node.input !== undefined && (
            <div>
              <div className="text-[9px] uppercase text-slate-500">Input</div>
              <pre className="mt-0.5 max-h-24 overflow-auto whitespace-pre-wrap break-all text-emerald-200/90">
                {JSON.stringify(node.input, null, 2)}
              </pre>
            </div>
          )}

          {toolCalls.length > 0 && (
            <div>
              <div className="text-[9px] uppercase text-slate-500">
                Emitted Tool Calls ({toolCalls.length})
              </div>
              <div className="mt-0.5 space-y-0.5 text-emerald-300">
                {toolCalls.map((tc) => (
                  <div key={tc.id} className="truncate">
                    {tc.name}({JSON.stringify(tc.input)})
                  </div>
                ))}
              </div>
            </div>
          )}

          {toolOutput !== undefined && (
            <div>
              <div className="text-[9px] uppercase text-slate-500">Tool Output</div>
              <pre className="mt-0.5 max-h-28 overflow-auto whitespace-pre-wrap break-all text-slate-200">
                {toolOutput}
              </pre>
            </div>
          )}

          {node.error && (
            <div className="rounded border border-rose-500/35 bg-rose-500/10 px-2 py-1 text-rose-300">
              {node.error}
            </div>
          )}
        </div>
      )}

      {!collapsed && children.length > 0 && (
        <div className="relative">
          {children.map((child) => (
            <RoseBranch
              key={child.node.id}
              branch={child}
              depth={depth + 1}
              rootStart={rootStart}
              rootDuration={rootDuration}
              forest={forest}
              now={now}
              selectedId={selectedId}
              onSelect={onSelect}
              onSelectCanvasNode={onSelectCanvasNode}
            />
          ))}
        </div>
      )}
    </div>
  );
}

export function SpanTree({ forest, onSelectCanvasNode }: SpanTreeProps) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const roots = useMemo(() => [...toRoseTree(forest)].reverse(), [forest]);
  const now = Date.now();

  if (roots.length === 0) {
    return (
      <div className="px-4 pt-8 text-center text-xs leading-relaxed text-slate-500">
        Send a request via Chat, cURL, or Claude Code to inspect the live{" "}
        <code className="font-mono text-violet-300">@ai-patterns/spans</code> Rose Tree
        execution waterfall.
      </div>
    );
  }

  return (
    <div className="space-y-3 p-2.5">
      {roots.map((root) => {
        const rootStart = root.node.startedAt;
        const rootEnd = root.node.endedAt ?? now;
        const rootDuration = Math.max(1, rootEnd - rootStart);
        return (
          <div
            key={root.node.id}
            className="rounded-xl border border-slate-800/90 bg-[#101420] p-2"
          >
            <RoseBranch
              branch={root}
              depth={0}
              rootStart={rootStart}
              rootDuration={rootDuration}
              forest={forest}
              now={now}
              selectedId={selectedId}
              onSelect={(id) => setSelectedId(id || null)}
              onSelectCanvasNode={onSelectCanvasNode}
            />
          </div>
        );
      })}
    </div>
  );
}
