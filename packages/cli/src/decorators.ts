// CLI-specific harness notices, defaults, metering decorator, and composed
// `resilient()` / `resilientWithFallbacks()` / `capped()` presets over
// `@ai-patterns/resilience`, `@ai-patterns/fallback`, and `@ai-patterns/agent-loop`.

import {
  isEnd,
  isSchemaError,
  type AnyMessage,
  type Part,
  type Provider,
  type Takes,
} from "@ai-patterns/conversation";
import { capped as baseCapped } from "@ai-patterns/agent-loop";
import type { Meter, Price } from "@ai-patterns/catalog";
import { fallback } from "@ai-patterns/fallback";
import {
  isTransientError,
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
      readonly type: "model_fallback";
      readonly from: string;
      readonly to: string;
      readonly error: unknown;
    }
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

const FAILOVER_CLIENT_STATUSES = new Set([401, 402, 403, 404]);
const FAILOVER_NETWORK_CODES = new Set([
  "ECONNRESET",
  "ETIMEDOUT",
  "ECONNREFUSED",
  "ENOTFOUND",
  "EAI_AGAIN",
  "EPIPE",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_SOCKET",
]);

/**
 * True when a pre-chunk error should trigger failover to the next configured
 * `--fallback` model:
 * - Transient / outage errors (`429`, `5xx`, network/timeouts via `isTransientError`)
 * - Provider auth, billing, permission, and missing-model errors (`401`, `402`, `403`, `404`)
 *
 * Explicitly returns `false` for `AbortError`, `SchemaError`, `TypeError`, and
 * HTTP `400` (`invalid_request_error` / `INVALID_ARGUMENT`) so corrupt-transcript
 * rollback (`withRollback`) and non-portable `--schema` errors fail fast instead
 * of silently routing around client-side bugs.
 */
export const isFailoverError = (err: unknown): boolean => {
  if (err == null) return false;
  if (isSchemaError(err) || err instanceof TypeError) return false;
  const e = err as {
    name?: unknown;
    status?: unknown;
    statusCode?: unknown;
    code?: unknown;
    message?: unknown;
    cause?: { code?: unknown } | undefined;
  };
  if (e.name === "AbortError") return false;

  const status =
    typeof e.status === "number"
      ? e.status
      : typeof e.statusCode === "number"
        ? e.statusCode
        : undefined;
  if (status !== undefined) {
    if (status === 400) return false;
    if (FAILOVER_CLIENT_STATUSES.has(status)) return true;
    return status === 408 || status === 429 || (status >= 500 && status < 600);
  }

  const code =
    typeof e.code === "string"
      ? e.code
      : typeof e.cause?.code === "string"
        ? e.cause.code
        : undefined;
  if (code !== undefined && FAILOVER_NETWORK_CODES.has(code)) {
    return true;
  }

  const msg = String(e.message ?? "");
  if (/\b400\b|invalid_request_error|INVALID_ARGUMENT/i.test(msg)) {
    return false;
  }
  if (isTransientError(err)) return true;
  return /\b(?:401|402|403|404)\b|authentication_error|permission_error|not_found_error|insufficient_quota/i.test(
    msg,
  );
};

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

export type FailoverCandidate = {
  readonly id: string;
  readonly model: Provider<AnyMessage, Part>;
  readonly price: Price;
};

export type ResilientFallbackOptions = ResilientOptions & {
  readonly isFailover?: (err: unknown) => boolean;
  readonly onCandidateServed?: (candidate: FailoverCandidate) => void;
};

/**
 * Composes per-candidate transient/empty retries with `@ai-patterns/fallback`'s
 * `fallback()`, pre-chunk error gating (`isFailoverError`), `model_fallback`
 * notices, per-candidate usage metering, HTTP 400 transcript rollback
 * (`withRollback`), and logical `turn_start` notifications.
 */
export const resilientWithFallbacks = (
  getCandidates: () => readonly FailoverCandidate[],
  session: DiskSession,
  meter: Meter,
  onNotice?: NoticeSink,
  opts: ResilientFallbackOptions = {},
): Provider<AnyMessage, Part> => {
  const maxTransientRetries =
    opts.maxTransientRetries ?? DEFAULT_MAX_TRANSIENT_RETRIES;
  const transientBaseDelayMs =
    opts.transientBaseDelayMs ?? DEFAULT_TRANSIENT_BASE_DELAY_MS;
  const maxEmptyRetries = opts.maxEmptyRetries ?? DEFAULT_MAX_EMPTY_RETRIES;
  const checkFailover = opts.isFailover ?? isFailoverError;

  const prepareCandidate = (
    candidate: FailoverCandidate,
  ): Provider<AnyMessage, Part> =>
    pipe(
      candidate.model,
      retryTransient({
        maxRetries: maxTransientRetries,
        baseDelayMs: transientBaseDelayMs,
        ...(onNotice !== undefined && {
          onRetry: ({ attempt, max, error }) =>
            onNotice({ type: "retry_transient", attempt, max, error }),
        }),
      }),
      retryEmpty({
        maxRetries: maxEmptyRetries,
        onDiscard: (end) => {
          if (end.usage) {
            meter.setPrice(candidate.price);
            meter.record(end.usage, false);
          }
        },
        ...(onNotice !== undefined && {
          onRetry: ({ attempt, max }) =>
            onNotice({ type: "retry_empty", attempt, max }),
        }),
      }),
    );

  const failoverTurn: Provider<AnyMessage, Part> = async function* (request) {
    const candidates = getCandidates();
    if (candidates.length === 0) {
      throw new Error(
        "No model configured. Pass --model, set AI_PATTERNS_MODEL, or configure provider credentials via environment variables, ./.env, or models.json.",
      );
    }

    let nonFailoverError: { readonly err: unknown } | undefined;

    const leg = (idx: number): Provider<AnyMessage, Part> =>
      async function* (req) {
        if (nonFailoverError !== undefined) {
          throw nonFailoverError.err;
        }
        const candidate = candidates[idx]!;
        let said = false;
        try {
          for await (const chunk of prepareCandidate(candidate)(req)) {
            if (!said) {
              said = true;
              opts.onCandidateServed?.(candidate);
            }
            if (isEnd(chunk)) {
              meter.setPrice(candidate.price);
              meter.record(chunk.usage, true);
            }
            yield chunk;
          }
        } catch (err) {
          if (
            !said &&
            !req.signal?.aborted &&
            idx + 1 < candidates.length
          ) {
            if (!checkFailover(err)) {
              nonFailoverError = { err };
              throw err;
            }
            const next = candidates[idx + 1]!;
            onNotice?.({
              type: "model_fallback",
              from: candidate.id,
              to: next.id,
              error: err,
            });
          }
          throw err;
        }
      };

    let chain = leg(candidates.length - 1);
    for (let i = candidates.length - 2; i >= 0; i--) {
      chain = fallback(leg(i), chain);
    }
    yield* chain(request);
  };

  const withTurnRollback = withRollback(session)(failoverTurn);

  return async function* (request) {
    onNotice?.({ type: "turn_start", turn: meter.stats().turn + 1 });
    yield* withTurnRollback(request);
  };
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
