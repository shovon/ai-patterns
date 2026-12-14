// Resource meter: pure pricing core behind a `Provider` usage counter and budget cap decorator.

// #region meter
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

export const createMeter = (
  price: Price,
  format: (stats: MeterStats) => string = defaultLine,
) => {
  const began = Date.now();
  let spent: Spent = EMPTY_SPENT;

  const stats = (): MeterStats => ({ ...spent, elapsedMs: Date.now() - began });
  const line = () => format(stats());

  return {
    stats,
    line,

    /** Provider decorator: folds `usage` on each End chunk without altering the stream. */
    counting: <R, Out extends Part>(provider: Takes<R, Out>): Takes<R, Out> =>
      async function* (request) {
        for await (const chunk of provider(request)) {
          if (isEnd(chunk)) spent = addUsage(spent, chunk.usage, price);
          yield chunk;
        }
      },
  };
};

/**
 * Outer Provider decorator: checks `checkBudget` after each End chunk that
 * requests more work (tool calls or `pause`), letting a final answer on the
 * last allowed turn finish cleanly.
 */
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
// #endregion meter
