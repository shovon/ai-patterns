# Using `@ai-patterns/catalog`

`@ai-patterns/catalog` provides a schema-validated multi-provider model registry (`buildCatalog`, `BUILTIN_CATALOG`, `parseCatalog`, `mergeCatalogConfigs`, `resolveEnv`, `MissingCredentialError`) with cross-vendor `cleaned()` and usage costing (`addUsage`, `createMeter`, `Price`, `Spent`, `MeterStats`, `Meter`).

- Import core types, registry, and metering from `@ai-patterns/catalog` (zero provider SDK or filesystem dependencies).
- Import `loadCatalogConfig` (disk `models.json` overlay) and `defaultProtocols` (Anthropic, OpenAI Responses, and Chat Completions SDK bindings) from `@ai-patterns/catalog/defaults`.

## Core Guide

Read `node_modules/@ai-patterns/conversation/AGENTS.md` first for the core `Provider` and message contracts.
