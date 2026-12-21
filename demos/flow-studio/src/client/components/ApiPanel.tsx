import { useMemo, useState } from "react";
import type { SpanForest } from "@ai-patterns/spans";
import type { SpanMetaDetail } from "../../server/compiler.ts";
import { generateTypeScript } from "../../shared/codegen.ts";
import type {
  CompileStatus,
  EnvStatus,
  FlowGraph,
  TraceEvent,
} from "../../shared/graph.ts";
import { SpanTree } from "./SpanTree.tsx";

type ApiPanelProps = {
  mode: "api" | "trace";
  sessionId: string;
  graph: FlowGraph;
  status: CompileStatus;
  env: EnvStatus;
  advertisedModel: string;
  traces: readonly TraceEvent[];
  spanForest: SpanForest<SpanMetaDetail>;
  onSelectCanvasNode?: (nodeId: string) => void;
  onClearTraces: () => void;
};

const CopyButton = ({ text, label = "Copy" }: { text: string; label?: string }) => {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={() => {
        void navigator.clipboard.writeText(text);
        setCopied(true);
        setTimeout(() => setCopied(false), 1400);
      }}
      className="rounded border border-slate-700 bg-slate-800/80 px-2 py-0.5 text-[10px] text-slate-300 hover:border-slate-500 hover:text-white"
    >
      {copied ? "Copied!" : label}
    </button>
  );
};

export function ApiPanel({
  mode,
  sessionId,
  graph,
  status,
  env,
  advertisedModel,
  traces,
  spanForest,
  onSelectCanvasNode,
  onClearTraces,
}: ApiPanelProps) {
  const [snippetTab, setSnippetTab] = useState<"curl" | "sdk" | "claude" | "code">(
    "claude",
  );
  const [traceView, setTraceView] = useState<"tree" | "events">("tree");
  const host =
    typeof window !== "undefined" && window.location.hostname
      ? window.location.hostname
      : "127.0.0.1";
  const baseUrl = `http://${host}:${env.port || 4100}/s/${sessionId}`;
  const modelName = advertisedModel || "ai-patterns-flow";

  const curlSnippet = `curl ${baseUrl}/v1/messages \\
  -H "content-type: application/json" \\
  -H "anthropic-version: 2023-06-01" \\
  -H "x-api-key: ${sessionId}" \\
  -d '{
    "model": "${modelName}",
    "max_tokens": 1024,
    "stream": true,
    "messages": [
      {"role": "user", "content": "What time is it and what is 42 * 17?"}
    ]
  }'`;

  const sdkSnippet = `import Anthropic from "@anthropic-ai/sdk";

// Tied exclusively to your browser workspace (${sessionId}):
const client = new Anthropic({
  baseURL: "${baseUrl}",
  apiKey: "${sessionId}",
});

const msg = await client.messages.create({
  model: "${modelName}",
  max_tokens: 1024,
  messages: [{ role: "user", content: "What time is it and what is 42 * 17?" }],
});

console.log(msg.content);`;

  const claudeCodeSnippet = `# Tied exclusively to your browser workspace (${sessionId}):
ANTHROPIC_BASE_URL=${baseUrl} \\
ANTHROPIC_API_KEY=${sessionId} \\
claude`;

  const generatedCode = useMemo(() => generateTypeScript(graph), [graph]);

  if (mode === "trace") {
    return (
      <div className="flex h-full flex-col">
        <div className="flex items-center justify-between border-b border-slate-800/80 px-3.5 py-2.5">
          <div>
            <div className="text-xs font-semibold text-slate-200">
              Live Observability
            </div>
            <div className="text-[10px] text-slate-500">
              {traceView === "tree"
                ? "@ai-patterns/spans (Rose Tree waterfall)"
                : "@ai-patterns/observer (traced event feed)"}
            </div>
          </div>
          {(traces.length > 0 || spanForest.size > 0) && (
            <button
              type="button"
              onClick={onClearTraces}
              className="rounded border border-slate-700/80 px-2 py-1 text-[11px] text-slate-400 hover:bg-slate-800"
            >
              Clear
            </button>
          )}
        </div>

        <div className="flex border-b border-slate-800/80 px-2 pt-1.5">
          <button
            type="button"
            onClick={() => setTraceView("tree")}
            className={`border-b-2 px-2.5 pb-1.5 text-[11px] font-medium transition ${
              traceView === "tree"
                ? "border-violet-400 text-white"
                : "border-transparent text-slate-500 hover:text-slate-300"
            }`}
          >
            Rose Tree ({spanForest.size})
          </button>
          <button
            type="button"
            onClick={() => setTraceView("events")}
            className={`border-b-2 px-2.5 pb-1.5 text-[11px] font-medium transition ${
              traceView === "events"
                ? "border-violet-400 text-white"
                : "border-transparent text-slate-500 hover:text-slate-300"
            }`}
          >
            Observer Feed ({traces.length})
          </button>
        </div>

        {traceView === "tree" ? (
          <div className="flex-1 overflow-y-auto">
            <SpanTree
              forest={spanForest}
              onSelectCanvasNode={onSelectCanvasNode}
            />
          </div>
        ) : (
          <div className="flex-1 space-y-1.5 overflow-y-auto p-3 font-mono text-[10px]">
            {traces.length === 0 ? (
              <div className="pt-8 text-center font-sans text-xs text-slate-500">
                Send a request via Chat, cURL, or Claude Code to watch live observer
                events stream here.
              </div>
            ) : (
              [...traces].reverse().map((ev) => {
                const phaseStyle =
                  ev.phase === "error"
                    ? "border-rose-500/35 bg-rose-500/10 text-rose-300"
                    : ev.phase === "fallback"
                      ? "border-amber-500/35 bg-amber-500/10 text-amber-200"
                      : ev.phase === "tool_call" || ev.phase === "tool_result"
                        ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-200"
                        : ev.phase === "done"
                          ? "border-slate-800 bg-[#101522] text-slate-300"
                          : "border-violet-500/25 bg-violet-500/5 text-violet-200";
                return (
                  <div
                    key={ev.id}
                    className={`rounded-lg border px-2.5 py-1.5 ${phaseStyle}`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate font-semibold">
                        [{ev.phase.toUpperCase()}] {ev.nodeLabel}
                      </span>
                      <span className="shrink-0 text-[9px] opacity-70">
                        {ev.durationMs !== undefined ? `${ev.durationMs}ms` : ""}
                        {ev.usage
                          ? ` · ${ev.usage.input}→${ev.usage.output}t`
                          : ""}
                      </span>
                    </div>
                    {ev.detail && (
                      <div className="mt-0.5 break-all opacity-80">{ev.detail}</div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        )}
      </div>
    );
  }

  const activeCode =
    snippetTab === "curl"
      ? curlSnippet
      : snippetTab === "sdk"
        ? sdkSnippet
        : snippetTab === "claude"
          ? claudeCodeSnippet
          : generatedCode;

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <div className="border-b border-slate-800/80 p-3.5">
        <div className="flex items-center justify-between">
          <span className="text-xs font-semibold text-slate-200">
            Anthropic Messages API
          </span>
          <span
            className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
              status.ok
                ? "bg-emerald-500/15 text-emerald-300"
                : "bg-rose-500/15 text-rose-300"
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                status.ok ? "animate-pulse bg-emerald-400" : "bg-rose-400"
              }`}
            />
            {status.ok ? "LIVE" : "OFFLINE"}
          </span>
        </div>

        <div className="mt-2 flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-[#0b0e16] px-2.5 py-1.5 font-mono text-[11px] text-amber-300">
          <span className="truncate">POST {baseUrl}/v1/messages</span>
          <CopyButton text={`${baseUrl}/v1/messages`} label="Copy URL" />
        </div>
      </div>

      <div className="flex border-b border-slate-800/80 px-2 pt-2">
        {(
          [
            ["claude", "Claude Code"],
            ["curl", "cURL"],
            ["sdk", "Anthropic SDK"],
            ["code", "Generated TS"],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setSnippetTab(id)}
            className={`border-b-2 px-2.5 pb-2 text-[11px] font-medium transition ${
              snippetTab === id
                ? "border-violet-400 text-white"
                : "border-transparent text-slate-500 hover:text-slate-300"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="flex flex-1 flex-col overflow-hidden p-3.5">
        <div className="mb-2 flex items-center justify-between">
          <span className="text-[11px] text-slate-400">
            {snippetTab === "code"
              ? "Standalone @ai-patterns/* TypeScript equivalent of your graph:"
              : "Any request hits your live visual graph & animates the canvas:"}
          </span>
          <CopyButton text={activeCode} />
        </div>
        <pre className="flex-1 overflow-auto rounded-xl border border-slate-800 bg-[#090c13] p-3 font-mono text-[11px] leading-relaxed text-slate-200">
          <code>{activeCode}</code>
        </pre>
      </div>
    </div>
  );
}
