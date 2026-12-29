// Pure usage-costing core and mutable session usage meter.
// Zero Node, filesystem, or provider SDK dependencies.

import type { Usage } from "@ai-patterns/conversation";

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
  readonly setPrice: (next: Price) => void;
  readonly reset: () => void;
  readonly record: (usage: Usage | undefined, countTurn?: boolean) => void;
};

export type CreateMeterOptions = {
  readonly format?: (stats: MeterStats) => string;
  readonly now?: () => number;
};

const fallbackLine = (s: MeterStats): string =>
  `turn ${s.turn} | context ${s.context} tokens | ` +
  `in ${s.in} (cached ${s.cached}) out ${s.out} | ` +
  `$${s.dollars.toFixed(2)} | ${(s.elapsedMs / 60_000).toFixed(1)} min`;

export const createMeter = (
  initialPrice: Price = ZERO_PRICE,
  options: CreateMeterOptions | ((stats: MeterStats) => string) = {},
): Meter => {
  const format =
    typeof options === "function" ? options : (options.format ?? fallbackLine);
  const now =
    typeof options === "function" ? Date.now : (options.now ?? Date.now);
  let began = now();
  let spent: Spent = EMPTY_SPENT;
  let price: Price = initialPrice;

  const stats = (): MeterStats => ({ ...spent, elapsedMs: now() - began });
  const line = () => format(stats());

  return {
    stats,
    line,
    setPrice(next) {
      price = next;
    },
    reset() {
      began = now();
      spent = EMPTY_SPENT;
    },
    record(usage, countTurn = true) {
      spent = addUsage(spent, usage, price, countTurn);
    },
  };
};
