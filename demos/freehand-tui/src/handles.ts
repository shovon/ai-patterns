// Generic replayable handle registry (`createHandleRegistry`) plus Freehand's
// per-tool-call process handles (`createCallProcesses`).
//
// Tool calls on a canonical `Provider` stream carry a unique `call.id` — acting as
// a handle/PID to a concurrent process. Tools and approval gates publish state by
// `call.id`; frontends attach via `processes.scope().watch(call.id, fn)` which
// handles early/late replay, auto-detaches & evicts on terminal state, and cleans
// up any remaining handles on `scope.close()`.

import type { ToolCall } from "@ai-patterns/conversation";
import type { ApprovalReply } from "./approval.ts";
import type { ShellChunk } from "./bash.ts";

// ── Generic domain-agnostic handle registry ─────────────────────────────────

export type HandleListener<S, Delta = undefined> = (
  snapshot: S,
  delta?: Delta,
) => void;

export type Handle<S, Delta = undefined> = {
  readonly id: string;
  readonly snapshot: () => S;
  /** Replays current snapshot immediately; auto-detaches once terminal. */
  readonly subscribe: (listener: HandleListener<S, Delta>) => () => void;
  readonly update: (next: S | ((prev: S) => S), delta?: Delta) => void;
  readonly hasSubscribers: () => boolean;
};

export type HandleScope<S, Delta = undefined> = {
  readonly watch: (id: string, listener: HandleListener<S, Delta>) => () => void;
  readonly close: () => void;
};

export type HandleRegistry<S, Delta = undefined> = {
  readonly of: (id: string) => Handle<S, Delta>;
  readonly peek: (id: string) => Handle<S, Delta> | undefined;
  readonly scope: () => HandleScope<S, Delta>;
  readonly delete: (id: string) => boolean;
  readonly clear: () => void;
  readonly size: () => number;
};

export function createHandleRegistry<S, Delta = undefined>(
  initial: () => S,
  opts: {
    isTerminal?: (state: S) => boolean;
    onEvict?: (id: string) => void;
  } = {},
): HandleRegistry<S, Delta> {
  const { isTerminal, onEvict } = opts;
  const handles = new Map<string, Handle<S, Delta>>();

  const remove = (id: string): boolean => {
    const existed = handles.delete(id);
    if (existed) onEvict?.(id);
    return existed;
  };

  const of = (id: string): Handle<S, Delta> => {
    const existing = handles.get(id);
    if (existing) return existing;

    let state = initial();
    const listeners = new Set<HandleListener<S, Delta>>();

    const handle: Handle<S, Delta> = {
      id,
      snapshot: () => state,
      subscribe(listener) {
        if (isTerminal?.(state)) {
          listener(state);
          return () => {};
        }
        listeners.add(listener);
        listener(state);
        return () => {
          listeners.delete(listener);
        };
      },
      update(next, delta) {
        state =
          typeof next === "function" ? (next as (prev: S) => S)(state) : next;
        const current = [...listeners];
        if (isTerminal?.(state)) listeners.clear();
        for (const fn of current) fn(state, delta);
      },
      hasSubscribers: () => listeners.size > 0,
    };

    handles.set(id, handle);
    return handle;
  };

  const scope = (): HandleScope<S, Delta> => {
    const active = new Map<string, () => void>();
    return {
      watch(id, listener) {
        let done = false;
        const unsub = of(id).subscribe((snap, delta) => {
          listener(snap, delta);
          if (isTerminal?.(snap)) {
            done = true;
            active.delete(id);
            remove(id);
          }
        });
        if (!done) active.set(id, unsub);
        return () => {
          unsub();
          active.delete(id);
        };
      },
      close() {
        for (const [id, unsub] of active) {
          unsub();
          remove(id);
        }
        active.clear();
      },
    };
  };

  return {
    of,
    peek: (id) => handles.get(id),
    scope,
    delete: remove,
    clear() {
      for (const id of [...handles.keys()]) remove(id);
    },
    size: () => handles.size,
  };
}

// ── Freehand call-process domain handles built on top of HandleRegistry ─────

export type CallProcessState =
  | { readonly status: "queued"; readonly output: string }
  | { readonly status: "awaiting_approval"; readonly call: ToolCall; readonly output: string }
  | { readonly status: "running"; readonly call: ToolCall; readonly output: string; readonly startedAt: number }
  | {
      readonly status: "done";
      readonly call: ToolCall;
      readonly output: string;
      readonly ok: boolean;
      readonly denied: boolean;
      readonly elapsedMs: number;
    }
  | { readonly status: "cancelled"; readonly call?: ToolCall; readonly output: string };

export const isTerminalCallState = (state: CallProcessState): boolean =>
  state.status === "done" || state.status === "cancelled";

export type CallProcessHandle = {
  readonly id: string;
  readonly snapshot: () => CallProcessState;
  readonly subscribe: (listener: HandleListener<CallProcessState, ShellChunk>) => () => void;
  readonly respond: (reply: ApprovalReply) => void;
  readonly requestApproval: (call: ToolCall, signal?: AbortSignal) => Promise<ApprovalReply>;
  readonly start: (call: ToolCall) => void;
  readonly appendOutput: (chunk: ShellChunk) => void;
  readonly finish: (call: ToolCall, opts: { ok: boolean; denied?: boolean; output?: string }) => void;
  readonly cancel: (call?: ToolCall) => void;
};

export type CallProcessScope = {
  readonly watch: (
    callId: string,
    listener: (snap: CallProcessState, delta: ShellChunk | undefined, handle: CallProcessHandle) => void,
  ) => () => void;
  readonly close: () => void;
};

export type CallProcessRegistry = {
  readonly of: (callId: string) => CallProcessHandle;
  readonly peek: (callId: string) => CallProcessHandle | undefined;
  readonly scope: () => CallProcessScope;
  readonly delete: (callId: string) => boolean;
  readonly clear: () => void;
  readonly size: () => number;
};

type PendingApproval = {
  resolve: (reply: ApprovalReply) => void;
  reject: (err: unknown) => void;
  cleanup: () => void;
};

export function createCallProcesses(): CallProcessRegistry {
  const handles = new Map<string, CallProcessHandle>();
  const approvals = new Map<string, PendingApproval>();
  const startedAtById = new Map<string, number>();

  const settle = (id: string, kind: "resolve" | "reject", value: unknown) => {
    const pending = approvals.get(id);
    if (!pending) return;
    approvals.delete(id);
    pending.cleanup();
    if (kind === "resolve") pending.resolve(value as ApprovalReply);
    else pending.reject(value);
  };

  const base = createHandleRegistry<CallProcessState, ShellChunk>(
    () => ({ status: "queued", output: "" }),
    {
      isTerminal: isTerminalCallState,
      onEvict(id) {
        settle(id, "reject", new DOMException("Disposed", "AbortError"));
        startedAtById.delete(id);
        handles.delete(id);
      },
    },
  );

  const of = (callId: string): CallProcessHandle => {
    const existing = handles.get(callId);
    if (existing) return existing;

    const raw = base.of(callId);
    const handle: CallProcessHandle = {
      id: callId,
      snapshot: raw.snapshot,
      subscribe: raw.subscribe,
      respond: (reply) => settle(callId, "resolve", reply),
      requestApproval(call, signal) {
        return new Promise<ApprovalReply>((resolve, reject) => {
          const abort = () => {
            const err = signal?.reason ?? new DOMException("Aborted", "AbortError");
            raw.update((prev) => ({ status: "cancelled", call, output: prev.output }));
            if (approvals.has(callId)) settle(callId, "reject", err);
            else reject(err);
          };
          if (signal?.aborted) {
            abort();
            return;
          }
          signal?.addEventListener("abort", abort, { once: true });
          approvals.set(callId, {
            resolve,
            reject,
            cleanup: () => signal?.removeEventListener("abort", abort),
          });
          raw.update((prev) => ({ status: "awaiting_approval", call, output: prev.output }));
        });
      },
      start(call) {
        const startedAt = Date.now();
        startedAtById.set(callId, startedAt);
        raw.update((prev) => ({ status: "running", call, output: prev.output, startedAt }));
      },
      appendOutput(chunk) {
        raw.update((prev) => ({ ...prev, output: prev.output + chunk.text }), chunk);
      },
      finish(call, { ok, denied = false, output }) {
        const startedAt = startedAtById.get(callId) ?? 0;
        const elapsedMs = startedAt > 0 ? Date.now() - startedAt : 0;
        raw.update((prev) => ({
          status: "done",
          call,
          output: output ?? prev.output,
          ok,
          denied,
          elapsedMs,
        }));
      },
      cancel(call) {
        raw.update((prev) => ({
          status: "cancelled",
          ...(call !== undefined && { call }),
          output: prev.output,
        }));
        settle(callId, "reject", new DOMException("Cancelled", "AbortError"));
      },
    };

    handles.set(callId, handle);
    return handle;
  };

  return {
    of,
    peek: (callId) => handles.get(callId),
    scope() {
      const inner = base.scope();
      return {
        watch(callId, listener) {
          const handle = of(callId);
          return inner.watch(callId, (snap, delta) => listener(snap, delta, handle));
        },
        close: inner.close,
      };
    },
    delete: base.delete,
    clear: base.clear,
    size: base.size,
  };
}
