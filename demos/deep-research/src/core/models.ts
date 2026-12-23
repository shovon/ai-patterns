// Multi-vendor model catalog and role tiering across Anthropic, OpenAI, and Gemini.
// Every resolved provider applies that vendor's `cleaned()` on inbound `request.messages`
// so histories cross between Anthropic, OpenAI, and Gemini safely with zero HTTP 400 errors.

import Anthropic from "@anthropic-ai/sdk";
import { GoogleGenAI } from "@google/genai";
import OpenAI from "openai";
import type {
  AnyMessage,
  Part,
  Provider,
  Request,
} from "@ai-patterns/conversation";
import {
  anthropic,
  cleaned as cleanAnthropic,
  type AnthropicMessage,
  type AnthropicSettings,
} from "@ai-patterns/provider-anthropic";
import {
  gemini,
  cleaned as cleanGemini,
  type GeminiMessage,
  type GeminiSettings,
} from "@ai-patterns/provider-gemini";
import {
  openai,
  cleaned as cleanOpenAI,
  type OpenAIClient,
  type OpenAIMessage,
  type OpenAISettings,
} from "@ai-patterns/provider-openai";
import type {
  EnvStatus,
  ModelOption,
  ModelRole,
  ModelRoleSelection,
  SearchBackendKind,
  SearchBackendOption,
  VendorId,
} from "../shared/protocol.ts";
import type { ModelPricing } from "./budget.ts";

export type CatalogModelDef = {
  readonly id: string;
  readonly vendor: VendorId;
  readonly model: string;
  readonly label: string;
  readonly tier: "fast" | "balanced" | "frontier";
  readonly costPerMillion: {
    readonly input: number;
    readonly output: number;
  };
};

export const MODEL_CATALOG: readonly CatalogModelDef[] = [
  // Fast tier (great for depth classifier & parallel research workers)
  {
    id: "gemini:gemini-3.8-flash",
    vendor: "gemini",
    model: "gemini-3.8-flash",
    label: "Gemini 3.8 Flash",
    tier: "fast",
    costPerMillion: { input: 0.15, output: 0.6 },
  },
  {
    id: "openai:gpt-5.4-mini",
    vendor: "openai",
    model: "gpt-5.4-mini",
    label: "GPT-5.4 Mini",
    tier: "fast",
    costPerMillion: { input: 0.4, output: 1.6 },
  },
  {
    id: "anthropic:claude-haiku-5-5",
    vendor: "anthropic",
    model: "claude-haiku-5-5",
    label: "Claude Haiku 5.5",
    tier: "fast",
    costPerMillion: { input: 0.8, output: 4 },
  },
  // Balanced tier (great for planning & deep researchers)
  {
    id: "gemini:gemini-4-hydrogen",
    vendor: "gemini",
    model: "gemini-4-hydrogen",
    label: "Gemini 4 Hydrogen",
    tier: "balanced",
    costPerMillion: { input: 0.5, output: 2 },
  },
  {
    id: "anthropic:claude-sonnet-4-6",
    vendor: "anthropic",
    model: "claude-sonnet-4-6",
    label: "Claude Sonnet 4.6",
    tier: "balanced",
    costPerMillion: { input: 3, output: 15 },
  },
  // Frontier tier (great for final synthesis & complex planning)
  {
    id: "anthropic:claude-opus-5-5",
    vendor: "anthropic",
    model: "claude-opus-5-5",
    label: "Claude Opus 5.5",
    tier: "frontier",
    costPerMillion: { input: 4, output: 20 },
  },
  {
    id: "openai:gpt-6-astra",
    vendor: "openai",
    model: "gpt-6-astra",
    label: "GPT-6 Astra",
    tier: "frontier",
    costPerMillion: { input: 10, output: 50 },
  },
  {
    id: "gemini:gemini-4-carbon",
    vendor: "gemini",
    model: "gemini-4-carbon",
    label: "Gemini 4 Carbon",
    tier: "frontier",
    costPerMillion: { input: 2.5, output: 12 },
  },
];

// Preferred model order per role to showcase true cross-vendor tiering out of the box.
const ROLE_PREFERENCES: Readonly<Record<ModelRole, readonly string[]>> = {
  classifier: [
    "gemini:gemini-3.8-flash",
    "openai:gpt-5.4-mini",
    "anthropic:claude-haiku-5-5",
    "gemini:gemini-4-hydrogen",
    "anthropic:claude-sonnet-4-6",
  ],
  planner: [
    "gemini:gemini-4-hydrogen",
    "anthropic:claude-sonnet-4-6",
    "openai:gpt-5.4-mini",
    "anthropic:claude-opus-5-5",
    "openai:gpt-6-astra",
    "gemini:gemini-4-carbon",
  ],
  researcher: [
    "gemini:gemini-3.8-flash",
    "openai:gpt-5.4-mini",
    "anthropic:claude-haiku-5-5",
    "gemini:gemini-4-hydrogen",
    "anthropic:claude-sonnet-4-6",
  ],
  synthesizer: [
    "anthropic:claude-sonnet-4-6",
    "anthropic:claude-opus-5-5",
    "openai:gpt-6-astra",
    "gemini:gemini-4-carbon",
    "openai:gpt-5.4-mini",
    "gemini:gemini-4-hydrogen",
  ],
};

export type EnvLike = Readonly<Record<string, string | undefined>>;

export const hasVendorKey = (env: EnvLike, vendor: VendorId): boolean => {
  switch (vendor) {
    case "anthropic":
      return Boolean(env.ANTHROPIC_API_KEY?.trim());
    case "openai":
      return Boolean(env.OPENAI_API_KEY?.trim());
    case "gemini":
      return Boolean(
        env.GEMINI_API_KEY?.trim() ||
          env.GOOGLE_GENAI_USE_VERTEXAI?.trim() === "true",
      );
  }
};

export function inspectEnv(env: EnvLike = process.env): EnvStatus {
  const vendors: Record<VendorId, boolean> = {
    anthropic: hasVendorKey(env, "anthropic"),
    openai: hasVendorKey(env, "openai"),
    gemini: hasVendorKey(env, "gemini"),
  };

  const models: ModelOption[] = MODEL_CATALOG.map((m) => ({
    ...m,
    available: vendors[m.vendor],
  }));

  const pickDefault = (role: ModelRole): string | null => {
    for (const id of ROLE_PREFERENCES[role]) {
      const found = models.find((m) => m.id === id && m.available);
      if (found) return found.id;
    }
    return models.find((m) => m.available)?.id ?? null;
  };

  const defaultRoles: Record<ModelRole, string | null> = {
    classifier: pickDefault("classifier"),
    planner: pickDefault("planner"),
    researcher: pickDefault("researcher"),
    synthesizer: pickDefault("synthesizer"),
  };

  const anyVendor = vendors.gemini || vendors.openai || vendors.anthropic;
  const searchBackends: SearchBackendOption[] = [
    {
      id: "native",
      label: "Native Vendor Web Search",
      available: anyVendor,
      detail: anyVendor
        ? `Zero extra keys (${[
            vendors.gemini ? "Gemini google_search" : null,
            vendors.openai ? "OpenAI web_search" : null,
            vendors.anthropic ? "Anthropic web_search" : null,
          ]
            .filter(Boolean)
            .join(" / ")})`
        : "Requires GEMINI_API_KEY, OPENAI_API_KEY, or ANTHROPIC_API_KEY",
    },
    {
      id: "tavily",
      label: "Tavily Search API",
      available: Boolean(env.TAVILY_API_KEY?.trim()),
      detail: env.TAVILY_API_KEY?.trim()
        ? "TAVILY_API_KEY configured"
        : "Set TAVILY_API_KEY to enable",
    },
    {
      id: "exa",
      label: "Exa Search API",
      available: Boolean(env.EXA_API_KEY?.trim()),
      detail: env.EXA_API_KEY?.trim()
        ? "EXA_API_KEY configured"
        : "Set EXA_API_KEY to enable",
    },
    {
      id: "brave",
      label: "Brave Search API",
      available: Boolean(env.BRAVE_API_KEY?.trim()),
      detail: env.BRAVE_API_KEY?.trim()
        ? "BRAVE_API_KEY configured"
        : "Set BRAVE_API_KEY to enable",
    },
  ];

  const defaultSearchBackend: Exclude<SearchBackendKind, "auto"> | null =
    searchBackends.find((b) => b.id !== "native" && b.available)?.id ??
    (anyVendor ? "native" : null);

  return {
    vendors,
    models,
    defaultRoles,
    searchBackends,
    defaultSearchBackend,
  };
}

export type ResolvedRoleModel = {
  readonly role: ModelRole;
  readonly id: string;
  readonly vendor: VendorId;
  readonly model: string;
  readonly provider: Provider<AnyMessage, Part>;
  readonly pricing: ModelPricing;
};

export type RoleModelSet = Readonly<Record<ModelRole, ResolvedRoleModel>>;

export type VendorClients = {
  anthropic?: Anthropic;
  openai?: OpenAI;
  gemini?: GoogleGenAI;
};

export function createVendorClients(env: EnvLike = process.env): VendorClients {
  const clients: VendorClients = {};
  if (env.ANTHROPIC_API_KEY?.trim()) {
    clients.anthropic = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY.trim() });
  }
  if (env.OPENAI_API_KEY?.trim()) {
    clients.openai = new OpenAI({ apiKey: env.OPENAI_API_KEY.trim() });
  }
  if (env.GEMINI_API_KEY?.trim()) {
    clients.gemini = new GoogleGenAI({
      apiKey: env.GEMINI_API_KEY.trim(),
      vertexai: false,
    });
  } else if (env.GOOGLE_GENAI_USE_VERTEXAI?.trim() === "true") {
    clients.gemini = new GoogleGenAI({
      vertexai: true,
      project: env.GOOGLE_CLOUD_PROJECT,
      location: env.GOOGLE_CLOUD_LOCATION ?? "global",
    });
  }
  return clients;
}

/**
 * Creates a portable `Provider<AnyMessage, Part>` for a specific vendor/model,
 * automatically calling that vendor's `cleaned(request.messages)` so cross-vendor
 * histories transfer cleanly between roles.
 */
export function createModelProvider(
  def: CatalogModelDef,
  clients: VendorClients,
  role: ModelRole,
): Provider<AnyMessage, Part> {
  if (def.vendor === "anthropic") {
    if (!clients.anthropic) {
      throw new Error("ANTHROPIC_API_KEY is not configured.");
    }
    const base = anthropic(clients.anthropic);
    const maxTokens = role === "synthesizer" ? 16_384 : 4096;
    const settings: AnthropicSettings = {
      model: def.model,
      max_tokens: maxTokens,
    };
    return (request: Request<AnyMessage>) =>
      base({
        ...request,
        messages: cleanAnthropic(request.messages) as readonly AnthropicMessage[],
        settings,
      });
  }

  if (def.vendor === "openai") {
    if (!clients.openai) {
      throw new Error("OPENAI_API_KEY is not configured.");
    }
    const base = openai(clients.openai as unknown as OpenAIClient);
    const settings: OpenAISettings = {
      model: def.model,
      store: false,
      max_output_tokens: role === "synthesizer" ? 16_384 : 4096,
      ...(role === "synthesizer" && def.tier === "frontier"
        ? { reasoning: { effort: "medium" as const } }
        : {}),
    };
    return (request: Request<AnyMessage>) => {
      const shape =
        request.shape && !(request.shape.settings?.openai as { name?: string } | undefined)?.name
          ? {
              ...request.shape,
              settings: {
                ...request.shape.settings,
                openai: {
                  ...(request.shape.settings?.openai as Record<string, unknown> | undefined),
                  name: `${role}_output`,
                },
              },
            }
          : request.shape;
      return base({
        ...request,
        ...(shape ? { shape } : {}),
        messages: cleanOpenAI(request.messages) as readonly OpenAIMessage[],
        settings,
      });
    };
  }

  if (!clients.gemini) {
    throw new Error("GEMINI_API_KEY is not configured.");
  }
  const base = gemini(clients.gemini);
  const settings: GeminiSettings = {
    model: def.model,
    store: false,
    generation_config: {
      max_output_tokens: role === "synthesizer" ? 16_384 : 4096,
    },
  };
  return (request: Request<AnyMessage>) =>
    base({
      ...request,
      messages: cleanGemini(request.messages) as readonly GeminiMessage[],
      settings,
    });
}

const resolveCatalogDef = (modelId: string): CatalogModelDef => {
  const exact = MODEL_CATALOG.find((m) => m.id === modelId);
  if (exact) return exact;

  // Support shorthand "vendor:custom-model-name" overrides from CLI or API.
  const colonIdx = modelId.indexOf(":");
  if (colonIdx > 0) {
    const vendor = modelId.slice(0, colonIdx) as VendorId;
    const model = modelId.slice(colonIdx + 1);
    if (vendor === "anthropic" || vendor === "openai" || vendor === "gemini") {
      return {
        id: modelId,
        vendor,
        model,
        label: `${vendor}/${model}`,
        tier: "balanced",
        costPerMillion: { input: 2, output: 10 },
      };
    }
  }
  throw new Error(
    `Unknown model "${modelId}". Expected a catalog ID (e.g. "gemini:gemini-3.8-flash") or "vendor:model".`,
  );
};

export function resolveRoleModels(
  selection: ModelRoleSelection = {},
  env: EnvLike = process.env,
  clients: VendorClients = createVendorClients(env),
): RoleModelSet {
  const status = inspectEnv(env);
  const roles: ModelRole[] = [
    "classifier",
    "planner",
    "researcher",
    "synthesizer",
  ];

  const entries = roles.map((role): [ModelRole, ResolvedRoleModel] => {
    const chosenId = selection[role] ?? status.defaultRoles[role];
    if (!chosenId) {
      throw new Error(
        `No model provider available for role "${role}". Configure ANTHROPIC_API_KEY, OPENAI_API_KEY, or GEMINI_API_KEY in .env.`,
      );
    }
    const def = resolveCatalogDef(chosenId);
    const provider = createModelProvider(def, clients, role);
    return [
      role,
      {
        role,
        id: def.id,
        vendor: def.vendor,
        model: def.model,
        provider,
        pricing: {
          inputPerMillion: def.costPerMillion.input,
          outputPerMillion: def.costPerMillion.output,
        },
      },
    ];
  });

  return Object.fromEntries(entries) as RoleModelSet;
}
