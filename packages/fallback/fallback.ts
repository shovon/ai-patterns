// Automatic failover to a second provider when the first fails before yielding.
//
// `fallback` is a function from two providers to one over
// `@ai-patterns/conversation`'s types alone, and keeps no state between calls.
// The site's page "Fallbacks" shows this function for a reader to copy and
// change.

// #region fallback
import type { Part } from "@ai-patterns/conversation";

/**
 * `first`, or `second` when `first` fails before it has said anything.
 *
 * The two need not be alike. What comes back takes a request that both take,
 * and gives the parts and end of either.
 */
export const fallback =
  <
    R1 extends { signal?: AbortSignal },
    R2,
    First extends Part,
    Second extends Part,
  >(
    first: (request: R1) => AsyncIterable<First>,
    second: (request: R2) => AsyncIterable<Second>,
  ): ((request: R1 & R2) => AsyncIterable<First | Second>) =>
  async function* (request) {
    let said = false;
    try {
      for await (const chunk of first(request)) {
        said = true;
        yield chunk;
      }
    } catch (error) {
      // What was already shown cannot be taken back, and neither can
      // a request you cancelled.
      if (said || request.signal?.aborted) throw error;
      yield* second(request);
    }
  };
// #endregion fallback
