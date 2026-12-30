// Chapter 2: Strict sequential `dispatch` for `agentWith()`.

// #region run
import { toolFailure } from "@ai-patterns/conversation";
import {
  sequential,
  type Answer,
  type Execute,
} from "@ai-patterns/agent-loop";

/** Sequential dispatcher that converts unknown tool names into `toolFailure`. */
export const strictSequential = (answer: Answer): Execute =>
  sequential(async (call, signal) =>
    (await answer(call, signal)) ??
    toolFailure(call, new Error(`unknown tool: ${call.name}`)),
  );
// #endregion run
