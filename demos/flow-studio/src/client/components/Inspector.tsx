import {
  NODE_SPECS,
  type AnyFlowNode,
  type EnvStatus,
} from "../../shared/graph.ts";

type InspectorProps = {
  node: AnyFlowNode | null;
  env: EnvStatus;
  onUpdateNode: (updated: AnyFlowNode) => void;
  onDeleteNode: (id: string) => void;
};

const FIELD_CLASS =
  "w-full rounded-lg border border-slate-700/80 bg-[#0c101a] px-2.5 py-1.5 text-xs text-slate-100 outline-none focus:border-violet-500/80";
const LABEL_CLASS = "mb-1 block text-[11px] font-medium text-slate-400";

const ANTHROPIC_MODELS = ["claude-sonnet-4-6", "claude-opus-5-5"];
const OPENAI_MODELS = ["gpt-5.4-mini", "gpt-6-astra", "gpt-5"];
const GEMINI_MODELS = ["gemini-4-hydrogen", "gemini-4-carbon", "gemini-2.5-flash"];

export function Inspector({
  node,
  env,
  onUpdateNode,
  onDeleteNode,
}: InspectorProps) {
  if (!node) {
    return (
      <div className="flex h-full flex-col items-center justify-center px-6 text-center text-slate-500">
        <div className="rounded-xl border border-slate-800/80 bg-[#111521] p-5">
          <div className="text-xs font-medium text-slate-300">No node selected</div>
          <p className="mt-1.5 text-[11px] leading-relaxed text-slate-500">
            Click any node on the canvas to configure its model, prompt, tool code, or
            Anthropic endpoint settings.
          </p>
        </div>
      </div>
    );
  }

  const spec = NODE_SPECS[node.kind];

  const patchConfig = (patch: Record<string, unknown>) => {
    onUpdateNode({
      ...node,
      config: { ...node.config, ...patch },
    } as AnyFlowNode);
  };

  return (
    <div className="flex h-full flex-col overflow-y-auto p-4">
      <div className="flex items-start justify-between gap-2 border-b border-slate-800 pb-3">
        <div>
          <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
            {spec.badge}
          </span>
          <h3 className="mt-1.5 text-sm font-semibold text-white">{spec.title}</h3>
          <p className="text-[11px] text-slate-500">{spec.subtitle}</p>
        </div>
        <button
          type="button"
          onClick={() => onDeleteNode(node.id)}
          className="rounded-md border border-rose-500/30 bg-rose-500/10 px-2 py-1 text-[11px] text-rose-300 hover:bg-rose-500/20"
        >
          Delete
        </button>
      </div>

      <div className="mt-4 space-y-3.5">
        <div>
          <label className={LABEL_CLASS}>Node Label</label>
          <input
            type="text"
            value={node.label}
            onChange={(e) => onUpdateNode({ ...node, label: e.target.value })}
            className={FIELD_CLASS}
          />
        </div>

        {/* ── LLM: Anthropic ── */}
        {node.kind === "llm_anthropic" && (
          <>
            <div
              className={`rounded-lg border px-2.5 py-2 text-[11px] ${
                env.anthropic
                  ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                  : "border-amber-500/30 bg-amber-500/10 text-amber-300"
              }`}
            >
              {env.anthropic
                ? "ANTHROPIC_API_KEY detected in environment."
                : "ANTHROPIC_API_KEY not set. Add it to .env or attach a Fallback."}
            </div>
            <div>
              <label className={LABEL_CLASS}>Model ID</label>
              <input
                type="text"
                value={node.config.model}
                onChange={(e) => patchConfig({ model: e.target.value })}
                className={`${FIELD_CLASS} font-mono`}
              />
              <div className="mt-1.5 flex flex-wrap gap-1">
                {ANTHROPIC_MODELS.map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => patchConfig({ model: m })}
                    className="rounded border border-slate-700/80 bg-slate-800/60 px-1.5 py-0.5 font-mono text-[10px] text-slate-300 hover:border-sky-500/60"
                  >
                    {m}
                  </button>
                ))}
              </div>
            </div>
            <div>
              <label className={LABEL_CLASS}>Max Tokens</label>
              <input
                type="number"
                min={128}
                max={64000}
                value={node.config.maxTokens}
                onChange={(e) =>
                  patchConfig({ maxTokens: Math.max(128, Number(e.target.value) || 4096) })
                }
                className={`${FIELD_CLASS} font-mono`}
              />
            </div>
            <label className="flex items-center gap-2 text-xs text-slate-300">
              <input
                type="checkbox"
                checked={node.config.thinking}
                onChange={(e) => patchConfig({ thinking: e.target.checked })}
                className="accent-violet-500"
              />
              Enable adaptive thinking
            </label>
            <label className="flex items-center gap-2 text-xs text-slate-300">
              <input
                type="checkbox"
                checked={node.config.allowModelOverride}
                onChange={(e) =>
                  patchConfig({ allowModelOverride: e.target.checked })
                }
                className="accent-violet-500"
              />
              Allow API caller to override model ID
            </label>
            <label className="flex items-center gap-2 rounded-lg border border-rose-500/25 bg-rose-500/5 px-2.5 py-2 text-xs text-rose-200">
              <input
                type="checkbox"
                checked={Boolean(node.config.simulateOutage)}
                onChange={(e) =>
                  patchConfig({ simulateOutage: e.target.checked })
                }
                className="accent-rose-500"
              />
              Simulate outage (test Fallback failover)
            </label>
          </>
        )}

        {/* ── LLM: OpenAI ── */}
        {node.kind === "llm_openai" && (
          <>
            <div
              className={`rounded-lg border px-2.5 py-2 text-[11px] ${
                env.openai
                  ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                  : "border-amber-500/30 bg-amber-500/10 text-amber-300"
              }`}
            >
              {env.openai
                ? "OPENAI_API_KEY detected in environment."
                : "OPENAI_API_KEY not set. Add it to .env or attach a Fallback."}
            </div>
            <div>
              <label className={LABEL_CLASS}>Model ID</label>
              <input
                type="text"
                value={node.config.model}
                onChange={(e) => patchConfig({ model: e.target.value })}
                className={`${FIELD_CLASS} font-mono`}
              />
              <div className="mt-1.5 flex flex-wrap gap-1">
                {OPENAI_MODELS.map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => patchConfig({ model: m })}
                    className="rounded border border-slate-700/80 bg-slate-800/60 px-1.5 py-0.5 font-mono text-[10px] text-slate-300 hover:border-sky-500/60"
                  >
                    {m}
                  </button>
                ))}
              </div>
            </div>
            <div>
              <label className={LABEL_CLASS}>Reasoning Effort</label>
              <select
                value={node.config.reasoningEffort}
                onChange={(e) => patchConfig({ reasoningEffort: e.target.value })}
                className={FIELD_CLASS}
              >
                <option value="none">none (fastest)</option>
                <option value="low">low</option>
                <option value="medium">medium</option>
                <option value="high">high</option>
              </select>
            </div>
            <div>
              <label className={LABEL_CLASS}>Max Output Tokens</label>
              <input
                type="number"
                min={128}
                max={64000}
                value={node.config.maxOutputTokens}
                onChange={(e) =>
                  patchConfig({
                    maxOutputTokens: Math.max(128, Number(e.target.value) || 4096),
                  })
                }
                className={`${FIELD_CLASS} font-mono`}
              />
            </div>
            <label className="flex items-center gap-2 rounded-lg border border-rose-500/25 bg-rose-500/5 px-2.5 py-2 text-xs text-rose-200">
              <input
                type="checkbox"
                checked={Boolean(node.config.simulateOutage)}
                onChange={(e) =>
                  patchConfig({ simulateOutage: e.target.checked })
                }
                className="accent-rose-500"
              />
              Simulate outage (test Fallback failover)
            </label>
          </>
        )}

        {/* ── LLM: Gemini ── */}
        {node.kind === "llm_gemini" && (
          <>
            <div
              className={`rounded-lg border px-2.5 py-2 text-[11px] ${
                env.gemini
                  ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                  : "border-amber-500/30 bg-amber-500/10 text-amber-300"
              }`}
            >
              {env.gemini
                ? env.geminiMode === "vertex"
                  ? "Vertex AI credentials detected in .env (GOOGLE_GENAI_USE_VERTEXAI=true)."
                  : "GEMINI_API_KEY detected in .env."
                : "GEMINI_API_KEY / Vertex AI not configured in .env."}
            </div>
            <div>
              <label className={LABEL_CLASS}>Model ID</label>
              <input
                type="text"
                value={node.config.model}
                onChange={(e) => patchConfig({ model: e.target.value })}
                className={`${FIELD_CLASS} font-mono`}
              />
              <div className="mt-1.5 flex flex-wrap gap-1">
                {GEMINI_MODELS.map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => patchConfig({ model: m })}
                    className="rounded border border-slate-700/80 bg-slate-800/60 px-1.5 py-0.5 font-mono text-[10px] text-slate-300 hover:border-sky-500/60"
                  >
                    {m}
                  </button>
                ))}
              </div>
            </div>
            <label className="flex items-center gap-2 rounded-lg border border-rose-500/25 bg-rose-500/5 px-2.5 py-2 text-xs text-rose-200">
              <input
                type="checkbox"
                checked={Boolean(node.config.simulateOutage)}
                onChange={(e) =>
                  patchConfig({ simulateOutage: e.target.checked })
                }
                className="accent-rose-500"
              />
              Simulate outage (test Fallback failover)
            </label>
          </>
        )}

        {/* ── LLM: Chat Completions ── */}
        {node.kind === "llm_chat_completions" && (
          <>
            <div>
              <label className={LABEL_CLASS}>Vendor Name (named())</label>
              <input
                type="text"
                value={node.config.vendorName}
                onChange={(e) => patchConfig({ vendorName: e.target.value })}
                placeholder="ollama, openrouter, groq..."
                className={`${FIELD_CLASS} font-mono`}
              />
            </div>
            <div>
              <label className={LABEL_CLASS}>Base URL</label>
              <input
                type="text"
                value={node.config.baseURL}
                onChange={(e) => patchConfig({ baseURL: e.target.value })}
                className={`${FIELD_CLASS} font-mono`}
              />
            </div>
            <div>
              <label className={LABEL_CLASS}>Model ID</label>
              <input
                type="text"
                value={node.config.model}
                onChange={(e) => patchConfig({ model: e.target.value })}
                className={`${FIELD_CLASS} font-mono`}
              />
            </div>
            <div>
              <label className={LABEL_CLASS}>API Key Env Var (optional)</label>
              <input
                type="text"
                value={node.config.apiKeyEnv}
                onChange={(e) => patchConfig({ apiKeyEnv: e.target.value })}
                placeholder="e.g. OPENROUTER_API_KEY"
                className={`${FIELD_CLASS} font-mono`}
              />
            </div>
            <label className="flex items-center gap-2 rounded-lg border border-rose-500/25 bg-rose-500/5 px-2.5 py-2 text-xs text-rose-200">
              <input
                type="checkbox"
                checked={Boolean(node.config.simulateOutage)}
                onChange={(e) =>
                  patchConfig({ simulateOutage: e.target.checked })
                }
                className="accent-rose-500"
              />
              Simulate outage (test Fallback failover)
            </label>
          </>
        )}

        {/* ── Agent Loop ── */}
        {node.kind === "agent_loop" && (
          <>
            <div>
              <label className={LABEL_CLASS}>Max Turns</label>
              <input
                type="number"
                min={1}
                max={30}
                value={node.config.maxTurns}
                onChange={(e) =>
                  patchConfig({ maxTurns: Math.max(1, Number(e.target.value) || 8) })
                }
                className={`${FIELD_CLASS} font-mono`}
              />
            </div>
            <div>
              <label className={LABEL_CLASS}>Loop System Prompt (optional)</label>
              <textarea
                rows={4}
                value={node.config.systemPrompt}
                onChange={(e) => patchConfig({ systemPrompt: e.target.value })}
                placeholder="Instructions prepended to every turn of this agent loop..."
                className={FIELD_CLASS}
              />
            </div>
          </>
        )}

        {/* ── System Prompt ── */}
        {node.kind === "system_prompt" && (
          <>
            <div>
              <label className={LABEL_CLASS}>System Instructions</label>
              <textarea
                rows={5}
                value={node.config.prompt}
                onChange={(e) => patchConfig({ prompt: e.target.value })}
                className={FIELD_CLASS}
              />
            </div>
            <div>
              <label className={LABEL_CLASS}>Merge Position</label>
              <select
                value={node.config.position}
                onChange={(e) => patchConfig({ position: e.target.value })}
                className={FIELD_CLASS}
              >
                <option value="prepend">Prepend before caller system prompt</option>
                <option value="append">Append after caller system prompt</option>
              </select>
            </div>
          </>
        )}

        {/* ── Tracer ── */}
        {node.kind === "tracer" && (
          <>
            <div>
              <label className={LABEL_CLASS}>Trace Tag</label>
              <input
                type="text"
                value={node.config.tag}
                onChange={(e) => patchConfig({ tag: e.target.value })}
                className={`${FIELD_CLASS} font-mono`}
              />
            </div>
            <label className="flex items-center gap-2 text-xs text-slate-300">
              <input
                type="checkbox"
                checked={node.config.logChunks}
                onChange={(e) => patchConfig({ logChunks: e.target.checked })}
                className="accent-violet-500"
              />
              Emit every streaming text delta to Trace tab
            </label>
          </>
        )}

        {/* ── Fallback ── */}
        {node.kind === "fallback" && (
          <div className="rounded-lg border border-violet-500/25 bg-violet-500/10 p-3 text-[11px] leading-relaxed text-violet-200">
            Uses <code className="font-mono">@ai-patterns/fallback</code>. If Primary
            throws before yielding a chunk, the request fails over automatically to
            Backup with cross-vendor <code className="font-mono">cleaned()</code>{" "}
            history portability.
          </div>
        )}

        {/* ── Clock Tool ── */}
        {node.kind === "tool_clock" && (
          <>
            <div>
              <label className={LABEL_CLASS}>Tool Name</label>
              <input
                type="text"
                value={node.config.name}
                onChange={(e) => patchConfig({ name: e.target.value })}
                className={`${FIELD_CLASS} font-mono`}
              />
            </div>
            <div>
              <label className={LABEL_CLASS}>Description</label>
              <textarea
                rows={2}
                value={node.config.description}
                onChange={(e) => patchConfig({ description: e.target.value })}
                className={FIELD_CLASS}
              />
            </div>
            <div>
              <label className={LABEL_CLASS}>Timezone (IANA)</label>
              <input
                type="text"
                value={node.config.timezone}
                onChange={(e) => patchConfig({ timezone: e.target.value })}
                placeholder="UTC, America/Los_Angeles..."
                className={`${FIELD_CLASS} font-mono`}
              />
            </div>
          </>
        )}

        {/* ── Calculator Tool ── */}
        {node.kind === "tool_calculator" && (
          <>
            <div>
              <label className={LABEL_CLASS}>Tool Name</label>
              <input
                type="text"
                value={node.config.name}
                onChange={(e) => patchConfig({ name: e.target.value })}
                className={`${FIELD_CLASS} font-mono`}
              />
            </div>
            <div>
              <label className={LABEL_CLASS}>Description</label>
              <textarea
                rows={3}
                value={node.config.description}
                onChange={(e) => patchConfig({ description: e.target.value })}
                className={FIELD_CLASS}
              />
            </div>
          </>
        )}

        {/* ── HTTP Fetch Tool ── */}
        {node.kind === "tool_http_fetch" && (
          <>
            <div>
              <label className={LABEL_CLASS}>Tool Name</label>
              <input
                type="text"
                value={node.config.name}
                onChange={(e) => patchConfig({ name: e.target.value })}
                className={`${FIELD_CLASS} font-mono`}
              />
            </div>
            <div>
              <label className={LABEL_CLASS}>Description</label>
              <textarea
                rows={2}
                value={node.config.description}
                onChange={(e) => patchConfig({ description: e.target.value })}
                className={FIELD_CLASS}
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className={LABEL_CLASS}>Max Chars</label>
                <input
                  type="number"
                  min={200}
                  max={32000}
                  value={node.config.maxChars}
                  onChange={(e) =>
                    patchConfig({ maxChars: Number(e.target.value) || 4000 })
                  }
                  className={`${FIELD_CLASS} font-mono`}
                />
              </div>
              <div>
                <label className={LABEL_CLASS}>Timeout (ms)</label>
                <input
                  type="number"
                  min={500}
                  max={30000}
                  value={node.config.timeoutMs}
                  onChange={(e) =>
                    patchConfig({ timeoutMs: Number(e.target.value) || 8000 })
                  }
                  className={`${FIELD_CLASS} font-mono`}
                />
              </div>
            </div>
          </>
        )}

        {/* ── Custom JS Tool ── */}
        {node.kind === "tool_custom_js" && (
          <>
            <div>
              <label className={LABEL_CLASS}>Tool Name</label>
              <input
                type="text"
                value={node.config.name}
                onChange={(e) => patchConfig({ name: e.target.value })}
                className={`${FIELD_CLASS} font-mono`}
              />
            </div>
            <div>
              <label className={LABEL_CLASS}>Description</label>
              <textarea
                rows={2}
                value={node.config.description}
                onChange={(e) => patchConfig({ description: e.target.value })}
                className={FIELD_CLASS}
              />
            </div>
            <div>
              <label className={LABEL_CLASS}>Input JSON Schema</label>
              <textarea
                rows={6}
                value={node.config.schemaJson}
                onChange={(e) => patchConfig({ schemaJson: e.target.value })}
                className={`${FIELD_CLASS} font-mono text-[11px]`}
              />
            </div>
            <div>
              <label className={LABEL_CLASS}>
                Handler Body (receives <code className="font-mono">input</code>, returns
                string/JSON)
              </label>
              <textarea
                rows={8}
                value={node.config.code}
                onChange={(e) => patchConfig({ code: e.target.value })}
                className={`${FIELD_CLASS} font-mono text-[11px]`}
              />
            </div>
          </>
        )}

        {/* ── Sub-Agent Tool ── */}
        {node.kind === "tool_sub_agent" && (
          <>
            <div>
              <label className={LABEL_CLASS}>Tool Name</label>
              <input
                type="text"
                value={node.config.name}
                onChange={(e) => patchConfig({ name: e.target.value })}
                className={`${FIELD_CLASS} font-mono`}
              />
            </div>
            <div>
              <label className={LABEL_CLASS}>Tool Description (shown to parent)</label>
              <textarea
                rows={3}
                value={node.config.description}
                onChange={(e) => patchConfig({ description: e.target.value })}
                className={FIELD_CLASS}
              />
            </div>
            <div>
              <label className={LABEL_CLASS}>Sub-Agent System Prompt</label>
              <textarea
                rows={3}
                value={node.config.systemPrompt}
                onChange={(e) => patchConfig({ systemPrompt: e.target.value })}
                className={FIELD_CLASS}
              />
            </div>
          </>
        )}

        {/* ── Anthropic API Endpoint ── */}
        {node.kind === "endpoint_anthropic" && (
          <>
            <div>
              <label className={LABEL_CLASS}>Multi-Turn Mode (turns)</label>
              <select
                value={node.config.turns}
                onChange={(e) => patchConfig({ turns: e.target.value })}
                className={FIELD_CLASS}
              >
                <option value="final">
                  final (recommended: hide internal loop tools, safe for Claude Code)
                </option>
                <option value="auto">
                  auto (stream all turns on SSE; final turn on JSON)
                </option>
                <option value="stream">
                  stream (zero-buffering SSE including intermediate tool_use)
                </option>
                <option value="all">all (include every turn in order)</option>
              </select>
            </div>
            <div>
              <label className={LABEL_CLASS}>Advertised Model Alias</label>
              <input
                type="text"
                value={node.config.advertisedModel}
                onChange={(e) => patchConfig({ advertisedModel: e.target.value })}
                className={`${FIELD_CLASS} font-mono`}
              />
            </div>
            <div className="rounded-lg border border-amber-500/25 bg-amber-500/10 p-3 text-[11px] leading-relaxed text-amber-200">
              Every edit on the canvas hot-reloads{" "}
              <code className="font-mono">POST /v1/messages</code> immediately via{" "}
              <code className="font-mono">@ai-patterns/endpoint-anthropic</code>.
            </div>
          </>
        )}
      </div>
    </div>
  );
}
