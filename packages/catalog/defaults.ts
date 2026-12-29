// Node/SDK defaults for `@ai-patterns/catalog`:
// - `loadCatalogConfig()` merges a disk `models.json` overlay over `BUILTIN_CATALOG`
// - `defaultProtocols()` lazily binds installed Anthropic, OpenAI Responses, and
//   OpenAI Chat Completions optional peer SDKs via dynamic `import()`

import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ClientOptions as AnthropicClientOptions } from "@anthropic-ai/sdk";
import type { ClientOptions as OpenAIClientOptions } from "openai";
import type {
  AnthropicRequest,
  AnthropicSettings,
} from "@ai-patterns/provider-anthropic";
import type {
  ChatCompletionsRequest,
  ChatCompletionsSettings,
} from "@ai-patterns/provider-chat-completions";
import type {
  OpenAIClient,
  OpenAIRequest,
  OpenAISettings,
} from "@ai-patterns/provider-openai";
import {
  BUILTIN_CATALOG,
  mergeCatalogConfigs,
  parseCatalog,
  type CatalogConfig,
  type ProtocolFactory,
} from "./catalog.ts";

const expandHome = (filePath: string): string => {
  if (filePath === "~") return homedir();
  if (filePath.startsWith("~/") || filePath.startsWith("~\\")) {
    return join(homedir(), filePath.slice(2));
  }
  return filePath;
};

export function loadCatalogConfig(modelsFile?: string): {
  config: CatalogConfig;
  overlayLoaded: boolean;
  overlayError?: string;
} {
  if (!modelsFile) {
    return { config: BUILTIN_CATALOG, overlayLoaded: false };
  }
  const resolvedFile = expandHome(modelsFile);
  if (!existsSync(resolvedFile)) {
    return { config: BUILTIN_CATALOG, overlayLoaded: false };
  }
  try {
    const raw: unknown = JSON.parse(readFileSync(resolvedFile, "utf8"));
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

const tryImport = async <T>(
  specifier: string,
  load: () => Promise<T>,
): Promise<T | undefined> => {
  try {
    return await load();
  } catch (err) {
    const code = (err as { code?: unknown } | null)?.code;
    if (
      (code === "ERR_MODULE_NOT_FOUND" || code === "MODULE_NOT_FOUND") &&
      err instanceof Error &&
      err.message.includes(specifier)
    ) {
      return undefined;
    }
    throw err;
  }
};

/**
 * Lazily imports whichever optional provider SDK + `@ai-patterns/provider-*`
 * peer pairs are installed and returns their `ProtocolFactory` bindings.
 */
export async function defaultProtocols(): Promise<
  Record<string, ProtocolFactory>
> {
  const [
    anthropicSdkMod,
    anthropicProviderMod,
    openaiSdkMod,
    openaiProviderMod,
    chatProviderMod,
  ] = await Promise.all([
    tryImport("@anthropic-ai/sdk", () => import("@anthropic-ai/sdk")),
    tryImport(
      "@ai-patterns/provider-anthropic",
      () => import("@ai-patterns/provider-anthropic"),
    ),
    tryImport("openai", () => import("openai")),
    tryImport(
      "@ai-patterns/provider-openai",
      () => import("@ai-patterns/provider-openai"),
    ),
    tryImport(
      "@ai-patterns/provider-chat-completions",
      () => import("@ai-patterns/provider-chat-completions"),
    ),
  ]);

  const protocols: Record<string, ProtocolFactory> = {};

  if (anthropicSdkMod && anthropicProviderMod) {
    const Anthropic = anthropicSdkMod.default;
    const { named: anthropicNamed } = anthropicProviderMod;
    protocols.anthropic = (providerId, client) => {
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
    };
  }

  if (openaiSdkMod && openaiProviderMod) {
    const OpenAI = openaiSdkMod.default;
    const { named: openaiNamed } = openaiProviderMod;
    protocols.openai = (providerId, client) => {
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
    };
  }

  if (openaiSdkMod && chatProviderMod) {
    const OpenAI = openaiSdkMod.default;
    const { named: chatNamed } = chatProviderMod;
    protocols["chat-completions"] = (providerId, client) => {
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
    };
  }

  return protocols;
}
