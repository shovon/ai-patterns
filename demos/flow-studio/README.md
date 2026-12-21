# Flow Studio (`demos/flow-studio`)

Visual drag-and-drop web app that composes real `.env`-backed `@ai-patterns/*` LLMs, tools, fallbacks, tracers, and agent loops — and hot-reloads the resulting `Provider` live onto an Anthropic Messages API (`/v1/messages`) endpoint via `@ai-patterns/endpoint-anthropic`.

## Quickstart

From the repository root (Node 26):

```sh
# Single-port production mode (UI + Anthropic API on http://127.0.0.1:4100)
npm start --workspace flow-studio

# Or dev mode: backend on :4100 + Vite HMR UI on :5173
npm run dev --workspace flow-studio
```

## Capabilities

- **Real `.env`-backed LLM nodes:** `@ai-patterns/provider-anthropic`, `@ai-patterns/provider-openai`, `@ai-patterns/provider-gemini` (supports both `GEMINI_API_KEY` and Vertex AI via `GOOGLE_GENAI_USE_VERTEXAI=true`), and `@ai-patterns/provider-chat-completions` (Ollama / OpenRouter / custom base URL). Each LLM node includes a **Simulate outage** toggle to test `Fallback` failover live on stage.
- **Composable control nodes:** `Agent Loop` (`@ai-patterns/agent-loop`), `Fallback` (`@ai-patterns/fallback` with per-vendor `cleaned()` history portability), `System Prompt` middleware, and `Tracer` (`@ai-patterns/observer`).
- **Tools & nested agents:** `Clock`, `Calculator`, `HTTP Fetch`, sandboxed `Custom JS Tool`, and `Sub-Agent Tool` (wraps any connected `Provider` or `Agent Loop` as a callable `tool()`).
- **Per-browser isolated sessions:** Every browser gets its own unique workspace ID (persisted in `localStorage` and `?s=<id>`) with an exclusive Anthropic API base URL (`http://<host>:4100/s/<id>`), isolated graph edits, and isolated live canvas traces — so multiple laptops on the same Wi-Fi never overwrite each other's workflows.
- **Live Anthropic `/v1/messages` exposure:** Every edit on the canvas hot-reloads `POST http://<host>:4100/s/<id>/v1/messages`. Requests from the built-in Chat Playground, `curl`, `@anthropic-ai/sdk`, or Claude Code (`ANTHROPIC_BASE_URL=http://<host>:4100/s/<id>`) animate active nodes and wires on that browser's canvas in real time.
- **Live Rose Tree spans & observer tracing:** Powered by both `@ai-patterns/spans` (`createSpans`, `nodeAmbient`, `foldSpan`, `toRoseTree`) and `@ai-patterns/observer` (`traced`). Open the **Spans** tab to inspect collapsible parent-child execution waterfalls (including nested `Orchestrator → Sub-Agent Tool → Specialist Loop → Calculator` trees), token usage, failover details, and tool I/O.
- **Generated TypeScript export:** Inspect and copy the standalone `@ai-patterns/*` TypeScript equivalent of the current visual graph in the **API & TS** tab.

## Environment Variables

The server automatically loads `.env` from the repository root (or `demos/flow-studio/.env`):

- `ANTHROPIC_API_KEY` — enables `Anthropic LLM` nodes
- `OPENAI_API_KEY` — enables `OpenAI LLM` nodes
- `GEMINI_API_KEY` or `GOOGLE_GENAI_USE_VERTEXAI=true` (`GOOGLE_CLOUD_PROJECT`, `GOOGLE_CLOUD_LOCATION`) — enables `Gemini LLM` nodes
- `FLOW_STUDIO_PORT` — overrides the backend port (default `4100`)
- `FLOW_STUDIO_HOST` — overrides the bind address (default `0.0.0.0` so LAN clients can connect)

## Verification

```sh
npm test --workspace flow-studio
npm run typecheck --workspace flow-studio
npm run build --workspace flow-studio
```
