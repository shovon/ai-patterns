import type { EnvStatus, NodeCategory, NodeKind } from "../../shared/graph.ts";
import { NODE_KIND_LIST, NODE_SPECS } from "../../shared/graph.ts";

type PaletteProps = {
  env: EnvStatus;
  onAddNode: (kind: NodeKind) => void;
};

const CATEGORIES: Array<{
  id: NodeCategory;
  title: string;
  accent: string;
  dot: string;
}> = [
  { id: "llm", title: "LLM Providers", accent: "text-sky-300", dot: "bg-sky-400" },
  {
    id: "control",
    title: "Loops & Control",
    accent: "text-violet-300",
    dot: "bg-violet-400",
  },
  { id: "tool", title: "Tools", accent: "text-emerald-300", dot: "bg-emerald-400" },
  {
    id: "endpoint",
    title: "API Endpoint",
    accent: "text-amber-300",
    dot: "bg-amber-400",
  },
];

const keyStatusFor = (
  kind: NodeKind,
  env: EnvStatus,
): { label: string; ok: boolean } | undefined => {
  if (kind === "llm_anthropic") return { label: ".env ready", ok: env.anthropic };
  if (kind === "llm_openai") return { label: ".env ready", ok: env.openai };
  if (kind === "llm_gemini") {
    return {
      label: env.geminiMode === "vertex" ? "Vertex" : ".env ready",
      ok: env.gemini,
    };
  }
  return undefined;
};

export function Palette({ env, onAddNode }: PaletteProps) {
  return (
    <aside className="flex h-full w-[216px] shrink-0 flex-col border-r border-slate-800/90 bg-[#0d1018] xl:w-[236px]">
      <div className="border-b border-slate-800/80 px-3.5 py-3">
        <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
          Building Blocks
        </div>
        <div className="mt-0.5 text-[11px] text-slate-500">
          Drag onto canvas or click to add
        </div>
      </div>

      <div className="flex-1 space-y-4 overflow-y-auto px-3 py-3">
        {CATEGORIES.map((cat) => {
          const items = NODE_KIND_LIST.filter(
            (k) => NODE_SPECS[k].category === cat.id,
          );
          return (
            <div key={cat.id}>
              <div className="mb-1.5 flex items-center gap-1.5 px-1">
                <span className={`h-1.5 w-1.5 rounded-full ${cat.dot}`} />
                <span
                  className={`text-[10px] font-semibold uppercase tracking-wider ${cat.accent}`}
                >
                  {cat.title}
                </span>
              </div>
              <div className="space-y-1.5">
                {items.map((kind) => {
                  const spec = NODE_SPECS[kind];
                  const keyInfo = keyStatusFor(kind, env);
                  return (
                    <button
                      key={kind}
                      type="button"
                      draggable
                      onDragStart={(e) => {
                        e.dataTransfer.setData("application/x-flow-node-kind", kind);
                        e.dataTransfer.effectAllowed = "copy";
                      }}
                      onClick={() => onAddNode(kind)}
                      className="group flex w-full cursor-grab items-start justify-between gap-2 rounded-lg border border-slate-800/90 bg-[#121725] px-2.5 py-2 text-left transition hover:border-slate-600 hover:bg-[#171d2e] active:cursor-grabbing"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-xs font-medium text-slate-100 group-hover:text-white">
                            {spec.title}
                          </span>
                        </div>
                        <div className="truncate text-[10px] text-slate-500">
                          {spec.subtitle}
                        </div>
                      </div>
                      <div className="flex shrink-0 flex-col items-end gap-1">
                        <span className="rounded bg-slate-800/90 px-1.5 py-0.5 font-mono text-[9px] text-slate-300">
                          {spec.badge}
                        </span>
                        {keyInfo && (
                          <span
                            className={`flex items-center gap-1 text-[9px] ${
                              keyInfo.ok ? "text-emerald-400" : "text-amber-400/90"
                            }`}
                          >
                            <span
                              className={`h-1.5 w-1.5 rounded-full ${
                                keyInfo.ok ? "bg-emerald-400" : "bg-amber-400"
                              }`}
                            />
                            {keyInfo.ok ? keyInfo.label : "No key"}
                          </span>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </aside>
  );
}
