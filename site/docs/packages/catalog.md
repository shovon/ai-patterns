# @ai-patterns/catalog

## Overview & Install

`@ai-patterns/catalog` provides a schema-validated multi-provider model registry (`buildCatalog`, `BUILTIN_CATALOG`), `models.json` overlay merging, cross-vendor `cleaned()` binding, and usage costing (`addUsage`, `createMeter`) for [`@ai-patterns/conversation`](/guide/).

```sh
npm install @ai-patterns/conversation @ai-patterns/catalog
```

The package has two entry points so browser/worker callers and single-vendor apps never pull in unused SDKs:

- **`@ai-patterns/catalog`** — Zero runtime dependencies beyond `@ai-patterns/conversation` (no filesystem or provider SDK imports). Exports `BUILTIN_CATALOG`, `parseCatalog`, `mergeCatalogConfigs`, `resolveEnv`, `buildCatalog`, `MissingCredentialError`, `addUsage`, `createMeter`, `EMPTY_SPENT`, `ZERO_PRICE`, and catalog/meter types.
- **`@ai-patterns/catalog/defaults`** — Node disk overlay loader (`loadCatalogConfig`) and lazy optional-peer protocol bindings (`await defaultProtocols()`). Provider SDKs (`@anthropic-ai/sdk`, `openai`) and `@ai-patterns/provider-*` adapters are optional `peerDependencies` loaded via dynamic `import()`.

## Quick Example

```ts
import { homedir } from "node:os";
import { join } from "node:path";
import { text, textPart, user } from "@ai-patterns/conversation";
import { buildCatalog, createMeter } from "@ai-patterns/catalog";
import {
  defaultProtocols,
  loadCatalogConfig,
} from "@ai-patterns/catalog/defaults";

const { config } = loadCatalogConfig(
  join(homedir(), ".config", "ai-patterns", "models.json"),
);
const catalog = buildCatalog(config, await defaultProtocols(), process.env);

const entry = catalog.resolve("openai/gpt-6-astra:high");
const meter = createMeter(entry.price);

const reply = await text(
  entry.model({ messages: [user(textPart("Summarize git status."))] }),
);
```

## Catalog API (`@ai-patterns/catalog`)

### `buildCatalog(config, protocols, env?, options?)`

Builds a `ResolvedCatalog` over a validated `CatalogConfig`, a `Record<string, ProtocolFactory>` protocol map, an environment record, and optional stored credentials (`auth`) / user default (`defaultModel`).

```ts
export type ModelEntry = {
  readonly id: string;
  readonly baseId: string;
  readonly variant?: string;
  readonly variants: readonly string[];
  readonly name: string;
  readonly model: Provider<AnyMessage, Part>;
  readonly meta?: ModelMeta;
  readonly price: Price;
  readonly makeCheck?: (
    system: readonly TextPart[],
    tools: readonly ToolSpec[],
  ) => HistoryCheck;
};
```

Key methods on `ResolvedCatalog`:

- **`resolve(ref?)`** — Resolves `<provider>/<model>`, `<provider>/<model>:<variant>`, or `<provider>` (first model), defaulting to `pickDefault()`, into a ready-to-call `ModelEntry` whose `model` binds merged provider/model/variant `settings` and runs the target provider's `cleaned(messages)` automatically. Throws `MissingCredentialError` when a provider configures `client.apiKey` as a `$ENV_VAR` reference that is unset in `env` and has no stored credential in `auth` (providers without a `$ENV_VAR` `client.apiKey` reference do not throw `MissingCredentialError`).
- **`list()` / `providers()`** — Enumerates configured models (`CatalogListItem[]`) and per-provider auth availability (`ProviderListItem[]`, with `authSource: "env" | "auth" | "config" | "none"`).
- **`pickAvailableDefault()` / `pickDefault()`** — `pickAvailableDefault()` returns the first available model following precedence: `defaultModel` (from options or `setDefaultModel()`) → `config.default` → first available model in `list()`, or `undefined` when none are ready. `pickDefault()` falls back to `defaultModel`, `config.default`, or the first listed model when none are available.
- **`setAuth(providerId, apiKey)` / `clearAuth(providerId)` / `setDefaultModel(modelId)`** — Hot-rotates credentials and evicts the cached provider instance without restarting the host process.

### Schema Parsing & Merging

- **`BUILTIN_CATALOG`** — Built-in Anthropic, OpenAI, and Gemini (OpenAI-compatible) defaults with pricing metadata and effort variants (`low`, `medium`, `high`).
- **`parseCatalog(raw)`** — Validates an untrusted `models.json` object against the catalog schema.
- **`mergeCatalogConfigs(base, overlay)`** — Merges an overlay onto `base` at the provider level: new provider IDs (such as Ollama, OpenRouter, or LiteLLM) are added, matching provider IDs are replaced wholesale by the overlay's provider definition, and `overlay.default` overrides `base.default` when present.
- **`resolveEnv(value, env)`** — Recursively resolves `"$ENV_VAR"` placeholders in `client` config objects against `env`.

## Usage Costing (`addUsage` & `createMeter`)

Every `@ai-patterns/provider-*` adapter normalizes `Usage.input` to total input tokens (including `cacheRead` and `cacheWrite`). `addUsage()` computes net fresh input tokens (`max(0, input - cacheRead - cacheWrite)`) and folds per-turn spend without double-counting cached tokens:

```ts
export type Price = {
  /** Dollars per 1M tokens. */
  readonly input: number;
  readonly cached: number;
  readonly caching: number;
  readonly output: number;
};

export const addUsage: (
  spent: Spent,
  usage: Usage | undefined,
  price: Price,
  countTurn?: boolean,
) => Spent;

export const createMeter: (
  initialPrice?: Price,
  options?: CreateMeterOptions | ((stats: MeterStats) => string),
) => Meter;
```

- Pass `countTurn = false` to `meter.record(usage, false)` when billing discarded retries (for example from `retryEmpty({ onDiscard })`) without incrementing `stats().turn`.
- Call `meter.setPrice(entry.price)` when switching models mid-session so subsequent turns accrue at the new model's rate.
- Pass `{ now }` in `CreateMeterOptions` for deterministic elapsed-time tests.

## Node & SDK Defaults (`@ai-patterns/catalog/defaults`)

- **`loadCatalogConfig(modelsFile?)`** — Loads and merges a JSON overlay file over `BUILTIN_CATALOG` (expands leading `~` via `os.homedir()`, and returns `{ config, overlayLoaded, overlayError }` without throwing on missing or malformed files). Has zero runtime imports of optional provider peers.
- **`await defaultProtocols()`** — Dynamically imports whichever optional `(sdk, provider)` peer pairs are installed (`anthropic`, `openai`, `chat-completions`) and returns their `ProtocolFactory` map. Uninstalled optional peers are skipped cleanly rather than crashing module load.

For the underlying architectural pattern—including code-first `models.ts` catalogs and custom `ProtocolFactory` escape hatches—see [Pluggable Model Catalogs](/patterns/model-catalog).
