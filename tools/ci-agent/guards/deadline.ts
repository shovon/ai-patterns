// Graceful wall-clock deadline guard: clock-based handle + `Execute -> Execute` shell.
// Enters wind-down before the hard CI job timeout so the model gets one final text-only
// turn to report progress instead of being SIGKILLed mid-tool-call.

import { toolFailure, type ToolResult } from "@ai-patterns/conversation";
import type { Execute } from "@ai-patterns/agent-loop";
import { appendFooter } from "./footer.ts";

export class DeadlineExceededError extends Error {
  readonly elapsedMs: number;
  readonly budgetMs: number;

  constructor(elapsedMs: number, budgetMs: number, detail?: string) {
    super(
      detail ??
        `deadline exceeded (${Math.round(elapsedMs / 1000)}s / ${Math.round(budgetMs / 1000)}s budget)`,
    );
    this.name = "DeadlineExceededError";
    this.elapsedMs = elapsedMs;
    this.budgetMs = budgetMs;
  }
}

export type DeadlinePhase = "active" | "wind_down" | "expired";

export type DeadlineOptions = {
  /** Total wall-clock budget in milliseconds (e.g. 12 * 60_000 inside a 15-min CI job). */
  readonly budgetMs: number;
  /**
   * Final window before `budgetMs` during which new tool calls are blocked so the model
   * can emit a final summary turn. Default: min(2 min, 20% of budgetMs).
   */
  readonly windDownMs?: number;
  /** Injectable clock for deterministic tests. Default: `Date.now`. */
  readonly now?: () => number;
  /** Optional telemetry hook when entering wind-down or expiring. */
  readonly onPhase?: (phase: Exclude<DeadlinePhase, "active">, remainingMs: number) => void;
};

export type DeadlineStats = {
  readonly phase: DeadlinePhase;
  readonly elapsedMs: number;
  readonly remainingMs: number;
  readonly budgetMs: number;
  readonly windDownMs: number;
  readonly windDownNotified: boolean;
  readonly blocked: boolean;
};

export type Deadline = {
  readonly remainingMs: () => number;
  readonly elapsedMs: () => number;
  readonly phase: () => DeadlinePhase;
  readonly stats: () => DeadlineStats;
  /** Marks that the model has been told to wind down; subsequent tool calls will block or throw. */
  readonly markWindDownNotified: () => void;
  /** Marks that a batch was refused due to wind-down; any further tool call throws. */
  readonly markBlocked: () => void;
  readonly reset: () => void;
};

export function createDeadline(opts: DeadlineOptions): Deadline {
  const { budgetMs } = opts;
  if (!(budgetMs > 0)) {
    throw new RangeError(`budgetMs must be > 0, got ${budgetMs}`);
  }
  const windDownMs =
    opts.windDownMs ?? Math.min(120_000, Math.floor(budgetMs * 0.2));
  if (windDownMs < 0 || windDownMs >= budgetMs) {
    throw new RangeError(
      `windDownMs (${windDownMs}) must be >= 0 and < budgetMs (${budgetMs})`,
    );
  }
  const now = opts.now ?? Date.now;

  let startedAt = now();
  let windDownNotified = false;
  let blocked = false;
  let emittedWindDown = false;
  let emittedExpired = false;

  const elapsedMs = () => Math.max(0, now() - startedAt);
  const remainingMs = () => budgetMs - elapsedMs();

  const phase = (): DeadlinePhase => {
    const rem = remainingMs();
    if (rem <= 0) {
      if (!emittedExpired) {
        emittedExpired = true;
        opts.onPhase?.("expired", rem);
      }
      return "expired";
    }
    if (rem <= windDownMs) {
      if (!emittedWindDown) {
        emittedWindDown = true;
        opts.onPhase?.("wind_down", rem);
      }
      return "wind_down";
    }
    return "active";
  };

  return {
    remainingMs,
    elapsedMs,
    phase,
    stats: () => ({
      phase: phase(),
      elapsedMs: elapsedMs(),
      remainingMs: remainingMs(),
      budgetMs,
      windDownMs,
      windDownNotified,
      blocked,
    }),
    markWindDownNotified() {
      windDownNotified = true;
    },
    markBlocked() {
      windDownNotified = true;
      blocked = true;
    },
    reset() {
      startedAt = now();
      windDownNotified = false;
      blocked = false;
      emittedWindDown = false;
      emittedExpired = false;
    },
  };
}

/**
 * `Execute -> Execute` combinator enforcing graceful deadline wind-down:
 * - While `active`: runs `inner`. If the tool finishes after entering `wind_down`,
 *   attaches a wrap-up footer to the final `ToolResult` so the model can finish cleanly.
 * - On entering `wind_down` before a batch: refuses execution once with `toolFailure`
 *   to grant one text-only wrap-up turn.
 * - On `expired` or if the model keeps calling tools after being blocked: throws `DeadlineExceededError`.
 */
export const withDeadline =
  (deadline: Deadline) =>
  (inner: Execute): Execute =>
  async function* (calls, signal) {
    if (calls.length === 0) return;

    const current = deadline.phase();
    const s = deadline.stats();

    if (current === "expired" || s.blocked) {
      throw new DeadlineExceededError(
        s.elapsedMs,
        s.budgetMs,
        s.blocked
          ? "model continued calling tools after deadline wind-down block"
          : undefined,
      );
    }

    if (current === "wind_down") {
      deadline.markBlocked();
      const secs = Math.max(1, Math.ceil(s.remainingMs / 1000));
      const msg = `[harness] time budget nearly exhausted (~${secs}s remaining). Do not call any more tools; write a concise final summary of progress, checks, and remaining blockers.`;
      for (const call of calls) {
        yield toolFailure(call, new Error(msg));
      }
      return;
    }

    let pending: ToolResult | undefined;
    for await (const result of inner(calls, signal)) {
      if (pending) yield pending;
      pending = result;
    }

    if (!pending) return;

    const after = deadline.phase();
    const afterStats = deadline.stats();
    if (after === "expired") {
      throw new DeadlineExceededError(afterStats.elapsedMs, afterStats.budgetMs);
    }
    if (after === "wind_down" && !afterStats.windDownNotified) {
      deadline.markWindDownNotified();
      const secs = Math.max(1, Math.ceil(afterStats.remainingMs / 1000));
      yield appendFooter(
        pending,
        `[harness] time budget nearly exhausted (~${secs}s remaining). Stop calling tools and write your concise final summary now.`,
      );
      return;
    }

    yield pending;
  };
