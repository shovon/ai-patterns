// An agent loop: a model and its tools as one stateless provider.
//
// Everything here is a function over `@ai-patterns/conversation`'s values, and
// nothing is kept between calls. `agentLoop` is a few lines over the rest of
// what this file exports, so a different rule is a copy of its body with a
// line changed.

import {
  isSchemaError,
  parse,
  toolFailure,
  toolResult,
  type AnyMessage,
  type Infer,
  type Output,
  type Part,
  type ToolCall,
  type ToolResult,
  type ToolSpec,
} from "@ai-patterns/conversation";
import {
  capped,
  loop,
  parallel,
  sequential,
  type Answer,
  type Execute,
  type LoopRequest,
} from "./loop.ts";
import {
  attachTurn,
  loopWith,
  memorySession,
  withPromptGuard,
  type LoopWithOptions,
  type Session,
} from "./session.ts";
import {
  createThread,
  type Thread,
  type ThreadInput,
  type ThreadOptions,
} from "./thread.ts";

export {
  attachTurn,
  capped,
  createThread,
  loop,
  loopWith,
  memorySession,
  parallel,
  sequential,
  withPromptGuard,
  type Answer,
  type Execute,
  type LoopRequest,
  type LoopWithOptions,
  type Session,
  type Thread,
  type ThreadInput,
  type ThreadOptions,
};

// ── A tool, and answering calls to a list of them ───────────────────────────
//
// A tool pairs its `ToolSpec` with its typed execution function. `answerWith`
// turns a list of tools into an `Answer` callback for `loop` or a custom loop.

/**
 * Per-invocation execution context passed to a tool runner (`Tool` or
 * `ResultTool`).
 *
 * Scoped strictly to values held by the loop that a runner cannot obtain
 * otherwise (`signal` and `call`). Pass application dependencies, state, and
 * progress sinks via closures rather than extending `ToolContext`, and forward
 * `context` unchanged in tool middleware.
 */
export type ToolContext = {
  readonly signal?: AbortSignal;
  readonly call?: ToolCall;
};

/** A tool: its schema spec and the runner that executes calls to it. */
export type Tool<S extends ToolSpec> = {
  spec: S;
  run: (input: Infer<S["schema"]>, context?: ToolContext) => Promise<Output>;
};

/** Rich outcome returned by a `resultTool` runner: content, optional failure flag, and outbound provider settings. */
export type ToolOutcome = Omit<ToolResult, "type" | "id" | "details">;

/** A tool whose runner returns a full `ToolOutcome` (or `null` to leave the call pending). */
export type ResultTool<
  S extends ToolSpec,
  Out extends ToolOutcome | null = ToolOutcome | null,
> = {
  spec: S;
  answer: (input: Infer<S["schema"]>, context?: ToolContext) => Promise<Out>;
};

/** Any `Tool` or `ResultTool` accepted by `answerWith()`, `agentLoop()`, and `agentWith()`. */
export type AnyTool =
  | {
      spec: ToolSpec;
      run: (input: never, context?: ToolContext) => Promise<Output>;
    }
  | {
      spec: ToolSpec;
      answer: (
        input: never,
        context?: ToolContext,
      ) => Promise<ToolOutcome | null>;
    };

/**
 * Pairs a `ToolSpec` and its runner into one value. The runner's `input` is
 * inferred from `spec.schema` without needing `as const`, and `context` is
 * always an object inside `run` (defaulting to `{}` on direct calls).
 *
 * Pass dependencies and out-of-band progress sinks via closures keyed by
 * `context.call?.id`—never write directly to `process.stdout` inside `run`.
 *
 * @example
 * ```ts
 * const lookup = tool(
 *   {
 *     name: "lookup",
 *     description: "Look up a capital city.",
 *     schema: {
 *       type: "object",
 *       properties: { country: { type: "string" } },
 *       required: ["country"],
 *     },
 *   },
 *   async ({ country }) => [textPart(capitals[country] ?? "unknown")],
 * );
 * ```
 */
export const tool = <const S extends ToolSpec>(
  spec: S,
  run: (input: Infer<S["schema"]>, context: ToolContext) => Promise<Output>,
): Tool<S> => ({
  spec,
  run: (input, context = {}) => run(input, context),
});

/**
 * Pairs a `ToolSpec` with a runner returning a full `ToolOutcome` (content,
 * optional `error`, and outbound provider `settings`) or `null` to leave the
 * call pending (for conditional approval or `firstAnswer()` fallthrough).
 *
 * The runner's `input` is inferred from `spec.schema` without needing
 * `as const`, `context` defaults to `{}` on direct calls, and `Out` is
 * preserved so non-deferring tools return `Promise<ToolOutcome>` directly.
 */
export const resultTool = <
  const S extends ToolSpec,
  Out extends ToolOutcome | null,
>(
  spec: S,
  answer: (input: Infer<S["schema"]>, context: ToolContext) => Promise<Out>,
): ResultTool<S, Out> => ({
  spec,
  answer: (input, context = {}) => answer(input, context),
});

/**
 * Builds an `Answer` callback for `loop` from a list of `tools`: validates
 * `call.input` against the matching tool's schema and invokes its runner with
 * `{ call, signal }`.
 *
 * - A call to any other tool (or a `resultTool` returning `null`) returns
 *   `null` and stays pending.
 * - Invalid model input (`parse()` validation error) returns a `toolFailure`
 *   for the model to self-correct, even when `rethrow` is provided.
 * - A runner that throws returns a `toolFailure` unless `rethrow?.(error)`
 *   returns `true`.
 * - A schema error (`isSchemaError`) or cancelled `signal` is always rethrown.
 */
export const answerWith =
  (
    tools: readonly AnyTool[],
    rethrow?: (error: unknown) => boolean,
  ): Answer =>
  async (call, signal) => {
    const found = tools.find((known) => known.spec.name === call.name);
    if (!found) return null;

    let input: never;
    try {
      input = parse(found.spec.schema, call.input) as never;
    } catch (error) {
      if (isSchemaError(error)) throw error;
      signal?.throwIfAborted();
      return toolFailure(call, error);
    }

    try {
      const context: ToolContext = signal ? { call, signal } : { call };
      if ("answer" in found) {
        const outcome = await found.answer(input, context);
        if (outcome === null) return null;
        return {
          ...toolResult(call, outcome.content, { error: outcome.error }),
          ...(outcome.settings !== undefined && { settings: outcome.settings }),
        };
      }
      return toolResult(call, await found.run(input, context));
    } catch (error) {
      if (isSchemaError(error) || rethrow?.(error)) throw error;
      signal?.throwIfAborted();
      return toolFailure(call, error);
    }
  };

// #region first-answer
/**
 * Composes `answers` left-to-right into a single `Answer` callback, returning
 * the first non-`null` `ToolResult` (or `null` when no handler owns `call`).
 *
 * - Stops at the first handler returning a non-`null` `ToolResult`
 *   (including `toolFailure`).
 * - Propagates thrown errors immediately rather than falling through.
 * - Forwards `signal` unchanged to each attempted handler.
 */
export const firstAnswer =
  (...answers: readonly Answer[]): Answer =>
  async (call, signal) => {
    for (const answer of answers) {
      const result = await answer(call, signal);
      if (result !== null) return result;
    }
    return null;
  };
// #endregion first-answer

// ── The agent loop ──────────────────────────────────────────────────────────

/** Request shape read by `agentLoop()` and `agentWith()`. Every other field (`system`, `settings`, `shape`, etc.) forwards to `model` unchanged. */
export type AgentLoopRequest = LoopRequest & {
  tools?: readonly ToolSpec[];
};

/** Returns the first duplicate tool name in `specs`, if any. */
const repeated = (specs: readonly ToolSpec[]) =>
  specs
    .map((known) => known.name)
    .find((name, at, names) => names.indexOf(name) !== at);

/**
 * Wraps `provider` so `tools` (`AnyTool` values or bare `ToolSpec`s) are
 * prepended onto `request.tools` on every invocation.
 *
 * Enforces unique tool names across `tools` (synchronously at creation) and
 * against caller-supplied `request.tools` (on the first stream read before
 * invoking `provider`). Pair with `loop()` or `loopWith()` when customizing
 * `answerWith(tools, rethrow)`, `spans.answer()`, `firstAnswer()`, or
 * `durableAnswer()` without losing `agentLoop()`'s tool-merging and
 * collision-check invariants.
 *
 * @example
 * ```ts
 * const agent = withTools(
 *   loop(model, answerWith(tools, isFatal)),
 *   tools,
 * );
 * ```
 */
export const withTools = <
  R extends AgentLoopRequest,
  C extends Part,
  const T extends readonly (AnyTool | ToolSpec)[],
>(
  provider: (request: R) => AsyncIterable<C>,
  tools: T,
): ((request: R) => AsyncIterable<C>) => {
  const specs = tools.map((known) => ("spec" in known ? known.spec : known));
  const twice = repeated(specs);
  if (twice !== undefined)
    throw new Error(
      `two tools are named ${twice}: each tool in an agent loop needs a name of its own`,
    );
  const own = new Set(specs.map((known) => known.name));
  return async function* (request) {
    const shared = request.tools?.find((known) => own.has(known.name));
    if (shared)
      throw new Error(
        `the request has a tool named ${shared.name}, and so does the agent loop: each tool needs a name of its own`,
      );
    yield* provider({
      ...request,
      tools: [...specs, ...(request.tools ?? [])],
    });
  };
};

/**
 * Wraps `model` and `tools` into a single stateless `Provider`. Repeatedly
 * invokes `model` and answers calls to `tools` until no owned calls remain.
 *
 * Caller-supplied `request.tools` are appended after `tools`; calls to those
 * tools have no runner here and remain pending for the caller. All other
 * request fields (`system`, `settings`, `shape`, `signal`, etc.) pass through
 * to `model` unchanged.
 *
 * Every tool must have a unique name: duplicate names in `tools` throw
 * synchronously at creation, and a collision with `request.tools` throws on
 * the first stream read before `model` is invoked.
 *
 * Keep reusable agent definitions open: export `{ system, tools }` data or
 * return the `Provider` directly rather than hiding `agentLoop()` behind a
 * closed options-bag factory.
 *
 * @example
 * ```ts
 * const researcher = agentLoop(model, [lookupTool]);
 * const answer = await text(
 *   researcher({
 *     system: [textPart("You are a researcher.")],
 *     messages: [user(textPart("Capital of Peru?"))],
 *   }),
 * );
 * ```
 */
export const agentLoop = <
  R extends AgentLoopRequest,
  C extends Part,
  const T extends readonly AnyTool[],
>(
  model: (request: R) => AsyncIterable<C>,
  tools: T,
  dispatch: (answer: Answer) => Execute<R> = parallel,
): ((request: R) => AsyncIterable<C | ToolResult>) =>
  withTools(loop(model, answerWith(tools), dispatch), tools);

/**
 * Wraps `model`, `tools`, and `session` into a single `Provider` backed by
 * `loopWith()` and a pluggable tool-batch dispatcher (defaults to `parallel`).
 *
 * Mirrors `agentLoop()`'s tool-name uniqueness checks and `request.tools`
 * merging, while delegating history management to `session` and tool-batch
 * execution to `dispatch`.
 *
 * Keep `dispatch` decorators to at most one wrapper—higher-order `Execute`
 * wrappers are contravariant (outer runs *after* inner). For reusable library
 * agents, avoid hiding `agentWith()` behind a closed options-bag factory.
 *
 * @example
 * ```ts
 * const agent = agentWith(resilient(model), [bashTool], session, sequential);
 * ```
 */
export const agentWith = <
  R extends AgentLoopRequest,
  C extends Part,
  const T extends readonly AnyTool[],
>(
  model: (request: R) => AsyncIterable<C>,
  tools: T,
  session: Session,
  dispatch: (answer: Answer) => Execute<R> = parallel,
): ((request: R) => AsyncIterable<C | ToolResult>) =>
  withTools(loopWith(model, dispatch(answerWith(tools)), session), tools);
