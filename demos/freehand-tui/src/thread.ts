// Agent-agnostic interactive thread seam: wraps ANY `(Provider, Session)` with
// prompt queuing, AbortController cancellation, zero-orphan-tool_call safety,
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

export type Thread = {
  subscribe: (listener: (ev: ThreadEvent) => void) => () => void;
  send: (prompt: string) => Promise<void>;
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

export function createThread(
  initialAgent: Provider<AnyMessage, Part>,
  initialSession: Session,
  initialSystem?: readonly TextPart[],
): Thread {
  let agent = initialAgent;
  let session = initialSession;
  let system = initialSystem;

  const listeners = new Set<(ev: ThreadEvent) => void>();
  const emit = (ev: ThreadEvent) => {
    for (const listener of listeners) listener(ev);
  };

  let busy = false;
  let activeAbort: AbortController | undefined;
  let activePrompt: string | undefined;
  const queue: string[] = [];

  const runOne = async (prompt: string): Promise<void> => {
    busy = true;
    activePrompt = prompt;
    const ac = new AbortController();
    activeAbort = ac;

    const beforePrompt = [...(await session.messages())];
    let progressed = false;

    emit({ type: "busy", busy: true });
    emit({ type: "user_message", text: prompt });

    const inputHistory = [...beforePrompt, user(textPart(prompt))];
    try {
      for await (const chunk of agent({
        ...(system !== undefined && { system }),
        messages: inputHistory,
        signal: ac.signal,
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
      if (ac.signal.aborted) {
        emit({ type: "aborted" });
        if (!progressed) emit({ type: "restore_prompt", text: prompt });
      } else {
        const msg = err instanceof Error ? err.message : String(err);
        emit({ type: "error", message: msg });
        if (!progressed) emit({ type: "restore_prompt", text: prompt });
      }
    } finally {
      activeAbort = undefined;
      activePrompt = undefined;
      busy = false;
      emit({ type: "busy", busy: false });
    }
  };

  let draining: Promise<void> | undefined;
  const drain = async () => {
    while (queue.length > 0) {
      const next = queue.shift()!;
      emit({ type: "queue_changed", queued: [...queue] });
      await runOne(next);
    }
  };

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    async send(raw) {
      const prompt = raw.trim();
      if (!prompt) return;
      if (busy) {
        queue.push(prompt);
        emit({ type: "queue_changed", queued: [...queue] });
        return;
      }
      await runOne(prompt);
      if (queue.length > 0 && !draining) {
        draining = drain().finally(() => {
          draining = undefined;
        });
        await draining;
      }
    },

    cancel() {
      let restored: string | undefined;
      if (queue.length > 0) {
        restored = queue.join("\n\n");
        queue.length = 0;
        emit({ type: "queue_changed", queued: [] });
      }
      if (activeAbort && !activeAbort.signal.aborted) {
        activeAbort.abort(new DOMException("Cancelled by user", "AbortError"));
        return restored ?? activePrompt;
      }
      return restored;
    },

    swap(nextAgent, nextSession, nextSystem) {
      if (busy) {
        throw new Error("Cancel the active run before swapping sessions.");
      }
      agent = nextAgent;
      session = nextSession;
      system = nextSystem;
    },

    isBusy: () => busy,
    queued: () => [...queue],
    messages: async () => session.messages(),
  };
}
