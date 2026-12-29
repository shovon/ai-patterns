// The loop of an agent, as a function from a provider to a provider. The
// site's page "Custom Agent Loop" embeds this file from its first import to
// the end of `loop`, for a reader to copy and modify.

// #region loop
import {
  append,
  isEnd,
  isToolCall,
  pendingToolCalls,
  type AnyMessage,
  type Part,
  type Takes,
  type ToolCall,
  type ToolResult,
} from "@ai-patterns/conversation";

/** The result of a call, or `null` when the call is not owned by this loop. */
export type Answer = (
  call: ToolCall,
  signal?: AbortSignal,
) => Promise<ToolResult | null> | ToolResult | null;

/**
 * Executes a batch of tool calls and yields each completed `ToolResult`.
 *
 * Higher-order `(answer: Answer) => Execute` wrappers are contravariant
 * (syntactic outer wrappers run *after* syntactic inner wrappers). Keep
 * `Execute` decorators to at most one wrapper; publish tool progress and
 * approval states out-of-band via keyed `call.id` handles or use an imperative
 * turn loop when multiple ordered steps are needed.
 */
export type Execute<R extends LoopRequest = LoopRequest> = (
  calls: readonly ToolCall[],
  signal?: AbortSignal,
  request?: R,
) => AsyncIterable<ToolResult>;

/** Minimum request shape required by `loop()` and `loopWith()`. */
export type LoopRequest = {
  messages: readonly AnyMessage[];
  signal?: AbortSignal;
};

/**
 * Runs all calls concurrently and yields results in call order once the batch
 * settles. On the first thrown error, aborts all sibling calls via a per-batch
 * `AbortController` and awaits their teardown (`Promise.allSettled`) before
 * rethrowing.
 */
export const parallel =
  (answer: Answer): Execute =>
  async function* (calls, signal) {
    if (calls.length === 0) return;
    if (calls.length === 1) {
      const res = await answer(calls[0]!, signal);
      if (res !== null) yield res;
      return;
    }

    const batchAc = new AbortController();
    const onParentAbort = () => batchAc.abort(signal?.reason);
    if (signal) {
      if (signal.aborted) batchAc.abort(signal.reason);
      else signal.addEventListener("abort", onParentAbort, { once: true });
    }
    const promises = calls.map((call) =>
      Promise.resolve().then(() => answer(call, batchAc.signal)),
    );

    try {
      const answered = await Promise.all(promises);
      for (const res of answered) {
        if (res !== null) yield res;
      }
    } catch (err) {
      batchAc.abort(err);
      await Promise.allSettled(promises);
      throw err;
    } finally {
      signal?.removeEventListener("abort", onParentAbort);
    }
  };

/** Runs calls one at a time, yielding each `ToolResult` as soon as it finishes. */
export const sequential =
  (answer: Answer): Execute =>
  async function* (calls, signal) {
    for (const call of calls) {
      const res = await answer(call, signal);
      if (res !== null) yield res;
    }
  };

const isPaused = (message: AnyMessage | undefined) =>
  message?.from === "model" && message.end === "pause";

/** Invokes `model` repeatedly until no pending tool calls owned by `answer` remain. */
export const loop = <R extends LoopRequest, C extends Part>(
  model: (request: R) => AsyncIterable<C>,
  answer: Answer,
  dispatch: (answer: Answer) => Execute<R> = parallel,
): ((request: R) => AsyncIterable<C | ToolResult>) => {
  const execute = dispatch(answer);
  return async function* (request) {
    const { signal } = request;
    let messages = request.messages;
    let calls = pendingToolCalls(messages);
    for (;;) {
      if (calls.length > 0) {
        for await (const result of execute(calls, signal, {
          ...request,
          messages,
        })) {
          yield result;
          messages = append(messages, result);
        }
        // A call with no answer here is the caller's to answer.
        if (pendingToolCalls(messages).length > 0) return;
      }

      // Ask the model, and again for as long as its turn is paused.
      do {
        for await (const chunk of model({ ...request, messages })) {
          yield chunk;
          messages = append(messages, chunk);
        }
      } while (isPaused(messages.at(-1)));

      calls = pendingToolCalls(messages);
      if (calls.length === 0) return;
    }
  };
};
// #endregion loop

/**
 * Outer `Provider -> Provider` guard that invokes `checkBudget(turn)` after
 * each `End` chunk that would continue the loop (tool calls or `pause`),
 * letting a final answer on the last allowed turn finish cleanly.
 */
export const capped =
  (checkBudget: (turn: number) => void) =>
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
          checkBudget(turns);
        }
      }
    }
  };
