// Chapter 2: In-memory `Session` and strict sequential `dispatch` for `agentWith()`.

// #region run
import { toolFailure, type AnyMessage } from "@ai-patterns/conversation";
import {
  attachTurn,
  sequential,
  type Answer,
  type Execute,
  type Session,
} from "@ai-patterns/agent-loop";

/** In-memory `Session` backed by a plain `AnyMessage[]` reference. */
export const memorySession = (initial: readonly AnyMessage[] = []): Session => {
  let live: readonly AnyMessage[] = initial;
  return {
    messages: () => live,
    set: (next) => {
      live = next;
    },
    commitTurn: (reply, results) => {
      live = attachTurn(live, reply, results);
    },
  };
};

/** Sequential dispatcher that converts unknown tool names into `toolFailure`. */
export const strictSequential = (answer: Answer): Execute =>
  sequential(async (call, signal) =>
    (await answer(call, signal)) ??
    toolFailure(call, new Error(`unknown tool: ${call.name}`)),
  );
// #endregion run
