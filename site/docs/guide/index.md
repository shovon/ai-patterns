# Overview & Core Model

`@ai-patterns/conversation` defines the data structures, provider interface, and pure helper functions shared across all packages in `ai-patterns`. It has zero runtime dependencies, and every conversation history is plain JSON.

## Core Types

The entire library centers on three concepts: **parts**, **messages**, and **providers**.

```ts
// A provider is a stateless function from a Request to an async stream of chunks.
export type Takes<R, Out extends Part> = (request: R) => AsyncIterable<Out | End>;
export type Provider<In extends AnyMessage, Out extends Part> = Takes<Request<In>, Out>;

export type Request<M extends AnyMessage, S extends TextPart = TextPart, T extends ToolSpec = ToolSpec> = {
  system?: readonly S[];
  messages: readonly M[];
  tools?: readonly T[];
  shape?: ShapeSpec;
  settings?: unknown;
  signal?: AbortSignal;
};
```

### Messages

A conversation history is an array of `Message` objects discriminated by `from`:

| `from` | Type | Contents |
| --- | --- | --- |
| `"user"` | `UserMessage<P>` | User input parts (`TextPart`, `FilePart`). |
| `"model"` | `ModelMessage<P>` | Model output parts, plus turn metadata (`end`, `usage`, `id`, `model`, `details`). |
| `"tool"` | `ToolMessage` | `ToolResult` entries answering the previous model turn's tool calls. |

### Parts

Every part has a `type` discriminator and optional provider-scoped `settings` (input hints addressed to a provider) and `details` (output metadata reported by a provider):

| `type` | Type | Purpose |
| --- | --- | --- |
| `"text"` | `TextPart` | Text content. Adjacent text parts concatenate without separators. |
| `"file"` | `FilePart` | Inline base64 `data` or remote `url` with a `mediaType`. |
| `"reasoning"` | `ReasoningPart` | Model reasoning text for display only. Never sent back to vendors. |
| `"tool_call"` | `ToolCall` | A completed tool call (`id`, `name`, `input`). |
| `"tool_input"` | `ToolInputPart` | Incremental JSON chunks of a tool call while streaming. Replaced by the final `ToolCall`; never sent back. |
| `"tool_result"` | `ToolResult` | Result of executing a tool call (`id`, `content`, optional `error`). |
| `"source"` | `SourcePart` | Citation (`span`, `inset`, `quote`, `title`, `url`) attached to the immediately preceding text. |
| `"native"` | `NativePart` | Opaque vendor-specific data (`provider`, `value`), such as server-side tool steps or reasoning signatures. |
| `"end"` | `End` | Stream chunk closing a model turn (`reason`, `usage`, `id`, `model`, `details`). |

`PortableMessage` is the union of standard parts plus any provider's `NativePart` inside model turns, allowing a single history array to pass across multiple providers.

## Design Principles

- **Plain JSON state:** Histories survive `JSON.stringify` / `JSON.parse` without losing structure or requiring library deserializers.
- **Stateless providers:** Providers hold only a vendor SDK client. Model selection and parameters live on each `Request.settings`.
- **No silent mutations:** Providers send the exact history and schemas you pass. Vendor-specific cleanup (`cleaned`) and schema adaptation (`fitted`) are explicit opt-in helpers.
- **Uniform composition:** Agents, tracers, fallbacks, and routers all implement the same `Provider` function signature, so any composition can wrap or replace a raw model.

## Scope and Non-Goals

`@ai-patterns/conversation` deliberately excludes higher-level orchestration so you can compose only what you need:

- **No built-in agent loop, retries, turn limits, or approval flows:** Write your own `for` loop or use [`@ai-patterns/agent-loop`](/packages/agent-loop).
- **No automatic tool execution:** `@ai-patterns/conversation` describes tool schemas and results; executing tools is your code (or use `tool()` in [`@ai-patterns/agent-loop`](/packages/agent-loop)).
- **No retrieval, persistence, or scheduling:** Store message arrays in whatever database or file format your app uses.
- **No hidden provider defaults:** Bind shared request settings explicitly with a closure.
- **No synthetic structured output emulation:** If a vendor API does not support schema-constrained outputs, embed the schema in your prompt and validate the response with `parse()`.
