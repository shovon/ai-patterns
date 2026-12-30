// Chapter 6: `[harness]` meter formatter and `Provider -> Provider` usage decorator
// built over `@ai-patterns/catalog`'s `Meter`.

// #region meter
import { isEnd, type Part, type Takes } from "@ai-patterns/conversation";
import type { Meter, MeterStats } from "@ai-patterns/catalog";

export const defaultLine = (s: MeterStats) =>
  `[harness] turn ${s.turn} | context ${s.context} tokens | ` +
  `total in ${s.in} (cached ${s.cached}) out ${s.out} | ` +
  `$${s.dollars.toFixed(2)} | ${(s.elapsedMs / 60_000).toFixed(1)} min elapsed`;

/**
 * Provider decorator: records accepted `End.usage` on `meter`.
 * Place outside `retryEmpty()` and `withRollback()` so discarded retries never
 * increment `stats().turn` (bill discarded tokens via `retryEmpty({ onDiscard })`).
 */
export const withMeter =
  (meter: Meter) =>
  <R, Out extends Part>(provider: Takes<R, Out>): Takes<R, Out> =>
  async function* (request) {
    for await (const chunk of provider(request)) {
      if (isEnd(chunk)) meter.record(chunk.usage, true);
      yield chunk;
    }
  };
// #endregion meter
