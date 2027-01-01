# Using `@ai-patterns/catalog`

`@ai-patterns/catalog` provides a schema-validated multi-provider model registry (`buildCatalog`, `BUILTIN_CATALOG`, `parseCatalog`, `mergeCatalogConfigs`, `resolveEnv`, `MissingCredentialError`) with cross-vendor `cleaned()` and usage costing (`addUsage`, `createMeter`, `Price`, `Spent`, `MeterStats`, `Meter`).

- Import core types, registry, and metering from `@ai-patterns/catalog` (zero provider SDK or filesystem dependencies).
- Import `loadCatalogConfig` (disk `models.json` overlay, expanding leading `~`) and `await defaultProtocols()` (lazy optional-peer bindings for Anthropic, OpenAI Responses, and Chat Completions) from `@ai-patterns/catalog/defaults`.
- **Verbatim `request.shape` forwarding:** `catalog.resolve(ref).model` binds `request.settings` and applies `cleaned(request.messages)`, while forwarding `request.shape` unchanged. Built-in `openai` (`api: "openai"`), built-in `gemini` (`api: "chat-completions"`, `providerId: "gemini"`), and any custom `models.json` overlay provider using `api: "openai"` or `api: "chat-completions"` all require `shape.settings[providerId].name` unless your wrapper supplies a default `name`. Because `ModelEntry` exposes `baseId` (`"<providerId>/<modelId>"`) rather than a standalone `providerId` property, a generic wrapper can derive `providerId` via `entry.baseId.slice(0, entry.baseId.indexOf("/"))` (or from `catalog.list()`).

## Core Guide

Read `node_modules/@ai-patterns/conversation/AGENTS.md` first for the core `Provider` and message contracts.
