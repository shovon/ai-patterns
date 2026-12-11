// The examples on the page beside this file. The page shows each one by the
// name of its `#region`, and `npm test` runs them all.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { agent, tool } from "@ai-patterns/agent";
import {
  parse,
  text,
  textPart,
  user,
  type AnyMessage,
  type End,
  type Infer,
  type NativePart,
  type Part,
  type Request,
} from "@ai-patterns/conversation";
import { fallback } from "@ai-patterns/fallback";
import { standIn, type Model } from "./stand-ins.ts";

// #region boundary
export type ModelMeta = {
  readonly contextWindow?: number;
  readonly input?: readonly string[];
  readonly cost?: {
    readonly input?: number;
    readonly output?: number;
    readonly cacheRead?: number;
    readonly cacheWrite?: number;
  };
  readonly [key: string]: unknown;
};

/** A ready-to-call Model paired with optional UI/harness metadata. */
export type ModelEntry = {
  readonly id: string;
  readonly name: string;
  readonly model: Model;
  readonly meta?: ModelMeta;
};

/**
 * Protocol factory supplied by the host application.
 * Keeps the catalog independent of any specific vendor SDK.
 */
export type ProtocolFactory = (
  providerId: string,
  client: Record<string, unknown>,
) => {
  readonly provider: (
    request: Request<AnyMessage> & { settings: Record<string, unknown> },
  ) => AsyncIterable<Part | End>;
  readonly cleaned: <M extends AnyMessage>(
    messages: readonly M[],
  ) => readonly AnyMessage[];
};
// #endregion boundary

// #region code-catalog
const primary = standIn(() => [textPart("Answered by primary.")]);
const backup = standIn(() => [textPart("Answered by backup.")]);

// A code-first catalog (`models.ts`) produces the exact same `ModelEntry`
// shape while supporting arbitrary composition such as `fallback()`.
const codeCatalog: Record<string, ModelEntry> = {
  "resilient/default": {
    id: "resilient/default",
    name: "Primary with Backup",
    model: fallback(primary, backup),
    meta: { contextWindow: 200_000, input: ["text", "image"] },
  },
};
// #endregion code-catalog

// #region schema
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const catalogShellSchema = {
  type: "object",
  additionalProperties: false,
  required: ["providers"],
  properties: {
    $schema: { type: "string" },
    default: { type: "string", minLength: 1 },
    providers: { type: "object", additionalProperties: true },
  },
} as const;

const providerSchema = {
  type: "object",
  additionalProperties: false,
  required: ["api", "models"],
  properties: {
    api: {
      type: "string",
      enum: ["anthropic", "openai", "chat-completions", "gemini"],
    },
    name: { type: "string", minLength: 1 },
    client: { type: "object", additionalProperties: true },
    settings: { type: "object", additionalProperties: true },
    models: {
      type: "array",
      minItems: 1,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id"],
        properties: {
          id: { type: "string", minLength: 1 },
          name: { type: "string", minLength: 1 },
          settings: { type: "object", additionalProperties: true },
          variants: { type: "object", additionalProperties: true },
          meta: {
            type: "object",
            additionalProperties: true,
            properties: {
              contextWindow: { type: "integer", minimum: 1 },
              input: { type: "array", items: { type: "string" } },
              cost: {
                type: "object",
                additionalProperties: false,
                properties: {
                  input: { type: "number", minimum: 0 },
                  output: { type: "number", minimum: 0 },
                  cacheRead: { type: "number", minimum: 0 },
                  cacheWrite: { type: "number", minimum: 0 },
                },
              },
            },
          },
        },
      },
    },
  },
} as const;

export type ProviderConfig = Infer<typeof providerSchema>;
export type CatalogConfig = {
  readonly default?: string;
  readonly providers: Record<string, ProviderConfig>;
};

export const parseCatalog = (raw: unknown): CatalogConfig => {
  const shell = parse(catalogShellSchema, raw);
  const entries = Object.entries(shell.providers);
  if (entries.length === 0)
    throw new Error("Model catalog must define at least one provider.");

  const providers: Record<string, ProviderConfig> = {};
  for (const [providerId, entry] of entries) {
    const provider = parse(providerSchema, entry);
    for (const model of provider.models) {
      if (model.variants === undefined) continue;
      for (const [variantName, patch] of Object.entries(model.variants)) {
        if (!isRecord(patch))
          throw new Error(
            `${providerId}/${model.id}:${variantName} variant must be a JSON object.`,
          );
      }
    }
    providers[providerId] = provider;
  }

  return {
    ...(shell.default !== undefined && { default: shell.default }),
    providers,
  };
};
// #endregion schema

// #region env
const ENV_REF = /^\$(?:([A-Za-z_][A-Za-z0-9_]*)|\{([A-Za-z_][A-Za-z0-9_]*)\})$/;

/** Resolves `$ENV_VAR` and `${ENV_VAR}` strings inside a plain JSON value. */
export const resolveEnv = (
  value: unknown,
  env: Readonly<Record<string, string | undefined>>,
): unknown => {
  if (typeof value === "string") {
    const match = ENV_REF.exec(value);
    if (!match) return value;
    const key = (match[1] ?? match[2])!;
    const resolved = env[key];
    if (resolved === undefined || resolved === "")
      throw new Error(`Missing environment variable "${key}".`);
    return resolved;
  }
  if (Array.isArray(value)) return value.map((item) => resolveEnv(item, env));
  if (isRecord(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = resolveEnv(v, env);
    return out;
  }
  return value;
};
// #endregion env

// #region catalog
export type ResolvedCatalog = {
  readonly defaultId?: string;
  readonly list: () => readonly {
    readonly id: string;
    readonly name: string;
    readonly variants: readonly string[];
    readonly meta?: ModelMeta;
  }[];
  readonly resolve: (ref?: string) => ModelEntry;
};

/**
 * Builds a lazy, storage-agnostic model catalog from any parsed JSON value.
 * Providers are instantiated once on first use and bind `cleaned()` + `settings`.
 */
export const buildCatalog = (
  raw: unknown,
  protocols: Readonly<Record<string, ProtocolFactory>>,
  env: Readonly<Record<string, string | undefined>> = process.env,
): ResolvedCatalog => {
  const config = parseCatalog(raw);
  const instances = new Map<string, ReturnType<ProtocolFactory>>();

  const getInstance = (providerId: string) => {
    const existing = instances.get(providerId);
    if (existing) return existing;

    const provider = config.providers[providerId];
    if (!provider) throw new Error(`Unknown provider "${providerId}".`);

    const factory = protocols[provider.api];
    if (!factory)
      throw new Error(
        `No protocol factory registered for "${provider.api}" (provider "${providerId}").`,
      );

    const client = resolveEnv(provider.client ?? {}, env) as Record<
      string,
      unknown
    >;
    const created = factory(providerId, client);
    instances.set(providerId, created);
    return created;
  };

  const resolve = (ref = config.default): ModelEntry => {
    if (!ref) throw new Error("No model reference specified and no default set.");

    const slash = ref.indexOf("/");
    if (slash <= 0)
      throw new Error(`Expected "<provider>/<model>", received "${ref}".`);
    const providerId = ref.slice(0, slash);
    const rest = ref.slice(slash + 1);

    const provider = config.providers[providerId];
    if (!provider) throw new Error(`Unknown provider "${providerId}".`);

    // Match an exact model id first (for ids containing ":", such as Ollama tags),
    // then split on the final ":" to resolve a named variant.
    let modelConfig = provider.models.find((m) => m.id === rest);
    let variantName: string | undefined;
    if (!modelConfig) {
      const colon = rest.lastIndexOf(":");
      if (colon > 0) {
        const baseId = rest.slice(0, colon);
        variantName = rest.slice(colon + 1);
        modelConfig = provider.models.find((m) => m.id === baseId);
      }
    }
    if (!modelConfig)
      throw new Error(`Unknown model "${rest}" under provider "${providerId}".`);

    let variantPatch: Record<string, unknown> | undefined;
    if (variantName !== undefined) {
      const candidate = modelConfig.variants?.[variantName];
      if (!isRecord(candidate))
        throw new Error(
          `Unknown variant "${variantName}" for "${providerId}/${modelConfig.id}".`,
        );
      variantPatch = candidate;
    }

    const settings: Record<string, unknown> = {
      model: modelConfig.id,
      ...provider.settings,
      ...modelConfig.settings,
      ...variantPatch,
    };

    const { provider: rawProvider, cleaned } = getInstance(providerId);
    const model: Model = (request) =>
      rawProvider({
        ...request,
        messages: cleaned(request.messages),
        settings,
      });

    return {
      id: ref,
      name:
        variantName !== undefined
          ? `${modelConfig.name ?? modelConfig.id} (${variantName})`
          : (modelConfig.name ?? modelConfig.id),
      model,
      ...(modelConfig.meta !== undefined && {
        meta: modelConfig.meta as ModelMeta,
      }),
    };
  };

  const list = () =>
    Object.entries(config.providers).flatMap(([providerId, provider]) =>
      provider.models.map((m) => ({
        id: `${providerId}/${m.id}`,
        name: m.name ?? m.id,
        variants: Object.keys(m.variants ?? {}),
        ...(m.meta !== undefined && { meta: m.meta as ModelMeta }),
      })),
    );

  return {
    ...(config.default !== undefined && { defaultId: config.default }),
    list,
    resolve,
  };
};
// #endregion catalog

// #region usage
// Test protocol factories standing in for `@ai-patterns/provider-*`.
const seen: Array<{
  providerId: string;
  client: Record<string, unknown>;
  settings: Record<string, unknown>;
  nativeProviders: string[];
}> = [];
const instantiated: string[] = [];

const fakeProtocol: ProtocolFactory = (providerId, client) => {
  instantiated.push(providerId);
  return {
    cleaned: (messages) =>
      messages.map((m) =>
        m.from !== "model"
          ? m
          : {
              ...m,
              content: m.content.filter(
                (p) =>
                  p.type !== "native" ||
                  (p as NativePart).provider === providerId,
              ),
            },
      ),
    provider: async function* ({ messages, settings }) {
      const nativeProviders = messages.flatMap((m) =>
        m.from === "model"
          ? m.content
              .filter((p): p is NativePart => p.type === "native")
              .map((p) => p.provider)
          : [],
      );
      seen.push({ providerId, client, settings, nativeProviders });
      yield textPart(`${providerId}:${String(settings.model)}`);
      yield { type: "end", reason: "stop", usage: { input: 10, output: 5 } };
    },
  };
};

// Plain JSON data — load this from a file, database, HTTP endpoint, or memory.
const rawConfig = {
  default: "anthropic/opus",
  providers: {
    anthropic: {
      api: "anthropic",
      client: { apiKey: "$ANTHROPIC_API_KEY" },
      settings: { max_tokens: 16384 },
      models: [
        {
          id: "opus",
          name: "Claude Opus",
          settings: { model: "claude-opus-5-5", max_tokens: 64000 },
          variants: {
            thinking: {
              thinking: { type: "enabled", budget_tokens: 16000 },
            },
          },
          meta: { contextWindow: 200_000, input: ["text", "image"] },
        },
      ],
    },
    ollama: {
      api: "chat-completions",
      client: { baseURL: "http://localhost:11434/v1", apiKey: "ollama" },
      models: [
        {
          id: "qwen3-coder:30b",
          meta: { contextWindow: 65_536 },
        },
      ],
    },
  },
};

const catalog = buildCatalog(
  rawConfig,
  { anthropic: fakeProtocol, "chat-completions": fakeProtocol },
  { ANTHROPIC_API_KEY: "sk-ant-test" },
);

// Resolve the default model, a named variant, and a tagged Ollama model id.
const opus = catalog.resolve();
const opusThinking = catalog.resolve("anthropic/opus:thinking");
const local = catalog.resolve("ollama/qwen3-coder:30b");

// A naked harness accepts any `ModelEntry.model` regardless of its origin.
const clock = tool(
  {
    name: "clock",
    description: "Returns a fixed timestamp.",
    schema: { type: "object", properties: {} },
  },
  async () => [textPart("2026-12-11T00:00:00Z")],
);
const harness = (entry: ModelEntry) =>
  agent(entry.model, [textPart("Be concise.")], [clock]);

// Works identically with a JSON-resolved model or a code-defined catalog entry.
assert.equal(
  await text(harness(opus)({ messages: [user(textPart("Hi."))] })),
  "anthropic:claude-opus-5-5",
);
assert.equal(
  await text(
    harness(codeCatalog["resilient/default"]!)({
      messages: [user(textPart("Hi."))],
    }),
  ),
  "Answered by primary.",
);

// Variant merges cleanly over model and provider settings.
assert.equal(
  await text(opusThinking.model({ messages: [user(textPart("Think."))] })),
  "anthropic:claude-opus-5-5",
);
assert.deepEqual(seen.at(-1)?.settings, {
  model: "claude-opus-5-5",
  max_tokens: 64000,
  thinking: { type: "enabled", budget_tokens: 16000 },
});
assert.equal(seen.at(-1)?.client.apiKey, "sk-ant-test");

// Switching providers mid-conversation automatically strips foreign native parts.
const anthropicThought: NativePart = {
  type: "native",
  provider: "anthropic",
  value: { type: "thinking" },
};
const crossVendorHistory: AnyMessage[] = [
  user(textPart("Start on Anthropic.")),
  {
    from: "model",
    content: [anthropicThought, textPart("Done.")],
    end: "stop",
  },
  user(textPart("Continue on Ollama.")),
];
assert.equal(
  await text(local.model({ messages: crossVendorHistory })),
  "ollama:qwen3-coder:30b",
);
assert.deepEqual(seen.at(-1)?.nativeProviders, []);
// #endregion usage

// Providers are instantiated lazily and cached once per provider key.
assert.deepEqual(instantiated, ["anthropic", "ollama"]);
assert.equal(opus.meta?.contextWindow, 200_000);
assert.equal(opusThinking.name, "Claude Opus (thinking)");
assert.equal(local.meta?.contextWindow, 65_536);

// Listing returns catalog metadata without instantiating clients eagerly.
const lazyInstantiated: string[] = [];
const lazyCatalog = buildCatalog(
  rawConfig,
  {
    anthropic: (id, client) => {
      lazyInstantiated.push(id);
      return fakeProtocol(id, client);
    },
    "chat-completions": (id, client) => {
      lazyInstantiated.push(id);
      return fakeProtocol(id, client);
    },
  },
  { ANTHROPIC_API_KEY: "sk-ant-test" },
);
assert.equal(lazyCatalog.list().length, 2);
assert.deepEqual(lazyCatalog.list()[0]?.variants, ["thinking"]);
assert.deepEqual(lazyInstantiated, []);

// Validation catches typos on the structural envelope (e.g., `baseUrl` outside `client`).
assert.throws(
  () =>
    parseCatalog({
      providers: {
        ollama: {
          api: "chat-completions",
          baseUrl: "http://localhost:11434/v1",
          models: [{ id: "qwen3-coder:30b" }],
        },
      },
    }),
  /baseUrl/,
);

// Missing environment variables fail clearly when the provider is resolved.
const missingEnvCatalog = buildCatalog(
  rawConfig,
  { anthropic: fakeProtocol, "chat-completions": fakeProtocol },
  {},
);
assert.throws(
  () => missingEnvCatalog.resolve("anthropic/opus"),
  /Missing environment variable "ANTHROPIC_API_KEY"/,
);

// Unknown variants and models throw descriptive errors.
assert.throws(
  () => catalog.resolve("anthropic/opus:nonexistent"),
  /Unknown variant "nonexistent"/,
);
assert.throws(
  () => catalog.resolve("ollama/missing"),
  /Unknown model "missing"/,
);

// Verify the published static JSON Schema file is valid JSON and stays in sync.
const publishedSchema = JSON.parse(
  readFileSync(
    new URL("../public/schemas/models.schema.json", import.meta.url),
    "utf8",
  ),
) as {
  $schema: string;
  $id: string;
  $defs: { provider: { properties: { api: { enum: string[] } } } };
};
assert.equal(
  publishedSchema.$schema,
  "https://json-schema.org/draft/2020-12/schema",
);
assert.equal(
  publishedSchema.$id,
  "https://shovon.github.io/ai-patterns/schemas/models.schema.json",
);
assert.deepEqual(publishedSchema.$defs.provider.properties.api.enum, [
  "anthropic",
  "openai",
  "chat-completions",
  "gemini",
]);
