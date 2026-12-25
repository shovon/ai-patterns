# @ai-patterns/endpoint-vercel-ui

Expose any [`@ai-patterns/conversation`](https://shovon.github.io/ai-patterns/guide/) provider, fallback chain, traced provider, or [`@ai-patterns/agent-loop`](https://shovon.github.io/ai-patterns/packages/agent-loop) as a stateless Vercel AI SDK `useChat` (UI Message Stream v1, `x-vercel-ai-ui-message-stream: v1`) Web Fetch handler (`(request: Request) => Promise<Response>`). Zero runtime dependencies beyond `@ai-patterns/conversation` — no `ai` or `@ai-sdk/*` required.

**Full documentation:** [shovon.github.io/ai-patterns/endpoints/vercel-ui/](https://shovon.github.io/ai-patterns/endpoints/vercel-ui/)

## Install

```sh
npm install @ai-patterns/conversation @ai-patterns/endpoint-vercel-ui
```

## Quick Example

```ts
import Anthropic from "@anthropic-ai/sdk";
import type { PortableMessage, Request } from "@ai-patterns/conversation";
import { anthropic } from "@ai-patterns/provider-anthropic";
import { vercelUiEndpoint } from "@ai-patterns/endpoint-vercel-ui";

const claude = anthropic(new Anthropic());

// Expose any provider or agent directly to a `useChat()` frontend (`/api/chat`).
const handleChat = vercelUiEndpoint((request: Request<PortableMessage>) =>
  claude({ ...request, settings: { model: "claude-sonnet-5-5", max_tokens: 4096 } }),
);

// Feed into Deno.serve, Bun.serve, Cloudflare Workers, Hono, Next.js (`export const POST = handleChat`), or node:http.
```

## Documentation

- [Vercel AI SDK `useChat` Endpoint (UI Message Stream v1)](https://shovon.github.io/ai-patterns/endpoints/vercel-ui/)

## For Coding Agents

Add these lines to your project's `AGENTS.md` or `CLAUDE.md` so coding agents read the installed version's rules before writing code:

```md
When using @ai-patterns/*, read node_modules/@ai-patterns/conversation/AGENTS.md and node_modules/@ai-patterns/endpoint-vercel-ui/AGENTS.md first.
```

Or install the skill (`npx skills add shovon/ai-patterns`) or point your agent at [shovon.github.io/ai-patterns/llms.txt](https://shovon.github.io/ai-patterns/llms.txt).
