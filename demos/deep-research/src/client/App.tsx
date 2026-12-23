import { useEffect, useMemo, useRef, useState } from "react";
import { isReasoning, isSource, isText, type SourcePart } from "@ai-patterns/conversation";
import {
  foldSpan,
  toRoseTree,
  type OpenAsk,
  type RoseNode,
  type SpanForest,
} from "@ai-patterns/spans";
import type {
  BudgetSnapshot,
  CitationAudit,
  DepthClassification,
  DepthMode,
  EnvStatus,
  EvidenceRecord,
  ModelRole,
  ModelRoleSelection,
  ResearchAskMap,
  ResearchPlan,
  ResearchSpanDetail,
  ResearchTrack,
  RunEvent,
  RunStatus,
  SearchBackendKind,
  VendorId,
} from "../shared/protocol.ts";
import { MarkdownReport } from "./markdown.tsx";

const EXAMPLE_QUERIES: readonly {
  readonly label: string;
  readonly hint: string;
  readonly query: string;
}[] = [
  {
    label: "Deep Comparison",
    hint: "Triggers full multi-track deep research",
    query:
      "Compare SQLite WAL mode, DuckDB, and PostgreSQL MVCC for local-first AI agent state storage: concurrency limits, durability, vector/FTS support, and deployment trade-offs.",
  },
  {
    label: "Quick Verification",
    hint: "Triggers single-pass quick search",
    query: "What are the current release status and key highlights of Node.js 26?",
  },
  {
    label: "Direct Answer",
    hint: "Depth classifier skips web search",
    query: "Explain the difference between covariance and contravariance in TypeScript function parameters with a 5-line example.",
  },
];

const VENDOR_BADGE: Readonly<Record<VendorId, string>> = {
  anthropic: "bg-orange-500/15 text-orange-300 ring-orange-400/30",
  openai: "bg-emerald-500/15 text-emerald-300 ring-emerald-400/30",
  gemini: "bg-sky-500/15 text-sky-300 ring-sky-400/30",
};

const ROUTE_BADGE: Readonly<Record<string, string>> = {
  direct: "bg-stone-700/60 text-stone-200 ring-stone-500/40",
  quick: "bg-sky-500/15 text-sky-300 ring-sky-400/35",
  deep: "bg-amber-500/15 text-amber-300 ring-amber-400/35",
};

const ROLE_LABELS: Readonly<Record<ModelRole, { title: string; subtitle: string }>> = {
  classifier: { title: "Depth Classifier", subtitle: "Fast router (direct / quick / deep)" },
  planner: { title: "Planner & Gap-Check", subtitle: "Decomposes tracks & audits coverage" },
  researcher: { title: "Parallel Workers", subtitle: "Isolated sub-agents searching & fetching" },
  synthesizer: { title: "Frontier Writer", subtitle: "Synthesizes report + SourceParts" },
};

function formatDuration(start: number, end?: number): string {
  const ms = Math.max(0, (end ?? Date.now()) - start);
  return ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`;
}

// ── Recursive Rose Tree Node Renderer (`@ai-patterns/spans`) ────────────────

function SpanTreeItem({
  item,
  depth,
}: {
  readonly item: RoseNode<ResearchSpanDetail>;
  readonly depth: number;
}) {
  const { node, children } = item;
  const [collapsed, setCollapsed] = useState(false);

  const modelMeta = node.details.find((d) => d.kind === "model_meta");
  const gapDetail = node.details.find((d) => d.kind === "gap_check");
  const classDetail = node.details.find((d) => d.kind === "classification");
  const auditDetail = node.details.find((d) => d.kind === "citation_audit");

  const statusDot =
    node.status === "running"
      ? "bg-amber-400 animate-pulse"
      : node.status === "done"
        ? "bg-emerald-400"
        : node.status === "error"
          ? "bg-rose-500"
          : "bg-stone-500";

  const kindColor =
    node.kind === "scope"
      ? "text-stone-100 font-medium"
      : node.kind === "tool"
        ? "text-amber-200/90 font-mono text-[11px]"
        : "text-sky-200/90 font-mono text-[11px]";

  const toolInputSummary =
    node.kind === "tool" && node.input && typeof node.input === "object"
      ? (() => {
          const obj = node.input as Record<string, unknown>;
          if (typeof obj.query === "string") return `"${obj.query}"`;
          if (typeof obj.url === "string") return obj.url;
          if (typeof obj.claim === "string") return obj.claim;
          return JSON.stringify(obj).slice(0, 80);
        })()
      : undefined;

  return (
    <div className={depth > 0 ? "ml-3 border-l border-stone-800/90 pl-2.5" : ""}>
      <div className="group flex items-start gap-2 rounded-md px-1.5 py-1 hover:bg-stone-900/70">
        <button
          type="button"
          onClick={() => children.length > 0 && setCollapsed((c) => !c)}
          className="mt-1 flex h-3.5 w-3.5 shrink-0 items-center justify-center text-[10px] text-stone-500"
          aria-label="Toggle span children"
        >
          {children.length > 0 ? (collapsed ? "▸" : "▾") : "·"}
        </button>

        <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${statusDot}`} />

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className={`truncate text-xs ${kindColor}`}>{node.name}</span>

            {modelMeta && modelMeta.kind === "model_meta" && (
              <span
                className={`rounded px-1.5 py-0.5 text-[10px] font-medium uppercase ring-1 ${VENDOR_BADGE[modelMeta.vendor]}`}
              >
                {modelMeta.vendor}
              </span>
            )}

            <span className="ml-auto shrink-0 font-mono text-[10px] text-stone-500">
              {formatDuration(node.startedAt, node.endedAt)}
            </span>
          </div>

          {toolInputSummary && (
            <div className="mt-0.5 truncate text-[11px] text-stone-400">
              {toolInputSummary}
            </div>
          )}

          {classDetail && classDetail.kind === "classification" && (
            <div className="mt-1 text-[11px] text-stone-400">
              <span
                className={`mr-1.5 rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase ring-1 ${ROUTE_BADGE[classDetail.classification.route]}`}
              >
                {classDetail.classification.route}
              </span>
              {classDetail.classification.rationale}
            </div>
          )}

          {gapDetail && gapDetail.kind === "gap_check" && (
            <div className="mt-1 text-[11px] text-stone-400">
              <span className="font-medium text-sky-300">
                {gapDetail.sufficient
                  ? "Coverage sufficient"
                  : `+${gapDetail.followUpCount} follow-up track(s)`}
              </span>{" "}
              — {gapDetail.rationale}
            </div>
          )}

          {auditDetail && auditDetail.kind === "citation_audit" && (
            <div className="mt-1 text-[11px] text-emerald-300/90">
              {auditDetail.audit.verifiedIds.length} verified sources ·{" "}
              {auditDetail.audit.totalSourceParts} SourceParts
              {auditDetail.audit.droppedIds.length > 0 && (
                <span className="text-amber-300">
                  {" "}
                  · {auditDetail.audit.droppedIds.length} dropped
                </span>
              )}
            </div>
          )}

          {node.error && (
            <div className="mt-1 rounded bg-rose-950/60 px-2 py-1 text-[11px] text-rose-300">
              {node.error}
            </div>
          )}
        </div>
      </div>

      {!collapsed && children.length > 0 && (
        <div className="mt-0.5 space-y-0.5">
          {children.map((child) => (
            <SpanTreeItem key={child.node.id} item={child} depth={depth + 1} />
          ))}
        </div>
      )}
    </div>
  );
}

// ── Interactive AskChannel Plan Approval Card ───────────────────────────────

function PlanApprovalCard({
  ask,
  onApprove,
  onCancel,
  submitting,
}: {
  readonly ask: OpenAsk<ResearchAskMap>;
  readonly onApprove: (plan: ResearchPlan) => void;
  readonly onCancel: () => void;
  readonly submitting: boolean;
}) {
  const [objective, setObjective] = useState(ask.req.plan.objective);
  const [maxRounds, setMaxRounds] = useState(ask.req.plan.maxRounds);
  const [tracks, setTracks] = useState<ResearchTrack[]>([...ask.req.plan.tracks]);

  const updateTrack = (idx: number, patch: Partial<ResearchTrack>) => {
    setTracks((prev) =>
      prev.map((t, i) => (i === idx ? { ...t, ...patch } : t)),
    );
  };

  const removeTrack = (idx: number) => {
    setTracks((prev) => (prev.length > 1 ? prev.filter((_, i) => i !== idx) : prev));
  };

  const addTrack = () => {
    setTracks((prev) => [
      ...prev,
      {
        id: `t${prev.length + 1}`,
        title: "New Research Track",
        question: "",
        searchHints: [],
      },
    ]);
  };

  const handleSubmit = () => {
    const validTracks = tracks
      .map((t, idx) => ({
        ...t,
        id: t.id || `t${idx + 1}`,
        title: t.title.trim() || `Track ${idx + 1}`,
        question: t.question.trim() || t.title.trim(),
        searchHints:
          t.searchHints.length > 0
            ? t.searchHints
            : [t.question.trim() || t.title.trim()],
      }))
      .filter((t) => t.question);

    onApprove({
      ...ask.req.plan,
      objective: objective.trim() || ask.req.plan.objective,
      maxRounds,
      tracks: validTracks.length > 0 ? validTracks : ask.req.plan.tracks,
    });
  };

  return (
    <div className="rounded-xl border border-amber-500/40 bg-amber-950/20 p-4 shadow-lg shadow-amber-950/20">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="flex items-center gap-2">
            <span className="h-2 w-2 rounded-full bg-amber-400 animate-pulse" />
            <h2 className="text-sm font-semibold text-amber-200">
              AskChannel Paused — Review & Edit Research Plan
            </h2>
          </div>
          <p className="mt-0.5 text-xs text-stone-400">
            Edit parallel sub-agent tracks or rounds below before launching researchers.
          </p>
        </div>

        <div className="flex items-center gap-2 text-xs">
          <label className="text-stone-400">Max rounds:</label>
          <select
            value={maxRounds}
            onChange={(e) => setMaxRounds(Number(e.target.value))}
            className="rounded-md border border-stone-700 bg-stone-900 px-2 py-1 text-xs text-stone-100"
          >
            <option value={1}>1 round</option>
            <option value={2}>2 rounds</option>
            <option value={3}>3 rounds</option>
          </select>
        </div>
      </div>

      <div className="mt-3">
        <label className="block text-[11px] font-medium uppercase tracking-wider text-stone-400">
          Objective
        </label>
        <input
          type="text"
          value={objective}
          onChange={(e) => setObjective(e.target.value)}
          className="mt-1 w-full rounded-lg border border-stone-700 bg-stone-900/90 px-3 py-1.5 text-sm text-stone-100 focus:border-amber-400 focus:outline-none"
        />
      </div>

      <div className="mt-3 space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-medium uppercase tracking-wider text-stone-400">
            Parallel Researcher Tracks ({tracks.length})
          </span>
          <button
            type="button"
            onClick={addTrack}
            disabled={tracks.length >= 4}
            className="rounded px-2 py-0.5 text-xs text-amber-300 hover:bg-amber-500/15 disabled:opacity-40 cursor-pointer"
          >
            + Add Track
          </button>
        </div>

        <div className="grid gap-2 md:grid-cols-2">
          {tracks.map((track, idx) => (
            <div
              key={`${track.id}-${idx}`}
              className="rounded-lg border border-stone-800 bg-stone-900/80 p-2.5"
            >
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={track.title}
                  onChange={(e) => updateTrack(idx, { title: e.target.value })}
                  placeholder="Track title"
                  className="flex-1 bg-transparent text-xs font-semibold text-stone-100 focus:outline-none"
                />
                {tracks.length > 1 && (
                  <button
                    type="button"
                    onClick={() => removeTrack(idx)}
                    className="text-xs text-stone-500 hover:text-rose-400 cursor-pointer"
                    title="Remove track"
                  >
                    ✕
                  </button>
                )}
              </div>
              <textarea
                rows={2}
                value={track.question}
                onChange={(e) => updateTrack(idx, { question: e.target.value })}
                placeholder="Specific research question..."
                className="mt-1.5 w-full resize-none rounded border border-stone-800 bg-stone-950/70 px-2 py-1 text-xs text-stone-300 focus:border-amber-400/60 focus:outline-none"
              />
            </div>
          ))}
        </div>
      </div>

      <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-stone-800/80 pt-3">
        <div className="text-[11px] text-stone-400">
          Outline: {ask.req.plan.reportOutline.join(" → ")}
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={submitting}
            onClick={onCancel}
            className="rounded-lg border border-stone-700 px-3 py-1.5 text-xs font-medium text-stone-300 hover:bg-stone-800 disabled:opacity-50 cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={submitting}
            onClick={handleSubmit}
            className="rounded-lg bg-amber-500 px-4 py-1.5 text-xs font-semibold text-stone-950 hover:bg-amber-400 disabled:opacity-50 cursor-pointer"
          >
            {submitting ? "Launching…" : "Approve & Launch Researchers"}
          </button>
        </div>
      </div>
    </div>
  );
}

// ── Main Studio App ─────────────────────────────────────────────────────────

export function App() {
  const [env, setEnv] = useState<EnvStatus | null>(null);
  const [query, setQuery] = useState(EXAMPLE_QUERIES[0].query);
  const [mode, setMode] = useState<DepthMode>("auto");
  const [roles, setRoles] = useState<ModelRoleSelection>({});
  const [searchBackend, setSearchBackend] = useState<SearchBackendKind>("auto");
  const [maxRounds, setMaxRounds] = useState<number>(2);
  const [maxCostUsd, setMaxCostUsd] = useState<number>(1.5);
  const [autoApprovePlan, setAutoApprovePlan] = useState<boolean>(false);
  const [showConfig, setShowConfig] = useState<boolean>(true);

  const [runId, setRunId] = useState<string | null>(null);
  const [status, setStatus] = useState<RunStatus | "idle">("idle");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [classification, setClassification] = useState<DepthClassification | null>(null);
  const [forest, setForest] = useState<SpanForest<ResearchSpanDetail>>(() => new Map());
  const [openAsk, setOpenAsk] = useState<OpenAsk<ResearchAskMap> | null>(null);
  const [askSubmitting, setAskSubmitting] = useState(false);

  const [reportText, setReportText] = useState("");
  const [reasoningText, setReasoningText] = useState("");
  const [sourceParts, setSourceParts] = useState<SourcePart[]>([]);
  const [evidence, setEvidence] = useState<readonly EvidenceRecord[]>([]);
  const [budget, setBudget] = useState<BudgetSnapshot | null>(null);
  const [audit, setAudit] = useState<CitationAudit | null>(null);
  const [highlightedSourceId, setHighlightedSourceId] = useState<number | null>(null);
  const [copied, setCopied] = useState(false);

  const sseRef = useRef<EventSource | null>(null);
  const sourceRefs = useRef<Map<number, HTMLDivElement>>(new Map());

  useEffect(() => {
    void fetch("/api/env")
      .then((r) => r.json() as Promise<EnvStatus>)
      .then((data) => {
        setEnv(data);
        setRoles({
          ...(data.defaultRoles.classifier ? { classifier: data.defaultRoles.classifier } : {}),
          ...(data.defaultRoles.planner ? { planner: data.defaultRoles.planner } : {}),
          ...(data.defaultRoles.researcher ? { researcher: data.defaultRoles.researcher } : {}),
          ...(data.defaultRoles.synthesizer ? { synthesizer: data.defaultRoles.synthesizer } : {}),
        });
      })
      .catch((err) => setErrorMsg(`Failed to load /api/env: ${String(err)}`));

    return () => {
      sseRef.current?.close();
    };
  }, []);

  const roseTree = useMemo(() => toRoseTree(forest), [forest]);
  const evidenceById = useMemo(
    () => new Map(evidence.map((e) => [e.id, e])),
    [evidence],
  );

  const isRunning = status === "running" || status === "awaiting_plan";

  const startResearch = async () => {
    if (!query.trim() || isRunning) return;
    sseRef.current?.close();

    setErrorMsg(null);
    setClassification(null);
    setForest(new Map());
    setOpenAsk(null);
    setReportText("");
    setReasoningText("");
    setSourceParts([]);
    setEvidence([]);
    setBudget(null);
    setAudit(null);
    setHighlightedSourceId(null);
    setStatus("running");
    setShowConfig(false);

    try {
      const res = await fetch("/api/runs", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          query: query.trim(),
          mode,
          roles,
          searchBackend,
          maxRounds,
          autoApprovePlan,
          budget: { maxCostUsd, maxCalls: 40 },
        }),
      });
      const payload = (await res.json()) as { runId?: string; error?: string };
      if (!res.ok || !payload.runId) {
        throw new Error(payload.error || `HTTP ${res.status}`);
      }
      setRunId(payload.runId);

      const es = new EventSource(`/api/runs/${payload.runId}/stream`);
      sseRef.current = es;

      es.onmessage = (msg) => {
        const ev = JSON.parse(msg.data) as RunEvent;
        switch (ev.type) {
          case "run_status":
            setStatus(ev.status);
            if (ev.error) setErrorMsg(ev.error);
            if (ev.status === "done" || ev.status === "error" || ev.status === "cancelled") {
              setOpenAsk(null);
            }
            break;
          case "span":
            setForest((prev) => foldSpan(prev, ev.event));
            break;
          case "ask":
            if (ev.event.type === "ask_open") {
              setOpenAsk(ev.event);
              setAskSubmitting(false);
            } else {
              setOpenAsk(null);
              setAskSubmitting(false);
            }
            break;
          case "classification":
            setClassification(ev.classification);
            break;
          case "evidence":
            setEvidence(ev.records);
            break;
          case "budget":
            setBudget(ev.budget);
            break;
          case "citation_audit":
            setAudit(ev.audit);
            break;
          case "chunk": {
            const chunk = ev.chunk;
            if (isText(chunk)) {
              setReportText((prev) => prev + chunk.text);
            } else if (isReasoning(chunk)) {
              setReasoningText((prev) => prev + chunk.text);
            } else if (isSource(chunk)) {
              setSourceParts((prev) => [...prev, chunk]);
            }
            break;
          }
          default:
            break;
        }
      };

      es.addEventListener("done", () => {
        es.close();
      });

      es.onerror = () => {
        es.close();
      };
    } catch (err) {
      setStatus("error");
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const respondPlan = async (res: ResearchAskMap["approve_plan"]["res"]) => {
    if (!runId || !openAsk) return;
    setAskSubmitting(true);
    try {
      await fetch(`/api/runs/${runId}/ask/${openAsk.askId}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(res),
      });
    } catch (err) {
      setErrorMsg(`Failed to submit plan response: ${String(err)}`);
      setAskSubmitting(false);
    }
  };

  const cancelRun = async () => {
    if (!runId) return;
    await fetch(`/api/runs/${runId}/cancel`, { method: "POST" });
  };

  const handleCiteClick = (sourceId: number) => {
    setHighlightedSourceId(sourceId);
    const el = sourceRefs.current.get(sourceId);
    el?.scrollIntoView({ behavior: "smooth", block: "center" });
  };

  const buildExportMarkdown = () => {
    const refs =
      evidence.length > 0
        ? "\n\n## Verified Sources\n\n" +
          evidence.map((e) => `[${e.id}] **${e.title}** — ${e.url}`).join("\n")
        : "";
    return `${reportText.trim()}${refs}\n`;
  };

  const handleCopy = async () => {
    await navigator.clipboard.writeText(buildExportMarkdown());
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const handleDownload = () => {
    const blob = new Blob([buildExportMarkdown()], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `deep-research-${Date.now()}.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="flex min-h-screen flex-col bg-stone-950 text-stone-100">
      {/* Top Header */}
      <header className="sticky top-0 z-20 border-b border-stone-800/90 bg-stone-950/90 backdrop-blur">
        <div className="mx-auto flex max-w-[1600px] flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div className="flex items-center gap-3">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-amber-500/15 text-sm font-bold text-amber-300 ring-1 ring-amber-400/30">
              DR
            </div>
            <div>
              <h1 className="text-sm font-semibold tracking-tight text-stone-50">
                Deep Research Studio
              </h1>
              <p className="text-[11px] text-stone-400">
                Vendor-agnostic <code className="text-stone-300">Provider</code> on{" "}
                <code className="text-amber-300/90">@ai-patterns/*</code>
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-[11px]">
            {env &&
              (["anthropic", "openai", "gemini"] as const).map((v) => (
                <span
                  key={v}
                  className={`rounded-full px-2 py-0.5 font-medium ring-1 ${
                    env.vendors[v]
                      ? VENDOR_BADGE[v]
                      : "bg-stone-900 text-stone-500 ring-stone-800"
                  }`}
                >
                  {v}: {env.vendors[v] ? "ready" : "off"}
                </span>
              ))}

            {budget && (
              <div className="ml-2 flex items-center gap-2 rounded-lg border border-stone-800 bg-stone-900/90 px-2.5 py-1 font-mono text-[11px] text-stone-300">
                <span>
                  calls {budget.calls}/{budget.maxCalls}
                </span>
                <span className="text-stone-600">·</span>
                <span>{budget.totalTokens.toLocaleString()} tok</span>
                <span className="text-stone-600">·</span>
                <span className="text-amber-300">
                  ${budget.estimatedCostUsd.toFixed(4)}
                </span>
              </div>
            )}

            <button
              type="button"
              onClick={() => setShowConfig((s) => !s)}
              className="rounded-lg border border-stone-800 bg-stone-900 px-2.5 py-1 text-xs text-stone-300 hover:bg-stone-800 cursor-pointer"
            >
              {showConfig ? "Hide Routing & Models" : "Routing & Models"}
            </button>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="mx-auto flex w-full max-w-[1600px] flex-1 flex-col gap-4 px-4 py-4">
        {/* Prompt Composer */}
        <section className="rounded-xl border border-stone-800/90 bg-stone-900/50 p-3.5">
          <div className="flex flex-col gap-3 md:flex-row">
            <textarea
              rows={2}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                  void startResearch();
                }
              }}
              placeholder="Ask a complex research question (⌘/Ctrl + Enter to run)..."
              className="flex-1 resize-none rounded-lg border border-stone-800 bg-stone-950/80 px-3 py-2 text-sm text-stone-100 placeholder:text-stone-500 focus:border-amber-400/70 focus:outline-none"
            />
            <div className="flex shrink-0 flex-row gap-2 md:flex-col">
              <div className="flex rounded-lg border border-stone-800 bg-stone-950 p-0.5 text-xs">
                {(["auto", "direct", "quick", "deep"] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setMode(m)}
                    className={`rounded-md px-2.5 py-1 font-medium capitalize transition cursor-pointer ${
                      mode === m
                        ? "bg-amber-500 text-stone-950"
                        : "text-stone-400 hover:text-stone-200"
                    }`}
                  >
                    {m}
                  </button>
                ))}
              </div>

              {isRunning ? (
                <button
                  type="button"
                  onClick={() => void cancelRun()}
                  className="rounded-lg bg-rose-600 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-500 cursor-pointer"
                >
                  Stop Research
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void startResearch()}
                  disabled={!query.trim()}
                  className="rounded-lg bg-amber-500 px-4 py-2 text-xs font-semibold text-stone-950 hover:bg-amber-400 disabled:opacity-40 cursor-pointer"
                >
                  Run Research ↵
                </button>
              )}
            </div>
          </div>

          <div className="mt-2.5 flex flex-wrap items-center gap-2 text-[11px]">
            <span className="text-stone-500">Examples:</span>
            {EXAMPLE_QUERIES.map((ex) => (
              <button
                key={ex.label}
                type="button"
                onClick={() => setQuery(ex.query)}
                title={ex.hint}
                className="rounded-full border border-stone-800 bg-stone-950/70 px-2.5 py-0.5 text-stone-300 hover:border-amber-500/40 hover:text-amber-200 cursor-pointer"
              >
                {ex.label}
              </button>
            ))}
          </div>

          {/* Model Tiering & Search Controls */}
          {showConfig && env && (
            <div className="mt-3.5 grid gap-3 border-t border-stone-800/80 pt-3.5 md:grid-cols-4">
              {(["classifier", "planner", "researcher", "synthesizer"] as const).map(
                (role) => (
                  <div
                    key={role}
                    className="rounded-lg border border-stone-800/80 bg-stone-950/60 p-2.5"
                  >
                    <div className="text-xs font-semibold text-stone-200">
                      {ROLE_LABELS[role].title}
                    </div>
                    <div className="text-[10px] text-stone-500">
                      {ROLE_LABELS[role].subtitle}
                    </div>
                    <select
                      value={roles[role] ?? ""}
                      onChange={(e) =>
                        setRoles((prev) => ({ ...prev, [role]: e.target.value }))
                      }
                      className="mt-2 w-full rounded border border-stone-800 bg-stone-900 px-2 py-1 text-xs text-stone-100"
                    >
                      {env.models.map((m) => (
                        <option key={m.id} value={m.id} disabled={!m.available}>
                          {m.label} ({m.vendor} · {m.tier})
                          {!m.available ? " [no key]" : ""}
                        </option>
                      ))}
                    </select>
                  </div>
                ),
              )}

              <div className="md:col-span-4 flex flex-wrap items-center gap-4 rounded-lg border border-stone-800/70 bg-stone-950/40 px-3 py-2 text-xs text-stone-300">
                <label className="flex items-center gap-2">
                  <span className="text-stone-400">Search:</span>
                  <select
                    value={searchBackend}
                    onChange={(e) =>
                      setSearchBackend(e.target.value as SearchBackendKind)
                    }
                    className="rounded border border-stone-800 bg-stone-900 px-2 py-1 text-xs"
                  >
                    <option value="auto">Auto ({env.defaultSearchBackend ?? "none"})</option>
                    {env.searchBackends.map((b) => (
                      <option key={b.id} value={b.id} disabled={!b.available}>
                        {b.label} {!b.available ? "(no key)" : ""}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="flex items-center gap-2">
                  <span className="text-stone-400">Max rounds:</span>
                  <select
                    value={maxRounds}
                    onChange={(e) => setMaxRounds(Number(e.target.value))}
                    className="rounded border border-stone-800 bg-stone-900 px-2 py-1 text-xs"
                  >
                    <option value={1}>1</option>
                    <option value={2}>2</option>
                    <option value={3}>3</option>
                  </select>
                </label>

                <label className="flex items-center gap-2">
                  <span className="text-stone-400">Budget cap ($):</span>
                  <input
                    type="number"
                    min={0.1}
                    max={25}
                    step={0.25}
                    value={maxCostUsd}
                    onChange={(e) => setMaxCostUsd(Number(e.target.value))}
                    className="w-20 rounded border border-stone-800 bg-stone-900 px-2 py-1 text-xs"
                  />
                </label>

                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={autoApprovePlan}
                    onChange={(e) => setAutoApprovePlan(e.target.checked)}
                    className="accent-amber-500"
                  />
                  <span className="text-stone-300">Auto-approve plan (skip AskChannel pause)</span>
                </label>
              </div>
            </div>
          )}
        </section>

        {/* Interactive AskChannel Plan Approval */}
        {openAsk && (
          <PlanApprovalCard
            ask={openAsk}
            submitting={askSubmitting}
            onApprove={(plan) => void respondPlan({ action: "approve", plan })}
            onCancel={() =>
              void respondPlan({ action: "cancel", reason: "Cancelled in Web UI." })
            }
          />
        )}

        {errorMsg && (
          <div className="rounded-xl border border-rose-500/40 bg-rose-950/30 px-4 py-2.5 text-xs text-rose-200">
            {errorMsg}
          </div>
        )}

        {/* 3-Column Live Workbench */}
        <section className="grid flex-1 gap-4 lg:grid-cols-12">
          {/* Left: Live @ai-patterns/spans Rose Tree */}
          <div className="flex flex-col rounded-xl border border-stone-800/90 bg-stone-900/40 lg:col-span-4">
            <div className="flex items-center justify-between border-b border-stone-800/80 px-3.5 py-2.5">
              <div>
                <h2 className="text-xs font-semibold uppercase tracking-wider text-stone-300">
                  Live Span Tree
                </h2>
                <p className="text-[10px] text-stone-500">
                  @ai-patterns/spans · Rose Tree folded from SSE
                </p>
              </div>
              <span className="rounded bg-stone-800 px-2 py-0.5 font-mono text-[10px] text-stone-300">
                {forest.size} spans
              </span>
            </div>

            <div className="max-h-[70vh] flex-1 overflow-y-auto p-2.5">
              {roseTree.length === 0 ? (
                <div className="flex h-48 items-center justify-center text-center text-xs text-stone-500">
                  Start a query to watch the depth classifier, planner, parallel sub-agents,
                  and tools unfold live.
                </div>
              ) : (
                <div className="space-y-1">
                  {roseTree.map((root) => (
                    <SpanTreeItem key={root.node.id} item={root} depth={0} />
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Center: Canonical Synthesized Report */}
          <div className="flex flex-col rounded-xl border border-stone-800/90 bg-stone-900/40 lg:col-span-5">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-800/80 px-4 py-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-xs font-semibold uppercase tracking-wider text-stone-300">
                  Research Report
                </h2>
                {classification && (
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase ring-1 ${ROUTE_BADGE[classification.route]}`}
                    title={classification.rationale}
                  >
                    {classification.route}
                    {!classification.forced &&
                      ` (${Math.round(classification.confidence * 100)}%)`}
                  </span>
                )}
                {audit && (
                  <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-medium text-emerald-300 ring-1 ring-emerald-400/30">
                    {audit.verifiedIds.length} cited · {audit.totalSourceParts} SourceParts
                    {audit.droppedIds.length > 0 && ` · ${audit.droppedIds.length} stripped`}
                  </span>
                )}
              </div>

              {reportText && (
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void handleCopy()}
                    className="rounded border border-stone-700 px-2 py-0.5 text-[11px] text-stone-300 hover:bg-stone-800 cursor-pointer"
                  >
                    {copied ? "Copied!" : "Copy MD"}
                  </button>
                  <button
                    type="button"
                    onClick={handleDownload}
                    className="rounded border border-stone-700 px-2 py-0.5 text-[11px] text-stone-300 hover:bg-stone-800 cursor-pointer"
                  >
                    Export .md
                  </button>
                </div>
              )}
            </div>

            <div className="max-h-[70vh] flex-1 overflow-y-auto px-5 py-4">
              {reasoningText && (
                <details className="mb-4 rounded-lg border border-stone-800 bg-stone-950/60 px-3 py-2 text-xs text-stone-400">
                  <summary className="cursor-pointer font-medium text-stone-300">
                    Synthesizer Reasoning ({reasoningText.length.toLocaleString()} chars)
                  </summary>
                  <pre className="mt-2 whitespace-pre-wrap font-sans text-[11px] leading-relaxed text-stone-400">
                    {reasoningText}
                  </pre>
                </details>
              )}

              {reportText ? (
                <MarkdownReport
                  content={reportText}
                  evidenceById={evidenceById}
                  onCiteClick={handleCiteClick}
                />
              ) : (
                <div className="flex h-48 flex-col items-center justify-center text-center text-xs text-stone-500">
                  {status === "running" && (
                    <p className="text-amber-300/90 animate-pulse">
                      Investigating sources across parallel workers…
                    </p>
                  )}
                  {status === "awaiting_plan" && (
                    <p className="text-amber-300/90">
                      Waiting for plan approval in the AskChannel card above.
                    </p>
                  )}
                  {status === "idle" && (
                    <p>
                      The final report streams here as canonical{" "}
                      <code className="text-stone-300">TextPart</code> + verified{" "}
                      <code className="text-amber-300">SourcePart</code> chunks.
                    </p>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Right: Verified Evidence Ledger */}
          <div className="flex flex-col rounded-xl border border-stone-800/90 bg-stone-900/40 lg:col-span-3">
            <div className="flex items-center justify-between border-b border-stone-800/80 px-3.5 py-2.5">
              <div>
                <h2 className="text-xs font-semibold uppercase tracking-wider text-stone-300">
                  Evidence Ledger
                </h2>
                <p className="text-[10px] text-stone-500">
                  Deduplicated & verified sources ({sourceParts.length} cited refs)
                </p>
              </div>
              <span className="rounded bg-stone-800 px-2 py-0.5 font-mono text-[10px] text-stone-300">
                {evidence.length}
              </span>
            </div>

            <div className="max-h-[70vh] flex-1 space-y-2.5 overflow-y-auto p-3">
              {evidence.length === 0 ? (
                <div className="flex h-48 items-center justify-center text-center text-xs text-stone-500">
                  Discovered URLs, fetched pages, and extracted claims appear here live.
                </div>
              ) : (
                evidence.map((rec) => {
                  const isHighlighted = highlightedSourceId === rec.id;
                  const isCited = audit?.verifiedIds.includes(rec.id) ?? false;
                  return (
                    <div
                      key={rec.id}
                      ref={(el) => {
                        if (el) sourceRefs.current.set(rec.id, el);
                        else sourceRefs.current.delete(rec.id);
                      }}
                      className={`rounded-lg border p-2.5 transition ${
                        isHighlighted
                          ? "border-amber-400 bg-amber-950/30 ring-1 ring-amber-400/50"
                          : "border-stone-800 bg-stone-950/60"
                      }`}
                    >
                      <div className="flex items-start gap-2">
                        <span className="rounded bg-amber-500/20 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-amber-300">
                          [{rec.id}]
                        </span>
                        <div className="min-w-0 flex-1">
                          <a
                            href={rec.url}
                            target="_blank"
                            rel="noreferrer"
                            className="line-clamp-2 text-xs font-medium text-stone-100 hover:text-sky-300"
                          >
                            {rec.title}
                          </a>
                          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10px] text-stone-500">
                            <span className="truncate">{rec.domain}</span>
                            {rec.fetchedFullText && (
                              <span className="rounded bg-sky-500/15 px-1.5 py-0.5 text-sky-300">
                                full text
                              </span>
                            )}
                            {isCited && (
                              <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-emerald-300">
                                cited
                              </span>
                            )}
                          </div>
                        </div>
                      </div>

                      {rec.claims.length > 0 ? (
                        <ul className="mt-2 space-y-1.5 border-t border-stone-800/70 pt-2 text-[11px] text-stone-300">
                          {rec.claims.map((c, idx) => (
                            <li key={idx}>
                              <p>{c.claim}</p>
                              {c.quote && (
                                <p className="mt-0.5 italic text-stone-500">
                                  “{c.quote.slice(0, 180)}”
                                </p>
                              )}
                            </li>
                          ))}
                        </ul>
                      ) : (
                        rec.snippet && (
                          <p className="mt-2 line-clamp-3 border-t border-stone-800/70 pt-2 text-[11px] text-stone-400">
                            {rec.snippet}
                          </p>
                        )
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}
