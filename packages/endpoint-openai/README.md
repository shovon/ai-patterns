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
