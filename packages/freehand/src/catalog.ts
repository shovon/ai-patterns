// Pluggable model catalog seam (implements the #180 `models.json` pattern):
// - Zero-config built-in defaults for Anthropic, OpenAI, and Gemini with effort variants
// - User overlay from `~/.config/freehand/models.json` (Ollama, OpenRouter, custom proxies)
// - Inverted `ProtocolFactory` bindings with per-provider `cleaned()` for safe mid-session cross-vendor swaps
// - Credential readiness detection (`available` / `missingEnv`) for UI pickers & auto-default selection

import { existsSync, readFileSync } from "node:fs";
import Anthropic, { type ClientOptions as AnthropicClientOptions } from "@anthropic-ai/sdk";
import OpenAI, { type ClientOptions as OpenAIClientOptions } from "openai";
import {
  parse,
  type AnyMessage,
  type End,
  type Infer,
  type Part,
  type Provider,
  type Request,
  type TextPart,
  type ToolSpec,
} from "@ai-patterns/conversation";
import {
  named as anthropicNamed,
  type AnthropicRequest,
  type AnthropicSettings,
} from "@ai-patterns/provider-anthropic";
import {
  named as chatNamed,
  type ChatCompletionsRequest,
  type ChatCompletionsSettings,
} from "@ai-patterns/provider-chat-completions";
import {
  named as openaiNamed,
  type OpenAIClient,
  type OpenAIRequest,
  type OpenAISettings,
} from "@ai-patterns/provider-openai";
import type { Price } from "./meter.ts";
import type { HistoryCheck } from "./session.ts";
import type { AuthStore } from "./store.ts";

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

export type AuthSource = "env" | "auth" | "config" | "none";

export type CatalogListItem = {
  readonly id: string;
  readonly name: string;
  readonly providerId: string;
  readonly providerName: string;
  readonly variants: readonly string[];
  readonly available: boolean;
  readonly authSource: AuthSource;
  readonly envVar?: string;
  readonly missingEnv?: string;
  readonly meta?: ModelMeta;
};

export type ProviderListItem = {
  readonly id: string;
  readonly name: string;
  readonly api: ProviderConfig["api"];
  readonly available: boolean;
  readonly authSource: AuthSource;
  readonly envVar?: string;
  readonly missingEnv?: string;
  readonly hasEnvAuth: boolean;
  readonly hasStoredAuth: boolean;
  readonly models: readonly string[];
};

export type CatalogOptions = {
  readonly auth?: AuthStore;
  readonly defaultModel?: string;
};

export class MissingCredentialError extends Error {
  readonly providerId: string;
  readonly envVar?: string;

  constructor(providerId: string, envVar?: string) {
    const varHint = envVar ? ` ($${envVar})` : "";
    const exportHint = envVar ? ` or export ${envVar}` : "";
    super(
      `Missing API key for provider "${providerId}"${varHint}. Run \`freehand\` and use /model (or /login) to save a key${exportHint}.`,
    );
    this.name = "MissingCredentialError";
    this.providerId = providerId;
    if (envVar !== undefined) this.envVar = envVar;
  }
}

export type ProtocolInstance = {
  readonly provider: (
    request: Request<AnyMessage> & { settings: Record<string, unknown> },
  ) => AsyncIterable<Part | End>;
  readonly cleaned: <M extends AnyMessage>(
    messages: readonly M[],
  ) => readonly AnyMessage[];
  readonly makeCheck?: (
    settings: Record<string, unknown>,
    system: readonly TextPart[],
    tools: readonly ToolSpec[],
  ) => HistoryCheck;
};

export type ProtocolFactory = (
  providerId: string,
  client: Record<string, unknown>,
) => ProtocolInstance;

// ── Schema validation & $ENV_VAR resolution (#180) ──────────────────────────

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
      enum: ["anthropic", "openai", "chat-completions"],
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
  if (entries.length === 0) {
    throw new Error("Model catalog must define at least one provider.");
  }
  const providers: Record<string, ProviderConfig> = {};
  for (const [providerId, entry] of entries) {
    const provider = parse(providerSchema, entry);
    for (const model of provider.models) {
      if (model.variants === undefined) continue;
      for (const [variantName, patch] of Object.entries(model.variants)) {
        if (!isRecord(patch)) {
          throw new Error(
            `${providerId}/${model.id}:${variantName} variant must be a JSON object.`,
          );
        }
      }
    }
    providers[providerId] = provider;
  }
  return {
    ...(shell.default !== undefined && { default: shell.default }),
    providers,
  };
};

const ENV_REF = /^\$(?:([A-Za-z_][A-Za-z0-9_]*)|\{([A-Za-z_][A-Za-z0-9_]*)\})$/;

export const resolveEnv = (
  value: unknown,
  env: Readonly<Record<string, string | undefined>>,
): unknown => {
  if (typeof value === "string") {
    const match = ENV_REF.exec(value);
    if (!match) return value;
    const key = (match[1] ?? match[2])!;
    const resolved = env[key];
    if (resolved === undefined || resolved === "") {
      throw new Error(`Missing environment variable "${key}".`);
    }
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

const extractEnvVarName = (value: unknown): string | undefined => {
  if (typeof value !== "string") return undefined;
  const match = ENV_REF.exec(value);
  return match ? (match[1] ?? match[2])! : undefined;
};

const findMissingEnv = (
  value: unknown,
  env: Readonly<Record<string, string | undefined>>,
): string | undefined => {
  if (typeof value === "string") {
    const key = extractEnvVarName(value);
    if (!key) return undefined;
    const resolved = env[key];
    return resolved === undefined || resolved === "" ? key : undefined;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const miss = findMissingEnv(item, env);
      if (miss) return miss;
    }
    return undefined;
  }
  if (isRecord(value)) {
    for (const v of Object.values(value)) {
      const miss = findMissingEnv(v, env);
      if (miss) return miss;
    }
  }
  return undefined;
};

type ProviderAuthStatus = {
  readonly available: boolean;
  readonly authSource: AuthSource;
  readonly envVar?: string;
  readonly missingEnv?: string;
  readonly hasEnvAuth: boolean;
  readonly hasStoredAuth: boolean;
};

const findMissingNonApiKeyEnv = (
  client: Record<string, unknown>,
  env: Readonly<Record<string, string | undefined>>,
): string | undefined => {
  for (const [k, v] of Object.entries(client)) {
    if (k === "apiKey") continue;
    const miss = findMissingEnv(v, env);
    if (miss) return miss;
  }
  return undefined;
};

const inspectProviderAuth = (
  providerId: string,
  provider: ProviderConfig,
  env: Readonly<Record<string, string | undefined>>,
  auth: AuthStore,
): ProviderAuthStatus => {
  const client = provider.client ?? {};
  const otherMissing = findMissingNonApiKeyEnv(client, env);
  const storedKey = auth[providerId]?.key;
  const hasStoredAuth = typeof storedKey === "string" && storedKey.length > 0;
  const envVar = extractEnvVarName(client.apiKey);

  if (envVar !== undefined) {
    const envVal = env[envVar];
    const hasEnvAuth = typeof envVal === "string" && envVal.length > 0;
    const authSource: AuthSource = hasEnvAuth
      ? "env"
      : hasStoredAuth
        ? "auth"
        : "none";
    const missingEnv =
      otherMissing ?? (!hasEnvAuth && !hasStoredAuth ? envVar : undefined);
    return {
      available: missingEnv === undefined,
      authSource,
      envVar,
      ...(missingEnv !== undefined && { missingEnv }),
      hasEnvAuth,
      hasStoredAuth,
    };
  }

  const hasConfigKey =
    typeof client.apiKey === "string" && client.apiKey.length > 0;
  const authSource: AuthSource = hasConfigKey
    ? "config"
    : hasStoredAuth
      ? "auth"
      : "config";
  return {
    available: otherMissing === undefined,
    authSource,
    ...(otherMissing !== undefined && { missingEnv: otherMissing }),
    hasEnvAuth: false,
    hasStoredAuth,
  };
};

const resolveProviderClient = (
  providerId: string,
  provider: ProviderConfig,
  env: Readonly<Record<string, string | undefined>>,
  auth: AuthStore,
): Record<string, unknown> => {
  const client = provider.client ?? {};
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(client)) {
    if (k === "apiKey") continue;
    out[k] = resolveEnv(v, env);
  }

  const envVar = extractEnvVarName(client.apiKey);
  if (envVar !== undefined) {
    const envVal = env[envVar];
    if (typeof envVal === "string" && envVal.length > 0) {
      out.apiKey = envVal;
    } else {
      const storedKey = auth[providerId]?.key;
      if (typeof storedKey === "string" && storedKey.length > 0) {
        out.apiKey = storedKey;
      } else {
        throw new MissingCredentialError(providerId, envVar);
      }
    }
  } else if (client.apiKey !== undefined) {
    out.apiKey = resolveEnv(client.apiKey, env);
  } else {
    const storedKey = auth[providerId]?.key;
    if (typeof storedKey === "string" && storedKey.length > 0) {
      out.apiKey = storedKey;
    }
  }

  return out;
};

// ── Built-in zero-config catalog + user overlay ─────────────────────────────

export const BUILTIN_CATALOG: CatalogConfig = {
  providers: {
    anthropic: {
      api: "anthropic",
      name: "Anthropic",
      client: { apiKey: "$ANTHROPIC_API_KEY" },
      settings: {
        max_tokens: 32768,
        cache_control: { type: "ephemeral" },
      },
      models: [
        {
          id: "claude-opus-5-5",
          name: "Claude Opus 5.5",
          settings: {
            max_tokens: 64000,
            thinking: { type: "adaptive" },
            output_config: { effort: "high" },
          },
          variants: {
            low: { output_config: { effort: "low" } },
            medium: { output_config: { effort: "medium" } },
            high: { output_config: { effort: "high" } },
          },
          meta: {
            contextWindow: 200_000,
            input: ["text", "image"],
            cost: { input: 4, cacheRead: 0.2, cacheWrite: 5, output: 20 },
          },
        },
        {
          id: "claude-sonnet-4-6",
          name: "Claude Sonnet 4.6",
          settings: {
            max_tokens: 32768,
            thinking: { type: "adaptive" },
            output_config: { effort: "medium" },
          },
          variants: {
            low: { output_config: { effort: "low" } },
            medium: { output_config: { effort: "medium" } },
            high: { output_config: { effort: "high" } },
          },
          meta: {
            contextWindow: 200_000,
            input: ["text", "image"],
            cost: { input: 3, cacheRead: 0.3, cacheWrite: 3.75, output: 15 },
          },
        },
      ],
    },
    openai: {
      api: "openai",
      name: "OpenAI",
      client: { apiKey: "$OPENAI_API_KEY" },
      settings: {
        store: false,
        max_output_tokens: 32768,
      },
      models: [
        {
          id: "gpt-6-astra",
          name: "GPT-6 Astra",
          settings: { reasoning: { effort: "high" } },
          variants: {
            low: { reasoning: { effort: "low" } },
            medium: { reasoning: { effort: "medium" } },
            high: { reasoning: { effort: "high" } },
          },
          meta: {
            contextWindow: 400_000,
            input: ["text", "image"],
            cost: { input: 10, cacheRead: 1, cacheWrite: 12.5, output: 50 },
          },
        },
        {
          id: "gpt-5.4-mini",
          name: "GPT-5.4 Mini",
          settings: { reasoning: { effort: "medium" } },
          variants: {
            low: { reasoning: { effort: "low" } },
            medium: { reasoning: { effort: "medium" } },
            high: { reasoning: { effort: "high" } },
          },
          meta: {
            contextWindow: 400_000,
            input: ["text", "image"],
            cost: { input: 0.4, cacheRead: 0.1, cacheWrite: 0.4, output: 1.6 },
          },
        },
      ],
    },
    gemini: {
      api: "chat-completions",
      name: "Gemini",
      client: {
        baseURL: "https://generativelanguage.googleapis.com/v1beta/openai/",
        apiKey: "$GEMINI_API_KEY",
      },
      settings: {
        stream_options: { include_usage: true },
      },
      models: [
        {
          id: "gemini-4-carbon",
          name: "Gemini 4 Carbon",
          settings: { reasoning_effort: "high" },
          variants: {
            low: { reasoning_effort: "low" },
            medium: { reasoning_effort: "medium" },
            high: { reasoning_effort: "high" },
          },
          meta: {
            contextWindow: 1_000_000,
            input: ["text", "image"],
            cost: { input: 2, cacheRead: 0.2, cacheWrite: 2, output: 12 },
          },
        },
      ],
    },
  },
};

export function mergeCatalogConfigs(
  base: CatalogConfig,
  overlay: CatalogConfig | undefined,
): CatalogConfig {
  if (!overlay) return base;
  const providers: Record<string, ProviderConfig> = { ...base.providers };
  for (const [id, prov] of Object.entries(overlay.providers)) {
    providers[id] = prov;
  }
  return {
    ...(overlay.default !== undefined
      ? { default: overlay.default }
      : base.default !== undefined
        ? { default: base.default }
        : {}),
    providers,
  };
}

export function loadCatalogConfig(modelsFile?: string): {
  config: CatalogConfig;
  overlayLoaded: boolean;
  overlayError?: string;
} {
  if (!modelsFile || !existsSync(modelsFile)) {
    return { config: BUILTIN_CATALOG, overlayLoaded: false };
  }
  try {
    const raw: unknown = JSON.parse(readFileSync(modelsFile, "utf8"));
    const overlay = parseCatalog(raw);
    return {
      config: mergeCatalogConfigs(BUILTIN_CATALOG, overlay),
      overlayLoaded: true,
    };
  } catch (err) {
    return {
      config: BUILTIN_CATALOG,
      overlayLoaded: false,
      overlayError: err instanceof Error ? err.message : String(err),
    };
  }
}

// ── Default real protocol factories ─────────────────────────────────────────

export function defaultProtocols(): Record<string, ProtocolFactory> {
  return {
    anthropic: (providerId, client) => {
      const sdk = new Anthropic(client as AnthropicClientOptions);
      const bound = anthropicNamed(providerId);
      const raw = bound.provider(sdk);
      return {
        provider: (req) =>
          raw({
            ...req,
            messages: req.messages as AnthropicRequest<string>["messages"],
            settings: req.settings as AnthropicSettings,
          }),
        cleaned: (messages) => bound.cleaned(messages),
        makeCheck: (settings, system, tools) => (messages) =>
          bound.params({
            system,
            messages: messages as AnthropicRequest<string>["messages"],
            tools,
            settings: settings as AnthropicSettings,
          }),
      };
    },
    openai: (providerId, client) => {
      const sdk = new OpenAI(client as OpenAIClientOptions);
      const bound = openaiNamed(providerId);
      // Workspace may hoist a separate `openai` minor/patch alongside `provider-openai`'s copy.
      const raw = bound.provider(sdk as unknown as OpenAIClient);
      return {
        provider: (req) =>
          raw({
            ...req,
            messages: req.messages as OpenAIRequest<string>["messages"],
            settings: req.settings as OpenAISettings,
          }),
        cleaned: (messages) => bound.cleaned(messages),
      };
    },
    "chat-completions": (providerId, client) => {
      const sdk = new OpenAI(client as OpenAIClientOptions);
      const bound = chatNamed(providerId);
      const raw = bound.provider(sdk);
      return {
        provider: (req) =>
          raw({
            ...req,
            messages: req.messages as ChatCompletionsRequest<string>["messages"],
            settings: req.settings as ChatCompletionsSettings,
          }),
        cleaned: (messages) => bound.cleaned(messages),
      };
    },
  };
}

// ── Catalog builder ─────────────────────────────────────────────────────────

const priceFromMeta = (meta?: ModelMeta): Price => ({
  input: meta?.cost?.input ?? 0,
  cached: meta?.cost?.cacheRead ?? meta?.cost?.input ?? 0,
  caching: meta?.cost?.cacheWrite ?? meta?.cost?.input ?? 0,
  output: meta?.cost?.output ?? 0,
});

export type ResolvedCatalog = {
  readonly defaultId?: string;
  readonly list: () => readonly CatalogListItem[];
  readonly providers: () => readonly ProviderListItem[];
  readonly pickDefault: () => string;
  readonly pickAvailableDefault: () => string | undefined;
  readonly resolve: (ref?: string) => ModelEntry;
  readonly setAuth: (providerId: string, apiKey: string) => void;
  readonly clearAuth: (providerId: string) => void;
  readonly setDefaultModel: (modelId: string | undefined) => void;
};

export const buildCatalog = (
  raw: unknown,
  protocols: Readonly<Record<string, ProtocolFactory>>,
  env: Readonly<Record<string, string | undefined>> = process.env,
  options: CatalogOptions = {},
): ResolvedCatalog => {
  const config = parseCatalog(raw);
  const instances = new Map<string, ProtocolInstance>();
  const auth: AuthStore = { ...(options.auth ?? {}) };
  let settingsDefault: string | undefined = options.defaultModel;

  const parseRef = (
    target: string,
  ): {
    providerId: string;
    provider: ProviderConfig;
    modelConfig: ProviderConfig["models"][number];
    variantName?: string;
    variantPatch?: Record<string, unknown>;
  } => {
    // Allow shorthand provider-only refs like "openai" or "gemini" -> first model under provider
    const slash = target.indexOf("/");
    let providerId: string;
    let rest: string;
    if (slash < 0) {
      const prov = config.providers[target];
      if (!prov || !prov.models[0]) {
        throw new Error(`Expected "<provider>/<model>", received "${target}".`);
      }
      providerId = target;
      rest = prov.models[0].id;
    } else {
      providerId = target.slice(0, slash);
      rest = target.slice(slash + 1);
    }

    const provider = config.providers[providerId];
    if (!provider) throw new Error(`Unknown provider "${providerId}".`);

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
    if (!modelConfig) {
      throw new Error(
        `Unknown model "${rest}" under provider "${providerId}".`,
      );
    }

    let variantPatch: Record<string, unknown> | undefined;
    if (variantName !== undefined) {
      const candidate = modelConfig.variants?.[variantName];
      if (!isRecord(candidate)) {
        throw new Error(
          `Unknown variant "${variantName}" for "${providerId}/${modelConfig.id}".`,
        );
      }
      variantPatch = candidate;
    }

    return {
      providerId,
      provider,
      modelConfig,
      ...(variantName !== undefined && { variantName }),
      ...(variantPatch !== undefined && { variantPatch }),
    };
  };

  const isRefAvailable = (target: string): boolean => {
    try {
      const { providerId, provider } = parseRef(target);
      return inspectProviderAuth(providerId, provider, env, auth).available;
    } catch {
      return false;
    }
  };

  const getInstance = (providerId: string): ProtocolInstance => {
    const existing = instances.get(providerId);
    if (existing) return existing;
    const provider = config.providers[providerId];
    if (!provider) throw new Error(`Unknown provider "${providerId}".`);
    const factory = protocols[provider.api];
    if (!factory) {
      throw new Error(
        `No protocol factory registered for "${provider.api}" (provider "${providerId}").`,
      );
    }
    const client = resolveProviderClient(providerId, provider, env, auth);
    const created = factory(providerId, client);
    instances.set(providerId, created);
    return created;
  };

  const providers = (): ProviderListItem[] =>
    Object.entries(config.providers).map(([providerId, provider]) => {
      const status = inspectProviderAuth(providerId, provider, env, auth);
      return {
        id: providerId,
        name: provider.name ?? providerId,
        api: provider.api,
        available: status.available,
        authSource: status.authSource,
        ...(status.envVar !== undefined && { envVar: status.envVar }),
        ...(status.missingEnv !== undefined && {
          missingEnv: status.missingEnv,
        }),
        hasEnvAuth: status.hasEnvAuth,
        hasStoredAuth: status.hasStoredAuth,
        models: provider.models.map((m) => `${providerId}/${m.id}`),
      };
    });

  const list = (): CatalogListItem[] =>
    Object.entries(config.providers).flatMap(([providerId, provider]) => {
      const status = inspectProviderAuth(providerId, provider, env, auth);
      return provider.models.map((m) => ({
        id: `${providerId}/${m.id}`,
        name: m.name ?? m.id,
        providerId,
        providerName: provider.name ?? providerId,
        variants: Object.keys(m.variants ?? {}),
        available: status.available,
        authSource: status.authSource,
        ...(status.envVar !== undefined && { envVar: status.envVar }),
        ...(status.missingEnv !== undefined && {
          missingEnv: status.missingEnv,
        }),
        ...(m.meta !== undefined && { meta: m.meta as ModelMeta }),
      }));
    });

  const pickAvailableDefault = (): string | undefined => {
    if (settingsDefault && isRefAvailable(settingsDefault)) {
      return settingsDefault;
    }
    if (config.default && isRefAvailable(config.default)) {
      return config.default;
    }
    const firstReady = list().find((i) => i.available);
    return firstReady?.id;
  };

  const pickDefault = (): string => {
    const ready = pickAvailableDefault();
    if (ready) return ready;
    if (settingsDefault) return settingsDefault;
    if (config.default) return config.default;
    const first = list()[0];
    if (first) return first.id;
    throw new Error("Model catalog is empty.");
  };

  const resolve = (ref?: string): ModelEntry => {
    const target = ref ?? pickDefault();
    const { providerId, provider, modelConfig, variantName, variantPatch } =
      parseRef(target);

    const settings: Record<string, unknown> = {
      model: modelConfig.id,
      ...provider.settings,
      ...modelConfig.settings,
      ...variantPatch,
    };

    const inst = getInstance(providerId);
    const model: Provider<AnyMessage, Part> = (request) =>
      inst.provider({
        ...request,
        messages: inst.cleaned(request.messages),
        settings,
      });

    const baseId = `${providerId}/${modelConfig.id}`;
    const fullId = variantName !== undefined ? `${baseId}:${variantName}` : baseId;
    const meta = modelConfig.meta as ModelMeta | undefined;

    return {
      id: fullId,
      baseId,
      ...(variantName !== undefined && { variant: variantName }),
      variants: Object.keys(modelConfig.variants ?? {}),
      name:
        variantName !== undefined
          ? `${modelConfig.name ?? modelConfig.id} (${variantName})`
          : (modelConfig.name ?? modelConfig.id),
      model,
      ...(meta !== undefined && { meta }),
      price: priceFromMeta(meta),
      ...(inst.makeCheck && {
        makeCheck: (system, tools) => inst.makeCheck!(settings, system, tools),
      }),
    };
  };

  const setAuth = (providerId: string, apiKey: string): void => {
    auth[providerId] = { type: "api_key", key: apiKey };
    instances.delete(providerId);
  };

  const clearAuth = (providerId: string): void => {
    delete auth[providerId];
    instances.delete(providerId);
  };

  const setDefaultModel = (modelId: string | undefined): void => {
    settingsDefault = modelId;
  };

  return {
    ...(config.default !== undefined && { defaultId: config.default }),
    list,
    providers,
    pickDefault,
    pickAvailableDefault,
    resolve,
    setAuth,
    clearAuth,
    setDefaultModel,
  };
};
