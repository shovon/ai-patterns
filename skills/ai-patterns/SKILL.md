---
name: ai-patterns
description: Build TypeScript AI agents, tool loops, multi-agent systems, provider adapters, and HTTP endpoints with @ai-patterns/* packages. Use whenever writing or modifying code that imports @ai-patterns/conversation, @ai-patterns/agent-loop, @ai-patterns/resilience, @ai-patterns/catalog, @ai-patterns/provider-*, @ai-patterns/endpoint-*, @ai-patterns/fallback, @ai-patterns/observer, or @ai-patterns/spans.
---

# Using `@ai-patterns/*`

You are writing TypeScript application or agent code that uses `@ai-patterns/*` packages. This is a library usage guide (not a guide for modifying the `ai-patterns` repository itself).

## Core Mental Model

- **Everything is a `Provider`:** A model adapter, `agentLoop()`, `agentWith()`, `fallback()`, `traced()`, and a test `standIn()` all share one stateless function signature: `(request: Request<In>) => AsyncIterable<Out | End>`.
- **History is plain JSON data:** Conversations are `readonly AnyMessage[]` (`user`, `model`, `tool` messages holding `Part` values). No opaque SDK session objects—`JSON.stringify` / `JSON.parse` round-trips cleanly, and `parseMessages()` validates untrusted JSON at boundaries.
- **Tools are plain data + functions:** `tool(spec, run)` pairs a JSON Schema `ToolSpec` with a typed async runner whose `input` is inferred automatically via `Infer<S>`.
- **Provider settings live on `request.settings`:** Providers take no constructor config. Bind fixed settings (like `model` and `max_tokens`) with a plain closure before passing a provider to `agentLoop()`, `fallback()`, or `endpoint-*`.

## Package Map

| Package | Purpose | Key Exports |
|---|---|---|
| `@ai-patterns/conversation` | Core types, stream folding, schema validation, history parsing & storage helpers | `Provider`, `textPart`, `user`, `file`, `append`, `collect`, `text`, `pendingToolCalls`, `toolResult`, `toolFailure`, `stripped`, `stripForStorage`, `restoreNative`, `parseMessages`, `parse`, `isSchemaError`, `partial` |
| `@ai-patterns/agent-loop` | Stateless and session-backed tool loops, thread wrapper, and loop guards | `tool`, `resultTool`, `answerWith`, `firstAnswer`, `loop`, `agentLoop`, `loopWith`, `agentWith`, `attachTurn`, `memorySession`, `createThread`, `capped`, `withPromptGuard`, `parallel`, `sequential`, `Session`, `Execute` |
| `@ai-patterns/resilience` | Pure `Provider -> Provider` error-recovery combinators | `pipe`, `retryTransient`, `isTransientError`, `retryEmpty`, `withRollback`, `isRevertable`, `RollbackHandle` |
| `@ai-patterns/catalog` | Multi-provider model registry, `models.json` overlay, and usage costing | `buildCatalog`, `BUILTIN_CATALOG`, `parseCatalog`, `mergeCatalogConfigs`, `resolveEnv`, `MissingCredentialError`, `addUsage`, `createMeter` (`loadCatalogConfig`, `defaultProtocols` from `@ai-patterns/catalog/defaults`) |
| `@ai-patterns/fallback` | Failover across providers on thrown errors | `fallback` |
| `@ai-patterns/observer` | Non-invasive provider tracing | `traced`, `Seen` |
| `@ai-patterns/spans` | Nested Rose Tree execution spans & bi-directional `AskChannel` | `createSpans`, `foldSpan`, `toRoseTree`, `createAskChannel`, `askSchema` (`nodeAmbient` from `@ai-patterns/spans/node`) |
| `@ai-patterns/provider-*` | Model adapters (`anthropic`, `openai`, `chat-completions`, `gemini`, `cohere`) | `anthropic`, `openai`, `gemini`, `cohere`, `named`, `cleaned` |
| `@ai-patterns/endpoint-*` | Web Fetch HTTP handlers (`anthropic`, `openai`, `chat-completions`, `vercel-ui`) | `anthropicEndpoint`, `openaiEndpoint`, `chatCompletionsEndpoint`, `vercelUiEndpoint` |

## Hard Invariants (❌ vs ✅)

### 1. Keep `Provider` streams strictly canonical `Part | End`

Never yield synthetic progress/UI chunks onto a `Provider` stream, and never call `process.stdout.write` / `console.log` inside a tool runner. Downstream consumers (`append()`, `Session`, `traced()`, `endpoint-*`) require canonical `Part | End` chunks.

```ts
// ❌ Synthetic chunk on Provider stream + direct stdout write in a tool
const badTool = tool(spec, async ({ command }) => {
  process.stdout.write(`Running ${command}\n`);
  return [textPart("done")];
});
// ❌ yield { type: "bash_stdout_delta", chunk } inside a Provider

// ✅ Inject an out-of-band sink (or keyed call.id handle) via closure
const shellTool = (
  exec: Exec,
  onOutput?: (ev: { callId: string; chunk: string }) => void,
) =>
  tool(spec, async ({ command }, { call, signal }) => {
    const out = await exec(
      command,
      (chunk) => onOutput?.({ callId: call?.id ?? "", chunk }),
      signal,
    );
    return [textPart(out)];
  });
```

### 2. Never bury reusable agents behind a closed options-bag factory or `AgentController` class

At reusable/library boundaries, export `{ system, tools }` data, small `Provider -> Provider` combinators, or a plain `Provider`. Do not hide `agentLoop()` / `agentWith()` inside `createMyAgent({ maxSteps, onError, beforeTool, approve, ... })`.

```ts
// ❌ Closed options-bag factory breaks Provider closure
class AgentController {
  private history: AnyMessage[] = [];
  constructor(opts: { model: Model; maxSteps?: number; onTool?: () => void }) {}
  async run(prompt: string) { /* hides agentWith + owns history */ }
}

// ✅ Reusable agent as plain data + flat composition at the entrypoint
export const researcherSpec = {
  system: [textPart("You are a concise researcher.")],
  tools: [lookupTool],
} as const;

// At the entrypoint (cli.ts, server.ts, sub-agent tool):
const agent = agentWith(resilient(model), researcherSpec.tools, session, sequential);
const reply = await text(agent({ system: researcherSpec.system, messages }));
```

### 3. Fold streams with `append()` (or `Session` + `attachTurn()`), not `collect()` + spread

Spreading `collect()` onto an existing history breaks resumed partial `ToolMessage`s and multi-step streaming updates. Always fold streamed chunks with `append()`, or let `agentWith()` commit via `Session` + `attachTurn()`.

```ts
// ❌ Spreading collect() onto history puts resumed ToolResults in a separate ToolMessage
history = [...history, ...(await collect(agent({ messages: history })))];

// ✅ Fold chunks with append()
for await (const chunk of agent({ messages: history })) {
  history = append(history, chunk);
}

// ✅ Or own history via Session + attachTurn()
const session: Session = {
  messages: () => history,
  set: (next) => { history = [...next]; },
  commitTurn: (reply, results) => {
    history = attachTurn(history, reply, results);
  },
};
```

### 4. Keep `Execute` decorators to at most one wrapper (contravariant order)

Higher-order `(answer: Answer) => Execute` wrappers transform the incoming `answer` callback before passing it inward, so they run **inside-out** relative to syntactic nesting: `withLifecycle(withApproval(sequential))` executes `withApproval` *first*, then `withLifecycle`.

```ts
// ❌ Contravariant stacking: outer wrapper actually runs AFTER inner wrapper
const dispatch = withLifecycle(withApproval(sequential, approve), onStart);

// ✅ At most one Execute wrapper; publish lifecycle/progress via keyed call.id handles
const dispatch = withApproval(sequential, approve);
```

### 5. Do not scatter uncoordinated lexical UI closures

When building an interactive UI (TUI, desktop app, web app), pick one clean harness shape instead of mutating UI state from 6–8 independent closures:

- **Piped `Provider` combinators + keyed `call.id` handles** (when preserving `Provider` closure for `createThread()`, `traced()`, `fallback()`, or `endpoint-*`).
- **Plain imperative `for` / `for await` runner** (when you don't need outer `Provider` closure and want linear top-to-bottom control flow emitting one `HarnessEvent` union).
- **Declarative graph/DSL compiled to `Provider`** (only when workflows themselves must be authored/stored as data).

See `references/harness-shapes.md` for copyable implementations of each.

### 6. Respect `SchemaError` vs. tool failures and use the enforced JSON Schema subset

`parse()` only enforces: `type`, `properties`, `required`, `additionalProperties`, `items`, `enum`, `const`, `anyOf`, `minLength`, `maxLength`, `minimum`, `maximum`, `minItems`, `maxItems` (plus annotation keywords `description`, `title`, `default`, `examples`, `$schema`, `$comment`). Unsupported assertion keywords like `pattern` or `format` throw `SchemaError` (`isSchemaError(error) === true`), which indicates a developer bug—never turn it into a `toolFailure()`.

```ts
// ❌ Unsupported schema keyword throws SchemaError at runtime
schema: { type: "object", properties: { email: { type: "string", format: "email" } }, required: ["email"] }

// ✅ Keep JSON Schema within the enforced subset; validate extra rules in run()
const sendEmail = tool(
  {
    name: "send_email",
    description: "Send an email.",
    schema: {
      type: "object",
      properties: { email: { type: "string", minLength: 3 } },
      required: ["email"],
    },
  },
  async ({ email }) => {
    if (!email.includes("@")) throw new Error(`Invalid email address: "${email}"`);
    return [textPart(`Sent to ${email}`)];
  },
);
```

## Quick Decision Tree

- **Simple stateless agent with tools?** → `agentLoop(model, tools)`.
- **Need persistent history, rollback, steering, or sequential tool execution?** → `agentWith(model, tools, session, sequential)` with `attachTurn()`.
- **Tool needs conditional approval pause (`null`), outbound provider `settings`, or rich error `FilePart`s?** → `resultTool(spec, answer)` instead of `tool(spec, run)`.
- **Need custom loop rules (max turns, custom retry, single `HarnessEvent` stream)?** → Copy `loop.ts` or write a plain `for` / `for await` loop over `model`, `answerWith(tools)`, `append()`, and `pendingToolCalls()`.
- **Need transient retry, empty-reply retry, or HTTP 400 history-rewrite rollback?** → `@ai-patterns/resilience` (`pipe`, `retryTransient`, `retryEmpty`, `withRollback`).
- **Need multi-provider model resolution, `models.json` overlays, or usage costing?** → `@ai-patterns/catalog` (`buildCatalog`, `createMeter`, and `loadCatalogConfig` / `await defaultProtocols()` from `@ai-patterns/catalog/defaults`).
- **Need turn/budget caps or session rollback on mid-prompt aborts?** → `capped()` and `withPromptGuard()` from `@ai-patterns/agent-loop`.
- **Need to swap vendors mid-conversation or build a fallback chain?** → Bind each provider's `settings` via closure and pass history through the target provider's `cleaned(messages)`.
- **Need nested sub-agents (depth ≥ 2) with interactive approvals?** → `@ai-patterns/spans` (`createSpans` + `createAskChannel`).
- **Need to test without API keys?** → Write a pure `standIn()` `Provider` (see `references/testing-and-schemas.md`).

## Minimal End-to-End Example

```ts
import Anthropic from "@anthropic-ai/sdk";
import { text, textPart, user, type AnyMessage, type Request } from "@ai-patterns/conversation";
import { agentLoop, tool } from "@ai-patterns/agent-loop";
import { anthropic } from "@ai-patterns/provider-anthropic";

const claude = anthropic(new Anthropic());
const model = (request: Request<AnyMessage>) =>
  claude({
    ...request,
    settings: { model: "claude-sonnet-4-5", max_tokens: 4096 },
  });

const lookup = tool(
  {
    name: "lookup",
    description: "Look up a capital city.",
    schema: {
      type: "object",
      properties: { country: { type: "string" } },
      required: ["country"],
    },
  },
  async ({ country }) => [textPart(country === "Peru" ? "Lima" : "unknown")],
);

const researcher = agentLoop(model, [lookup]);
const answer = await text(
  researcher({
    system: [textPart("Answer using the lookup tool.")],
    messages: [user(textPart("What is the capital of Peru?"))],
  }),
);
```

## Focused Reference Slices

Read only the slice needed for your current task:

- `references/harness-shapes.md` — Piped `Provider` combinators + keyed `call.id` handles, plain imperative `for`/`for await` runner, `createThread`, multi-session single-flight registry.
- `references/multi-agent-and-fallbacks.md` — Sub-agents as `tool()`, `fallback()`, `traced()`, `@ai-patterns/spans` Rose Trees, and `createAskChannel`.
- `references/testing-and-schemas.md` — Zero-key testing with `standIn()` / `scripted()`, `parse()`, `partial()`, `parseMessages()`, and `stripped()`.
- `references/providers-and-endpoints.md` — Provider setup, `named()`, `cleaned()`, `fitted()`, Gemini `resumed()`/`joined()`, and HTTP `endpoint-*` Web Fetch handlers.
