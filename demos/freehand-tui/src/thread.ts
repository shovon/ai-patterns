// Interactive prompt queue & cancellation seam for the TUI (or concurrent canvas cards).
// Straightforward imperative FIFO queue with AbortSignal cancellation, prompt restoration,
// session swapping, and `await using` disposal — zero `@ai-patterns/process` indirection.

import type { AnyMessage } from "@ai-patterns/conversation";
import { combineSignals, type RunnerEvent, type RunTurnResult } from "./runner.ts";

export type ThreadEvent =
  | RunnerEvent
  | { type: "busy"; busy: boolean }
  | { type: "user_message"; text: string }
  | { type: "aborted" }
  | { type: "error"; message: string }
  | { type: "restore_prompt"; text: string }
  | { type: "queue_changed"; queued: readonly string[] };

export type ThreadTarget = {
  readonly run: (
    prompt: string,
    opts: { signal: AbortSignal; onEvent: (ev: RunnerEvent) => void },
  ) => Promise<RunTurnResult>;
  readonly messages: () => readonly AnyMessage[] | Promise<readonly AnyMessage[]>;
};

export type SendOptions = {
  readonly signal?: AbortSignal;
};

export type Thread = {
  readonly subscribe: (listener: (ev: ThreadEvent) => void) => () => void;
  readonly send: (prompt: string, opts?: SendOptions) => Promise<void>;
  readonly cancel: () => string | undefined;
  readonly swap: (next: ThreadTarget) => void;
  readonly isBusy: () => boolean;
  readonly queued: () => readonly string[];
  readonly messages: () => Promise<readonly AnyMessage[]>;
  readonly [Symbol.asyncDispose]: () => Promise<void>;
};

type QueuedEntry = {
  readonly prompt: string;
  readonly ac: AbortController;
  readonly externalSignal?: AbortSignal;
  readonly resolve: () => void;
  readonly reject: (err: unknown) => void;
  readonly cleanupExternal: () => void;
};

const abortError = (signal: AbortSignal): unknown =>
  signal.reason ?? new DOMException("Aborted", "AbortError");

export function createThread(initialTarget: ThreadTarget): Thread {
  let target = initialTarget;
  let active: QueuedEntry | undefined;
  const waiting: QueuedEntry[] = [];
  const listeners = new Set<(ev: ThreadEvent) => void>();

  let draining: Promise<void> | undefined;
  let disposing = false;
  let disposed = false;
  let disposePromise: Promise<void> | undefined;

  const emit = (ev: ThreadEvent) => {
    for (const fn of [...listeners]) {
      try {
        fn(ev);
      } catch {
        // Isolate subscriber errors so one failing listener cannot break the active run.
      }
    }
  };

  let queueVisible = false;
  const emitQueueChanged = () => {
    const prompts = waiting.map((w) => w.prompt);
    if (prompts.length === 0 && !queueVisible) return;
    queueVisible = prompts.length > 0;
    emit({ type: "queue_changed", queued: prompts });
  };

  const runEntry = async (entry: QueuedEntry) => {
    active = entry;
    let progressed = false;
    const { signal, unlink } = combineSignals(
      entry.ac.signal,
      entry.externalSignal,
    );

    emit({ type: "busy", busy: true });
    emit({ type: "user_message", text: entry.prompt });

    try {
      await target.run(entry.prompt, {
        signal,
        onEvent: (ev) => {
          if (ev.type === "text_delta" || ev.type === "turn_end") {
            progressed = true;
          }
          emit(ev);
        },
      });
    } catch (err) {
      if (signal.aborted) {
        emit({ type: "aborted" });
        if (!progressed) emit({ type: "restore_prompt", text: entry.prompt });
      } else {
        const msg = err instanceof Error ? err.message : String(err);
        emit({ type: "error", message: msg });
        if (!progressed) emit({ type: "restore_prompt", text: entry.prompt });
      }
    } finally {
      unlink();
      active = undefined;
      emit({ type: "busy", busy: false });
    }
  };

  const drain = async () => {
    try {
      while (waiting.length > 0 && !disposing) {
        const next = waiting.shift()!;
        next.cleanupExternal();
        emitQueueChanged();
        if (next.externalSignal?.aborted) {
          next.reject(abortError(next.externalSignal));
          continue;
        }
        await runEntry(next);
        next.resolve();
      }
    } finally {
      draining = undefined;
      if (waiting.length > 0 && !disposing) {
        draining = drain();
      }
    }
  };

  return {
    subscribe(listener) {
      if (disposed) return () => {};
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    send(raw, opts) {
      if (disposing || disposed) {
        return Promise.reject(new Error("Thread has been disposed."));
      }
      if (opts?.signal?.aborted) {
        return Promise.reject(abortError(opts.signal));
      }
      const prompt = raw.trim();
      if (!prompt) return Promise.resolve();

      return new Promise<void>((resolve, reject) => {
        const externalSignal = opts?.signal;
        const onExternalAbort = () => {
          const idx = waiting.indexOf(entry);
          if (idx !== -1) {
            waiting.splice(idx, 1);
            emitQueueChanged();
            reject(abortError(externalSignal!));
          }
        };

        const entry: QueuedEntry = {
          prompt,
          ac: new AbortController(),
          ...(externalSignal !== undefined && { externalSignal }),
          resolve,
          reject,
          cleanupExternal: () => {
            externalSignal?.removeEventListener("abort", onExternalAbort);
          },
        };

        externalSignal?.addEventListener("abort", onExternalAbort, {
          once: true,
        });
        waiting.push(entry);
        if (active !== undefined || waiting.length > 1) {
          emitQueueChanged();
        }
        if (!draining) {
          draining = drain();
        }
      });
    },

    cancel() {
      let restored: string | undefined;
      if (waiting.length > 0) {
        const dropped = waiting.splice(0, waiting.length);
        restored = dropped.map((d) => d.prompt).join("\n\n");
        emitQueueChanged();
        for (const d of dropped) {
          d.cleanupExternal();
          d.resolve();
        }
      }
      if (active && !active.ac.signal.aborted) {
        const currentPrompt = active.prompt;
        active.ac.abort(new DOMException("Cancelled by user", "AbortError"));
        return restored ?? currentPrompt;
      }
      return restored;
    },

    swap(next) {
      if (active !== undefined || waiting.length > 0) {
        throw new Error("Cancel the active run before swapping sessions.");
      }
      target = next;
    },

    isBusy: () => active !== undefined,
    queued: () => waiting.map((w) => w.prompt),
    messages: async () => target.messages(),

    [Symbol.asyncDispose]() {
      if (disposePromise) return disposePromise;
      disposing = true;
      disposePromise = (async () => {
        const err = new Error("Thread has been disposed.");
        if (waiting.length > 0) {
          const dropped = waiting.splice(0, waiting.length);
          emitQueueChanged();
          for (const d of dropped) {
            d.cleanupExternal();
            d.reject(err);
          }
        }
        if (active && !active.ac.signal.aborted) {
          active.ac.abort(new DOMException("Thread disposed", "AbortError"));
        }
        if (draining) {
          await draining.catch(() => {});
        }
        disposed = true;
        listeners.clear();
      })();
      return disposePromise;
    },
  };
}
