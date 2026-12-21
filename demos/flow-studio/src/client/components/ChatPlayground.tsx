import { useEffect, useRef, useState } from "react";
import type { CompileStatus } from "../../shared/graph.ts";

type ChatBlock =
  | { kind: "text"; text: string }
  | { kind: "thinking"; text: string }
  | { kind: "tool_use"; id: string; name: string; inputJson: string };

type ChatMessage = {
  id: string;
  role: "user" | "assistant";
  blocks: ChatBlock[];
  model?: string;
  usage?: { input: number; output: number };
  error?: string;
  streaming?: boolean;
};

type ChatPlaygroundProps = {
  sessionId: string;
  status: CompileStatus;
  advertisedModel: string;
  onResetStates: () => void;
};

const SAMPLE_PROMPTS = [
  "What time is it right now, and what is (128 * 64) + sqrt(144)?",
  "Tell me about endpoint-anthropic and agent-loop in ai-patterns.",
  "Calculate 2^16 - 1024 and explain the result briefly.",
];

export function ChatPlayground({
  sessionId,
  status,
  advertisedModel,
  onResetStates,
}: ChatPlaygroundProps) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    scrollRef.current?.scrollTo({
      top: scrollRef.current.scrollHeight,
      behavior: "smooth",
    });
  }, [messages]);

  const sendMessage = async (promptText: string) => {
    const trimmed = promptText.trim();
    if (!trimmed || busy || !status.ok) return;

    onResetStates();
    setDraft("");
    setBusy(true);

    const userMsg: ChatMessage = {
      id: `u_${Date.now()}`,
      role: "user",
      blocks: [{ kind: "text", text: trimmed }],
    };
    const asstId = `a_${Date.now() + 1}`;
    const asstMsg: ChatMessage = {
      id: asstId,
      role: "assistant",
      blocks: [],
      streaming: true,
    };

    const nextHistory = [...messages, userMsg];
    setMessages([...nextHistory, asstMsg]);

    // Build standard Anthropic /v1/messages payload
    const apiMessages = nextHistory.map((m) => ({
      role: m.role,
      content: m.blocks
        .filter((b): b is { kind: "text"; text: string } => b.kind === "text")
        .map((b) => b.text)
        .join("\n"),
    }));

    const ac = new AbortController();
    abortRef.current = ac;

    try {
      const res = await fetch(`/s/${encodeURIComponent(sessionId)}/v1/messages`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "anthropic-version": "2023-06-01",
          "x-api-key": sessionId,
        },
        body: JSON.stringify({
          model: advertisedModel || "ai-patterns-flow",
          max_tokens: 2048,
          stream: true,
          messages: apiMessages,
        }),
        signal: ac.signal,
      });

      if (!res.ok) {
        const errBody = await res.text();
        let message = `HTTP ${res.status}`;
        try {
          const parsed = JSON.parse(errBody) as { error?: { message?: string } };
          if (parsed.error?.message) message = parsed.error.message;
        } catch {
          if (errBody) message = errBody;
        }
        setMessages((prev) =>
          prev.map((m) =>
            m.id === asstId ? { ...m, streaming: false, error: message } : m,
          ),
        );
        return;
      }

      const reader = res.body?.getReader();
      if (!reader) return;
      const decoder = new TextDecoder();
      let buffer = "";

      const blocksByIndex = new Map<number, ChatBlock>();
      let reportedModel: string | undefined;
      let reportedUsage: { input: number; output: number } | undefined;

      const syncAssistant = (streaming: boolean, error?: string) => {
        const ordered = Array.from(blocksByIndex.entries())
          .sort((a, b) => a[0] - b[0])
          .map(([, blk]) => ({ ...blk }));
        setMessages((prev) =>
          prev.map((m) =>
            m.id === asstId
              ? {
                  ...m,
                  blocks: ordered,
                  model: reportedModel,
                  usage: reportedUsage,
                  streaming,
                  ...(error ? { error } : {}),
                }
              : m,
          ),
        );
      };

      const processEvent = (rawEvent: string) => {
        const dataLines = rawEvent
          .split("\n")
          .filter((l) => l.startsWith("data:"))
          .map((l) => l.slice(5).trim());
        if (dataLines.length === 0) return;
        const payloadStr = dataLines.join("\n");
        if (!payloadStr || payloadStr === "[DONE]") return;

        let ev: Record<string, unknown>;
        try {
          ev = JSON.parse(payloadStr) as Record<string, unknown>;
        } catch {
          return;
        }

        if (ev.type === "message_start") {
          const msg = ev.message as { model?: string } | undefined;
          if (msg?.model) reportedModel = msg.model;
        } else if (ev.type === "content_block_start") {
          const idx = Number(ev.index);
          const cb = ev.content_block as Record<string, unknown>;
          if (cb.type === "text") {
            blocksByIndex.set(idx, { kind: "text", text: String(cb.text ?? "") });
          } else if (cb.type === "thinking") {
            blocksByIndex.set(idx, {
              kind: "thinking",
              text: String(cb.thinking ?? ""),
            });
          } else if (cb.type === "tool_use") {
            blocksByIndex.set(idx, {
              kind: "tool_use",
              id: String(cb.id ?? ""),
              name: String(cb.name ?? "tool"),
              inputJson:
                cb.input && Object.keys(cb.input as object).length > 0
                  ? JSON.stringify(cb.input)
                  : "",
            });
          }
          syncAssistant(true);
        } else if (ev.type === "content_block_delta") {
          const idx = Number(ev.index);
          const delta = ev.delta as Record<string, unknown>;
          const existing = blocksByIndex.get(idx);
          if (existing?.kind === "text" && delta.type === "text_delta") {
            existing.text += String(delta.text ?? "");
          } else if (
            existing?.kind === "thinking" &&
            delta.type === "thinking_delta"
          ) {
            existing.text += String(delta.thinking ?? "");
          } else if (
            existing?.kind === "tool_use" &&
            delta.type === "input_json_delta"
          ) {
            existing.inputJson += String(delta.partial_json ?? "");
          }
          syncAssistant(true);
        } else if (ev.type === "message_delta") {
          const usage = ev.usage as
            | { input_tokens?: number; output_tokens?: number }
            | undefined;
          if (usage) {
            reportedUsage = {
              input: usage.input_tokens ?? 0,
              output: usage.output_tokens ?? 0,
            };
          }
          syncAssistant(true);
        } else if (ev.type === "error") {
          const err = ev.error as { message?: string } | undefined;
          syncAssistant(false, err?.message ?? "Stream error");
        }
      };

      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const parts = buffer.split("\n\n");
        buffer = parts.pop() ?? "";
        for (const part of parts) processEvent(part);
      }
      if (buffer.trim()) processEvent(buffer);
      syncAssistant(false);
    } catch (err) {
      if ((err as Error).name !== "AbortError") {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === asstId
              ? {
                  ...m,
                  streaming: false,
                  error: err instanceof Error ? err.message : String(err),
                }
              : m,
          ),
        );
      } else {
        setMessages((prev) =>
          prev.map((m) => (m.id === asstId ? { ...m, streaming: false } : m)),
        );
      }
    } finally {
      abortRef.current = null;
      setBusy(false);
    }
  };

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between border-b border-slate-800/80 px-3.5 py-2.5">
        <div>
          <div className="text-xs font-semibold text-slate-200">
            Live Anthropic API Chat
          </div>
          <div className="font-mono text-[10px] text-slate-500">
            POST /s/{sessionId}/v1/messages (stream: true)
          </div>
        </div>
        {messages.length > 0 && (
          <button
            type="button"
            onClick={() => {
              abortRef.current?.abort();
              setMessages([]);
              onResetStates();
            }}
            className="rounded border border-slate-700/80 px-2 py-1 text-[11px] text-slate-400 hover:bg-slate-800 hover:text-slate-200"
          >
            Clear
          </button>
        )}
      </div>

      <div ref={scrollRef} className="flex-1 space-y-3 overflow-y-auto p-3.5">
        {messages.length === 0 ? (
          <div className="space-y-2.5 pt-2">
            <div className="rounded-xl border border-slate-800 bg-[#111521] p-3 text-[11px] leading-relaxed text-slate-400">
              Messages here are sent as real{" "}
              <code className="font-mono text-amber-300">POST /v1/messages</code>{" "}
              requests to your compiled visual flow. Watch nodes &amp; wires animate on
              the canvas as they run!
            </div>
            <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
              Try a prompt
            </div>
            <div className="space-y-1.5">
              {SAMPLE_PROMPTS.map((p) => (
                <button
                  key={p}
                  type="button"
                  disabled={!status.ok || busy}
                  onClick={() => void sendMessage(p)}
                  className="block w-full rounded-lg border border-slate-800/90 bg-[#121725] px-2.5 py-2 text-left text-[11px] text-slate-300 transition hover:border-violet-500/60 hover:bg-[#171d2e] disabled:opacity-40"
                >
                  {p}
                </button>
              ))}
            </div>
          </div>
        ) : (
          messages.map((m) => (
            <div
              key={m.id}
              className={`rounded-xl border p-3 text-xs ${
                m.role === "user"
                  ? "ml-6 border-violet-500/30 bg-violet-500/10 text-slate-100"
                  : "mr-2 border-slate-800 bg-[#111521] text-slate-200"
              }`}
            >
              <div className="mb-1.5 flex items-center justify-between gap-2 text-[10px] text-slate-500">
                <span className="font-semibold uppercase tracking-wider">
                  {m.role === "user" ? "You" : m.model || "Assistant"}
                </span>
                {m.usage && (
                  <span className="font-mono text-slate-400">
                    {m.usage.input} in / {m.usage.output} out
                  </span>
                )}
              </div>

              <div className="space-y-2">
                {m.blocks.map((b, i) => {
                  if (b.kind === "thinking") {
                    return (
                      <div
                        key={i}
                        className="rounded-lg border border-slate-800 bg-[#0b0e16] px-2.5 py-2 font-mono text-[10px] whitespace-pre-wrap text-slate-400"
                      >
                        <div className="mb-1 text-[9px] font-semibold uppercase text-violet-400">
                          Thinking
                        </div>
                        {b.text}
                      </div>
                    );
                  }
                  if (b.kind === "tool_use") {
                    return (
                      <div
                        key={i}
                        className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1.5 font-mono text-[10px] text-emerald-200"
                      >
                        <span className="font-semibold text-emerald-300">
                          tool_use: {b.name}
                        </span>
                        {b.inputJson && (
                          <div className="mt-1 break-all text-emerald-200/80">
                            {b.inputJson}
                          </div>
                        )}
                      </div>
                    );
                  }
                  return (
                    <div
                      key={i}
                      className="leading-relaxed whitespace-pre-wrap text-slate-100"
                    >
                      {b.text}
                    </div>
                  );
                })}

                {m.streaming && m.blocks.length === 0 && (
                  <span className="inline-flex items-center gap-1.5 text-[11px] text-violet-300">
                    <span className="h-2 w-2 animate-pulse rounded-full bg-violet-400" />
                    Streaming from /v1/messages…
                  </span>
                )}

                {m.error && (
                  <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-2.5 py-2 text-[11px] text-rose-300">
                    {m.error}
                  </div>
                )}
              </div>
            </div>
          ))
        )}
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          void sendMessage(draft);
        }}
        className="border-t border-slate-800/80 p-3"
      >
        <div className="flex gap-2">
          <input
            type="text"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            disabled={!status.ok || busy}
            placeholder={
              status.ok
                ? "Send a message to POST /v1/messages..."
                : "Fix graph errors to enable chat"
            }
            className="min-w-0 flex-1 rounded-lg border border-slate-700/80 bg-[#0c101a] px-3 py-2 text-xs text-slate-100 outline-none placeholder:text-slate-600 focus:border-violet-500"
          />
          {busy ? (
            <button
              type="button"
              onClick={() => abortRef.current?.abort()}
              className="rounded-lg bg-rose-500/20 px-3 py-2 text-xs font-medium text-rose-300 hover:bg-rose-500/30"
            >
              Stop
            </button>
          ) : (
            <button
              type="submit"
              disabled={!status.ok || !draft.trim()}
              className="rounded-lg bg-violet-600 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-violet-500 disabled:opacity-40"
            >
              Send
            </button>
          )}
        </div>
      </form>
    </div>
  );
}
