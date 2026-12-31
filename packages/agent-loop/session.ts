// A session-backed agent loop with pluggable tool-batch dispatch.
//
// `loopWith` delegates history management to a `Session` and tool-batch
// dispatch to an `Execute` callback while returning a standard `Provider`.

// #region loop-with
import {
  append,
  isEnd,
  isText,
  pendingToolCalls,
  type AnyMessage,
  type Part,
  type Takes,
  type ToolResult,
} from "@ai-patterns/conversation";
import {
  parallel,
  sequential,
  type Execute,
  type LoopRequest,
} from "./loop.ts";

export { parallel, sequential, type Execute };

const isPaused = (message: AnyMessage | undefined) =>
  message?.from === "model" && message.end === "pause";

/**
 * Owns conversation history across turns of `loopWith`.
 *
 * A `Session` belongs to a single active run at a time: concurrent overlapping
 * calls sharing the same `Session` throw immediately instead of interleaving
 * writes.
 */
export type Session = {
  /** Authoritative messages to send on the next model hit. */
  messages: () => readonly AnyMessage[] | Promise<readonly AnyMessage[]>;
  /** Replaces the current history (called on entry and for non-tool replies). */
  set: (messages: readonly AnyMessage[]) => void | Promise<void>;
  /**
   * Commits a tool turn. `reply` holds the in-flight model messages, or `[]`
   * when resuming already-persisted pending tool calls; `results` holds the
   * newly executed `ToolResult`s (fold with `attachTurn()` so resumed results
   * merge into any existing trailing `ToolMessage`).
   */
  commitTurn: (
    reply: readonly AnyMessage[],
    results: readonly ToolResult[],
  ) => void | Promise<void>;
};

/**
 * Folds `(reply, results)` onto `base`, handling both fresh tool turns and
 * resumed partial turns (merging `results` into any trailing `ToolMessage`).
 *
 * @example
 * ```ts
 * const session: Session = {
 *   messages: () => history,
 *   set: (next) => { history = [...next]; },
 *   commitTurn: (reply, results) => {
 *     history = attachTurn(history, reply, results);
 *   },
 * };
 * ```
 */
export const attachTurn = (
  base: readonly AnyMessage[],
  reply: readonly AnyMessage[],
  results: readonly ToolResult[],
): AnyMessage[] => {
  let next: readonly AnyMessage[] = [...base, ...reply];
  for (const res of results) next = append(next, res);
  return [...next];
};

/**
 * Creates an in-memory `Session` backed by `attachTurn()`.
 *
 * Useful for tests, single-process prototypes, or as the inner store for
 * wrappers such as `compactingSession(memorySession(), ...)`. Because a
 * `Session` supports one active run at a time, use stateless `loop()` /
 * `agentLoop()` (or a fresh `memorySession()` per run) for concurrent runs.
 */
export const memorySession = (
  initial: readonly AnyMessage[] = [],
): Session => {
  let history: AnyMessage[] = [...initial];
  return {
    messages: () => history,
    set: (next) => {
      history = [...next];
    },
    commitTurn: (reply, results) => {
      history = attachTurn(history, reply, results);
    },
  };
};

const activeSessions = new WeakSet<Session>();

/** Optional checkpointing configuration for `loopWith()`. */
export type LoopWithOptions = {
  /**
   * Controls when `loopWith()` persists tool-turn progress to `session`:
   * - `"batch"` (default): holds `reply` and `ToolResult`s in memory until the
   *   tool batch finishes (or exits `finally`), then calls `session.commitTurn(reply, results)` once.
   * - `"tool"`: WAL-flushes `reply` via `session.set()` before invoking `execute()`,
   *   then commits each `ToolResult` via `session.commitTurn([], [result])` before yielding it.
   */
  readonly checkpoint?: "batch" | "tool";
};

/**
 * Invokes `model` repeatedly using `execute` for tool batches and `session` as
 * the authoritative history owner until no handled tool calls remain.
 */
export const loopWith =
  <R extends LoopRequest, C extends Part>(
    model: (request: R) => AsyncIterable<C>,
    execute: Execute<R>,
    session: Session,
    options?: LoopWithOptions,
  ): ((request: R) => AsyncIterable<C | ToolResult>) =>
  async function* (request) {
    if (activeSessions.has(session)) {
      throw new Error(
        "loopWith: concurrent call on the same session; create a separate session per concurrent run",
      );
    }
    const checkpoint = options?.checkpoint ?? "batch";
    activeSessions.add(session);
    try {
      const { signal } = request;
      await session.set(request.messages);

      // Entry: check if `request.messages` already ends with unanswered tool calls.
      let reply: readonly AnyMessage[] = [];
      let calls = pendingToolCalls(await session.messages());

      for (;;) {
        if (calls.length > 0) {
          if (checkpoint === "tool" && reply.length > 0) {
            await session.set([...(await session.messages()), ...reply]);
            reply = [];
          }
          const uncommitted: ToolResult[] = [];
          let sawResult = false;
          try {
            const currentMessages = await session.messages();
            for await (const result of execute(calls, signal, {
              ...request,
              messages:
                reply.length > 0
                  ? [...currentMessages, ...reply]
                  : currentMessages,
            })) {
              sawResult = true;
              if (checkpoint === "tool") {
                await session.commitTurn([], [result]);
              } else {
                uncommitted.push(result);
              }
              yield result;
            }
          } finally {
            if (uncommitted.length > 0) {
              const pending = uncommitted.splice(0, uncommitted.length);
              await session.commitTurn(reply, pending);
              reply = [];
            }
          }

          // Single source of truth for partial approval pauses, omitted calls,
          // and duplicate or mismatched ToolResult IDs.
          let after: readonly AnyMessage[] = await session.messages();
          if (!sawResult && reply.length > 0) {
            // All calls deferred for caller approval: persist the model's tool_call turn.
            after = [...after, ...reply];
            await session.set(after);
            reply = [];
          }
          const remaining = pendingToolCalls(after);
          if (remaining.length > 0) return;
          reply = [];
        }

        // Ask the model, continuing automatically while its turn ends with `pause`.
        let savedCount = 0;
        do {
          reply = [];
          savedCount = 0;
          for await (const chunk of model({
            ...request,
            messages: await session.messages(),
          })) {
            reply = append(reply, chunk);
            // Persist non-tool replies BEFORE yielding End so an early consumer `break`
            // on End never drops the final (or paused) reply from `session`.
            if (isEnd(chunk) && pendingToolCalls(reply).length === 0) {
              const unsaved = reply.slice(savedCount);
              if (unsaved.length > 0) {
                await session.set([...(await session.messages()), ...unsaved]);
                savedCount = reply.length;
              }
            }
            yield chunk;
          }
          // Fallback if a custom provider closed without emitting an End chunk.
          if (
            pendingToolCalls(reply).length === 0 &&
            reply.length > savedCount
          ) {
            await session.set([
              ...(await session.messages()),
              ...reply.slice(savedCount),
            ]);
            savedCount = reply.length;
          }
        } while (isPaused(reply.at(-1)));

        calls = pendingToolCalls(reply);
        if (calls.length === 0) return;
        reply = reply.slice(savedCount);
      }
    } finally {
      activeSessions.delete(session);
    }
  };
// #endregion loop-with

/**
 * Safety invariant around a `Session`-backed agent `Provider`: snapshots
 * `session.messages()` on entry, and if an error or abort occurs before any
 * model turn progresses—or would leave an orphaned `tool_call` or trailing
 * unanswered `user` message in `session`—rolls `session` back cleanly to
 * `beforePrompt`.
 */
export const withPromptGuard =
  (session: Session) =>
  <R, Out extends Part>(agent: Takes<R, Out>): Takes<R, Out> =>
  async function* (request) {
    const beforePrompt = [...(await session.messages())];
    let progressed = false;
    try {
      for await (const chunk of agent(request)) {
        if (isText(chunk) || isEnd(chunk)) {
          progressed = true;
        }
        yield chunk;
      }
    } catch (err) {
      const current = await session.messages();
      const hasTrailingUnansweredUser =
        current.length > beforePrompt.length &&
        current.at(-1)?.from === "user";
      if (
        !progressed ||
        pendingToolCalls(current).length > 0 ||
        hasTrailingUnansweredUser
      ) {
        await session.set(beforePrompt);
      }
      throw err;
    }
  };
