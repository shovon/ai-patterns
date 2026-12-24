---
"@ai-patterns/provider-cohere": minor
---

Add `@ai-patterns/provider-cohere`, a provider for Cohere's v2 Chat API using the official `cohere-ai` SDK (`CohereClientV2`).

- Supports structured `documents` grounding (`settings.cohere.documents`) and inline streaming citations (`SourcePart` with `span` and `inset`).
- Supports tools, tool-result citations, reasoning/thinking (`thinking`), vision, structured outputs (`shape`), and `cleaned()` cross-vendor history cleanup.
- Exports `cohere`, `named`, `params`, `read`, and `cleaned`.
