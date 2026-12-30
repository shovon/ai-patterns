// CLI-specific harness notices, defaults, metering decorator, and composed
// `resilient()` / `capped()` presets over `@ai-patterns/resilience` and `@ai-patterns/agent-loop`.

import {
  isEnd,
  type AnyMessage,
  type Part,
  type Provider,
  type Takes,
} from "@ai-patterns/conversation";
import { capped as baseCapped } from "@ai-patterns/agent-loop";
import type { Meter } from "@ai-patterns/catalog";
import {
  pipe,
  retryEmpty,
  retryTransient,
  withRollback,
} from "@ai-patterns/resilience";
import type { DiskSession } from "./session.ts";

export type HarnessNotice =
  | { readonly type: "turn_start"; readonly turn: number }
  | {
      readonly type: "retry_transient";
      readonly attempt: number;
      readonly max: number;
      readonly error: unknown;
    }
  | { readonly type: "retry_empty"; readonly attempt: number; readonly max: number }
  | {
      readonly type: "transcript_edited";
      readonly before: number;
      readonly after: number;
    }
  | { readonly type: "transcript_reverted"; readonly error: unknown }
  | { readonly type: "post_turn_error"; readonly message: string };

/** Single typed telemetry callback for non-tool harness events (mirrors `traced()`). */
export type NoticeSink = (notice: HarnessNotice) => void;

export const DEFAULT_MAX_TURNS = 40;
export const DEFAULT_MAX_DOLLARS = 20;
export const DEFAULT_MAX_TRANSIENT_RETRIES = 2;
export const DEFAULT_TRANSIENT_BASE_DELAY_MS = 1000;
export const DEFAULT_MAX_EMPTY_RETRIES = 2;

export class TurnLimitError extends Error {
  constructor(limit: number) {
    super(`maxTurns (${limit}) reached`);
    this.name = "TurnLimitError";
  }
}

export class HookStopError extends Error {
  constructor(reason?: string) {
    const trimmed = reason?.trim();
    super(trimmed && trimmed.length > 0 ? trimmed : "stopped by --post-turn hook");
    this.name = "HookStopError";
  }
}

/**
 * Emits one `turn_start` notice per logical model turn (outside retries/rollbacks)
 * and records accepted `End.usage` on `meter`.
 */
export const withMeter =
  (meter: Meter, onNotice?: NoticeSink) =>
  <R, Out extends Part>(model: Takes<R, Out>): Takes<R, Out> =>
  async function* (request) {
    onNotice?.({ type: "turn_start", turn: meter.stats().turn + 1 });
    for await (const chunk of model(request)) {
      if (isEnd(chunk)) {
        meter.record(chunk.usage, true);
      }
      yield chunk;
    }
  };

export type ResilientOptions = {
  readonly maxTransientRetries?: number;
  readonly transientBaseDelayMs?: number;
  readonly maxEmptyRetries?: number;
};

/**
 * Composes the standard CLI resilient model pipeline (`Provider -> Provider`):
 * transient backoff -> empty-reply retry (with discarded-token billing) ->
 * HTTP 400 transcript rollback -> logical turn metering & `turn_start` notice.
 */
export const resilient = (
  model: Provider<AnyMessage, Part>,
  session: DiskSession,
  meter: Meter,
  onNotice?: NoticeSink,
  opts: ResilientOptions = {},
): Provider<AnyMessage, Part> =>
  pipe(
    model,
    retryTransient({
      maxRetries: opts.maxTransientRetries ?? DEFAULT_MAX_TRANSIENT_RETRIES,
      baseDelayMs: opts.transientBaseDelayMs ?? DEFAULT_TRANSIENT_BASE_DELAY_MS,
      ...(onNotice !== undefined && {
        onRetry: ({ attempt, max, error }) =>
          onNotice({ type: "retry_transient", attempt, max, error }),
      }),
    }),
    retryEmpty({
      maxRetries: opts.maxEmptyRetries ?? DEFAULT_MAX_EMPTY_RETRIES,
      onDiscard: (end) => {
        if (end.usage) meter.record(end.usage, false);
      },
      ...(onNotice !== undefined && {
        onRetry: ({ attempt, max }) =>
          onNotice({ type: "retry_empty", attempt, max }),
      }),
    }),
    withRollback(session),
    withMeter(meter, onNotice),
  );

/**
 * Enforces per-prompt `maxTurns` and cumulative session `maxDollars` on an agent `Provider`.
 * Built directly on `@ai-patterns/agent-loop`'s generic `capped(checkBudget)`.
 */
export const capped = (
  meter: Meter,
  limits: { readonly maxTurns?: number; readonly maxDollars?: number } = {},
) => {
  const maxTurns = limits.maxTurns ?? DEFAULT_MAX_TURNS;
  const maxDollars = limits.maxDollars ?? DEFAULT_MAX_DOLLARS;
  return baseCapped((turn) => {
    if (turn >= maxTurns) {
      throw new TurnLimitError(maxTurns);
    }
    if (meter.stats().dollars >= maxDollars) {
      throw new Error(`maxDollars ($${maxDollars}) reached`);
    }
  });
};
