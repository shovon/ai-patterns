# Deep Research Studio (`demos/deep-research`)

A vendor-agnostic **Deep Research `Provider`** showcase built on `@ai-patterns/conversation`, `@ai-patterns/agent-loop`, `@ai-patterns/spans`, `@ai-patterns/fallback`, and the Anthropic, OpenAI, and Gemini provider adapters.

## Capabilities Demonstrated

- **Depth Router Classifier (`request.shape`):** Classifies every query into `direct` (no browsing), `quick` (single search pass), or `deep` (multi-round parallel investigation), with manual override support.
- **Multi-Vendor Model Tiering (`cleaned()`):** Assigns independent vendor/model pairs to `classifier`, `planner`, `researcher`, and `synthesizer` roles (e.g., Gemini Flash workers + OpenAI planner + Claude synthesizer).
- **Live SpanTree & Interactive Plan Approval (`@ai-patterns/spans` + `AskChannel`):** Streams a live Rose Tree of nested phases, parallel sub-agents, and tool calls without polluting the outer `Provider` stream, and pauses on `approve_plan` so the user can edit sub-questions or rounds before launching workers.
- **Pluggable Search & Safe Fetch:** Works with zero extra API keys via native vendor search (`openai:web_search` / `gemini:google_search` / `anthropic:web_search` chained with `fallback()`), or switches automatically to Tavily, Exa, or Brave when configured, paired with an SSRF-guarded HTML/text fetcher and per-run URL cache.
- **Verified `SourcePart` Citations & Global Budgets:** Deduplicates discovered URLs in a shared `EvidenceLedger`, strips hallucinated citation IDs before emitting canonical `SourcePart` chunks, and enforces global call/token/spend circuit breakers (`failFastMap` + `BudgetExceededError`).

## Quickstart

Configure at least one of `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, or `GEMINI_API_KEY` in the repo root `.env` (optional: `TAVILY_API_KEY`, `EXA_API_KEY`, or `BRAVE_API_KEY`).

### Web Studio (React + Vite + Live SSE)

```sh
npm run dev --workspace deep-research-demo
# Web UI: http://127.0.0.1:5174  ·  API server: http://127.0.0.1:4200
```

### Interactive / Headless CLI

```sh
# Inspect detected keys, tiered defaults, and search backends
npm run cli --workspace deep-research-demo -- --list-models

# Interactive deep research with plan review
npm run cli --workspace deep-research-demo -- "Compare SQLite WAL vs PostgreSQL MVCC for agent state"

# Headless auto-approved run saved to Markdown
npm run cli --workspace deep-research-demo -- --auto --mode deep --out report.md "Compare WebAssembly GC support across browsers"
```

### Verification

```sh
npm test --workspace deep-research-demo
npm run typecheck --workspace deep-research-demo
npm run build --workspace deep-research-demo
```
