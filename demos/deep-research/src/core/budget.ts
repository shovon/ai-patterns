// Leaf invariants for Deep Research trees (from the Nested Agents pattern):
// - GlobalBudget: shared call / token / dollar circuit breaker across all nested depths
// - answerFatalAware: rethrows fatal errors (BudgetExceededError, AbortError) instead of converting to toolFailure
// - failFastParallel: aborts sibling branches immediately on first fatal error without leaking promises

import {
  isEnd,
  type AnyMessage,
  type Part,
  type Provider,
  type Request,
} from "@ai-patterns/conversation";
import type { Answer, Execute } from "@ai-patterns/agent-loop";
import type { BudgetConfig, BudgetSnapshot } from "../shared/protocol.ts";

export class BudgetExceededError extends Error {
  readonly snapshot: BudgetSnapshot;
  constructor(message: string, snapshot: BudgetSnapshot) {
    super(message);
    this.name = "BudgetExceededError";
    this.snapshot = snapshot;
  }
}

export const isAbortError = (error: unknown): boolean =>
  error instanceof DOMException
    ? error.name === "AbortError"
    : error instanceof Error &&
      (error.name === "AbortError" ||
        error.name === "APIUserAbortError" ||
        error.message === "Aborted");

export const isFatalError = (error: unknown): boolean =>
  error instanceof BudgetExceededError || isAbortError(error);

export type ModelPricing = {
  readonly inputPerMillion: number;
  readonly outputPerMillion: number;
};

export type GlobalBudget = {
  readonly snapshot: () => BudgetSnapshot;
  readonly checkBeforeCall: () => void;
  readonly recordUsage: (
    inputTokens: number,
    outputTokens: number,
    pricing?: ModelPricing,
  ) => void;
  readonly wrap: <M extends AnyMessage, Out extends Part>(
    model: Provider<M, Out>,
    pricing?: ModelPricing,
  ) => Provider<M, Out>;
};

export const DEFAULT_BUDGET: Required<BudgetConfig> = {
  maxCalls: 40,
  maxTokens: 600_000,
  maxCostUsd: 2.5,
};

export function createGlobalBudget(
  config: BudgetConfig = {},
  onUpdate?: (snapshot: BudgetSnapshot) => void,
): GlobalBudget {
  const maxCalls = config.maxCalls ?? DEFAULT_BUDGET.maxCalls;
  const maxTokens = config.maxTokens ?? DEFAULT_BUDGET.maxTokens;
  const maxCostUsd = config.maxCostUsd ?? DEFAULT_BUDGET.maxCostUsd;

  let calls = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let estimatedCostUsd = 0;

  const snapshot = (): BudgetSnapshot => ({
    calls,
    maxCalls,
    inputTokens,
    outputTokens,
    totalTokens: inputTokens + outputTokens,
    maxTokens,
    estimatedCostUsd: Math.round(estimatedCostUsd * 100_000) / 100_000,
    maxCostUsd,
  });

  const checkBeforeCall = () => {
    const snap = snapshot();
    if (snap.calls >= maxCalls) {
      throw new BudgetExceededError(
        `Global model-call budget exceeded (${snap.calls}/${maxCalls} calls).`,
        snap,
      );
    }
    if (snap.totalTokens >= maxTokens) {
      throw new BudgetExceededError(
        `Global token budget exceeded (${snap.totalTokens}/${maxTokens} tokens).`,
        snap,
      );
    }
    if (snap.estimatedCostUsd >= maxCostUsd) {
      throw new BudgetExceededError(
        `Global spend budget exceeded ($${snap.estimatedCostUsd.toFixed(4)}/$${maxCostUsd.toFixed(2)}).`,
        snap,
      );
    }
  };

  const recordUsage = (
    input: number,
    output: number,
    pricing?: ModelPricing,
  ) => {
    inputTokens += Math.max(0, input);
    outputTokens += Math.max(0, output);
    if (pricing) {
      estimatedCostUsd +=
        (Math.max(0, input) / 1_000_000) * pricing.inputPerMillion +
        (Math.max(0, output) / 1_000_000) * pricing.outputPerMillion;
    }
    onUpdate?.(snapshot());
  };

  const wrap = <M extends AnyMessage, Out extends Part>(
    model: Provider<M, Out>,
    pricing?: ModelPricing,
  ): Provider<M, Out> =>
    async function* (request: Request<M>) {
      request.signal?.throwIfAborted();
      checkBeforeCall();
      calls += 1;
      onUpdate?.(snapshot());
      for await (const chunk of model(request)) {
        if (isEnd(chunk) && chunk.usage) {
          recordUsage(chunk.usage.input, chunk.usage.output, pricing);
        }
        yield chunk;
      }
    };

  return { snapshot, checkBeforeCall, recordUsage, wrap };
}

/**
 * Wraps an `Answer` callback so fatal harness errors (budget exceeded, abort)
 * propagate straight out instead of being converted into a model-readable `toolFailure`.
 */
export const answerFatalAware =
  (inner: Answer): Answer =>
  async (call, signal) => {
    signal?.throwIfAborted();
    try {
      return await inner(call, signal);
    } catch (error) {
      if (isFatalError(error) || signal?.aborted) throw error;
      throw error;
    }
  };

/**
 * Parallel tool-batch executor factory (`Execute`) that cancels sibling branches
 * immediately on the first fatal error and awaits settlement so zero zombie promises leak.
 */
export const failFastParallel =
  (answer: Answer): Execute =>
  async function* (calls, signal) {
    const batchAc = new AbortController();
    const combined = signal
      ? AbortSignal.any([signal, batchAc.signal])
      : batchAc.signal;
    let firstFatal: unknown;
    let hasFatal = false;

    const settled = await Promise.allSettled(
      calls.map(async (call) => {
        try {
          return await answer(call, combined);
        } catch (error) {
          if (!hasFatal) {
            hasFatal = true;
            firstFatal = error;
            batchAc.abort(error);
          }
          throw error;
        }
      }),
    );

    if (hasFatal) throw firstFatal;

    for (const item of settled) {
      if (item.status === "rejected") throw item.reason;
      if (item.value !== null) yield item.value;
    }
  };

/**
 * Utility for fanning out arbitrary async tasks with the same fail-fast sibling
 * cancellation guarantee used by `failFastParallel`.
 */
export async function failFastMap<T, R>(
  items: readonly T[],
  fn: (item: T, index: number, signal: AbortSignal) => Promise<R>,
  signal?: AbortSignal,
): Promise<R[]> {
  const batchAc = new AbortController();
  const combined = signal
    ? AbortSignal.any([signal, batchAc.signal])
    : batchAc.signal;
  let firstError: unknown;
  let failed = false;

  const settled = await Promise.allSettled(
    items.map(async (item, index) => {
      try {
        return await fn(item, index, combined);
      } catch (error) {
        if (!failed) {
          failed = true;
          firstError = error;
          batchAc.abort(error);
        }
        throw error;
      }
    }),
  );

  if (failed) throw firstError;

  return settled.map((item) => {
    if (item.status === "rejected") throw item.reason;
    return item.value;
  });
}
