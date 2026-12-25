# @ai-patterns/endpoint-anthropic

Expose any [`@ai-patterns/conversation`](https://shovon.github.io/ai-patterns/guide/) provider, fallback chain, traced provider, or agent as a stateless Anthropic Messages API (`/v1/messages`) Web Fetch handler (`(request: Request) => Promise<Response>`). Zero runtime dependencies beyond `@ai-patterns/conversation`.

**Full documentation:** [shovon.github.io/ai-patterns/endpoints/anthropic/](https://shovon.github.io/ai-patterns/endpoints/anthropic/)

## Install

```sh
npm install @ai-patterns/conversation @ai-patterns/endpoint-anthropic
```

## Quick Example

```ts
import OpenAI from "openai";
import type { PortableMessage, Request } from "@ai-patterns/conversation";
import { openai } from "@ai-patterns/provider-openai";
import { anthropicEndpoint } from "@ai-patterns/endpoint-anthropic";

const model = openai(new OpenAI());

// Bind your provider's settings and expose it as an Anthropic /v1/messages handler.
const handleMessages = anthropicEndpoint((request: Request<PortableMessage>) =>
  model({ ...request, settings: { model: "gpt-5" } }),
);

// Feed the handler into Deno.serve, Bun.serve, Cloudflare Workers, Hono, Next.js, or node:http.
// Example: Deno.serve(handleMessages)
```

## Documentation

- [Anthropic Messages Endpoint (`/v1/messages`)](https://shovon.github.io/ai-patterns/endpoints/anthropic/)

## For Coding Agents

Add these lines to your project's `AGENTS.md` or `CLAUDE.md` so coding agents read the installed version's rules before writing code:

```md
When using @ai-patterns/*, read node_modules/@ai-patterns/conversation/AGENTS.md and node_modules/@ai-patterns/endpoint-anthropic/AGENTS.md first.
```

Or install the skill (`npx skills add shovon/ai-patterns`) or point your agent at [shovon.github.io/ai-patterns/llms.txt](https://shovon.github.io/ai-patterns/llms.txt).
