// Generic replayable handle registry (`createHandleRegistry`) plus Freehand's
// per-tool-call process handle (`createCallProcesses`).
//
// Tool calls on a canonical `Provider` stream carry a unique `call.id` — acting as
// a handle/PID to a concurrent process. Tools and approval gates publish state into
// the registry by `call.id`; UI/CLI/ACP clients latch subscribers onto `of(call.id)`
// when `ToolCall` arrives on the stream, keeping `Provider` strictly `Part | End`.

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
  /** Replays the current snapshot immediately, then notifies on every update. */
  readonly subscribe: (listener: HandleListener<S, Delta>) => () => void;
  readonly update: (next: S | ((prev: S) => S), delta?: Delta) => void;
  readonly hasSubscribers: () => boolean;
};

export type HandleRegistry<S, Delta = undefined> = {
  /** Idempotent get-or-create so early and late subscribers share one handle. */
  readonly of: (id: string) => Handle<S, Delta>;
  readonly peek: (id: string) => Handle<S, Delta> | undefined;
  readonly delete: (id: string) => boolean;
  readonly clear: () => void;
  readonly size: () => number;
};

export function createHandleRegistry<S, Delta = undefined>(
  initial: () => S,
): HandleRegistry<S, Delta> {
  const handles = new Map<string, Handle<S, Delta>>();

  const of = (id: string): Handle<S, Delta> => {
    const existing = handles.get(id);
    if (existing) return existing;

    let state = initial();
    const listeners = new Set<HandleListener<S, Delta>>();

    const handle: Handle<S, Delta> = {
      id,
      snapshot: () => state,
      subscribe(listener) {
        listeners.add(listener);
        listener(state);
        return () => {
          listeners.delete(listener);
        };
      },
      update(next, delta) {
        state = typeof next === "function" ? (next as (prev: S) => S)(state) : next;
        for (const fn of [...listeners]) {
          fn(state, delta);
        }
      },
      hasSubscribers: () => listeners.size > 0,
    };

    handles.set(id, handle);
    return handle;
  };

  return {
    of,
    peek: (id) => handles.get(id),
    delete: (id) => handles.delete(id),
    clear: () => handles.clear(),
    size: () => handles.size,
  };
}

// ── Freehand call-process domain handles built on top of HandleRegistry ─────

export type CallProcessState =
  | { readonly status: "queued"; readonly output: string }
  | {
      readonly status: "awaiting_approval";
      readonly call: ToolCall;
      readonly output: string;
    }
  | {
      readonly status: "running";
      readonly call: ToolCall;
      readonly output: string;
      readonly startedAt: number;
    }
  | {
      readonly status: "done";
      readonly call: ToolCall;
      readonly output: string;
      readonly ok: boolean;
      readonly denied: boolean;
      readonly elapsedMs: number;
    }
  | {
      readonly status: "cancelled";
      readonly call?: ToolCall;
      readonly output: string;
    };

export type CallProcessHandle = {
  readonly id: string;
  readonly snapshot: () => CallProcessState;
  readonly subscribe: (
    listener: HandleListener<CallProcessState, ShellChunk>,
  ) => () => void;
  /** Called by a client (TUI modal, ACP RPC, CLI auto-deny) to answer an approval request. */
  readonly respond: (reply: ApprovalReply) => void;
  /** Called by `withApproval` to pause execution until a client calls `respond()` or `signal` aborts. */
  readonly requestApproval: (
    call: ToolCall,
    signal?: AbortSignal,
  ) => Promise<ApprovalReply>;
  readonly start: (call: ToolCall) => void;
  readonly appendOutput: (chunk: ShellChunk) => void;
  readonly finish: (
    call: ToolCall,
    opts: { ok: boolean; denied?: boolean; output?: string },
  ) => void;
  readonly cancel: (call?: ToolCall) => void;
};

export type CallProcessRegistry = {
  readonly of: (callId: string) => CallProcessHandle;
  readonly peek: (callId: string) => CallProcessHandle | undefined;
  readonly delete: (callId: string) => boolean;
  readonly clear: () => void;
  readonly size: () => number;
};

export function createCallProcesses(): CallProcessRegistry {
  const base = createHandleRegistry<CallProcessState, ShellChunk>(() => ({
    status: "queued",
    output: "",
  }));
  const wrapped = new Map<string, CallProcessHandle>();
  const pendingApprovals = new Map<
    string,
    {
      resolve: (reply: ApprovalReply) => void;
      reject: (err: unknown) => void;
      cleanup: () => void;
    }
  >();
  const startedAtById = new Map<string, number>();

  const settleApproval = (
    callId: string,
    action: "resolve" | "reject",
    value: unknown,
  ) => {
    const pending = pendingApprovals.get(callId);
    if (!pending) return;
    pendingApprovals.delete(callId);
    pending.cleanup();
    if (action === "resolve") pending.resolve(value as ApprovalReply);
    else pending.reject(value);
  };

  const of = (callId: string): CallProcessHandle => {
    const existing = wrapped.get(callId);
    if (existing) return existing;

    const raw = base.of(callId);
    const handle: CallProcessHandle = {
      id: callId,
      snapshot: raw.snapshot,
      subscribe: raw.subscribe,
      respond(reply) {
        settleApproval(callId, "resolve", reply);
      },
      requestApproval(call, signal) {
        return new Promise<ApprovalReply>((resolve, reject) => {
          if (signal?.aborted) {
            const err = signal.reason ?? new DOMException("Aborted", "AbortError");
            raw.update((prev) => ({
              status: "cancelled",
              call,
              output: prev.output,
            }));
            reject(err);
            return;
          }
          const onAbort = () => {
            const err = signal?.reason ?? new DOMException("Aborted", "AbortError");
            raw.update((prev) => ({
              status: "cancelled",
              call,
              output: prev.output,
            }));
            settleApproval(callId, "reject", err);
          };
          signal?.addEventListener("abort", onAbort, { once: true });
          pendingApprovals.set(callId, {
            resolve,
            reject,
            cleanup: () => signal?.removeEventListener("abort", onAbort),
          });
          raw.update((prev) => ({
            status: "awaiting_approval",
            call,
            output: prev.output,
          }));
        });
      },
      start(call) {
        const startedAt = Date.now();
        startedAtById.set(callId, startedAt);
        raw.update((prev) => ({
          status: "running",
          call,
          output: prev.output,
          startedAt,
        }));
      },
      appendOutput(chunk) {
        raw.update(
          (prev) => ({ ...prev, output: prev.output + chunk.text }),
          chunk,
        );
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
        const err = new DOMException("Cancelled", "AbortError");
        raw.update((prev) => ({
          status: "cancelled",
          ...(call !== undefined && { call }),
          output: prev.output,
        }));
        settleApproval(callId, "reject", err);
      },
    };

    wrapped.set(callId, handle);
    return handle;
  };

  return {
    of,
    peek: (callId) => wrapped.get(callId),
    delete(callId) {
      settleApproval(callId, "reject", new DOMException("Disposed", "AbortError"));
      startedAtById.delete(callId);
      wrapped.delete(callId);
      return base.delete(callId);
    },
    clear() {
      for (const id of [...pendingApprovals.keys()]) {
        settleApproval(id, "reject", new DOMException("Disposed", "AbortError"));
      }
      startedAtById.clear();
      wrapped.clear();
      base.clear();
    },
    size: base.size,
  };
}
