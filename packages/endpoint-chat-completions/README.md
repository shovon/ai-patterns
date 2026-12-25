# @ai-patterns/endpoint-chat-completions

Expose any [`@ai-patterns/conversation`](https://shovon.github.io/ai-patterns/guide/) provider, fallback chain, traced provider, or agent as a stateless OpenAI-compatible Chat Completions API (`/v1/chat/completions`) Web Fetch handler (`(request: Request) => Promise<Response>`). Zero runtime dependencies beyond `@ai-patterns/conversation`.

**Full documentation:** [shovon.github.io/ai-patterns/endpoints/chat-completions/](https://shovon.github.io/ai-patterns/endpoints/chat-completions/)

## Install

```sh
npm install @ai-patterns/conversation @ai-patterns/endpoint-chat-completions
```

## Quick Example

```ts
import Anthropic from "@anthropic-ai/sdk";
import type { PortableMessage, Request } from "@ai-patterns/conversation";
import { anthropic } from "@ai-patterns/provider-anthropic";
import { chatCompletionsEndpoint } from "@ai-patterns/endpoint-chat-completions";

const claude = anthropic(new Anthropic());

// Bind your provider's settings and expose it as a /v1/chat/completions handler.
const handleCompletions = chatCompletionsEndpoint((request: Request<PortableMessage>) =>
  claude({ ...request, settings: { model: "claude-sonnet-5-5", max_tokens: 4096 } }),
);

// Feed the handler into Deno.serve, Bun.serve, Cloudflare Workers, Hono, Next.js, or node:http.
// Example: Deno.serve(handleCompletions)
```

## Documentation

- [Chat Completions Endpoint (`/v1/chat/completions`)](https://shovon.github.io/ai-patterns/endpoints/chat-completions/)

## For Coding Agents

Add these lines to your project's `AGENTS.md` or `CLAUDE.md` so coding agents read the installed version's rules before writing code:

```md
When using @ai-patterns/*, read node_modules/@ai-patterns/conversation/AGENTS.md and node_modules/@ai-patterns/endpoint-chat-completions/AGENTS.md first.
```

Or install the skill (`npx skills add shovon/ai-patterns`) or point your agent at [shovon.github.io/ai-patterns/llms.txt](https://shovon.github.io/ai-patterns/llms.txt).
