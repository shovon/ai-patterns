// Two-stage doom-loop breaker: pure sliding-window detector core + `Execute -> Execute` shell.
// Escalates `warn` (steering footer) -> `block` (refuse tools, allow 1 wrap-up turn) -> `abort` (throw).

import {
  isText,
  toolFailure,
  type ToolCall,
  type ToolResult,
} from "@ai-patterns/conversation";
import type { Execute } from "@ai-patterns/agent-loop";
import { appendFooter } from "./footer.ts";

export type DoomLoopKind = "repeat" | "cycle" | "error_streak" | "post_block";

export class DoomLoopError extends Error {
  readonly kind: DoomLoopKind;
  readonly reason: string;

  constructor(kind: DoomLoopKind, reason: string) {
    super(`doom loop (${kind}): ${reason}`);
    this.name = "DoomLoopError";
    this.kind = kind;
    this.reason = reason;
  }
}

export type LoopVerdict =
  | { readonly kind: "ok" }
  | {
      readonly kind: "warn";
      readonly loopKind: DoomLoopKind;
      readonly reason: string;
    }
  | {
      readonly kind: "block";
      readonly loopKind: DoomLoopKind;
      readonly reason: string;
    }
  | {
      readonly kind: "abort";
      readonly loopKind: DoomLoopKind;
      readonly reason: string;
    };

export type BatchPair = {
  readonly call: ToolCall;
  readonly result: ToolResult;
};

export type DoomLoopOptions = {
  /** Consecutive identical call batches before issuing a soft warning. Default: 3. */
  readonly repeatWarnAt?: number;
  /** Consecutive identical call batches before blocking execution. Default: 4. */
  readonly repeatBlockAt?: number;
  /** Full repetitions of a 2-turn cycle (`A, B, A, B`) before warning. Default: 2. */
  readonly cycleWarnAt?: number;
  /** Full repetitions of a 2-turn cycle (`A, B, A, B, A, B`) before blocking. Default: 3. */
  readonly cycleBlockAt?: number;
  /** Consecutive turns failing with the same error signature before warning. Default: 3. */
  readonly errorStreakWarnAt?: number;
  /** Consecutive turns failing with the same error signature before blocking. Default: 4. */
  readonly errorStreakBlockAt?: number;
  /** Maximum batch keys retained in the sliding window. Default: 20. */
  readonly maxHistory?: number;
  /** Custom deterministic fingerprint for a single `ToolCall`. */
  readonly callKey?: (call: ToolCall) => string;
  /**
   * Custom normalized error signature for a completed batch.
   * Return `null` when the batch had no error (resets the error streak).
   */
  readonly errorKey?: (pairs: readonly BatchPair[]) => string | null;
  /** Optional telemetry sink invoked on `warn`, `block`, or `abort`. */
  readonly onVerdict?: (verdict: Exclude<LoopVerdict, { kind: "ok" }>) => void;
};

export type LoopTrackerStats = {
  readonly batches: number;
  readonly warnings: number;
  readonly blocked: boolean;
  readonly aborted: boolean;
  readonly lastVerdict: LoopVerdict;
};

export type LoopTracker = {
  /** Evaluates a batch before running tools (catches post-block defiance and pre-exec repeats/cycles). */
  readonly beforeBatch: (calls: readonly ToolCall[]) => LoopVerdict;
  /** Records a completed batch and evaluates post-execution repeat/cycle/error streaks. */
  readonly afterBatch: (pairs: readonly BatchPair[]) => LoopVerdict;
  readonly stats: () => LoopTrackerStats;
  readonly reset: () => void;
};

// ── Pure fingerprinting helpers ──────────────────────────────────────────────

export const canonicalJson = (value: unknown): string => {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "undefined";
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(record[k])}`).join(",")}}`;
};

export const defaultCallKey = (call: ToolCall): string =>
  `${call.name}:${canonicalJson(call.input)}`;

const normalizeErrorText = (text: string): string =>
  text
    .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?/g, "<ts>")
    .replace(/\b0x[0-9a-f]+\b/gi, "<hex>")
    .replace(/\b\d+\b/g, "<n>")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 400);

export const defaultErrorKey = (pairs: readonly BatchPair[]): string | null => {
  const failing = pairs.filter((p) => p.result.error === true);
  if (failing.length === 0) return null;
  return failing
    .map(({ call, result }) => {
      const body = result.content
        .filter(isText)
        .map((p) => p.text)
        .join("\n");
      return `${call.name}:${normalizeErrorText(body)}`;
    })
    .join("|");
};

const batchKeyOf = (
  calls: readonly ToolCall[],
  callKey: (call: ToolCall) => string,
): string => calls.map(callKey).join("\n");

/** Counts trailing identical entries in `history`. */
const trailingRepeatCount = (history: readonly string[]): number => {
  const last = history.at(-1);
  if (last === undefined) return 0;
  let count = 0;
  for (let i = history.length - 1; i >= 0 && history[i] === last; i--) {
    count++;
  }
  return count;
};

/**
 * Counts trailing full repetitions of a strict 2-turn alternation (`A, B, A, B...` with `A !== B`).
 * Returns 0 when fewer than 2 full cycles exist.
 */
const trailingTwoCycleCount = (history: readonly string[]): number => {
  if (history.length < 4) return 0;
  const b = history.at(-1)!;
  const a = history.at(-2)!;
  if (a === b) return 0;
  let cycles = 0;
  for (let i = history.length - 2; i >= 0; i -= 2) {
    if (history[i] === a && history[i + 1] === b) {
      cycles++;
    } else {
      break;
    }
  }
  return cycles >= 2 ? cycles : 0;
};

// ── Stateful tracker handle ──────────────────────────────────────────────────

export function createLoopTracker(opts: DoomLoopOptions = {}): LoopTracker {
  const repeatWarnAt = opts.repeatWarnAt ?? 3;
  const repeatBlockAt = opts.repeatBlockAt ?? 4;
  const cycleWarnAt = opts.cycleWarnAt ?? 2;
  const cycleBlockAt = opts.cycleBlockAt ?? 3;
  const errorStreakWarnAt = opts.errorStreakWarnAt ?? 3;
  const errorStreakBlockAt = opts.errorStreakBlockAt ?? 4;
  const maxHistory = opts.maxHistory ?? 20;
  const callKey = opts.callKey ?? defaultCallKey;
  const errorKey = opts.errorKey ?? defaultErrorKey;

  let callHistory: string[] = [];
  let lastErrorSig: string | null = null;
  let errorStreak = 0;
  let batches = 0;
  let warnings = 0;
  let blocked = false;
  let aborted = false;
  let lastVerdict: LoopVerdict = { kind: "ok" };

  const emit = (verdict: LoopVerdict): LoopVerdict => {
    lastVerdict = verdict;
    if (verdict.kind === "warn") warnings++;
    if (verdict.kind === "block") blocked = true;
    if (verdict.kind === "abort") aborted = true;
    if (verdict.kind !== "ok") opts.onVerdict?.(verdict);
    return verdict;
  };

  return {
    beforeBatch(calls) {
      if (calls.length === 0) return { kind: "ok" };
      if (blocked) {
        return emit({
          kind: "abort",
          loopKind: "post_block",
          reason: "model continued calling tools after doom-loop block",
        });
      }

      const key = batchKeyOf(calls, callKey);
      const candidate = [...callHistory, key];

      const repeats = trailingRepeatCount(candidate);
      if (repeats >= repeatBlockAt) {
        return emit({
          kind: "block",
          loopKind: "repeat",
          reason: `identical tool call batch repeated ${repeats} times`,
        });
      }

      const cycles = trailingTwoCycleCount(candidate);
      if (cycles >= cycleBlockAt) {
        return emit({
          kind: "block",
          loopKind: "cycle",
          reason: `oscillating 2-turn tool cycle repeated ${cycles} times`,
        });
      }

      return { kind: "ok" };
    },

    afterBatch(pairs) {
      if (pairs.length === 0) return { kind: "ok" };
      batches++;

      const key = batchKeyOf(
        pairs.map((p) => p.call),
        callKey,
      );
      callHistory.push(key);
      if (callHistory.length > maxHistory) {
        callHistory = callHistory.slice(-maxHistory);
      }

      const errSig = errorKey(pairs);
      if (errSig !== null) {
        errorStreak = errSig === lastErrorSig ? errorStreak + 1 : 1;
        lastErrorSig = errSig;
      } else {
        errorStreak = 0;
        lastErrorSig = null;
      }

      if (errorStreak >= errorStreakBlockAt) {
        return emit({
          kind: "block",
          loopKind: "error_streak",
          reason: `identical tool error repeated ${errorStreak} turns in a row`,
        });
      }

      const repeats = trailingRepeatCount(callHistory);
      if (repeats >= repeatWarnAt) {
        return emit({
          kind: "warn",
          loopKind: "repeat",
          reason: `identical tool call batch repeated ${repeats} times`,
        });
      }

      const cycles = trailingTwoCycleCount(callHistory);
      if (cycles >= cycleWarnAt) {
        return emit({
          kind: "warn",
          loopKind: "cycle",
          reason: `oscillating 2-turn tool cycle detected (${cycles} repetitions)`,
        });
      }

      if (errorStreak >= errorStreakWarnAt) {
        return emit({
          kind: "warn",
          loopKind: "error_streak",
          reason: `identical tool error repeated ${errorStreak} turns in a row`,
        });
      }

      lastVerdict = { kind: "ok" };
      return lastVerdict;
    },

    stats: () => ({ batches, warnings, blocked, aborted, lastVerdict }),

    reset() {
      callHistory = [];
      lastErrorSig = null;
      errorStreak = 0;
      batches = 0;
      warnings = 0;
      blocked = false;
      aborted = false;
      lastVerdict = { kind: "ok" };
    },
  };
}

// ── Execute -> Execute combinator ────────────────────────────────────────────

/**
 * Wraps an `Execute` dispatcher with two-stage doom-loop detection:
 * - `warn`: appends a steering footer to the batch's final `ToolResult`
 * - `block`: refuses further tool execution (or marks the final result terminal)
 *   so the model gets one text-only wrap-up turn
 * - `abort`: throws `DoomLoopError` immediately
 */
export const withDoomLoop =
  (tracker: LoopTracker) =>
  (inner: Execute): Execute =>
  async function* (calls, signal) {
    const pre = tracker.beforeBatch(calls);
    if (pre.kind === "abort") {
      throw new DoomLoopError(pre.loopKind, pre.reason);
    }
    if (pre.kind === "block") {
      const msg = `[harness] execution blocked (${pre.reason}). Do not call any more tools; summarize current state and what is blocking progress.`;
      for (const call of calls) {
        yield toolFailure(call, new Error(msg));
      }
      return;
    }

    const byId = new Map(calls.map((c) => [c.id, c]));
    const pairs: BatchPair[] = [];
    let pending: ToolResult | undefined;

    for await (const result of inner(calls, signal)) {
      const call = byId.get(result.id);
      if (call) pairs.push({ call, result });
      if (pending) yield pending;
      pending = result;
    }

    if (pairs.length === 0) {
      if (pending) yield pending;
      return;
    }

    const post = tracker.afterBatch(pairs);
    if (post.kind === "abort") {
      throw new DoomLoopError(post.loopKind, post.reason);
    }

    if (!pending) return;

    if (post.kind === "block") {
      yield appendFooter(
        pending,
        `[harness] doom loop detected (${post.reason}). Do not call any more tools; summarize current state and what is blocking progress.`,
      );
      return;
    }

    if (post.kind === "warn") {
      yield appendFooter(
        pending,
        `[harness] loop warning (${post.reason}) — try a materially different approach or stop and explain what is blocked.`,
      );
      return;
    }

    yield pending;
  };
