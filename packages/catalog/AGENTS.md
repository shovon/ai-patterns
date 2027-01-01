# Using `@ai-patterns/catalog`

`@ai-patterns/catalog` provides a schema-validated multi-provider model registry (`buildCatalog`, `BUILTIN_CATALOG`, `parseCatalog`, `mergeCatalogConfigs`, `resolveEnv`, `MissingCredentialError`) with cross-vendor `cleaned()` and usage costing (`addUsage`, `createMeter`, `Price`, `Spent`, `MeterStats`, `Meter`).

- Import core types, registry, and metering from `@ai-patterns/catalog` (zero provider SDK or filesystem dependencies).
- Import `loadCatalogConfig` (disk `models.json` overlay, expanding leading `~`) and `await defaultProtocols()` (lazy optional-peer bindings for Anthropic, OpenAI Responses, and Chat Completions) from `@ai-patterns/catalog/defaults`.
- **Verbatim `request.shape` forwarding:** `catalog.resolve(ref).model` binds `request.settings` and applies `cleaned(request.messages)`, while forwarding `request.shape` unchanged. Because built-in `openai` (`api: "openai"`) and built-in `gemini` (`api: "chat-completions"`, `providerId: "gemini"`) both require a schema format name, passing `shape: { schema }` without `shape.settings[providerId].name` throws unless your wrapper supplies a default `name`.

## Core Guide

Read `node_modules/@ai-patterns/conversation/AGENTS.md` first for the core `Provider` and message contracts.
