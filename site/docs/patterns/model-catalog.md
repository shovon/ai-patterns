# Pluggable Model Catalogs

An agent harness needs a `Provider`, not a provider registry. Keeping harnesses model-agnostic lets a host application—a TUI, desktop app, CLI, or web server—swap models, connect custom endpoints, or add new vendors without modifying harness code.

This pattern defines a thin catalog boundary (`ModelEntry`) that resolves any model source—either a TypeScript module (`models.ts`) or a declarative JSON configuration—into a ready-to-call `Provider<AnyMessage, Part>` paired with optional UI metadata.

> [!TIP]
> **Ready-to-use package:** [`@ai-patterns/catalog`](/packages/catalog) ships this pattern directly (`buildCatalog`, `BUILTIN_CATALOG`, `parseCatalog`, `mergeCatalogConfigs`, `resolveEnv`, `MissingCredentialError`, `addUsage`, `createMeter`), with disk `models.json` loading (`loadCatalogConfig`) and lazy optional-peer SDK bindings (`await defaultProtocols()`) on `@ai-patterns/catalog/defaults`. Read on to understand the boundary or build a custom code-first catalog.

## Harness Boundary (`ModelEntry` & `ProtocolFactory`)

A harness receives a `Model` whose vendor `settings` and history cleaner (`cleaned()`) are already bound, plus optional `meta` for UI displays or compaction thresholds:

<<< ./model-catalog.test.ts#boundary

Separating `ModelEntry` from the harness preserves two properties:

- **Harness independence:** Harnesses such as `agentLoop(entry.model, tools)` never inspect SDK clients, API keys, or config schemas.
- **Protocol inversion:** Passing a `Record<string, ProtocolFactory>` into the catalog builder keeps the catalog independent of vendor SDKs. A host installs and wires only the `@ai-patterns/provider-*` packages it actually uses.

## Code-First Catalogs (`models.ts`)

When developers configure models in TypeScript, a catalog is a plain object mapping IDs to `ModelEntry` values. Because `ModelEntry.model` is an ordinary `Provider`, code-first catalogs can compose [`fallback()`](/patterns/fallbacks), [`traced()`](/patterns/tracing), prompt-caching [middleware](/patterns/middleware), or even another `agentLoop()` without introducing config syntax:

<<< ./model-catalog.test.ts#code-catalog

## Declarative JSON Schema (Storage-Agnostic)

For user-facing TUIs, CLIs, and desktop apps where end users add local servers, corporate gateways, or new models without editing TypeScript, represent the catalog as plain JSON.

The schema below is a **data shape, not a prescribed filesystem layout**. Host applications can load the JSON from anywhere—a dotfile, XDG config directory, project file, SQLite or Postgres row, Electron `userData`, HTTP control plane, or an inline object—and pass the parsed value to `buildCatalog()`.

A Draft 2020-12 JSON Schema is published at [`/schemas/models.schema.json`](/schemas/models.schema.json) for editor validation and autocomplete:

```json
{
  "$schema": "https://shovon.github.io/ai-patterns/schemas/models.schema.json",
  "default": "anthropic/opus",
  "providers": {
    "anthropic": {
      "api": "anthropic",
      "client": {
        "apiKey": "$ANTHROPIC_API_KEY"
      },
      "settings": {
        "max_tokens": 16384
      },
      "models": [
        {
          "id": "opus",
          "name": "Claude Opus",
          "settings": {
            "model": "claude-opus-5-5",
            "max_tokens": 64000
          },
          "variants": {
            "thinking": {
              "thinking": { "type": "enabled", "budget_tokens": 16000 }
            }
          },
          "meta": {
            "contextWindow": 200000,
            "input": ["text", "image"],
            "cost": { "input": 5, "output": 25 }
          }
        }
      ]
    },
    "ollama": {
      "api": "chat-completions",
      "client": {
        "baseURL": "http://localhost:11434/v1",
        "apiKey": "ollama"
      },
      "models": [
        {
          "id": "qwen3-coder:30b",
          "meta": { "contextWindow": 65536 }
        }
      ]
    },
    "vertex": {
      "api": "gemini",
      "client": {
        "vertexai": true,
        "project": "$GOOGLE_CLOUD_PROJECT",
        "location": "global"
      },
      "models": [
        { "id": "gemini-2.5-pro" }
      ]
    }
  }
}
```

### Schema Field Reference

| Field | Scope | Additional Properties | Behavior |
|---|---|---|---|
| `default` | Root (optional) | — | Default `<provider>/<model>` or `<provider>/<model>:<variant>` reference used when `resolve()` is called with no argument. |
| `providers.<id>.api` | Provider (required) | — | Wire protocol: `"anthropic"`, `"openai"`, `"chat-completions"`, or `"gemini"`. Matches one `@ai-patterns/provider-*` package. |
| `providers.<id>.name` | Provider (optional) | — | Display label for UI pickers; defaults to `<id>`. |
| `providers.<id>.client` | Provider (optional) | Allowed (`true`) | Passed to the underlying SDK constructor after resolving `$ENV_VAR` strings. Supports `baseURL`, `authToken`, `defaultHeaders`, Vertex AI options, and any future SDK option. |
| `providers.<id>.settings` | Provider (optional) | Allowed (`true`) | Default `request.settings` merged into every model under this provider. |
| `models[].id` | Model (required) | — | Local identifier; also used as `settings.model` unless `models[].settings.model` overrides it. |
| `models[].settings` | Model (optional) | Allowed (`true`) | Merged over `provider.settings` and forwarded verbatim as `request.settings`. |
| `models[].variants` | Model (optional) | Map of open objects | Named partial `settings` patches (such as `"low"`, `"high"`, or `"thinking"`) merged last so UIs can expose mode pickers without protocol-specific translators. |
| `models[].meta` | Model (optional) | Allowed (`true`) | UI and harness metadata (`contextWindow`, `input`, `cost`, plus app-specific fields). Never forwarded to the upstream API. |

Structural envelopes (root, provider, model, and `meta.cost`) set `additionalProperties: false` so typos such as placing `baseURL` outside `client` fail immediately at validation time. Payloads (`client`, `settings`, and `meta`) stay open so SDK upgrades and app-specific UI fields never break validation.

## Runtime Validation & Resolution

### Boundary Parsing (`parseCatalog`)

Validate untrusted JSON at startup or reload using `@ai-patterns/conversation`'s zero-dependency `parse()`. Because `parse()` supports boolean `additionalProperties` only, validate the outer shell first and then validate each entry in `providers`:

<<< ./model-catalog.test.ts#schema

### Environment Variable Resolution (`resolveEnv`)

Resolve `$ENV_VAR` and `${ENV_VAR}` references inside `client` when a provider is first instantiated, throwing a clear error if a required variable is missing:

<<< ./model-catalog.test.ts#env

> [!WARNING]
> Avoid executing shell commands (such as `"!security find-generic-password ..."`) from untrusted or repository-local configuration files. If a host application supports command-based secret lookup, restrict it to explicit user-owned global configuration or prompt before execution.

### Lazy Catalog Builder (`buildCatalog`)

`buildCatalog(raw, protocols, env)` parses the catalog once, instantiates each provider lazily on first use, merges `{ model, ...provider.settings, ...model.settings, ...variant }`, and wraps each model with the provider's `cleaned()` helper:

<<< ./model-catalog.test.ts#catalog

### End-to-End Usage with a Naked Harness

Both JSON-resolved models and code-defined `ModelEntry` values plug into the exact same harness, and switching models mid-conversation automatically drops incompatible native parts through `cleaned()`:

<<< ./model-catalog.test.ts#usage

## Wiring Real Provider SDKs

At the host entrypoint, supply `protocols` for whichever `@ai-patterns/provider-*` packages and SDKs your application installs. Each factory calls `named(providerId)` so custom provider keys (`"ollama"`, `"openrouter"`, `"vertex"`) keep isolated namespaces for `native` parts and `details`:

```ts
import Anthropic from "@anthropic-ai/sdk";
import OpenAI from "openai";
import { GoogleGenAI } from "@google/genai";
import { named as anthropicNamed } from "@ai-patterns/provider-anthropic";
import { named as openaiNamed } from "@ai-patterns/provider-openai";
import { named as chatNamed } from "@ai-patterns/provider-chat-completions";
import { named as geminiNamed } from "@ai-patterns/provider-gemini";
import type { ProtocolFactory } from "./model-catalog.ts";

const protocols: Record<string, ProtocolFactory> = {
  anthropic: (id, client) => {
    const adapter = anthropicNamed(id);
    return {
      provider: adapter.provider(new Anthropic(client)),
      cleaned: adapter.cleaned,
    };
  },
  openai: (id, client) => {
    const adapter = openaiNamed(id);
    return {
      provider: adapter.provider(new OpenAI(client)),
      cleaned: adapter.cleaned,
    };
  },
  "chat-completions": (id, client) => {
    const adapter = chatNamed(id);
    return {
      provider: adapter.provider(new OpenAI(client)),
      cleaned: adapter.cleaned,
    };
  },
  gemini: (id, client) => {
    const adapter = geminiNamed(id);
    return {
      provider: adapter.provider(new GoogleGenAI(client)),
      cleaned: adapter.cleaned,
    };
  },
};
```

> [!NOTE]
> `@ai-patterns/provider-gemini` speaks Google's **Interactions API**, not the older `generateContent` endpoint. See [Gemini Provider](/providers/gemini/) for supported models and Vertex AI client options.

## Three-Tier Host UX

When building a TUI or desktop application around this pattern, combine three tiers rather than building multi-field interactive forms for custom providers:

| Tier | Target Users | Mechanism |
|---|---|---|
| **1. Zero-config defaults** | First-time users on major vendors | Detect standard env vars (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`) and merge a built-in default catalog object of the exact same schema. |
| **2. Arbitrary IDs & discovery** | Users trying newly released models | Accept freeform `<provider>/<model>` strings and optionally query endpoint model lists (`GET /v1/models`). Treat all `meta` fields as optional (show raw token counts when `contextWindow` is unknown; hide cost when `cost` is absent). |
| **3. Declarative JSON or `models.ts`** | Power users, local servers, corporate gateways | Load user config (for example, a file opened in `$EDITOR` and hot-reloaded on save, or stored in app settings) with `"$schema"` autocomplete, or import a `models.ts` module for custom middleware. |

## Passthrough Limits & Escape Hatches

Because every `@ai-patterns/provider-*` package spreads `request.settings` directly into the SDK request body, top-level parameters (`max_tokens`, `max_completion_tokens`, `reasoning_effort`, `thinking`, `generation_config`, `stream_options`, and vendor-specific keys) work through declarative JSON with no translation layer.

A small set of vendor quirks live outside top-level request parameters and cannot be controlled through `settings` passthrough alone:

| Quirk | Behavior in Core Providers | Escape Hatch |
|---|---|---|
| Non-standard streaming reasoning deltas (such as `delta.reasoning_content` on some Chat Completions servers) | `@ai-patterns/provider-chat-completions` collects unknown chunk fields into `reply.unread` at turn end rather than streaming `ReasoningPart` chunks. | Wrap `adapter.read()` in `models.ts` or in a custom `ProtocolFactory` to emit `ReasoningPart` deltas. |
| Vendor-specific tool call ID constraints (such as strict charset/length limits or legacy Mistral 9-character alphanumeric IDs) | `@ai-patterns/provider-chat-completions`'s `cleaned()` leaves ID rewriting to the caller. | Compose `fitToolIds()` from `@ai-patterns/conversation` inside the provider's `cleaned()` hook. |
| Strict message-ordering or role-template quirks on local inference servers | `params()` serializes messages according to the standard API specification (`role: "system"` for Chat Completions). | Wrap `adapter.params()` (or pass a custom `fetch` to the SDK client) inside a custom `ProtocolFactory`. |
| Per-part or per-tool hints (`cache_control`, tool `strict`) | Configured on individual parts or tools under `settings.<providerId>`, not top-level `request.settings`. | Apply a request-transforming [middleware](/patterns/middleware) around `entry.model` in `models.ts`. |

For the broader design principles behind keeping harnesses decoupled from model wiring, see [Sharing Agents as Plain Data](/patterns/sharing-an-agent), [Deferred Wiring & Capability Passing](/foundations/deferred-wiring), and [Inversion of Control with Functions](/foundations/inversion-of-control).
