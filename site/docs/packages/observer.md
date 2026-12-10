# @ai-patterns/observer

## Overview & Install

`@ai-patterns/observer` provides stateless provider wrappers for inspecting requests, streamed chunks, failures, and sub-agent execution in [`@ai-patterns/conversation`](/guide/) without modifying models, agents, or tools.

```sh
npm install @ai-patterns/conversation @ai-patterns/observer
```

The package exports two independent observation mechanisms:

- **`traced(provider, see)`:** Emits structured lifecycle events (`Seen`) for every request, chunk, and termination of a single provider.
- **`open()`, `heard()`, and `inView()`:** Surfaces work performed inside an agent's tools (such as sub-agents) into the outer consumer's stream on demand.

Core design properties:

- **Invisible to wrapped providers:** Observation is wired at composition time; models, agents, and tools need no logging or tracing hooks.
- **Preserves the provider interface:** Wrapped providers accept the same requests and stream the same chunks as the underlying provider.
- **No logging or storage opinions:** Events are delivered as plain values for you to log, trace, aggregate, or discard.
- **No options object:** Depends only on `@ai-patterns/conversation` (works with [`@ai-patterns/agent`](/packages/agent) or any custom loop). To customize behavior beyond the fixed rules below, copy and edit the short implementations in [Tracing Providers](/patterns/tracing) and [Observing Sub-Agents](/patterns/observing-sub-agents).

## Tracing a Provider (`traced`)

`traced(provider, see)` returns a provider that behaves identically to `provider` while synchronously invoking `see(event)` for every lifecycle event.

```ts
export const traced: <R, Out extends Part>(
  provider: Takes<R, Out>,
  see: (seen: Seen<R, Out>) => void,
) => Takes<R, Out>;
```

```ts
import Anthropic from "@anthropic-ai/sdk";
import {
  anthropic,
  type AnthropicRequest,
} from "@ai-patterns/provider-anthropic";
import {
  isEnd,
  isToolCall,
  text,
  textPart,
  user,
} from "@ai-patterns/conversation";
import { traced } from "@ai-patterns/observer";

const claude = anthropic(new Anthropic());
const model = (request: Omit<AnthropicRequest, "settings">) =>
  claude({
    ...request,
    settings: { model: "claude-opus-5-5", max_tokens: 64000 },
  });

const watched = traced(model, (seen) => {
  if (seen.type === "asked") {
    console.log(`asked with ${seen.request.messages.length} messages`);
  }
  if (seen.type === "chunk" && isToolCall(seen.chunk)) {
    console.log(`tool call: ${seen.chunk.name}`);
  }
  if (seen.type === "chunk" && isEnd(seen.chunk)) {
    console.log(`end: ${seen.chunk.reason}, ${seen.chunk.usage?.output} tokens`);
  }
  if (seen.type === "failed") {
    console.log(`failed: ${String(seen.error)}`);
  }
});

const reply = await text(
  watched({ messages: [user(textPart("What is the capital of Peru?"))] }),
);
```

### `Seen` Lifecycle Events

| `seen.type` | Payload Fields | Trigger |
|---|---|---|
| `"asked"` | `request: R` | Once, on the first read of the returned stream |
| `"chunk"` | `chunk: Out \| End` | Once per chunk from `provider`, before yielding it to the consumer |
| `"finished"` | — | The stream completed normally |
| `"failed"` | `error: unknown` | `provider` threw; the same `error` is rethrown to the consumer |
| `"left"` | — | The consumer stopped reading before completion (`break`, `return`, or `iterator.return()`) |

Key properties of `traced()`:

- **Guaranteed single terminal event:** Every run that emits `"asked"` emits exactly one terminal event (`"finished"`, `"failed"`, or `"left"`) as its final event. Resources opened on `"asked"` (spans, timers, log records) can always be closed on the terminal event.
- **Layer-agnostic placement:** Wrapping `model` inside an agent traces each individual model request. Wrapping the agent itself traces the single outer request plus every streamed turn and tool result.
- **Custom labeling via closures:** `traced()` adds no labels or formatting. Bind a label in your callback closure (for example, `traced(model, logFor("researcher"))`).

### Tracing a Provider with Bound Settings

When a closure binds vendor settings onto a provider, wrapping the outer closure with `traced()` only sees requests *without* `settings`. To inspect the bound `settings` in `seen.request`, wrap the underlying vendor provider with `traced()` before binding its settings:

```ts
import Anthropic from "@anthropic-ai/sdk";
import {
  anthropic,
  type AnthropicRequest,
} from "@ai-patterns/provider-anthropic";
import { traced } from "@ai-patterns/observer";

const claude = anthropic(new Anthropic());
const watchedClaude = traced(claude, (seen) => {
  if (seen.type === "asked") {
    console.log(`model: ${seen.request.settings.model}`);
  }
});

const opus = (request: Omit<AnthropicRequest, "settings">) =>
  watchedClaude({
    ...request,
    settings: { model: "claude-opus-5-5", max_tokens: 64000 },
  });
```

For full runnable recipes (structured logs, spans, usage aggregation), see [Tracing Providers](/patterns/tracing).

## Observing Sub-Agents (`open`, `heard`, `inView`)

When an agent invokes a sub-agent inside a tool runner, the outer agent's stream only contains the final `ToolResult`—not the sub-agent's intermediate turns, tool calls, or token usage.

`open()`, `heard()`, and `inView()` surface sub-agent activity into the outer stream without modifying any agent implementation, provided the parent agent accepts its sub-agent provider as a parameter:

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
import { agent, tool } from "@ai-patterns/agent";
import { heard, inView, isWork, open } from "@ai-patterns/observer";

const claude = anthropic(new Anthropic());
const model = (request: Omit<AnthropicRequest, "settings">) =>
  claude({
    ...request,
    settings: { model: "claude-opus-5-5", max_tokens: 64000 },
  });

const researcher = agent(model, [textPart("You are a researcher.")], []);

const leadWith = (subAgent: typeof model) =>
  agent(
    model,
    [textPart("You are the lead.")],
    [
      tool(
        {
          name: "research",
          description: "Delegate one research task to the researcher.",
          schema: {
            type: "object",
            properties: { task: { type: "string" } },
            required: ["task"],
          },
        },
        async ({ task }, signal) => {
          const reply = await text(
            subAgent({ messages: [user(textPart(task))], signal }),
          );
          return [textPart(reply)];
        },
      ),
    ],
  );

// Wire sub-agent observation once at composition time.
const lead = open((say) =>
  leadWith(heard(() => "researcher", researcher, say)),
);

const question: readonly AnyMessage[] = [
  user(textPart("What is the capital of Peru?")),
];

// Unobserved consumer: reads `lead` like any standard provider.
const plainAnswer = await text(lead({ messages: question }));

// Observed consumer: wraps `lead` with `inView()` to receive interleaved `Work` chunks.
let history: readonly AnyMessage[] = question;
for await (const chunk of inView(lead)({ messages: history })) {
  if (isWork(chunk)) {
    // Sub-agent activity: inspect or stream to UI, do not append to outer history.
    console.log(chunk.by, chunk.part.type);
  } else {
    // Outer agent's own chunks: fold into history as usual.
    history = append(history, chunk);
  }
}
```

### Primitive Roles: `open`, `heard`, and `inView`

- **`open(make)`:** Calls `make(say)` at the first read of each request and strips `request.hear` before forwarding the request to the resulting provider. When called through `inView()`, `say` forwards `Work` events to the observer; otherwise `say` is a no-op and the provider's stream is unchanged.
- **`heard(who, provider, say)`:** Wraps `provider` so every chunk it produces (including nested `Work` from deeper sub-agents) is emitted to `say` as `{ type: "work", by: who(request), part: chunk }`. Yields only `provider`'s own non-`Work` chunks to its direct caller, so tool runners cannot tell the provider is wrapped. `who(request)` is invoked per request so concurrent or repeated runs can be labeled from request data.
- **`inView(provider)`:** Consumer-side wrapper that attaches a `hear` callback and a combined `AbortSignal` to the request, interleaving incoming `Work` chunks with `provider`'s own chunks as they arrive.

### Filtering, Nesting, and Folding `Work`

- **Keep `Work` out of the outer history:** A consumer using `inView()` is responsible for checking `isWork(chunk)` and excluding `Work` parts from `append(history, chunk)`. TypeScript blocks inserting `Work` into vendor-narrowed history types (such as `readonly AnthropicMessage[]`); wider message types allow it at compile time and fail at request time when sent to a vendor.
- **Arbitrary nesting depth:** Passing an `open()` agent as a sub-agent to another `open()` agent nests `Work` inside `Work` (`work.part` is itself a `Work`), preserving the full delegation path (`by` at each level).
- **Folding sub-agent runs:** Passing the unwrapped `part` values of a single sub-agent run into `append()` builds a standard conversation history that can be persisted, rendered, or passed to `totalUsage()`.

For runnable multi-level and usage-tracking examples, see [Observing Sub-Agents](/patterns/observing-sub-agents).

## Public API & Event Shapes

### Exported Signatures

```ts
import type { End, Part, Takes } from "@ai-patterns/conversation";

export type Seen<R, Out extends Part> =
  | { type: "asked"; request: R }
  | { type: "chunk"; chunk: Out | End }
  | { type: "finished" }
  | { type: "failed"; error: unknown }
  | { type: "left" };

export const traced: <R, Out extends Part>(
  provider: Takes<R, Out>,
  see: (seen: Seen<R, Out>) => void,
) => Takes<R, Out>;

export type Work = { type: "work"; by: string; part: Part };
export type Say = (work: Work) => void;

export const isWork: (part: Part) => part is Work;

export const open: <R, Out extends Part>(
  make: (say: Say) => Takes<R, Out>,
) => Takes<R & { hear?: Say }, Out>;

export const inView: <R extends { signal?: AbortSignal }, Out extends Part>(
  provider: Takes<R & { hear?: Say }, Out>,
) => Takes<R, Out | Work>;

export const heard: <R extends { signal?: AbortSignal }, Out extends Part>(
  who: (request: R) => string,
  provider: Takes<R, Out>,
  say: Say,
) => Takes<R, Out>;
```

### Public Protocol Contract

Two identifiers form the stable contract between `@ai-patterns/observer` and external code:

- **The `work` part shape:** `{ type: "work", by: string, part: Part }`, narrowed with `isWork(part)`.
- **The `request.hear` field:** Added by `inView()` (and internally by `heard()`), consumed and removed by `open()`, and forwarded untouched by intermediate wrappers such as [`agent()`](/packages/agent).

## Behavioral Rules & Limits

### Function Comparison

| Behavior | `traced` | `open` | `heard` | `inView` |
|---|---|---|---|---|
| **Request passed to inner provider** | Original `request` unchanged | `request` with `hear` stripped | `request` with combined `signal` and `heard`'s own `hear` | `request` with combined `signal` and `inView`'s own `hear` |
| **Chunks yielded to caller** | Inner provider's chunks unchanged | Inner provider's chunks unchanged | Inner provider's own chunks only (no `Work`) | Inner provider's chunks interleaved with `Work` as emitted |
| **When inner provider is created/called** | At first stream read | `make(say)` called at first stream read, once per request | At first stream read | At first stream read |
| **On inner provider throw** | Emits `"failed"`, rethrows original error | Rethrows original error | Rethrows original error | Yields any queued `Work` emitted before the failure, then rethrows original error |
| **On early consumer exit** | Emits `"left"` | Closes inner provider stream | Aborts internal `signal` and calls `stream.return()` without awaiting it | Aborts internal `signal` and calls `stream.return()` without awaiting it |

### Key Runtime Details

- **Combined `AbortSignal` in `inView()` and `heard()`:** Both functions construct an internal `AbortController` combined with `request.signal` via `AbortSignal.any()`. The signal aborts when either `request.signal` aborts or the consumer leaves the stream early. Providers and tools that listen to `signal` stop; tools that ignore `signal` run to completion in the background with their output discarded.
- **No backpressure on `say`:** `inView()` does not wait for a slow consumer; `Work` events buffer in memory while the consumer is paused.
- **Exceptions thrown by `see`:** `traced()` invokes `see` directly without a `try/catch`; if `see` throws, the error propagates to the stream consumer.

### Limits

- **Concurrent runs with identical inputs share labels:** Requests contain no per-call ID. If two concurrent sub-agent calls match the same `who(request)` label, their `Work` parts interleave under the same `by` string unless `who` disambiguates them (for example, with an incrementing counter).
- **Providers only, not arbitrary tool internals:** `open()`, `heard()`, and `inView()` observe providers. To measure latency or capture raw exceptions inside a plain non-provider tool, wrap the tool's `run` function directly (see [Middleware Around an Agent](/patterns/middleware)).
- **Unknown `request.hear` field:** `inView()` and `heard()` attach `hear` to the request sent to the wrapped provider. If a strict provider rejects unrecognized request fields, place `open()` outside it so `hear` is stripped before reaching that provider.
- **Late `say` calls are dropped:** Any `Work` emitted after the observed provider's stream has ended is discarded.
- **Abandoned manual iterators do not emit `"left"`:** `for await` calls `iterator.return()` automatically on `break`, `return`, or thrown errors. If you consume a stream manually via `[Symbol.asyncIterator]()` and drop the iterator without calling `return()`, `traced()` never receives a terminal event.
- **Chunk-level granularity only:** `@ai-patterns/observer` sees `@ai-patterns/conversation` chunks, not raw HTTP payloads or wire-level transport events.

## Invariants

Four invariants are verified by the package test suite:

1. **Zero-overhead pass-through when unobserved:** `traced(provider, see)`, `open(() => provider)`, and `heard(who, provider, say)` each yield `provider`'s exact chunks one-for-one.
2. **History equivalence under `inView()`:** A consumer reading `inView(provider)` that skips `isWork(chunk)` folds the exact same conversation history as a consumer reading `provider` directly.
3. **Exactly one terminal event in `traced()`:** Every traced run that starts emits exactly one terminal event (`"finished"`, `"failed"`, or `"left"`), and it is always the last event emitted for that run.
4. **Pre-failure `Work` delivery:** Every `Work` event emitted before a provider throws is yielded by `inView()` before the error is thrown.
