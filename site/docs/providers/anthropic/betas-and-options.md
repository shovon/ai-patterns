# Anthropic Betas, Request Options & Headers

This page covers enabling Anthropic beta features through `request.settings.betas`, passing per-request SDK options (timeouts, retries, custom headers), and capturing HTTP response headers on finished turns.

## Beta Features (`betas`)

`@ai-patterns/provider-anthropic` calls `client.beta.messages.stream`. Requests without `betas` behave identically to the stable Messages API. To enable a beta feature, add its identifier to `request.settings.betas` alongside the settings that beta introduces.

```ts
import Anthropic from "@anthropic-ai/sdk";
import { collect, textPart, user } from "@ai-patterns/conversation";
import { anthropic, type AnthropicMessage, type AnthropicSettings } from "@ai-patterns/provider-anthropic";

const claude = anthropic(new Anthropic());

const withDocs = {
  model: "claude-opus-5-5",
  max_tokens: 64000,
  betas: ["mcp-client-2026-09-15"],
  mcp_servers: [{ type: "url", name: "docs", url: "https://example.com/mcp" }],
  tools: [{ type: "mcp_toolset", mcp_server_name: "docs" }],
} satisfies AnthropicSettings;

const messages: AnthropicMessage[] = [user(textPart("What do the docs say about rain?"))];
for (;;) {
  messages.push(...(await collect(claude({ messages, settings: withDocs }))));
  const last = messages.at(-1);
  if (last?.from === "model" && last.end === "pause") continue;
  break;
}
```

- **Header transport:** `betas` is handled by `@anthropic-ai/sdk` and sent in the `anthropic-beta` HTTP header rather than the JSON body.
- **Beta names:** Use the exact beta string documented by Anthropic. Sending a beta-only setting without its corresponding beta identifier is rejected by Anthropic's API.
- **Forward compatibility:** `AnthropicSettings` inherits the SDK's beta parameter types directly, so newly added Anthropic betas require only upgrading `@anthropic-ai/sdk`.
- **Wire preservation:** Beta-specific output blocks arrive in order as `native` parts under `"anthropic"` and round-trip back to Anthropic unchanged.

### MCP Connector

- **Server-side execution:** Anthropic discovers, invokes, and collects results from the configured MCP server. Tool listings, calls, and results arrive as `native` parts and are not returned by `pendingToolCalls()`.
- **History continuity:** Any follow-up request containing MCP `native` parts must keep the same `mcp_servers` entry and `betas` identifier in `request.settings`. The tool listing block records the server name.
- **Secret handling:** An `mcp_servers` entry can contain an `authorization_token`. Because `request.settings` is plain data, avoid persisting raw requests that contain tokens.
- **Name collisions:** Because `mcp_toolset` has no static name in the request, if a custom tool in `request.tools` collides with a remote MCP tool name, both are sent.

### Compaction

Passing `compaction` in `request.settings` instructs Anthropic to summarize the conversation instead of answering it:

```ts
import Anthropic from "@anthropic-ai/sdk";
import { collect, textPart, user } from "@ai-patterns/conversation";
import { anthropic, type AnthropicMessage, type AnthropicSettings } from "@ai-patterns/provider-anthropic";

const claude = anthropic(new Anthropic());
const opus = { model: "claude-opus-5-5", max_tokens: 64000 } satisfies AnthropicSettings;
const compactBetas = ["compact-2026-09-04"];

const messages: AnthropicMessage[] = [
  user(textPart("Let's design a small key-value store.")),
  // ...earlier turns...
];

const summary = await collect(
  claude({
    messages,
    settings: { ...opus, betas: compactBetas, compaction: { type: "summarize" } },
  }),
);

// Replace older history with the summary turn and continue.
const next: AnthropicMessage[] = [...summary, user(textPart("Where were we?"))];
next.push(
  ...(await collect(claude({ messages: next, settings: { ...opus, betas: compactBetas } }))),
);
```

- **Turn ending:** The compaction response is a single turn containing the summary as a `native` part. Because it is not a normal reply, `turn.end` is `"unknown"`, `turn.details?.anthropic?.stop_reason` is `"compaction"`, and `text()` throws if called on it.
- **Beta required on follow-up:** Any history beginning with a compaction summary requires the compaction beta identifier in `request.settings.betas`.

### Context Management

- `context_management` instructs Anthropic to clear older tool results server-side for that request without modifying your local `messages` array.
- Details of what Anthropic cleared are recorded on the finished turn at `turn.details?.anthropic?.context_management`.

### Threads

- Pass `thread: { type: "create" }` in `request.settings` to have Anthropic persist conversation state server-side.
- On subsequent requests, send only the new messages alongside `thread: { type: "continue", previous_message_id: lastTurn.id }`.

### Server-Side Fallbacks

- `fallbacks` lists Anthropic fallback models to try if the primary model refuses a request. Supported fallback pairs are defined by Anthropic's Models API.
- Per-attempt usage is reported in `turn.details?.anthropic?.usage.iterations`.
- According to Anthropic's documentation, a triggered fallback emits an additional response block, which arrives as a `native` part.
- Server-side `fallbacks` applies only within Anthropic models. For client-side fallback across arbitrary providers, use `unlessRefused()` (for refusals) or `fallback()` (for errors) from [`@ai-patterns/fallback`](/packages/fallback).

## Per-Request Timeouts, Retries & Headers

Timeouts, retry counts, idempotency keys, and custom HTTP headers are `Anthropic.RequestOptions` passed as the second argument to `client.beta.messages.stream`. They are not part of `request.settings`, and `anthropic()` does not forward them.

### Binding Options on a Provider

Wrap `params()` and `read()` to construct a provider that shares one `AnthropicClient` with fixed `Anthropic.RequestOptions`:

```ts
import Anthropic from "@anthropic-ai/sdk";
import { text, textPart, user, type Takes } from "@ai-patterns/conversation";
import {
  params,
  read,
  type AnthropicClient,
  type AnthropicOut,
  type AnthropicRequest,
} from "@ai-patterns/provider-anthropic";

const withOptions = (
  client: AnthropicClient,
  options: Anthropic.RequestOptions,
): Takes<AnthropicRequest, AnthropicOut> =>
  async function* (request) {
    yield* read(
      client.beta.messages.stream(params(request), { ...options, signal: request.signal }),
    );
  };

const client = new Anthropic();
const settings = { model: "claude-opus-5-5", max_tokens: 64000 };

// Shared options for standard requests.
const claude = withOptions(client, { timeout: 30_000, maxRetries: 0 });

// Per-call override sharing the same underlying client.
const title = await text(
  withOptions(client, { timeout: 5_000, headers: { "x-trace": "t1" } })({
    messages: [user(textPart("Give this conversation a title."))],
    settings,
  }),
);
```

- **Shared client:** Reuse a single `Anthropic` (or Bedrock/Vertex/Foundry) client across `anthropic(client)` and any number of `withOptions()` providers.
- **Full SDK typing:** Accepts `headers`, `timeout`, `maxRetries`, `idempotencyKey`, and any future `Anthropic.RequestOptions` field.
- **Serializable requests:** Because options live outside `request`, requests remain plain JSON even when options contain non-serializable values such as `middleware` functions.
- **Cancellation precedence:** Passing `signal: request.signal` after `...options` ensures request cancellation always overrides any `signal` inside `options`.
- **Lazy execution:** Because `withOptions()` returns an async generator, no HTTP request is sent until the stream is first read.

### Passing Options Per Request

If callers that only hold a provider reference need to vary timeouts or headers per call, extend `AnthropicRequest` with your own field:

```ts
import Anthropic from "@anthropic-ai/sdk";
import { text, textPart, user, type Takes } from "@ai-patterns/conversation";
import {
  params,
  read,
  type AnthropicClient,
  type AnthropicOut,
  type AnthropicRequest,
} from "@ai-patterns/provider-anthropic";

type RequestWithOptions = AnthropicRequest & { options?: Anthropic.RequestOptions };

const takingOptions = (client: AnthropicClient): Takes<RequestWithOptions, AnthropicOut> =>
  async function* (request) {
    yield* read(
      client.beta.messages.stream(params(request), { ...request.options, signal: request.signal }),
    );
  };

const claude = takingOptions(new Anthropic());
const settings = { model: "claude-opus-5-5", max_tokens: 64000 };

const title = await text(
  claude({
    messages: [user(textPart("Give this conversation a title."))],
    settings,
    options: { timeout: 5_000, headers: { "x-trace": "t1" } },
  }),
);
```

- **Ignored by `params()` and other providers:** `params()` reads only known request fields and never serializes `options` into the API body. Other providers ignore unknown fields.
- **Compatible with standard callers:** Because `options` is optional, `takingOptions(client)` accepts any standard `AnthropicRequest` and keeps all calls routed through one provider instance (useful for stateful wrappers like budget trackers).
- **Persistence and secrets:** Plain options (`timeout`, `headers`) serialize with the request if you log or store requests, while function-valued options such as `middleware` do not survive `JSON.stringify`. Avoid storing sensitive authorization headers on persisted requests.
- **Cancellation precedence:** `request.signal` still takes precedence over `request.options?.signal`.

## Capturing Response Headers

`anthropic()` does not attach HTTP response headers to model turns. To persist selected headers (such as rate-limit headers) in `turn.details.anthropic`, wrap `params()` and `read()` and enrich the closing `end` chunk:

```ts
import Anthropic from "@anthropic-ai/sdk";
import { collect, isEnd, textPart, user, type Takes } from "@ai-patterns/conversation";
import {
  params,
  read,
  type AnthropicClient,
  type AnthropicMessage,
  type AnthropicOut,
  type AnthropicRequest,
} from "@ai-patterns/provider-anthropic";

// Whitelist only the headers you want persisted in conversation history.
const rateLimits = (headers: Headers | undefined) =>
  Object.fromEntries(
    [...(headers ?? [])].filter(([name]) => name.startsWith("anthropic-ratelimit-")),
  );

const keepingHeaders = (client: AnthropicClient): Takes<AnthropicRequest, AnthropicOut> =>
  async function* (request) {
    const stream = client.beta.messages.stream(params(request), { signal: request.signal });
    for await (const chunk of read(stream)) {
      yield isEnd(chunk)
        ? {
            ...chunk,
            details: {
              ...chunk.details,
              anthropic: {
                ...chunk.details?.anthropic,
                headers: rateLimits(stream.response?.headers),
              },
            },
          }
        : chunk;
    }
  };

type MessageWithHeaders = AnthropicMessage & {
  details?: { anthropic?: { headers?: Record<string, string> } };
};

const claude = keepingHeaders(new Anthropic());
const messages: MessageWithHeaders[] = [user(textPart("Hello."))];
messages.push(
  ...(await collect(claude({ messages, settings: { model: "claude-opus-5-5", max_tokens: 1024 } }))),
);

const turn = messages.at(-1);
const remaining =
  turn?.from === "model"
    ? turn.details?.anthropic?.headers?.["anthropic-ratelimit-requests-remaining"]
    : undefined;
```

- **Stored on the turn, never sent:** `append()` preserves all fields attached to the `end` chunk inside `turn.details`, so the whitelisted headers serialize cleanly with the history and are never sent back to Anthropic.
- **Drop-in provider:** `keepingHeaders(client)` stays lazy and fits anywhere `anthropic(client)` does.
- **Interrupted streams:** Because headers are attached to the `end` chunk, an aborted or failed stream does not record headers on the partial turn. To inspect headers immediately upon response start, hold the raw SDK stream as shown in [Custom SDK Call Wrappers](/providers/anthropic/#custom-sdk-call-wrappers-params-read).
- **Failed requests:** HTTP error responses already expose their headers on the error object thrown by `@anthropic-ai/sdk`.
- **Whitelist headers deliberately:** Full HTTP response headers include identifiers such as your Anthropic organization ID, which would otherwise be persisted wherever the conversation history is stored.

## Live API Verification Notes

<details>
<summary>Beta feature live tests (2026-11-20)</summary>

- **Tested live against Anthropic's API on 2026-11-20:** Verified the MCP connector (unauthenticated server), compaction (`compact-2026-09-04`, returning `end: "unknown"` with `stop_reason: "compaction"`), context management (`context_management` and `turn.details.anthropic.context_management`), threads (`create` and `continue`), and `fallbacks` parameter acceptance.
- **Not verified live:** Triggering an actual server-side refusal fallback block, an MCP server requiring `authorization_token`, and duplicate tool names colliding between `request.tools` and an `mcp_toolset`.

</details>
