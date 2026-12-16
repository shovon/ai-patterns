// Agent-agnostic interactive thread seam: wraps ANY `(Provider, Session)` in a
// `@ai-patterns/process` `DisposableProcess` with pure state reduction, FIFO
// prompt queueing, AbortSignal cancellation, zero-orphan-tool_call safety,
// and prompt restoration on early abort or hard error.
//
// Zero local imports — knows nothing about Freehand, bash, models, catalogs, or UIs.
// Spawn 1 thread in a TUI, or N concurrent threads on an infinite canvas.

import {
  isEnd,
  isReasoning,
  isText,
  pendingToolCalls,
  textPart,
  user,
  type AnyMessage,
  type End,
  type Part,
  type Provider,
  type TextPart,
} from "@ai-patterns/conversation";
import type { Session } from "@ai-patterns/agent-loop";
import {
  createProcess,
  queued,
  type DisposableProcess,
  type SendOptions,
} from "@ai-patterns/process";

export type ThreadEvent =
  | { type: "busy"; busy: boolean }
  | { type: "user_message"; text: string }
  | { type: "reasoning_delta"; text: string }
  | { type: "text_delta"; text: string }
  | { type: "turn_end"; end: End }
  | { type: "aborted" }
  | { type: "error"; message: string }
  | { type: "restore_prompt"; text: string }
  | { type: "queue_changed"; queued: readonly string[] };

export type ThreadState = {
  busy: boolean;
  activePrompt: string | undefined;
  inFlightText: string;
  inFlightReasoning: string;
  queued: readonly string[];
};

const initialThreadState: ThreadState = {
  busy: false,
  activePrompt: undefined,
  inFlightText: "",
  inFlightReasoning: "",
  queued: [],
};

export const reduceThread = (
  state: ThreadState,
  ev: ThreadEvent,
): ThreadState => {
  switch (ev.type) {
    case "busy":
      return ev.busy
        ? { ...state, busy: true }
        : {
            ...state,
            busy: false,
            activePrompt: undefined,
            inFlightText: "",
            inFlightReasoning: "",
          };
    case "user_message":
      return {
        ...state,
        activePrompt: ev.text,
        inFlightText: "",
        inFlightReasoning: "",
      };
    case "reasoning_delta":
      return {
        ...state,
        inFlightReasoning: state.inFlightReasoning + ev.text,
      };
    case "text_delta":
      return { ...state, inFlightText: state.inFlightText + ev.text };
    case "queue_changed":
      return { ...state, queued: ev.queued };
    case "turn_end":
    case "aborted":
    case "error":
    case "restore_prompt":
      return state;
  }
};

export type Thread = DisposableProcess<ThreadState, ThreadEvent, string> & {
  cancel: () => string | undefined;
  swap: (
    agent: Provider<AnyMessage, Part>,
    session: Session,
    system?: readonly TextPart[],
  ) => void;
  isBusy: () => boolean;
  queued: () => readonly string[];
  messages: () => Promise<readonly AnyMessage[]>;
};

type QueuedEntry = {
  prompt: string;
  ac: AbortController;
};

const combineSignals = (
  local: AbortSignal,
  external?: AbortSignal,
): { signal: AbortSignal; unlink: () => void } => {
  if (!external) return { signal: local, unlink: () => {} };
  const combined = new AbortController();
  const onLocal = () => combined.abort(local.reason);
  const onExternal = () => combined.abort(external.reason);
  if (local.aborted) {
    onLocal();
    return { signal: combined.signal, unlink: () => {} };
  }
  if (external.aborted) {
    onExternal();
    return { signal: combined.signal, unlink: () => {} };
  }
  local.addEventListener("abort", onLocal, { once: true });
  external.addEventListener("abort", onExternal, { once: true });
  return {
    signal: combined.signal,
    unlink: () => {
      local.removeEventListener("abort", onLocal);
      external.removeEventListener("abort", onExternal);
    },
  };
};

export function createThread(
  initialAgent: Provider<AnyMessage, Part>,
  initialSession: Session,
  initialSystem?: readonly TextPart[],
): Thread {
  let agent = initialAgent;
  let session = initialSession;
  let system = initialSystem;

  let activeEntry: QueuedEntry | undefined;
  const waiting: QueuedEntry[] = [];
  const queueListeners = new Set<(ev: ThreadEvent) => void>();

  const emitQueueChanged = () => {
    const ev: ThreadEvent = {
      type: "queue_changed",
      queued: waiting.map((w) => w.prompt),
    };
    for (const fn of [...queueListeners]) {
      try {
        fn(ev);
      } catch {
        // Isolate subscriber errors just like `@ai-patterns/process`.
      }
    }
  };

  const base = createProcess<ThreadState, ThreadEvent, QueuedEntry>(
    initialThreadState,
    reduceThread,
    async (entry, { emit, signal }) => {
      const idx = waiting.indexOf(entry);
      if (idx !== -1) {
        waiting.splice(idx, 1);
        emitQueueChanged();
      }
      activeEntry = entry;
      const { prompt } = entry;
      const beforePrompt = [...(await session.messages())];
      let progressed = false;

      emit({ type: "busy", busy: true });
      emit({ type: "user_message", text: prompt });

      const inputHistory = [...beforePrompt, user(textPart(prompt))];
      try {
        for await (const chunk of agent({
          ...(system !== undefined && { system }),
          messages: inputHistory,
          signal,
        })) {
          if (isReasoning(chunk)) {
            emit({ type: "reasoning_delta", text: chunk.text });
          } else if (isText(chunk)) {
            progressed = true;
            emit({ type: "text_delta", text: chunk.text });
          } else if (isEnd(chunk)) {
            progressed = true;
            emit({ type: "turn_end", end: chunk });
          }
        }
      } catch (err) {
        const current = await session.messages();
        // Safety invariant: never leave an unanswered user prompt or orphaned tool_call.
        if (!progressed || pendingToolCalls(current).length > 0) {
          await session.set(beforePrompt);
        }
        if (signal.aborted) {
          emit({ type: "aborted" });
          if (!progressed) emit({ type: "restore_prompt", text: prompt });
        } else {
          const msg = err instanceof Error ? err.message : String(err);
          emit({ type: "error", message: msg });
          if (!progressed) emit({ type: "restore_prompt", text: prompt });
        }
      } finally {
        activeEntry = undefined;
        emit({ type: "busy", busy: false });
      }
    },
  );

  const proc = queued(base);

  let lastBaseSnap: ThreadState | undefined;
  let lastQueuedKey = "";
  let cachedSnap: ThreadState = initialThreadState;

  const snapshot = (): ThreadState => {
    const baseSnap = proc.snapshot();
    const queuedPrompts = waiting.map((w) => w.prompt);
    const key = queuedPrompts.join("\0");
    if (Object.is(baseSnap, lastBaseSnap) && key === lastQueuedKey) {
      return cachedSnap;
    }
    lastBaseSnap = baseSnap;
    lastQueuedKey = key;
    cachedSnap =
      queuedPrompts.length === 0 && baseSnap.queued.length === 0
        ? baseSnap
        : { ...baseSnap, queued: queuedPrompts };
    return cachedSnap;
  };

  return {
    snapshot,

    subscribe(listener) {
      const unsubProc = proc.subscribe(listener);
      queueListeners.add(listener);
      return () => {
        unsubProc();
        queueListeners.delete(listener);
      };
    },

    async send(raw: string, opts?: SendOptions) {
      const prompt = raw.trim();
      if (!prompt) return;

      const entry: QueuedEntry = { prompt, ac: new AbortController() };
      const isQueued = activeEntry !== undefined || waiting.length > 0;
      if (isQueued) {
        waiting.push(entry);
        emitQueueChanged();
      }

      const { signal, unlink } = combineSignals(entry.ac.signal, opts?.signal);
      try {
        await proc.send(entry, { signal });
      } catch (err) {
        const idx = waiting.indexOf(entry);
        if (idx !== -1) {
          waiting.splice(idx, 1);
          emitQueueChanged();
        }
        // User-initiated `cancel()` aborts queued prompts silently (restored to editor).
        if (entry.ac.signal.aborted && !opts?.signal?.aborted) return;
        throw err;
      } finally {
        unlink();
      }
    },

    cancel() {
      let restored: string | undefined;
      if (waiting.length > 0) {
        const dropped = waiting.splice(0, waiting.length);
        restored = dropped.map((d) => d.prompt).join("\n\n");
        emitQueueChanged();
        const reason = new DOMException("Cancelled by user", "AbortError");
        for (const d of dropped) d.ac.abort(reason);
      }
      if (activeEntry && !activeEntry.ac.signal.aborted) {
        const currentPrompt = activeEntry.prompt;
        activeEntry.ac.abort(
          new DOMException("Cancelled by user", "AbortError"),
        );
        return restored ?? currentPrompt;
      }
      return restored;
    },

    swap(nextAgent, nextSession, nextSystem) {
      if (proc.snapshot().busy || activeEntry !== undefined) {
        throw new Error("Cancel the active run before swapping sessions.");
      }
      agent = nextAgent;
      session = nextSession;
      system = nextSystem;
    },

    isBusy: () => snapshot().busy,
    queued: () => [...snapshot().queued],
    messages: async () => session.messages(),

    async [Symbol.asyncDispose]() {
      if (waiting.length > 0) {
        waiting.length = 0;
        emitQueueChanged();
      }
      await proc[Symbol.asyncDispose]();
      queueListeners.clear();
    },
  };
}
