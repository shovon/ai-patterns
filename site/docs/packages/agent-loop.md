# @ai-patterns/agent-loop

## Overview & Install

`@ai-patterns/agent-loop` composes a model provider and typed tool definitions into a [`@ai-patterns/conversation`](/guide/) provider. Use stateless `agentLoop()` / `loop()` when history is append-only in memory and tools run concurrently, or `agentWith()` / `loopWith()` when you need pluggable `Session` history management (compaction, disk/DB persistence, editable transcripts, mid-run steering) or custom `Execute` tool-batch dispatch (`sequential`, `parallel`, bounded concurrency, fail-fast).

```sh
npm install @ai-patterns/conversation @ai-patterns/agent-loop
```

Core design properties:

- **Provider in, provider out:** `agentLoop()` accepts any provider (`model` can be a vendor provider, a bound provider closure, a custom provider, or another `agentLoop`) and returns a provider with the same streaming interface.
- **Stateless:** An agent loop stores no state between calls. All conversation history enters through `request.messages`.
- **Vendor-agnostic:** `request.system`, `request.settings`, `request.shape`, `request.signal`, and any other request fields pass through to `model` untouched.
- **No configuration object:** `agentLoop()` uses a fixed set of rules (listed in [Behavioral Rules & Limits](#behavioral-rules-limits)). To change history management or tool-batch dispatch, use `loopWith()` / `agentWith()` with a `Session` and `Execute` dispatcher, wrap the provider with middleware, or compose a custom loop from `loop()`, `tool()`, and `answerWith()`.

For reusable modules intended to be consumed by other packages or apps, export system instructions and tools as plain data rather than a pre-wired `agentLoop()` closure. See [Sharing Agents as Plain Data](/patterns/sharing-an-agent).

## Quick Example

Define a tool with `tool()`, pass it to `agentLoop()`, and pass `system` on the request (or bind `system` on `model`, the same way `settings` is bound):

```ts
import Anthropic from "@anthropic-ai/sdk";
import {
  anthropic,
  type AnthropicRequest,
} from "@ai-patterns/provider-anthropic";
import {
  append,
  text,
  textPart,
  user,
  type AnyMessage,
} from "@ai-patterns/conversation";
import { agentLoop, tool } from "@ai-patterns/agent-loop";

const claude = anthropic(new Anthropic());
const model = (request: Omit<AnthropicRequest, "settings">) =>
  claude({
    ...request,
    settings: { model: "claude-opus-5-5", max_tokens: 64000 },
  });

const capitals: Record<string, string> = { Peru: "Lima", France: "Paris" };

const lookUp = tool(
  {
    name: "look_up",
    description: "Look up the capital of a country.",
    schema: {
      type: "object",
      properties: { country: { type: "string" } },
      required: ["country"],
    },
  },
  async ({ country }) => [textPart(capitals[country] ?? "unknown")],
);

const researcher = agentLoop(model, [lookUp]);
const system = [textPart("You are a researcher.")];

// Single-shot text helper
const answer = await text(
  researcher({
    system,
    messages: [user(textPart("What is the capital of Peru?"))],
  }),
);

// Streaming and multi-turn history management
let history: readonly AnyMessage[] = [
  user(textPart("What is the capital of Peru?")),
];

for await (const chunk of researcher({ system, messages: history })) {
  // Inspect each streamed text part, tool call, tool result, or turn end.
  history = append(history, chunk);
}

// Continue the conversation by appending a new user message and calling again.
history = [...history, user(textPart("And of France?"))];
for await (const chunk of researcher({ system, messages: history })) {
  history = append(history, chunk);
}
```

The agent loop stream emits every chunk from every model turn and every `ToolResult` in order. Because `agentLoop()` retains no internal state, passing the accumulated `history` back resumes seamlessly—including when `history` already ends with unanswered tool calls.

## API

### `agentLoop(model, tools, dispatch?)`

Creates a stateless provider that merges `tools` onto each request and loops `model` until no pending calls match `tools`. Defaults to fail-fast `parallel` dispatch; pass `sequential` or a custom `(answer: Answer) => Execute` dispatcher to change batch execution without needing a `Session`.

```ts
export type AgentLoopRequest = LoopRequest & {
  tools?: readonly ToolSpec[];
};

export const agentLoop: <
  R extends AgentLoopRequest,
  Out extends Part,
  const T extends readonly AnyTool[],
>(
  model: Takes<R, Out | ToolResult>,
  tools: T,
  dispatch?: (answer: Answer) => Execute,
) => Takes<R, Out | ToolResult>;
```

`agentLoop()` is a thin wrapper over the package's exported primitives (`answerWith()` and `loop()`). Apart from duplicate tool-name validation, its full implementation for a single provider is:

```ts
import Anthropic from "@anthropic-ai/sdk";
import {
  anthropic,
  type AnthropicRequest,
} from "@ai-patterns/provider-anthropic";
import { textPart } from "@ai-patterns/conversation";
import { answerWith, loop, tool } from "@ai-patterns/agent-loop";

const claude = anthropic(new Anthropic());
const model = (request: Omit<AnthropicRequest, "settings">) =>
  claude({
    ...request,
    settings: { model: "claude-opus-5-5", max_tokens: 64000 },
  });

const tools = [
  tool(
    {
      name: "ping",
      description: "Check connectivity.",
      schema: { type: "object", properties: {} },
    },
    async () => [textPart("pong")],
  ),
] as const;

const specs = tools.map((t) => t.spec);
const looped = loop(model, answerWith(tools));

const customLoop: typeof model = (request) =>
  looped({
    ...request,
    tools: [...specs, ...(request.tools ?? [])],
  });
```

#### Generic Custom Wrapper (`AgentLoopRequest` & `AnyTool`)

To write a reusable generic wrapper typed like `agentLoop()`—for example, one that applies a different tool-merging rule without duplicating `loop()`—constrain the request with `AgentLoopRequest` and the tool list with `readonly AnyTool[]`:

```ts
import type { Part, ToolResult } from "@ai-patterns/conversation";
import {
  answerWith,
  loop,
  type AgentLoopRequest,
  type AnyTool,
} from "@ai-patterns/agent-loop";

export const customAgentLoop = <
  R extends AgentLoopRequest,
  C extends Part,
  const T extends readonly AnyTool[],
>(
  model: (request: R) => AsyncIterable<C>,
  tools: T,
): ((request: R) => AsyncIterable<C | ToolResult>) => {
  const specs = tools.map((t) => t.spec);
  const looped = loop(model, answerWith(tools));
  return (request) =>
    looped({
      ...request,
      tools: [...specs, ...(request.tools ?? [])],
    });
};
```

### `tool(spec, run)`

Pairs a `ToolSpec` with its typed execution function into a plain `Tool<S>` object (`{ spec, run }`).

```ts
export type ToolContext = {
  readonly signal?: AbortSignal;
  readonly call?: ToolCall;
};

export type Tool<S extends ToolSpec> = {
  spec: S;
  run: (input: Infer<S["schema"]>, context?: ToolContext) => Promise<Output>;
};

export const tool: <const S extends ToolSpec>(
  spec: S,
  run: (input: Infer<S["schema"]>, context: ToolContext) => Promise<Output>,
) => Tool<S>;
```

```ts
import { textPart } from "@ai-patterns/conversation";
import { tool } from "@ai-patterns/agent-loop";

const weather = tool(
  {
    name: "get_weather",
    description: "Get the current weather for a city.",
    schema: {
      type: "object",
      properties: { city: { type: "string" } },
      required: ["city"],
    },
  },
  async ({ city }, { signal }) => {
    const response = await fetch(`https://weather.example/${city}`, { signal });
    return [textPart(await response.text())];
  },
);
```

- **No `as const` needed:** `tool()` uses a `const` type parameter on `spec`, so `input` is inferred directly from `spec.schema`.
- **Validated input:** Before `run` executes, `answerWith()` parses and validates `call.input` against `spec.schema`.
- **Execution context (`ToolContext`):** `answerWith()` passes `{ call, signal }` as the second parameter (`signal` is omitted when `request.signal` is undefined), giving runners access to `call.id`, provider metadata on `call`, and request cancellation. Inside `tool()`, `context` defaults to `{}` so direct calls such as `weather.run({ city: "Lima" })` work without constructing a dummy context or `ToolCall`.
- **Return value:** `run` resolves to `Output` (an ordered array of text and file parts accepted by `toolResult()`).
- **Error handling:** If `run` throws a runtime error, `answerWith()` returns a `toolFailure` part to the model and the loop continues.

### `resultTool(spec, answer)`

Pairs a `ToolSpec` with a typed runner returning a full `ToolOutcome` (`content`, optional `error`, and outbound provider `settings`)—or `null` to leave the call pending—so rich-result tools stay inside `agentLoop()` and `agentWith()`.

```ts
export type ToolOutcome = Omit<ToolResult, "type" | "id" | "details">;

export type ResultTool<
  S extends ToolSpec,
  Out extends ToolOutcome | null = ToolOutcome | null,
> = {
  spec: S;
  answer: (input: Infer<S["schema"]>, context?: ToolContext) => Promise<Out>;
};

export const resultTool: <
  const S extends ToolSpec,
  Out extends ToolOutcome | null,
>(
  spec: S,
  answer: (input: Infer<S["schema"]>, context: ToolContext) => Promise<Out>,
) => ResultTool<S, Out>;
```

```ts
import { file, textPart } from "@ai-patterns/conversation";
import { agentLoop, resultTool } from "@ai-patterns/agent-loop";

const openPage = resultTool(
  {
    name: "open_page",
    description: "Navigate to a URL and capture the page.",
    schema: {
      type: "object",
      properties: { url: { type: "string" } },
      required: ["url"],
    },
  },
  async ({ url }, { signal }) => {
    if (url.startsWith("file://")) return null; // pause for caller approval
    const { ok, html, screenshot } = await visit(url, { signal });
    if (!ok) {
      return {
        content: [
          textPart(`Failed to load ${url}`),
          file("image/png", screenshot),
        ],
        error: true,
      };
    }
    return {
      content: [textPart(html), file("image/png", screenshot)],
      settings: { anthropic: { cache_control: { type: "ephemeral" } } },
    };
  },
);
```

- **Mixes directly with `tool()`:** Pass `Tool<S>` and `ResultTool<S>` values together in `agentLoop(model, [plain, openPage])`, `agentWith(...)`, and `answerWith(...)`, keeping schema `parse()`, `isSchemaError` / abort rethrowing, `toolFailure()` fallback, duplicate-name checks, and `request.tools` merging.
- **Rich failures and outbound `settings`:** Return `{ content, error: true }` to send files or multiple parts on failure, or `{ content, settings }` to attach per-result provider hints such as Anthropic `cache_control`. `details` is omitted because `details` carries inbound provider metadata.
- **Conditional deferral (`null`):** Return `null` to leave the call pending in `pendingToolCalls()` (for input-dependent human approval inside `agentLoop()` / `agentWith()`) or fall through to the next handler in `firstAnswer()`. Under `tsc --strict`, forgetting a `return` branch is a compile error (`undefined` fails `Out extends ToolOutcome | null`).
- **Precise direct-call inference:** Because `Out` is preserved on `ResultTool<S, Out>`, a `resultTool()` that never returns `null` infers `Promise<ToolOutcome>` on direct `openPage.answer(input)` calls (with `context` defaulting to `{}`), while a deferring one infers `Promise<ToolOutcome | null>`.
- **Execution context (`ToolContext`):** Receives the same `{ call, signal }` `ToolContext` as `tool()`, with `context` defaulting to `{}` on direct calls.
- **No-`ToolSpec` vendor tools:** Tools declared via provider settings rather than `ToolSpec` (such as Anthropic's `bash`, `computer_toolset`, or `browser_toolset`) continue using custom `Answer` handlers composed with `firstAnswer()`.

### `ToolContext` Scope & Forwarding

Both `tool()` and `resultTool()` pass a single `ToolContext` object (`{ signal?, call? }`) as the runner's second argument. `ToolContext` is intentionally narrow so tool signatures stay stateless and middleware stays forward-compatible:

- **Inclusion rule:** `ToolContext` carries only per-invocation values that the loop holds and a runner cannot obtain otherwise—currently `call` (`ToolCall`, including `call.id` and inbound provider `details`) and `signal` (`AbortSignal`).
- **What stays out:**
  - **Application dependencies, state, and progress sinks:** Pass clients, databases, workspaces, and out-of-band emitters via closures rather than attaching them to `ToolContext`.
  - **Tool metadata (`spec.name`, `spec.schema`):** Already known where the tool is defined.
  - **Conversation history (`messages`):** Excluded so tool execution stays scoped to the individual call rather than branching on prior transcript state.
- **Middleware forwarding:** Wrappers around `Tool<S>` or `ResultTool<S>` must pass `context` through intact (`known.run(input, context)` / `known.answer(input, context)`) rather than destructuring and rebuilding individual fields, so any future `ToolContext` additions propagate without breaking middleware.

### `loop(model, answer, dispatch?)`

Turns a provider into a stateless looping provider driven by an `Answer` callback and an optional tool-batch dispatcher (`dispatch`, defaulting to fail-fast `parallel`). `loop()` adds no system instructions and no tool specs to the request.

```ts
export type LoopRequest = {
  messages: readonly AnyMessage[];
  signal?: AbortSignal;
};

export type Answer = (
  call: ToolCall,
  signal?: AbortSignal,
) => Promise<ToolResult | null> | ToolResult | null;

export const loop: <R extends LoopRequest, Out extends Part>(
  model: Takes<R, Out | ToolResult>,
  answer: Answer,
  dispatch?: (answer: Answer) => Execute,
) => Takes<R, Out | ToolResult>;
```

```ts
import Anthropic from "@anthropic-ai/sdk";
import {
  anthropic,
  type AnthropicRequest,
} from "@ai-patterns/provider-anthropic";
import { textPart, toolResult } from "@ai-patterns/conversation";
import { loop, type Answer } from "@ai-patterns/agent-loop";

const claude = anthropic(new Anthropic());
const model = (request: Omit<AnthropicRequest, "settings">) =>
  claude({
    ...request,
    settings: { model: "claude-opus-5-5", max_tokens: 64000 },
  });

const answerClock: Answer = (call) =>
  call.name === "now"
    ? toolResult(call, [textPart(new Date().toISOString())])
    : null;

const withClock = loop(model, answerClock);
```

Execution order inside `loop(model, answer, dispatch?)`:

1. Inspect `pendingToolCalls(request.messages)`. If `calls.length > 0`, run `dispatch(answer)(calls, signal)` (skipping `dispatch` when no calls are pending), yielding and appending each returned `ToolResult`.
2. Recompute `pendingToolCalls(messages)`. If any call remains unanswered (including unowned `null` calls or mismatched `ToolResult.id`s), return immediately so the caller can handle the remaining pending calls.
3. Invoke `model({ ...request, messages })`, streaming and appending every chunk. If the model turn ends with `end === "pause"`, re-invoke `model` with the updated `messages` until the turn is no longer paused.
4. Recompute `pendingToolCalls(messages)`. If none remain, return; otherwise repeat from step 1.

See [Custom Agent Loop](/patterns/agent-loop) for the complete source of `loop()` and examples of modifying it directly.

### `answerWith(tools, rethrow?)`

Builds the `Answer` function used by `agentLoop()` and `agentWith()`.

```ts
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

export const answerWith: (
  tools: readonly AnyTool[],
  rethrow?: (error: unknown) => boolean,
) => Answer;
```

Use `readonly AnyTool[]` (rather than `readonly Tool<ToolSpec>[]`) in custom helpers that accept mixed `tool()` and `resultTool()` arrays, because each runner is contravariant in its parsed `input` type.

For each incoming `ToolCall`, `answerWith(tools, rethrow?)`:

1. Finds the matching tool in `tools` by `known.spec.name === call.name`. If none matches, returns `null` (leaving the call pending).
2. Validates `call.input` with `parse(found.spec.schema, call.input)`:
   - If `isSchemaError(error)` is true, rethrows `error` (schema bugs are never sent to the model).
   - If `signal` is aborted, rethrows via `signal.throwIfAborted()`.
   - Otherwise, invalid model input returns `toolFailure(call, error)` so the model can self-correct—even when `rethrow` is provided.
3. Invokes the matching tool with `signal ? { call, signal } : { call }`:
   - For a `tool()`: awaits `found.run(parsed, context)` and wraps the returned `Output` with `toolResult(call, output)`.
   - For a `resultTool()`: awaits `found.answer(parsed, context)`. If `null`, returns `null`; otherwise constructs `toolResult(call, outcome.content, { error: outcome.error })` and attaches `outcome.settings` when defined.
4. On errors thrown by the runner:
   - If `isSchemaError(error)` or `rethrow?.(error)` is true, rethrows `error` directly (useful for fatal harness errors such as `BudgetExceededError`, retryable workflow activity errors, or programmer bugs).
   - Calls `signal?.throwIfAborted()` so request cancellations propagate instead of becoming tool failures.
   - Otherwise returns `toolFailure(call, error)` so the model can read and recover from the failure.

### `withTools(provider, tools)`

Wraps a `Provider` so `tools` (`AnyTool` values or bare `ToolSpec`s) are prepended onto `request.tools` on every call, enforcing unique tool names across `tools` (synchronously at creation) and against caller-supplied `request.tools` (on the first stream read before invoking `provider`).

```ts
export const withTools: <
  R extends AgentLoopRequest,
  C extends Part,
  const T extends readonly (AnyTool | ToolSpec)[],
>(
  provider: (request: R) => AsyncIterable<C>,
  tools: T,
) => (request: R) => AsyncIterable<C>;
```

`agentLoop()` and `agentWith()` are thin wrappers over `withTools()`. Use `withTools()` directly with `loop()` or `loopWith()` whenever you customize `answerWith(tools, rethrow)`, `spans.answer()`, `firstAnswer()`, or `durableAnswer()` without repeating duplicate-name checks or `request.tools` merging:

```ts
import Anthropic from "@anthropic-ai/sdk";
import {
  anthropic,
  type AnthropicRequest,
} from "@ai-patterns/provider-anthropic";
import { textPart } from "@ai-patterns/conversation";
import { answerWith, loop, tool, withTools } from "@ai-patterns/agent-loop";

class BudgetExceededError extends Error {}

const claude = anthropic(new Anthropic());
const model = (request: Omit<AnthropicRequest, "settings">) =>
  claude({
    ...request,
    settings: { model: "claude-opus-5-5", max_tokens: 64000 },
  });

const ping = tool(
  {
    name: "ping",
    description: "Check connectivity.",
    schema: { type: "object", properties: {} },
  },
  async () => [textPart("pong")],
);

const tools = [ping];
const agent = withTools(
  loop(model, answerWith(tools, (err) => err instanceof BudgetExceededError)),
  tools,
);
```

### `firstAnswer(...answers)`

Composes multiple `Answer` handlers left-to-right into a single `Answer` callback, returning the first non-`null` `ToolResult` (or `null` when no handler owns the call).

```ts
export const firstAnswer: (...answers: readonly Answer[]) => Answer;
```

```ts
import Anthropic from "@anthropic-ai/sdk";
import {
  anthropic,
  type AnthropicRequest,
} from "@ai-patterns/provider-anthropic";
import { textPart, toolResult } from "@ai-patterns/conversation";
import {
  answerWith,
  firstAnswer,
  loop,
  tool,
  type Answer,
} from "@ai-patterns/agent-loop";

const claude = anthropic(new Anthropic());
const model = (request: Omit<AnthropicRequest, "settings">) =>
  claude({
    ...request,
    settings: { model: "claude-opus-5-5", max_tokens: 64000 },
  });

const ping = tool(
  {
    name: "ping",
    description: "Check connectivity.",
    schema: { type: "object", properties: {} },
  },
  async () => [textPart("pong")],
);

const externalAnswer: Answer = (call) =>
  call.name === "server_time"
    ? toolResult(call, [textPart(new Date().toISOString())])
    : null;

const answer = firstAnswer(answerWith([ping]), externalAnswer);
const agent = loop(model, answer);
```

Behavioral rules of `firstAnswer(...answers)`:

- **First match wins:** Stops at the first handler returning a non-`null` `ToolResult` (including `toolFailure()`).
- **Propagates errors:** Thrown errors (such as `SchemaError`, aborts, or fatal harness errors) rethrow immediately instead of falling through to later handlers.
- **Preserves pending calls:** Returns `null` when called with zero handlers or when every handler returns `null`, leaving unhandled calls for `pendingToolCalls()`.
- **Forwards `signal`:** Passes `signal` unchanged to each attempted handler.
- **Algebraic properties:** Associative (`firstAnswer(firstAnswer(a, b), c)` equals `firstAnswer(a, firstAnswer(b, c))`), with `firstAnswer()` (`() => null`) as identity.
- **Execution only:** `firstAnswer()` composes `Answer` dispatch only; when calling `loop()` directly, merge the `ToolSpec`s for every handler onto `request.tools`. For plain `Tool<S>[]` arrays, concatenate arrays directly (`agentLoop(model, [...toolsA, ...toolsB])`).

### `loopWith(model, execute, session, options?)`

Turns a provider into a looping provider backed by a pluggable `Execute` tool-batch dispatcher and a `Session` history owner.

```ts
export type Execute = (
  calls: readonly ToolCall[],
  signal?: AbortSignal,
) => AsyncIterable<ToolResult>;

export type Session = {
  messages: () => readonly AnyMessage[] | Promise<readonly AnyMessage[]>;
  set: (messages: readonly AnyMessage[]) => void | Promise<void>;
  commitTurn: (
    reply: readonly AnyMessage[],
    results: readonly ToolResult[],
  ) => void | Promise<void>;
};

export type LoopWithOptions = {
  readonly checkpoint?: "batch" | "tool";
};

export const loopWith: <R extends LoopRequest, Out extends Part>(
  model: Takes<R, Out | ToolResult>,
  execute: Execute,
  session: Session,
  options?: LoopWithOptions,
) => Takes<R, Out | ToolResult>;
```

Key behaviors of `loopWith(model, execute, session, options?)`:

- **Full-history entry contract:** Calls `await session.set(request.messages)` on entry—pass `[...(await session.messages()), user(...)]` rather than delta messages so entry stays idempotent under retries.
- **Entry resume & single-source-of-truth validation:** Checks `pendingToolCalls(await session.messages())` before calling `model` (passing `reply = []` to `session.commitTurn([], results)` on resumed calls), and checks `pendingToolCalls(await session.messages())` after tool execution to detect partial approval pauses and duplicate or mismatched `ToolResult.id`s.
- **Pre-`End` persistence & checkpoint modes (`options.checkpoint`):** Persists non-tool replies (`isEnd(chunk) && pendingToolCalls(reply).length === 0`) *before* yielding `End`, so an early consumer `break` on `End` never drops a final or paused reply.
  - **`"batch"` (default):** Holds `reply` and `ToolResult`s in memory until `execute` finishes (or exits `finally`), calling `session.commitTurn(reply, results)` once per batch (or `session.set()` if zero calls were answered). Ideal for `steerableSession` steering drains, per-turn footers, and `parallel()` batches.
  - **`"tool"` (WAL / per-tool durability):** Persists `reply` (`model([tool_1, ...])`) via `session.set()` before invoking `execute`, then commits each completed `ToolResult` via `await session.commitTurn([], [result])` **before** yielding `result`. Ideal for crash-resumable sequential harnesses (such as `@ai-patterns/cli`), guaranteeing that `SIGKILL` during `tool_1` keeps the same `call.id` on resume and `SIGKILL` during `tool_2` never re-runs `tool_1`.
- **Pure `ToolResult` streaming:** Under `"batch"` mode, yields each `ToolResult` from `execute` to the caller *before* calling `session.commitTurn(reply, results)`. Under `"tool"` mode, commits each `ToolResult` before yielding so direct consumers inspecting `session.messages()` on `isToolResult` already see the flushed state; `Session` implementations that append in-band footers still do so on a copy without mutating the yielded `ToolResult`.
- **Fail-fast concurrency guard:** A `Session` belongs to one active run at a time. Overlapping concurrent calls sharing the same `Session` instance throw immediately (`WeakSet<Session>` guard) instead of silently interleaving writes. Construct a fresh `Session` per concurrent request or user session at the composition root.

### `agentWith(model, tools, session, dispatch?)`

Wraps `model`, `tools`, and `session` into a single `Provider` backed by `loopWith()`—mirroring `agentLoop()`'s synchronous duplicate-name validation, `request.tools` collision check, and `ToolSpec` merging while accepting a `Session` and optional batch dispatcher (`dispatch`, defaulting to `parallel`).

```ts
export const agentWith: <
  R extends AgentLoopRequest,
  Out extends Part,
  const T extends readonly AnyTool[],
>(
  model: Takes<R, Out | ToolResult>,
  tools: T,
  session: Session,
  dispatch?: (answer: Answer) => Execute,
) => Takes<R, Out | ToolResult>;
```

```ts
import Anthropic from "@anthropic-ai/sdk";
import {
  anthropic,
  type AnthropicRequest,
} from "@ai-patterns/provider-anthropic";
import {
  text,
  textPart,
  user,
  type AnyMessage,
} from "@ai-patterns/conversation";
import {
  agentWith,
  attachTurn,
  sequential,
  tool,
  type Session,
} from "@ai-patterns/agent-loop";

const claude = anthropic(new Anthropic());
const model = (request: Omit<AnthropicRequest, "settings">) =>
  claude({
    ...request,
    settings: { model: "claude-opus-5-5", max_tokens: 64000 },
  });

let live: readonly AnyMessage[] = [];
const session: Session = {
  messages: () => live,
  set: (next) => {
    live = next;
  },
  commitTurn: (reply, results) => {
    live = attachTurn(live, reply, results);
  },
};

const echo = tool(
  {
    name: "echo",
    description: "Echo text.",
    schema: {
      type: "object",
      properties: { value: { type: "string" } },
      required: ["value"],
    },
  },
  async ({ value }) => [textPart(value)],
);

const agent = agentWith(model, [echo], session, sequential);
const history = [...(await session.messages()), user(textPart("Say hi"))];
const answer = await text(agent({ messages: history }));
```

### `parallel(answer)`, `sequential(answer)`, `attachTurn(base, reply, results)`, and `memorySession(initial?)`

- **`parallel(answer)`:** Runs all `calls` concurrently and yields non-`null` `ToolResult`s in call order once the batch settles. On the first thrown error, aborts all sibling calls via a linked per-batch `AbortController` and awaits `Promise.allSettled()` teardown before rethrowing (skipping the `AbortController` wrapper on single-call turns).
- **`sequential(answer)`:** Runs `calls` one at a time in order, yielding each non-`null` `ToolResult` as soon as it finishes (ideal for stateful tools such as `bash`).
- **`attachTurn(base, reply, results)`:** Folds `[...base, ...reply]` and each `ToolResult` using `append()`, handling both fresh turns (`reply = [modelTurn]`) and resumed partial turns (`reply = []`, merging new results into an existing trailing `ToolMessage`).
- **`memorySession(initial?)`:** Creates an in-memory `Session` backed by `attachTurn()`, defensively cloning `initial` and `set()` arrays. Use it for tests, prototypes, or as the inner store for wrappers such as `compactingSession(memorySession(), ...)`. For concurrent runs without shared session state, prefer stateless `loop()` / `agentLoop()` (with optional `dispatch`) or construct a fresh `memorySession()` per run.

### `createThread(agent, session)` (`Thread`)

Wraps an already-composed stateful `Provider` (`agentWith()` or `loopWith()`) and its `Session` into a minimal, 4-method interactive conversation handle (`Thread`). Unlike `agentWith()`, `Thread` is deliberately **not** a `Provider`: it owns conversation-level transaction safety—delta user input (`send`), durable stop-and-resume (`resume`), teardown-awaiting cancellation with `beforePrompt` rollback (`cancel`), and read-only transcript inspection (`messages`)—while streaming the wrapped `Provider`'s canonical `C | End` chunks directly.

```ts
export type ThreadInput = string | readonly Part[];

export type ThreadOptions<Extra extends object = Record<never, never>> =
  Extra & {
    readonly signal?: AbortSignal;
  };

export type Thread<
  C extends Part = Part | ToolResult,
  Extra extends object = Record<never, never>,
> = {
  readonly send: (
    input: ThreadInput,
    options?: ThreadOptions<Extra>,
  ) => AsyncIterable<C | End>;
  readonly resume: (
    results?: readonly ToolResult[],
    options?: ThreadOptions<Extra>,
  ) => AsyncIterable<C | End>;
  readonly cancel: (reason?: string) => Promise<void>;
  readonly messages: () => Promise<readonly AnyMessage[]>;
};

export function createThread<R extends LoopRequest, C extends Part>(
  agent: (request: R) => AsyncIterable<C | End>,
  session: Session,
): Thread<C, Omit<R, "messages" | "signal">>;
```

`Execute<R>` accepts an optional 3rd `request?: R` parameter (`(calls, signal?, request?) => AsyncIterable<ToolResult>`), forwarded automatically by `loop()` and `loopWith()`. That lets per-call resolution data (such as approved tool call IDs) flow through `thread.resume([], { approved: [call.id] })` as plain request data with zero mutable closure slots:

```ts
import Anthropic from "@anthropic-ai/sdk";
import {
  anthropic,
  type AnthropicRequest,
} from "@ai-patterns/provider-anthropic";
import {
  pendingToolCalls,
  textPart,
  toolFailure,
  type AnyMessage,
} from "@ai-patterns/conversation";
import {
  agentWith,
  createThread,
  memorySession,
  tool,
  type Execute,
} from "@ai-patterns/agent-loop";

type ApprovalRequest = Omit<AnthropicRequest, "settings"> & {
  readonly approved?: readonly string[];
};

const claude = anthropic(new Anthropic());
const model = (request: ApprovalRequest) =>
  claude({
    ...request,
    settings: { model: "claude-opus-5-5", max_tokens: 64000 },
  });

const writeFile = tool(
  {
    name: "write_file",
    description: "Write a file.",
    schema: {
      type: "object",
      properties: { path: { type: "string" } },
      required: ["path"],
    },
  },
  async ({ path }) => [textPart(`wrote ${path}`)],
);

const session = memorySession();
const agent = agentWith(
  model,
  [writeFile],
  session,
  (answer): Execute<ApprovalRequest> =>
    async function* (calls, signal, req) {
      const approved = new Set(req?.approved ?? []);
      for (const call of calls) {
        if (!approved.has(call.id)) return;
        const res = await answer(call, signal);
        if (res !== null) yield res;
      }
    },
);

const thread = createThread(agent, session);

for await (const chunk of thread.send("Create notes.md")) {
  void chunk;
}

// Derive pending calls directly from `thread.messages()` (works across process restarts).
const [pending] = pendingToolCalls(await thread.messages());
if (pending) {
  // Approve via Extra data, deny via ToolResult[], or abort via `await thread.cancel()`.
  for await (const chunk of thread.resume([], { approved: [pending.id] })) {
    void chunk;
  }
}

// Or deny without executing:
// for await (const chunk of thread.resume([toolFailure(pending, new Error("denied"))])) {}
void toolFailure;
void ([] as AnyMessage[]);
```

- **Behavioral invariants:**
  - `send()` rejects if a run is active or if `pendingToolCalls(await session.messages()).length > 0`.
  - `resume(results?, options?)` rejects if a run is active or if no pending tool calls exist; caller-supplied `results` are folded onto `session` via `attachTurn()`.
  - `cancel(reason?)` is idempotent: aborts and awaits full teardown + rollback when running, rolls back turn-1 pauses cleanly to `beforePrompt` (or attaches `toolFailure` for multi-turn / post-restart pauses), and is a no-op when idle.
  - Because `Thread` is a plain 4-method interface, applications using Level 2 revision-DAG `Session`s (such as SQLite branching stores) can implement `Thread` directly with custom rollback semantics while keeping Views unchanged.

### `capped(checkBudget)`

Decorates an agent `Provider` to enforce turn or spend budgets between turns without hiding the `Provider` boundary:

```ts
export const capped: (
  checkBudget: (turn: number) => void,
) => <R, Out extends Part>(agent: Takes<R, Out>) => Takes<R, Out>;
```

- **Final-answer grace:** `checkBudget(turn)` (where `turn` is the 1-indexed count of completed turns in the current invocation) runs only when the loop is about to continue—meaning the completed turn emitted at least one `tool_call` or ended with `reason === "pause"`. A final answer on turn `N` with no tool calls succeeds cleanly.
- **Throws before tool execution:** Pair `capped()` with a meter from [`@ai-patterns/catalog`](/packages/catalog) to enforce both `maxTurns` and `maxDollars`:

```ts
import {
  isEnd,
  type AnyMessage,
  type Part,
  type Provider,
} from "@ai-patterns/conversation";
import { agentLoop, capped } from "@ai-patterns/agent-loop";
import { createMeter } from "@ai-patterns/catalog";

const meter = createMeter(entry.price);
const metered: Provider<AnyMessage, Part> = async function* (req) {
  for await (const chunk of entry.model(req)) {
    if (isEnd(chunk)) meter.record(chunk.usage);
    yield chunk;
  }
};

const guarded = capped((turn) => {
  if (turn >= 40) throw new Error("maxTurns (40) reached");
  if (meter.stats().dollars >= 5) throw new Error("maxDollars ($5) reached");
})(agentLoop(metered, tools));
```

### `withPromptGuard(session)`

Decorates a session-backed agent `Provider` (`agentWith` / `loopWith`) so errors or mid-turn aborts never leave `session` corrupted:

```ts
export const withPromptGuard: (
  session: Session,
) => <R, Out extends Part>(agent: Takes<R, Out>) => Takes<R, Out>;
```

Snapshots `session.messages()` on entry. If the wrapped stream throws before producing any `text` or `End` chunk—or throws while leaving an orphaned `tool_call` (`pendingToolCalls(current).length > 0`) or a trailing unanswered `"user"` message—`withPromptGuard()` rolls `session` back cleanly to the pre-prompt snapshot via `session.set(beforePrompt)` before rethrowing.

> [!NOTE]
> **`withPromptGuard()` vs. `createThread()` under `checkpoint: "tool"`:** `withPromptGuard()` does not track whether an earlier tool in the current batch already produced a `ToolResult`—it rolls all the way back to `beforePrompt` whenever `pendingToolCalls(current).length > 0`. Prefer `createThread(agent, session)` when pairing with `loopWith(..., { checkpoint: "tool" })` so aborting during `tool_2` preserves `tool_1`'s committed result (while still rolling back to `beforePrompt` if `tool_1` aborts before yielding a result).

## Request Forwarding, System Prompts & Tool Merging

`agentLoop()` accepts the same request shape as its underlying `model`:

- **`request.tools`:** Appended after the loop's own `specs` (`[...specs, ...(request.tools ?? [])]`). `agentLoop()` has no runner for `request.tools`, so calls to those tools remain pending in history for the caller to resolve.
- **All other fields:** `system`, `settings`, `shape`, `signal`, and any custom fields are forwarded to `model` unchanged on every turn.

### Binding System Prompts

`agentLoop()` does not bake in a `system` parameter or prompt-joining rule. Pass `system` on each request, or bind `system` in a provider closure using the same pattern used for `settings`:

```ts
import Anthropic from "@anthropic-ai/sdk";
import {
  anthropic,
  type AnthropicRequest,
} from "@ai-patterns/provider-anthropic";
import { textPart } from "@ai-patterns/conversation";
import { agentLoop, tool } from "@ai-patterns/agent-loop";

const claude = anthropic(new Anthropic());
const researcherModel = (request: Omit<AnthropicRequest, "settings">) =>
  claude({
    ...request,
    system: [
      textPart("You are a researcher."),
      ...(request.system ?? []),
    ],
    settings: { model: "claude-opus-5-5", max_tokens: 64000 },
  });

const ping = tool(
  {
    name: "ping",
    description: "Check connectivity.",
    schema: { type: "object", properties: {} },
  },
  async () => [textPart("pong")],
);

const researcher = agentLoop(researcherModel, [ping]);
```

Because `agentLoop()` returns a `Provider`, nesting `agentLoop()` layers tools (`agentLoop(agentLoop(model, [x]), [y])`), and `agentLoop(model, [])` behaves identically to `model`.

### Human-in-the-Loop & Approval Tools

Pass a runnerless `ToolSpec` in `request.tools` whenever an agent loop must ask a user for input or approval before proceeding. When the model calls that tool, `agentLoop()` yields the call and stops; the caller answers it with `toolResult()` and invokes the loop again to continue (see [Pending Tool Calls](/guide/pending-tool-calls)):

```ts
import Anthropic from "@anthropic-ai/sdk";
import {
  anthropic,
  type AnthropicRequest,
} from "@ai-patterns/provider-anthropic";
import {
  append,
  pendingToolCalls,
  textPart,
  toolResult,
  user,
  type AnyMessage,
  type ToolSpec,
} from "@ai-patterns/conversation";
import { agentLoop } from "@ai-patterns/agent-loop";

const claude = anthropic(new Anthropic());
const model = (request: Omit<AnthropicRequest, "settings">) =>
  claude({
    ...request,
    settings: { model: "claude-opus-5-5", max_tokens: 64000 },
  });

const researcher = agentLoop(model, []);

const askPerson = {
  name: "ask_person",
  description: "Ask the user a clarifying question.",
  schema: {
    type: "object",
    properties: { question: { type: "string" } },
    required: ["question"],
  },
} as const satisfies ToolSpec;

let history: readonly AnyMessage[] = [user(textPart("What is the capital?"))];

for await (const chunk of researcher({ messages: history, tools: [askPerson] })) {
  history = append(history, chunk);
}

// The loop stopped with an unanswered `ask_person` call.
for (const call of pendingToolCalls(history)) {
  history = append(history, toolResult(call, [textPart("Peru")]));
}

// Re-invoke the loop with the tool result appended to resume.
for await (const chunk of researcher({ messages: history, tools: [askPerson] })) {
  history = append(history, chunk);
}
```

## Behavioral Rules & Limits

### Fixed Rules of `agentLoop()`

| Scenario | Behavior of `agentLoop()` |
|---|---|
| Multiple tool calls in one turn | Executed concurrently via `Promise.all` |
| Turn count limit | Unlimited |
| Paused turn (`end === "pause"`) | Re-sent to `model` automatically with updated history |
| Tool runner throws a runtime error | Converted to `toolFailure(call, error)` for the model; loop continues |
| Schema error (`isSchemaError`) or aborted `signal` | Rethrown to the caller; not sent to the model |
| Tool call with no matching runner (or a `resultTool` returning `null`) | Left pending; stream returns so the caller can answer it |
| `request.tools` provided | Appended after the loop's own `tools` |
| Duplicate name among loop's own `tools` | `agentLoop()` throws synchronously on creation |
| Name collision between loop `tools` and `request.tools` | Returned stream throws on first read, before calling `model` |
| Other request fields (`system`, `settings`, `shape`, `signal`, etc.) | Forwarded to `model` unchanged |

### Customizations Without Forking `agentLoop()`

Four common changes require no fork of `agentLoop()`—each is a small wrapper shown in [Middleware Around an Agent](/patterns/middleware):

- **Observability:** Wrap `model` or the agent loop with `traced()` from [`@ai-patterns/observer`](/packages/observer) (see [Tracing Providers](/patterns/tracing)).
- **Turn limits:** Wrap the agent loop in a provider that stops reading after a fixed number of `End` chunks. Calling it again with the folded history resumes from where it stopped.
- **Approval before tool execution:** Pass a runnerless `ToolSpec` in `request.tools` (see [Human-in-the-Loop & Approval Tools](#human-in-the-loop-approval-tools)).
- **Sequential tool execution:** Wrap each tool's `run` function with a promise queue/lock. `loop()` still starts the calls together, and the wrappers execute them one at a time in call order.

### Limits

- **Strip unfinished turns before resuming:** Stop-and-resume equivalence applies only between complete turns and between tool results. If a stream terminated before its `End` chunk, `history` ends with a model message lacking `end`. Remove that incomplete message before calling the agent loop again.
- **Sub-agent internals are hidden from the outer stream:** When a nested provider runs inside a tool runner, the outer stream receives only the tool result, not the sub-agent's intermediate turns or token usage. Wrap the sub-agent provider with `traced()` from [`@ai-patterns/observer`](/packages/observer) to observe sub-agent work out-of-band without modifying either agent (see [Observing Sub-Agents](/patterns/observing-sub-agents)).
- **Sub-agents cannot pause for external tool calls inside `text()`:** Calling a sub-agent inside a tool runner via `text(subAgent(...))` expects it to run to completion. If the sub-agent stops on an unhandled tool call, `text()` throws and the outer model receives a `toolFailure`. Resuming a paused sub-agent requires persisting the sub-agent's own history externally.
- **Unique tool names per model call:** Two tools on the same `agentLoop()` with the same name throw at creation. A collision between a loop tool and `request.tools` throws on the first read of the stream—this includes wrapping one `agentLoop()` inside another, because the outer loop's tools arrive in the inner loop's `request.tools`. By contrast, a sub-agent invoked inside a tool runner receives its own request and may reuse tool names.
- **Closure boundary:** `agentLoop()` closes over `model`, `tools`, and `loop()`. Wrapping an already-created loop sees only the outer stream; it cannot wrap individual tool runners or modify requests sent to `model` on subsequent turns inside a single run (such as reloading history edited on disk mid-run). Export plain `{ system, tools }` definitions when callers need those hooks (see [Sharing Agents as Plain Data](/patterns/sharing-an-agent)).

## Invariants

Every agent loop satisfies four tested invariants regardless of model output:

1. **Nested loops compose on fresh turns:** On a turn with no pre-existing pending tool calls, `loop(loop(model, innerAnswer), outerAnswer)` resolves every tool call to the same result as `loop(model, firstAnswer(innerAnswer, outerAnswer))`. Only the ordering of `ToolResult` entries inside a tool message can differ when an outer-loop call precedes an inner-loop call in the same turn. Prefer `loop(model, firstAnswer(innerAnswer, outerAnswer))` when resuming histories that already contain pending calls, when tool-result order matters, or when all handlers should share one concurrent batch.
2. **Nested agent loops compose:** `agentLoop(agentLoop(model, [x]), [y])` sends the exact same tools (`[x, y]`) and forwarded request fields on every model request as `agentLoop(model, [x, y])` and produces the same history (up to that same tool-result ordering).
3. **Unhandled calls propagate outward:** Any call without a matching runner stays unanswered in history. Enclosing loops forward calls they do not own in the same way, so each call reaches the first enclosing loop with a runner for it, or the top-level caller.
4. **Stop-and-resume equivalence:** Folding an agent loop's stream onto `history`, stopping after any completed turn (with none, some, or all of that turn's tool calls answered), and calling it again with the folded `history` yields the same final history as running uninterrupted (for a deterministic model).
