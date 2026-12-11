// An agent: a model, its instructions and its tools as one provider.
//
// Everything here is a function over `@ai-patterns/conversation`'s values, and
// nothing is kept between calls. `agent` is a few lines over the rest of what
// this file exports, so a different rule is a copy of its body with a line
// changed.

import {
  isSchemaError,
  parse,
  textPart,
  toolFailure,
  toolResult,
  type AnyMessage,
  type Infer,
  type Output,
  type Part,
  type Runs,
  type Takes,
  type TextPart,
  type ToolResult,
  type ToolSpec,
} from "@ai-patterns/conversation";
import { looping, type Answer } from "./looping.ts";

export { looping, type Answer };

// ── A tool, and how a list of them comes apart ──────────────────────────────
//
// A tool is written whole, as what the model is told and what runs a call,
// side by side. The two halves stay separate values underneath: `specsOf`
// and `runnersOf` give each back, for a loop of your own.

/** A tool: what the model is told of it, and what runs a call to it. */
export type Tool<S extends ToolSpec> = {
  spec: S;
  run: (input: Infer<S["schema"]>, signal?: AbortSignal) => Promise<Output>;
};

type AnyTool = {
  spec: ToolSpec;
  run: (input: never, signal?: AbortSignal) => Promise<Output>;
};
type SpecsOf<T extends readonly AnyTool[]> = {
  readonly [I in keyof T]: T[I] extends { spec: infer S extends ToolSpec }
    ? S
    : never;
};
type Runners<T extends readonly ToolSpec[]> = Runs<T, [signal?: AbortSignal]>;
type Run = (input: unknown, signal?: AbortSignal) => Promise<Output>;

/**
 * A schema and its runner as one value. The runner's input is typed from the
 * schema, which needs no `as const` here.
 */
export const tool = <const S extends ToolSpec>(
  spec: S,
  run: Tool<S>["run"],
): Tool<S> => ({ spec, run });

/** What the model is told of some tools: the list a request is sent. */
export const specsOf = <const T extends readonly AnyTool[]>(tools: T) =>
  tools.map((known) => known.spec) as unknown as SpecsOf<T>;

/** What runs each of some tools, as the table `Runs` describes for them. */
export const runnersOf = <const T extends readonly AnyTool[]>(tools: T) =>
  Object.fromEntries(
    tools.map((known) => [known.spec.name, known.run]),
  ) as Runners<SpecsOf<T>>;

/**
 * What answers a call to one of `specs`, for `looping`: the call's input is
 * read by the tool's schema and given to its runner in `table`.
 *
 * - A call to any other tool gets no answer, and so is left waiting.
 * - A runner that throws gives a failure for the model to read.
 * - A mistake in a schema, or a cancelled call, is thrown: neither is for the
 *   model.
 */
export const answerWith =
  <T extends readonly ToolSpec[]>(specs: T, table: Runners<T>): Answer =>
  async (call, signal) => {
    const spec = specs.find((known) => known.name === call.name);
    if (!spec) return undefined;
    // The one place the link is taken on trust: the table's type was worked
    // out from these same specs.
    const run = (table as Record<string, Run>)[spec.name]!;
    try {
      return toolResult(call, await run(parse(spec.schema, call.input), signal));
    } catch (error) {
      if (isSchemaError(error)) throw error;
      signal?.throwIfAborted();
      return toolFailure(call, error);
    }
  };

// ── Instructions, and how two sets of them become one ───────────────────────

type Instructions = readonly TextPart[] | undefined;

// Parts concatenate exactly, so a list that says nothing is the same as none.
const saysNothing = (system: Instructions) =>
  system === undefined || system.every((part) => part.text === "");

/**
 * Two sets of instructions as one: the first, a blank line, then the second.
 * Where either says nothing, it is the other, as it was.
 */
export const joined = <I extends Instructions>(first: I, second: I): I => {
  if (saysNothing(first)) return second;
  if (saysNothing(second)) return first;
  // The one cast: the blank line is a plain text part, and `I` may hold a
  // provider's richer one.
  return [...first!, textPart("\n\n"), ...second!] as unknown as I;
};

// ── The agent ───────────────────────────────────────────────────────────────

/** What `agent` reads of a request. Every other field goes to the model as it is. */
type Asked = {
  messages: readonly AnyMessage[];
  system?: readonly TextPart[];
  tools?: readonly ToolSpec[];
  signal?: AbortSignal;
};

/** A name that two of these tools share, if there is one. */
const repeated = (specs: readonly ToolSpec[]) =>
  specs
    .map((known) => known.name)
    .find((name, at, names) => names.indexOf(name) !== at);

/**
 * A model, its instructions and its tools as one provider. It is asked again
 * and again, with the calls to its own tools answered in between, until no
 * call of its own is waiting.
 *
 * What it is asked with is added to its own: its instructions and then the
 * request's, its tools and then the request's. A call to a tool of the
 * request's has no runner here, and is left waiting for whoever asked.
 *
 * Every tool needs a name of its own. A name on two of the agent's tools
 * throws here, when the agent is made. A name on one of them and on a tool of
 * the request's is refused when the agent is asked: its stream throws at the
 * first read, before the model is asked.
 *
 * It keeps nothing. All it knows is in the request it is given.
 */
export const agent = <
  R extends Asked,
  Out extends Part,
  const T extends readonly AnyTool[],
>(
  model: Takes<R, Out | ToolResult>,
  // What the model's own request takes, so that a provider's hints are
  // checked. A model whose request names no `system` says nothing of it, so
  // text parts are asked for as well.
  system: NonNullable<R["system"]> & readonly TextPart[],
  tools: T,
): Takes<R, Out | ToolResult> => {
  const specs = specsOf(tools);
  const twice = repeated(specs);
  if (twice !== undefined)
    throw new Error(
      `two tools are named ${twice}: each tool of an agent needs a name of its own`,
    );
  const loop = looping(model, answerWith(specs, runnersOf(tools)));
  const own = new Set(specs.map((known) => known.name));
  return async function* (request) {
    const shared = request.tools?.find((known) => own.has(known.name));
    if (shared)
      throw new Error(
        `the request has a tool named ${shared.name}, and so has the agent: each tool needs a name of its own`,
      );
    yield* loop({
      ...request,
      system: joined(system, request.system),
      tools: [...specs, ...(request.tools ?? [])],
    });
  };
};
