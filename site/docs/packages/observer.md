# @ai-patterns/observer

## Overview & Install

`@ai-patterns/observer` provides a stateless provider wrapper (`traced`) for inspecting requests, streamed chunks, failures, and early exits in [`@ai-patterns/conversation`](/guide/) without modifying models, agents, or tools.

```sh
npm install @ai-patterns/conversation @ai-patterns/observer
```

Core design properties:

- **Invisible to wrapped providers:** Observation is wired at composition time; models, agents, and tools need no logging or tracing hooks.
- **Preserves the provider interface:** `traced()` accepts any provider and returns a provider with the exact same request type and chunk stream—no synthetic `Part` types and no extra `Request` fields.
- **No logging or storage opinions:** Events are delivered out-of-band as plain values (`Seen`) for you to log, trace, aggregate, or export (for example, to OpenTelemetry spans).
- **No options object:** Depends only on `@ai-patterns/conversation` (works with [`@ai-patterns/agent-loop`](/packages/agent-loop) or any custom loop). To customize behavior beyond the fixed rules below, copy and edit the short implementation in [Tracing Providers](/patterns/tracing).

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
- **Layer-agnostic placement:** Wrapping `model` inside an agent traces each individual model request. Wrapping the agent itself traces the single outer request plus every streamed turn and tool result. Wrapping a sub-agent provider before passing it to a parent agent traces sub-agent execution out-of-band without altering the parent's stream (see [Observing Sub-Agents](/patterns/observing-sub-agents)).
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

For full runnable recipes (structured logs, spans, usage aggregation, and sub-agent observation), see [Tracing Providers](/patterns/tracing) and [Observing Sub-Agents](/patterns/observing-sub-agents). For multi-level Rose Tree execution spans (`createSpans`, `foldSpan`, `toRoseTree`) and bi-directional per-tool prompts (`createAskChannel`), see [`@ai-patterns/spans`](/packages/spans). For nested OpenTelemetry `AsyncLocalStorage` span trees exported over OTLP to Datadog, Grafana Tempo, Honeycomb, or Langfuse, see [OpenTelemetry & Production Observability](/patterns/opentelemetry).

## Public API & Event Shapes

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
```

## Behavioral Rules & Limits

### Runtime Behavior

| Scenario | Behavior of `traced(provider, see)` |
|---|---|
| **Request passed to `provider`** | Original `request` unchanged |
| **Chunks yielded to caller** | `provider`'s chunks unchanged, in order |
| **When `provider` is called** | At first stream read (after `see({ type: "asked", request })`) |
| **On `provider` throw** | Emits `{ type: "failed", error }` in `finally`, then rethrows the original error |
| **On early consumer exit** | Emits `{ type: "left" }` in `finally` when the iterator closes |
| **Exceptions thrown by `see`** | Invoked directly without a `try/catch`; errors propagate to the stream consumer |

### Limits

- **Providers only, not arbitrary tool internals:** `traced()` observes providers. To measure latency or capture raw exceptions inside a plain non-provider tool, wrap the tool's `run` function directly (see [Middleware Around an Agent](/patterns/middleware)).
- **Abandoned manual iterators do not emit `"left"`:** `for await` calls `iterator.return()` automatically on `break`, `return`, or thrown errors. If you consume a stream manually via `[Symbol.asyncIterator]()` and drop the iterator without calling `return()`, `traced()` never receives a terminal event.
- **Chunk-level granularity only:** `traced()` sees `@ai-patterns/conversation` chunks, not raw HTTP payloads or wire-level transport events.

## Invariants

Two invariants are verified by the package test suite:

1. **Exact pass-through:** `traced(provider, see)` yields `provider`'s exact chunks one-for-one without modifying the request or output stream.
2. **Exactly one terminal event:** Every traced run that starts emits exactly one terminal event (`"finished"`, `"failed"`, or `"left"`), and it is always the last event emitted for that run.
