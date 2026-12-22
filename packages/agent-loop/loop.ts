// The loop of an agent, as a function from a provider to a provider. The
// site's page "Custom Agent Loop" embeds this file from its first import to
// the end of `loop`, for a reader to copy and modify.

// #region loop
import {
  append,
  pendingToolCalls,
  type AnyMessage,
  type Part,
  type ToolCall,
  type ToolResult,
} from "@ai-patterns/conversation";

/** The result of a call, or `null` when the call is not owned by this loop. */
export type Answer = (
  call: ToolCall,
  signal?: AbortSignal,
) => Promise<ToolResult | null> | ToolResult | null;

/** Minimum request shape required by `loop()` and `loopWith()`. */
export type LoopRequest = {
  messages: readonly AnyMessage[];
  signal?: AbortSignal;
};

const isPaused = (message: AnyMessage | undefined) =>
  message?.from === "model" && message.end === "pause";

/** Invokes `model` repeatedly until no pending tool calls owned by `answer` remain. */
export const loop =
  <R extends LoopRequest, C extends Part>(
    model: (request: R) => AsyncIterable<C>,
    answer: Answer,
  ): ((request: R) => AsyncIterable<C | ToolResult>) =>
  async function* (request) {
    const { signal } = request;
    let messages = request.messages;
    let calls = pendingToolCalls(messages);
    for (;;) {
      // Answer what is waiting, all at once.
      const answered = await Promise.all(
        calls.map((call) => answer(call, signal)),
      );
      const results = answered.filter((result) => result !== null);
      for (const result of results) {
        yield result;
        messages = append(messages, result);
      }
      // A call with no answer here is the caller's to answer.
      if (results.length < calls.length) return;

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
// #endregion loop
