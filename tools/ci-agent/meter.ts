// Spend/turn meter and `Provider -> Provider` resilience & budget combinators
// for `ci-agent`, built on `@ai-patterns/catalog`, `@ai-patterns/resilience`,
// and `@ai-patterns/agent-loop`.

import { isEnd, type Part, type Takes } from "@ai-patterns/conversation";
import { capped as baseCapped } from "@ai-patterns/agent-loop";
import {
  EMPTY_SPENT,
  ZERO_PRICE,
  addUsage,
  createMeter as createBaseMeter,
  type Meter,
  type MeterStats,
  type Price,
  type Spent,
} from "@ai-patterns/catalog";
import {
  isTransientError,
  pipe,
  retryTransient as baseRetryTransient,
} from "@ai-patterns/resilience";

export {
  EMPTY_SPENT,
  ZERO_PRICE,
  addUsage,
  isTransientError,
  pipe,
  type Meter,
  type MeterStats,
  type Price,
  type Spent,
};

/** Approximate pricing ($/1M tokens) for Gemini defaults used by `ci-agent`. */
export const GEMINI_PRICES: Record<string, Price> = {
  "gemini-4-carbon": { input: 2, cached: 0.2, caching: 2, output: 12 },
  "gemini-4-hydrogen": { input: 0.3, cached: 0.03, caching: 0.3, output: 1.5 },
};

export const priceForModel = (model: string): Price =>
  GEMINI_PRICES[model] ?? GEMINI_PRICES["gemini-4-carbon"]!;

const formatCiMeter = (s: MeterStats): string =>
  `turns=${s.turn} context=${s.context} ` +
  `in=${s.in} (cached=${s.cached}) out=${s.out} ` +
  `cost=$${s.dollars.toFixed(3)} elapsed=${(s.elapsedMs / 1000).toFixed(1)}s`;

export const createMeter = (
  price: Price = ZERO_PRICE,
  now: () => number = Date.now,
): Meter => createBaseMeter(price, { format: formatCiMeter, now });

export type BudgetLimitKind = "turns" | "dollars";

export class BudgetError extends Error {
  readonly kind: BudgetLimitKind;
  readonly limit: number;

  constructor(kind: BudgetLimitKind, limit: number) {
    super(
      kind === "turns"
        ? `maxTurns (${limit}) reached`
        : `maxDollars ($${limit}) reached`,
    );
    this.name = "BudgetError";
    this.kind = kind;
    this.limit = limit;
  }
}

/** Retries pre-stream transient HTTP 429 / 5xx / network errors with exponential backoff. */
export const retryTransient = (maxRetries = 3, baseDelayMs = 1_000) =>
  baseRetryTransient({ maxRetries, baseDelayMs });

/** Records accepted `End.usage` on `meter` (`Provider -> Provider`). */
export const withMeter =
  (meter: Meter) =>
  <R, Out extends Part>(model: Takes<R, Out>): Takes<R, Out> =>
  async function* (request) {
    for await (const chunk of model(request)) {
      if (isEnd(chunk)) {
        meter.record(chunk.usage, true);
      }
      yield chunk;
    }
  };

/**
 * Enforces `maxTurns` and `maxDollars` on an agent `Provider`.
 * Built directly on `@ai-patterns/agent-loop`'s generic `capped(checkBudget)`.
 */
export const capped = (
  meter: Meter,
  limits: { readonly maxTurns: number; readonly maxDollars: number },
) =>
  baseCapped((turn) => {
    if (turn >= limits.maxTurns) {
      throw new BudgetError("turns", limits.maxTurns);
    }
    if (meter.stats().dollars >= limits.maxDollars) {
      throw new BudgetError("dollars", limits.maxDollars);
    }
  });
