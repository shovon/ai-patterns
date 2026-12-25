// A session-backed agent loop with pluggable tool-batch dispatch.
//
// `loopWith` delegates history management to a `Session` and tool-batch
// dispatch to an `Execute` callback while returning a standard `Provider`.

// #region loop-with
import {
  append,
  isEnd,
  pendingToolCalls,
  type AnyMessage,
  type Part,
  type ToolCall,
  type ToolResult,
} from "@ai-patterns/conversation";
import type { Answer, LoopRequest } from "./loop.ts";

const isPaused = (message: AnyMessage | undefined) =>
  message?.from === "model" && message.end === "pause";

/**
 * Executes a batch of tool calls and yields each completed `ToolResult`.
 *
 * Higher-order `(answer: Answer) => Execute` wrappers are contravariant
 * (syntactic outer wrappers run *after* syntactic inner wrappers). Keep
 * `Execute` decorators to at most one wrapper; publish tool progress and
 * approval states out-of-band via keyed `call.id` handles or use an imperative
 * turn loop when multiple ordered steps are needed.
 */
export type Execute = (
  calls: readonly ToolCall[],
  signal?: AbortSignal,
) => AsyncIterable<ToolResult>;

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

/** Runs all calls concurrently and yields results once the batch settles (matches `loop()`). */
export const parallel =
  (answer: Answer): Execute =>
  async function* (calls, signal) {
    const answered = await Promise.all(
      calls.map((call) => answer(call, signal)),
    );
    for (const res of answered) {
      if (res !== null) yield res;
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

const activeSessions = new WeakSet<Session>();

/**
 * Invokes `model` repeatedly using `execute` for tool batches and `session` as
 * the authoritative history owner until no handled tool calls remain.
 */
export const loopWith =
  <R extends LoopRequest, C extends Part>(
    model: (request: R) => AsyncIterable<C>,
    execute: Execute,
    session: Session,
  ): ((request: R) => AsyncIterable<C | ToolResult>) =>
  async function* (request) {
    if (activeSessions.has(session)) {
      throw new Error(
        "loopWith: concurrent call on the same session; create a separate session per concurrent run",
      );
    }
    activeSessions.add(session);
    try {
      const { signal } = request;
      await session.set(request.messages);

      // Entry: check if `request.messages` already ends with unanswered tool calls.
      let reply: readonly AnyMessage[] = [];
      let calls = pendingToolCalls(await session.messages());

      for (;;) {
        if (calls.length > 0) {
          const results: ToolResult[] = [];
          for await (const result of execute(calls, signal)) {
            results.push(result);
            yield result;
          }

          // Single source of truth for partial approval pauses, omitted calls,
          // and duplicate or mismatched ToolResult IDs.
          let after: readonly AnyMessage[] =
            reply.length > 0 ? reply : await session.messages();
          for (const result of results) after = append(after, result);
          const remaining = pendingToolCalls(after);

          if (results.length > 0) {
            await session.commitTurn(reply, results);
          } else if (reply.length > 0) {
            // All calls deferred for caller approval: persist the model's tool_call turn.
            await session.set([...(await session.messages()), ...reply]);
          }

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
