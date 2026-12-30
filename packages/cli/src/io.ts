// Headless CLI structured I/O and inspection seam:
// - Shared `(TextPart | FilePart)[]` validation (reused by `--parts` and `--mode rpc`)
// - `--parts` and `--messages` stdin parsers
// - `--emit-result` payload type
// - `--list-models`, `--list-sessions`, and `--doctor` formatters

import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  parseMessages,
  textPart,
  type AnyMessage,
  type FilePart,
  type TextPart,
} from "@ai-patterns/conversation";
import type { MeterStats, ResolvedCatalog } from "@ai-patterns/catalog";
import {
  sessionsDirForCwd,
  type SessionSummary,
  type XdgPaths,
} from "./store.ts";

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const hasValidOpenFields = (v: Record<string, unknown>): boolean =>
  (v.settings === undefined || isPlainObject(v.settings)) &&
  (v.details === undefined || isPlainObject(v.details));

/** Validates a single `(TextPart | FilePart)` prompt part. */
export const isPromptPart = (v: unknown): v is TextPart | FilePart =>
  isPlainObject(v) &&
  hasValidOpenFields(v) &&
  ((v.type === "text" && typeof v.text === "string") ||
    (v.type === "file" &&
      typeof v.mediaType === "string" &&
      v.mediaType.trim().length > 0 &&
      (typeof v.data === "string" || typeof v.url === "string")));

/** Parses a prompt input accepted by both `--mode rpc` and `--parts`. */
export const parsePromptInput = (
  v: unknown,
): string | readonly (TextPart | FilePart)[] | undefined => {
  if (typeof v === "string") return v.trim().length > 0 ? v : undefined;
  if (Array.isArray(v) && v.length > 0 && v.every(isPromptPart)) {
    return v.some((p) => p.type === "file" || p.text.trim().length > 0)
      ? v
      : undefined;
  }
  return undefined;
};

const parseJsonStdin = (flagName: string, raw: string): unknown => {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new Error(`${flagName} requires JSON input on stdin.`);
  }
  try {
    return JSON.parse(trimmed);
  } catch (err) {
    throw new Error(
      `Invalid JSON on stdin for ${flagName}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
};

/**
 * Parses `--parts` stdin as `(TextPart | FilePart)[]` and appends an optional
 * plain-text positional CLI prompt as a trailing `TextPart`.
 */
export function parsePartsStdin(
  raw: string,
  trailingPrompt?: string,
): readonly (TextPart | FilePart)[] {
  const parsed = parseJsonStdin("--parts", raw);
  if (!Array.isArray(parsed) || !parsed.every(isPromptPart)) {
    throw new Error(
      '--parts requires a JSON array of prompt parts ({ type: "text", text } or { type: "file", mediaType, data | url }).',
    );
  }
  const parts: (TextPart | FilePart)[] = [...parsed];
  const trailing = trailingPrompt?.trim();
  if (trailing) {
    parts.push(textPart(trailing));
  }
  if (
    parts.length === 0 ||
    !parts.some((p) => p.type === "file" || p.text.trim().length > 0)
  ) {
    throw new Error(
      "--parts requires at least one file part or non-empty text part.",
    );
  }
  return parts;
}

export type ParsedMessagesInput = {
  readonly seedMessages: readonly AnyMessage[];
  readonly prompt: string | readonly (TextPart | FilePart)[];
};

/**
 * Parses `--messages` stdin as portable `AnyMessage[]` history and splits out
 * the seed history + prompt input to hand to `Runner.run(...)`.
 */
export function parseMessagesStdin(
  raw: string,
  trailingPrompt?: string,
): ParsedMessagesInput {
  const parsed = parseJsonStdin("--messages", raw);
  let messages: AnyMessage[];
  try {
    messages = parseMessages(parsed);
  } catch (err) {
    throw new Error(
      `Invalid message history on stdin for --messages: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const trailing = trailingPrompt?.trim();
  if (messages.length === 0) {
    if (!trailing) {
      throw new Error(
        "--messages with an empty array requires a positional prompt.",
      );
    }
    return { seedMessages: [], prompt: trailing };
  }

  const last = messages.at(-1)!;
  if (last.from === "user") {
    if (!last.content.every(isPromptPart)) {
      throw new Error(
        '--messages trailing user message must contain only "text" or "file" parts.',
      );
    }
    const parts: (TextPart | FilePart)[] = [...last.content];
    if (trailing) {
      parts.push(textPart(trailing));
    }
    if (
      parts.length === 0 ||
      !parts.some((p) => p.type === "file" || p.text.trim().length > 0)
    ) {
      throw new Error(
        "--messages trailing user message must contain at least one file part or non-empty text part.",
      );
    }
    return {
      seedMessages: messages.slice(0, -1),
      prompt: parts,
    };
  }

  if (!trailing) {
    throw new Error(
      `--messages ending in a ${last.from} message requires a positional prompt.`,
    );
  }
  return {
    seedMessages: messages,
    prompt: trailing,
  };
}

export type PrintResult = {
  readonly status: "done" | "aborted" | "error";
  readonly text: string;
  readonly model?: string;
  readonly sessionFile?: string;
  readonly stats: MeterStats;
  readonly error?: string;
  readonly messages?: readonly AnyMessage[];
};

const formatContextWindow = (tokens?: number): string | undefined => {
  if (!tokens || tokens <= 0) return undefined;
  if (tokens >= 1_000_000 && tokens % 1_000_000 === 0) {
    return `${tokens / 1_000_000}M ctx`;
  }
  if (tokens >= 1_000) {
    return `${Math.round(tokens / 1_000)}k ctx`;
  }
  return `${tokens} ctx`;
};

const formatAuthLabel = (
  authSource: "env" | "auth" | "config" | "none",
  envVar?: string,
  missingEnv?: string,
): string => {
  switch (authSource) {
    case "env":
      return envVar ? `env ($${envVar})` : "env";
    case "auth":
      return "auth.json";
    case "config":
      return "models.json";
    case "none":
      return missingEnv ? `missing $${missingEnv}` : "no credentials";
  }
};

export function formatModelsList(
  catalog: ResolvedCatalog,
  selectedDefault?: string,
): string {
  const items = catalog.list();
  if (items.length === 0) return "No models configured.\n";
  const effectiveDefault =
    selectedDefault ?? catalog.pickAvailableDefault() ?? catalog.defaultId;
  const lines: string[] = [];
  for (const item of items) {
    const status = item.available ? "✓" : "✗";
    const isDefault =
      effectiveDefault !== undefined &&
      (effectiveDefault === item.id ||
        effectiveDefault.startsWith(`${item.id}:`));
    const defaultTag = isDefault ? " (default)" : "";
    const metaParts: string[] = [];
    if (item.variants.length > 0) {
      metaParts.push(`variants: ${item.variants.join(",")}`);
    }
    const ctx = formatContextWindow(item.meta?.contextWindow);
    if (ctx) metaParts.push(ctx);
    metaParts.push(
      formatAuthLabel(item.authSource, item.envVar, item.missingEnv),
    );
    lines.push(
      `${status} ${item.id}${defaultTag}  [${metaParts.join(" · ")}]`,
    );
  }
  return `${lines.join("\n")}\n`;
}

export function formatSessionsList(
  cwd: string,
  sessions: readonly SessionSummary[],
): string {
  if (sessions.length === 0) {
    return `No saved sessions for ${cwd}\n`;
  }
  const lines: string[] = [];
  for (const s of sessions) {
    const iso = s.updatedAt.toISOString().replace(/\.\d{3}Z$/, "Z");
    const countLabel = `${s.messageCount} ${s.messageCount === 1 ? "msg" : "msgs"}`;
    lines.push(`${iso}  ${countLabel.padEnd(8)}  ${s.preview}`);
    lines.push(`  ${s.file}`);
  }
  return `${lines.join("\n")}\n`;
}

export type DoctorInfo = {
  readonly version: string;
  readonly cwd: string;
  readonly modelsFile: string;
  readonly xdgPaths: XdgPaths;
  readonly catalog: ResolvedCatalog;
  readonly settingsDefaultModel?: string;
  readonly envModel?: string;
  readonly cliModel?: string;
  readonly baseEnv: NodeJS.ProcessEnv;
  readonly mergedEnv: NodeJS.ProcessEnv;
  readonly dotEnvLoaded: boolean;
  readonly sessionCount: number;
  readonly configWarnings: readonly string[];
  readonly nodeVersion?: string;
  readonly platform?: string;
  readonly arch?: string;
};

const fileStatus = (path: string): string =>
  existsSync(path) ? "present" : "absent";

export function formatDoctorReport(info: DoctorInfo): string {
  const lines: string[] = [];
  const nodeVersion = info.nodeVersion ?? process.version;
  const platform = info.platform ?? process.platform;
  const arch = info.arch ?? process.arch;
  const dotEnvPath = join(info.cwd, ".env");
  const sessionsDir = sessionsDirForCwd(info.cwd, info.xdgPaths);

  lines.push(`aip ${info.version}`);
  lines.push(`Runtime:    Node ${nodeVersion} (${platform}/${arch})`);
  lines.push(`CWD:        ${info.cwd}`);
  lines.push(
    `Project:    .env ${info.dotEnvLoaded ? `loaded (${dotEnvPath})` : `not found (${dotEnvPath})`}`,
  );
  lines.push("");
  lines.push("Paths:");
  lines.push(
    `  models:   ${info.modelsFile} (${fileStatus(info.modelsFile)})`,
  );
  lines.push(
    `  auth:     ${info.xdgPaths.authFile} (${fileStatus(info.xdgPaths.authFile)})`,
  );
  lines.push(
    `  settings: ${info.xdgPaths.settingsFile} (${fileStatus(info.xdgPaths.settingsFile)})`,
  );
  lines.push(
    `  history:  ${info.xdgPaths.historyFile} (${fileStatus(info.xdgPaths.historyFile)})`,
  );
  lines.push(
    `  sessions: ${sessionsDir} (${info.sessionCount} ${info.sessionCount === 1 ? "session" : "sessions"})`,
  );
  lines.push("");

  const effectiveModel =
    info.cliModel ??
    info.envModel ??
    info.catalog.pickAvailableDefault() ??
    info.settingsDefaultModel ??
    info.catalog.defaultId ??
    "(none)";
  const modelSource = info.cliModel
    ? "--model"
    : info.envModel
      ? "AI_PATTERNS_MODEL"
      : info.settingsDefaultModel
        ? "settings.json"
        : info.catalog.defaultId
          ? "catalog default"
          : "none";
  lines.push(`Model:      ${effectiveModel} (${modelSource})`);
  lines.push("");
  lines.push("Providers:");
  for (const p of info.catalog.providers()) {
    const status = p.available ? "✓" : "✗";
    let credSource: string;
    if (p.authSource === "env" && p.envVar) {
      const fromHost =
        typeof info.baseEnv[p.envVar] === "string" &&
        info.baseEnv[p.envVar]!.trim().length > 0;
      const fromDotEnv =
        !fromHost &&
        typeof info.mergedEnv[p.envVar] === "string" &&
        info.mergedEnv[p.envVar]!.trim().length > 0;
      credSource = fromDotEnv
        ? `.env ($${p.envVar})`
        : `env ($${p.envVar})`;
    } else {
      credSource = formatAuthLabel(p.authSource, p.envVar, p.missingEnv);
    }
    lines.push(
      `  ${status} ${p.id.padEnd(12)} ${p.api.padEnd(18)} ${credSource} (${p.models.length} ${p.models.length === 1 ? "model" : "models"})`,
    );
  }

  if (info.configWarnings.length > 0) {
    lines.push("");
    lines.push("Warnings:");
    for (const w of info.configWarnings) {
      lines.push(`  ! ${w}`);
    }
  }

  return `${lines.join("\n")}\n`;
}
