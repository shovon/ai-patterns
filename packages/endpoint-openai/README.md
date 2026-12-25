# @ai-patterns/endpoint-openai

Expose any [`@ai-patterns/conversation`](https://shovon.github.io/ai-patterns/guide/) provider, fallback chain, traced provider, or agent as a stateless OpenAI Responses API (`/v1/responses`) Web Fetch handler (`(request: Request) => Promise<Response>`). Zero runtime dependencies beyond `@ai-patterns/conversation`.

**Full documentation:** [shovon.github.io/ai-patterns/endpoints/openai/](https://shovon.github.io/ai-patterns/endpoints/openai/)

## Install

```sh
npm install @ai-patterns/conversation @ai-patterns/endpoint-openai
```

## Quick Example

```ts
import Anthropic from "@anthropic-ai/sdk";
import type { PortableMessage, Request } from "@ai-patterns/conversation";
import { anthropic } from "@ai-patterns/provider-anthropic";
import { openaiEndpoint } from "@ai-patterns/endpoint-openai";

const claude = anthropic(new Anthropic());

// Bind your provider's settings and expose it as an OpenAI /v1/responses handler.
const handleResponses = openaiEndpoint((request: Request<PortableMessage>) =>
  claude({ ...request, settings: { model: "claude-sonnet-5-5", max_tokens: 4096 } }),
);

// Feed the handler into Deno.serve, Bun.serve, Cloudflare Workers, Hono, Next.js, or node:http.
// Example: Deno.serve(handleResponses)
```

## Documentation

- [OpenAI Responses Endpoint (`/v1/responses`)](https://shovon.github.io/ai-patterns/endpoints/openai/)

## For Coding Agents

Add these lines to your project's `AGENTS.md` or `CLAUDE.md` so coding agents read the installed version's rules before writing code:

```md
When using @ai-patterns/*, read node_modules/@ai-patterns/conversation/AGENTS.md and node_modules/@ai-patterns/endpoint-openai/AGENTS.md first.
```

Or install the skill (`npx skills add shovon/ai-patterns`) or point your agent at [shovon.github.io/ai-patterns/llms.txt](https://shovon.github.io/ai-patterns/llms.txt).
