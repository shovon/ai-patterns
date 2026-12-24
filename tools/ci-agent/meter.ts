// Spend/turn meter and `Provider -> Provider` resilience & budget combinators
// (`retryTransient`, `withMeter`, `capped`, `pipe`).

import {
  isEnd,
  isToolCall,
  type Part,
  type Takes,
  type Usage,
} from "@ai-patterns/conversation";

export type Price = {
  /** Dollars per 1M tokens. */
  readonly input: number;
  readonly cached: number;
  readonly caching: number;
  readonly output: number;
};

export type Spent = {
  readonly turn: number;
  readonly context: number;
  readonly in: number;
  readonly cached: number;
  readonly out: number;
  readonly dollars: number;
};

export type MeterStats = Spent & { readonly elapsedMs: number };

export const ZERO_PRICE: Price = { input: 0, cached: 0, caching: 0, output: 0 };

/** Approximate pricing ($/1M tokens) for Gemini defaults used by `ci-agent`. */
export const GEMINI_PRICES: Record<string, Price> = {
  "gemini-4-carbon": { input: 2, cached: 0.2, caching: 2, output: 12 },
  "gemini-4-hydrogen": { input: 0.3, cached: 0.03, caching: 0.3, output: 1.5 },
};

export const priceForModel = (model: string): Price =>
  GEMINI_PRICES[model] ?? GEMINI_PRICES["gemini-4-carbon"];

export const EMPTY_SPENT: Spent = {
  turn: 0,
  context: 0,
  in: 0,
  cached: 0,
  out: 0,
  dollars: 0,
};

export const addUsage = (
  spent: Spent,
  usage: Usage | undefined,
  price: Price,
  countTurn = true,
): Spent => {
  const {
    input = 0,
    output = 0,
    cacheRead = 0,
    cacheWrite = 0,
  } = usage ?? {};
  const fresh = Math.max(0, input - cacheRead - cacheWrite);
  const turnDollars =
    (fresh * price.input +
      cacheRead * price.cached +
      cacheWrite * price.caching +
      output * price.output) /
    1e6;
  return {
    turn: countTurn ? spent.turn + 1 : spent.turn,
    context: input || spent.context,
    in: spent.in + input,
    cached: spent.cached + cacheRead,
    out: spent.out + output,
    dollars: spent.dollars + turnDollars,
  };
};

export type Meter = {
  readonly stats: () => MeterStats;
  readonly line: () => string;
  readonly record: (usage: Usage | undefined, countTurn?: boolean) => void;
  readonly reset: () => void;
};

export const createMeter = (
  price: Price = ZERO_PRICE,
  now: () => number = Date.now,
): Meter => {
  let began = now();
  let spent: Spent = EMPTY_SPENT;

  const stats = (): MeterStats => ({ ...spent, elapsedMs: now() - began });
  const line = () => {
    const s = stats();
    return (
      `turns=${s.turn} context=${s.context} ` +
      `in=${s.in} (cached=${s.cached}) out=${s.out} ` +
      `cost=$${s.dollars.toFixed(3)} elapsed=${(s.elapsedMs / 1000).toFixed(1)}s`
    );
  };

  return {
    stats,
    line,
    record(usage, countTurn = true) {
      spent = addUsage(spent, usage, price, countTurn);
    },
    reset() {
      began = now();
      spent = EMPTY_SPENT;
    },
  };
};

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

export const pipe = <T,>(
  initial: T,
  ...fns: ReadonlyArray<(value: T) => T>
): T => fns.reduce((acc, fn) => fn(acc), initial);

export const isTransientError = (err: unknown): boolean => {
  const e = err as {
    status?: number;
    statusCode?: number;
    message?: string;
  } | null;
  const status = e?.status ?? e?.statusCode;
  if (
    status === 429 ||
    (typeof status === "number" && status >= 500 && status < 600)
  ) {
    return true;
  }
  const msg = String(e?.message ?? "");
  return /rate.?limit|overloaded|UNAVAILABLE|RESOURCE_EXHAUSTED|ECONNRESET|ETIMEDOUT|fetch failed|502|503|504/i.test(
    msg,
  );
};

const sleep = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new DOMException("Aborted", "AbortError"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });

/** Retries pre-stream transient HTTP 429 / 5xx / network errors with exponential backoff. */
export const retryTransient =
  (maxRetries = 3, baseDelayMs = 1_000) =>
  <R extends { signal?: AbortSignal }, Out extends Part>(
    model: Takes<R, Out>,
  ): Takes<R, Out> =>
  async function* (request) {
    for (let attempt = 0; ; attempt++) {
      let yielded = false;
      try {
        for await (const chunk of model(request)) {
          yielded = true;
          yield chunk;
        }
        return;
      } catch (err) {
        if (
          yielded ||
          request.signal?.aborted ||
          attempt >= maxRetries ||
          !isTransientError(err)
        ) {
          throw err;
        }
        await sleep(baseDelayMs * 2 ** attempt, request.signal);
      }
    }
  };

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
 * A final answer on turn `maxTurns` with no tool calls (or `pause`) succeeds cleanly.
 */
export const capped =
  (
    meter: Meter,
    limits: { readonly maxTurns: number; readonly maxDollars: number },
  ) =>
  <R, Out extends Part>(agent: Takes<R, Out>): Takes<R, Out> =>
  async function* (request) {
    let turns = 0;
    let turnHadToolCalls = false;

    for await (const chunk of agent(request)) {
      if (isToolCall(chunk)) turnHadToolCalls = true;
      yield chunk;
      if (isEnd(chunk)) {
        turns++;
        const willContinue = turnHadToolCalls || chunk.reason === "pause";
        turnHadToolCalls = false;
        if (willContinue) {
          if (turns >= limits.maxTurns) {
            throw new BudgetError("turns", limits.maxTurns);
          }
          if (meter.stats().dollars >= limits.maxDollars) {
            throw new BudgetError("dollars", limits.maxDollars);
          }
        }
      }
    }
  };
