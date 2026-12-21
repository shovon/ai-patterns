// A provider that tells a function of yours what happens to it. The site's
// page "Tracing" shows this file from its import to the end of `traced`, for
// a reader to copy and change.

// #region traced
import type { End, Part } from "@ai-patterns/conversation";

/**
 * One thing that happened to a provider. It is asked once, gives its chunks,
 * and ends in one of three ways: it was read to its end, it failed, or
 * whoever was reading left.
 */
export type Seen<R, Out extends Part, E extends End = End> =
  | { type: "asked"; request: R }
  | { type: "chunk"; chunk: Out | E }
  | { type: "finished" }
  | { type: "failed"; error: unknown }
  | { type: "left" };

/** `provider`, with all that happens to it handed to `see` as it happens. */
export const traced =
  <R, C extends Part>(
    provider: (request: R) => AsyncIterable<C>,
    see: (seen: Seen<R, C, never>) => void,
  ): ((request: R) => AsyncIterable<C>) =>
  async function* (request) {
    see({ type: "asked", request });
    // Leaving is the one way to end that runs no line of this function.
    let ended: Seen<R, C, never> = { type: "left" };
    try {
      for await (const chunk of provider(request)) {
        see({ type: "chunk", chunk });
        yield chunk;
      }
      ended = { type: "finished" };
    } catch (error) {
      ended = { type: "failed", error };
      throw error;
    } finally {
      see(ended);
    }
  };
// #endregion traced
