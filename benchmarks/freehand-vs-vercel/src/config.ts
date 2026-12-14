import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

export type ProviderId = "anthropic" | "openai" | "gemini";
export type HarnessId =
  | "ai-patterns"
  | "ai-patterns-session"
  | "vercel-freehand"
  | "vercel-idiomatic"
  | "microsoft-freehand";

export interface ModelPrice {
  /** USD per 1M uncached input tokens. */
  input: number;
  /** USD per 1M cache-read input tokens. */
  cached: number;
  /** USD per 1M cache-write input tokens (0 if vendor does not bill writes separately). */
  caching: number;
  /** USD per 1M output tokens (including thinking/reasoning tokens). */
  output: number;
}

export interface ModelSpec {
  provider: ProviderId;
  model: string;
  price: ModelPrice;
  label: string;
}

/**
 * Frontier models from the Freehand paper (arXiv:2612.02442) plus cheaper smoke models.
 * Pricing figures are estimates (USD per 1M tokens) for relative spend tracking;
 * exact raw token breakdowns (input, cacheRead, cacheWrite, output, reasoning) are
 * always recorded alongside USD estimates.
 */
export const MODEL_PRESETS: Record<string, ModelSpec> = {
  // Paper frontier models (aligned with microsoft/FreeHand runtime/agent.py PRICING table)
  "claude-opus-5-5": {
    provider: "anthropic",
    model: "claude-opus-5-5",
    price: { input: 4, cached: 0.2, caching: 5, output: 20 },
    label: "Claude Opus 5.5 (paper frontier)",
  },
  "gpt-6-astra": {
    provider: "openai",
    model: "gpt-6-astra",
    price: { input: 10, cached: 1.0, caching: 12.5, output: 50 },
    label: "GPT-6-astra (paper frontier)",
  },
  "gemini-4-carbon": {
    provider: "gemini",
    model: "gemini-4-carbon",
    price: { input: 2.0, cached: 0.1, caching: 2.0, output: 10.0 },
    label: "Gemini 4 Carbon (paper frontier)",
  },
  // Additional / smoke models observed in this workspace
  "claude-fable-5-2": {
    provider: "anthropic",
    model: "claude-fable-5-2",
    price: { input: 8, cached: 0.8, caching: 10, output: 40 },
    label: "Claude Fable 5.2",
  },
  "gpt-5.5": {
    provider: "openai",
    model: "gpt-5.5",
    price: { input: 5, cached: 0.5, caching: 5, output: 20 },
    label: "GPT-5.5",
  },
  "gpt-5.4-mini": {
    provider: "openai",
    model: "gpt-5.4-mini",
    price: { input: 0.6, cached: 0.06, caching: 0.6, output: 2.4 },
    label: "GPT-5.4-mini (smoke)",
  },
  "gemini-4-hydrogen": {
    provider: "gemini",
    model: "gemini-4-hydrogen",
    price: { input: 2.5, cached: 0.25, caching: 2.5, output: 15 },
    label: "Gemini 4 Hydrogen",
  },
  "gemini-3.8-flash": {
    provider: "gemini",
    model: "gemini-3.8-flash",
    price: { input: 0.5, cached: 0.05, caching: 0.5, output: 3.0 },
    label: "Gemini 3.8 Flash (smoke)",
  },
};

export function resolveModel(provider: ProviderId, modelName?: string): ModelSpec {
  const defaultByProvider: Record<ProviderId, string> = {
    anthropic: "claude-opus-5-5",
    openai: "gpt-6-astra",
    gemini: "gemini-4-carbon",
  };
  const chosen = modelName ?? defaultByProvider[provider];
  if (MODEL_PRESETS[chosen]) {
    return MODEL_PRESETS[chosen];
  }
  const fallbackPrice = MODEL_PRESETS[defaultByProvider[provider]]!.price;
  return {
    provider,
    model: chosen,
    price: fallbackPrice,
    label: chosen,
  };
}

/** Load key=value pairs from .env without overriding existing process.env variables. */
export function loadDotEnv(candidates: string[] = [".env", "../../.env"]): void {
  for (const rel of candidates) {
    const full = resolve(rel);
    if (!existsSync(full)) continue;
    const text = readFileSync(full, "utf8");
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;
      const eq = line.indexOf("=");
      if (eq <= 0) continue;
      const key = line.slice(0, eq).trim();
      let val = line.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (!(key in process.env)) {
        process.env[key] = val;
      }
    }
  }
}
