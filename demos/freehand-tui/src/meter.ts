// Resource meter: pure pricing core behind a `Provider` usage counter (supports dynamic
// price updates when switching models mid-session) and outer budget cap decorator.

import {
  isEnd,
  isToolCall,
  type Part,
  type Takes,
  type Usage,
} from "@ai-patterns/conversation";

export type Price = {
  /** Dollars per 1M tokens. */
  input: number;
  cached: number;
  caching: number;
  output: number;
};

export type Spent = {
  turn: number;
  context: number;
  in: number;
  cached: number;
  out: number;
  dollars: number;
};

export type MeterStats = Spent & { elapsedMs: number };

export const EMPTY_SPENT: Spent = {
  turn: 0,
  context: 0,
  in: 0,
  cached: 0,
  out: 0,
  dollars: 0,
};

export const ZERO_PRICE: Price = { input: 0, cached: 0, caching: 0, output: 0 };

/** Pure functional core: folds one turn's normalized `Usage` into cumulative spend. */
export const addUsage = (
  spent: Spent,
  usage: Usage | undefined,
  price: Price,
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
    turn: spent.turn + 1,
    context: input,
    in: spent.in + input,
    cached: spent.cached + cacheRead,
    out: spent.out + output,
    dollars: spent.dollars + turnDollars,
  };
};

export const defaultLine = (s: MeterStats) =>
  `[harness] turn ${s.turn} | context ${s.context} tokens | ` +
  `total in ${s.in} (cached ${s.cached}) out ${s.out} | ` +
  `$${s.dollars.toFixed(2)} | ${(s.elapsedMs / 60_000).toFixed(1)} min elapsed`;

export type Meter = {
  stats: () => MeterStats;
  line: () => string;
  setPrice: (next: Price) => void;
  reset: () => void;
  counting: <R, Out extends Part>(provider: Takes<R, Out>) => Takes<R, Out>;
};

export const createMeter = (
  initialPrice: Price = ZERO_PRICE,
  format: (stats: MeterStats) => string = defaultLine,
): Meter => {
  let began = Date.now();
  let spent: Spent = EMPTY_SPENT;
  let price: Price = initialPrice;

  const stats = (): MeterStats => ({ ...spent, elapsedMs: Date.now() - began });
  const line = () => format(stats());

  return {
    stats,
    line,
    setPrice(next) {
      price = next;
    },
    reset() {
      began = Date.now();
      spent = EMPTY_SPENT;
    },
    counting: <R, Out extends Part>(provider: Takes<R, Out>): Takes<R, Out> =>
      async function* (request) {
        for await (const chunk of provider(request)) {
          if (isEnd(chunk)) spent = addUsage(spent, chunk.usage, price);
          yield chunk;
        }
      },
  };
};

export const capped =
  <R, Out extends Part>(
    provider: Takes<R, Out>,
    checkBudget: () => void,
  ): Takes<R, Out> =>
  async function* (request) {
    let hasCalls = false;
    for await (const chunk of provider(request)) {
      if (isToolCall(chunk)) hasCalls = true;
      yield chunk;
      if (isEnd(chunk)) {
        const more = hasCalls || chunk.reason === "pause";
        hasCalls = false;
        if (more) checkBudget();
      }
    }
  };
