// Node/SDK defaults for `@ai-patterns/catalog`:
// - `loadCatalogConfig()` merges a disk `models.json` overlay over `BUILTIN_CATALOG`
// - `defaultProtocols()` binds Anthropic, OpenAI Responses, and OpenAI Chat Completions SDKs

import { existsSync, readFileSync } from "node:fs";
import Anthropic, { type ClientOptions as AnthropicClientOptions } from "@anthropic-ai/sdk";
import OpenAI, { type ClientOptions as OpenAIClientOptions } from "openai";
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
import {
  BUILTIN_CATALOG,
  mergeCatalogConfigs,
  parseCatalog,
  type CatalogConfig,
  type ProtocolFactory,
} from "./catalog.ts";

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
