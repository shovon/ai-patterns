// Chapter 2: In-memory session-backed agent using `agentWith()` and `sequential`.

// #region run
import {
  toolFailure,
  type AnyMessage,
  type Output,
  type Part,
  type Provider,
  type ToolSpec,
} from "@ai-patterns/conversation";
import {
  agentWith,
  attachTurn,
  sequential,
  type Answer,
  type Execute,
  type Session,
  type ToolContext,
} from "@ai-patterns/agent-loop";

type AnyTool = {
  spec: ToolSpec;
  run: (input: never, context?: ToolContext) => Promise<Output>;
};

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

export const createAgent = (
  model: Provider<AnyMessage, Part>,
  tools: readonly AnyTool[],
  session: Session = memorySession(),
): Provider<AnyMessage, Part> =>
  agentWith(model, tools, session, strictSequential);
// #endregion run
