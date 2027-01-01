// Headless CLI structured I/O and inspection seam:
// - Shared `(TextPart | FilePart)[]` validation (reused by `--parts` and `--mode rpc`)
// - Shared `RunnerEvent` / `HarnessNotice` serialization (reused by `--mode rpc` and `--emit-events`)
// - `--parts` and `--messages` stdin parsers
// - `--emit-result` (`PrintResult`) and `--emit-events` (`PrintEvent`) payload contracts
// - `--list-models`, `--list-sessions`, and `--doctor` formatters

import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  isSchemaError,
  isText,
  parse,
  parseMessages,
  textPart,
  type AnyMessage,
  type FilePart,
  type Reason,
  type ShapeSpec,
  type TextPart,
} from "@ai-patterns/conversation";
import type {
  MeterStats,
  ModelEntry,
  ResolvedCatalog,
} from "@ai-patterns/catalog";
import type { HarnessNotice } from "./decorators.ts";
import { classifyTranscript, type RunnerEvent } from "./runner.ts";
import {
  sessionsDirForCwd,
  type SessionSummary,
  type XdgPaths,
} from "./store.ts";
import type { SanitizedPromptInput, TraceFields } from "./trace.ts";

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
      (v.data === undefined || typeof v.data === "string") &&
      (v.url === undefined || typeof v.url === "string") &&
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
  readonly prompt?: string | readonly (TextPart | FilePart)[];
};

/**
 * Parses `--messages` stdin as portable `AnyMessage[]` history and splits out
 * the seed history + optional prompt input.
 *
 * When a prompt is present (or the history ends in a `user` message), returns
 * `prompt` for `Runner.run(...)`. When no positional prompt is passed and the
 * history ends in a resumable `tool`, `pause`, or pending `tool_call` state,
 * omits `prompt` (`undefined`) so the caller can drive `Runner.continue(...)`.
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
    if (classifyTranscript(messages) === "resumable") {
      return { seedMessages: messages };
    }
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
  readonly reason?: "timeout";
  readonly text: string;
  readonly output?: unknown;
  readonly model?: string;
  readonly primaryModel?: string;
  readonly sessionFile?: string;
  readonly stats: MeterStats;
  readonly error?: string;
  readonly messages?: readonly AnyMessage[];
};

/**
 * Extracts the concatenated text of the trailing model turn(s), joining
 * consecutive `model` messages across `end === "pause"` continuations.
 */
export const extractTrailingModelText = (
  messages: readonly AnyMessage[],
): string => {
  const chunks: string[] = [];
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i]!;
    if (msg.from !== "model") break;
    chunks.push(
      msg.content
        .filter(isText)
        .map((p) => p.text)
        .join(""),
    );
    const prev = i > 0 ? messages[i - 1] : undefined;
    if (!prev || prev.from !== "model" || prev.end !== "pause") break;
  }
  return chunks.reverse().join("");
};

/**
 * Extracts the trailing model message's `end` reason from a reconciled
 * transcript, falling back to `fallback` when the trailing message is not a
 * model turn or omits `end`.
 */
export const extractTrailingModelEndReason = (
  messages: readonly AnyMessage[],
  fallback?: Reason,
): Reason | undefined => {
  const last = messages.at(-1);
  return last?.from === "model" && last.end !== undefined
    ? last.end
    : fallback;
};

/**
 * Eagerly compiles `schema` via `@ai-patterns/conversation`'s `parse()` so
 * malformed schemas and unsupported keywords fail fast at startup before
 * spawning tools/observers or making LLM requests.
 */
export function validateSchemaDefinition(schema: object): void {
  try {
    parse(schema, null);
  } catch (err) {
    if (isSchemaError(err)) throw err;
  }
}

/**
 * Validates a completed model turn's final text against `shape.schema`.
 * Fails with a clear end-reason diagnostic when `endReason` is present and
 * not `"stop"` (e.g., `"length"` or `"refusal"`), then runs `JSON.parse()`
 * and `@ai-patterns/conversation`'s `parse()`.
 */
export function validateStructuredOutput(
  shape: ShapeSpec,
  text: string,
  endReason?: Reason,
): unknown {
  if (endReason !== undefined && endReason !== "stop") {
    throw new Error(
      `Structured output failed: final model turn ended with reason "${endReason}" instead of "stop".`,
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    const emptyHint = text.trim().length === 0 ? " (empty model response)" : "";
    throw new Error(
      `Structured output is not valid JSON${emptyHint}: ${errorMessage(err)}`,
    );
  }
  try {
    return parse(shape.schema, parsed);
  } catch (err) {
    throw new Error(
      `Structured output failed schema validation: ${errorMessage(err)}`,
    );
  }
}

/**
 * Parses a comma-separated `AI_PATTERNS_FALLBACK` environment variable into
 * trimmed model refs. Returns `undefined` when unset or whitespace-only, and
 * throws on malformed empty entries (such as `"openai,,gemini"`).
 */
export function parseFallbackEnv(
  raw: string | undefined,
): readonly string[] | undefined {
  if (raw === undefined || raw.trim().length === 0) return undefined;
  const parts = raw.split(",").map((part) => part.trim());
  if (parts.some((part) => part.length === 0)) {
    throw new Error(
      `Invalid AI_PATTERNS_FALLBACK value "${raw}": expected a comma-separated list of non-empty model refs.`,
    );
  }
  return parts;
}

/**
 * Resolves and validates every configured fallback model ref up front through
 * `catalog.resolve()` (failing fast on empty/unknown refs or missing
 * credentials), deduplicating by resolved `entry.id` while preserving
 * first-seen order.
 */
export function resolveStartupFallbacks(
  catalog: ResolvedCatalog,
  refs: readonly string[] | undefined,
): readonly ModelEntry[] {
  if (!refs || refs.length === 0) return [];
  const seen = new Set<string>();
  const resolved: ModelEntry[] = [];
  for (const ref of refs) {
    const trimmed = ref.trim();
    if (trimmed.length === 0) {
      throw new Error("--fallback requires a non-empty model ref.");
    }
    const entry = catalog.resolve(trimmed);
    if (seen.has(entry.id)) continue;
    seen.add(entry.id);
    resolved.push(entry);
  }
  return resolved;
}

export type SerializedNotice =
  | {
      readonly type: "retry_transient";
      readonly attempt: number;
      readonly max: number;
      readonly error: string;
    }
  | { readonly type: "retry_empty"; readonly attempt: number; readonly max: number }
  | {
      readonly type: "model_fallback";
      readonly from: string;
      readonly to: string;
      readonly error: string;
    }
  | {
      readonly type: "transcript_edited";
      readonly before: number;
      readonly after: number;
    }
  | { readonly type: "transcript_reverted"; readonly error: string }
  | { readonly type: "post_turn_error"; readonly message: string };

export type SerializedRunnerEvent =
  | Exclude<RunnerEvent, { readonly type: "notice" }>
  | ({
      readonly type: "notice";
      readonly notice: SerializedNotice;
    } & Partial<TraceFields>);

export type PrintRunStartEvent = TraceFields & {
  readonly type: "run_start";
  readonly model: string;
  readonly fallbacks?: readonly string[];
  readonly sessionFile?: string;
  readonly cwd: string;
  readonly input?: SanitizedPromptInput;
};

export type PrintRunEndEvent = PrintResult &
  TraceFields & {
    readonly type: "run_end";
  };

export type PrintEvent =
  | PrintRunStartEvent
  | Exclude<SerializedRunnerEvent, { readonly type: "approval_needed" }>
  | PrintRunEndEvent;

const errorMessage = (err: unknown): string =>
  err instanceof Error ? err.message : String(err);

/** Serializes a `HarnessNotice` into JSON-safe form (shared by `--mode rpc` and `--emit-events`). */
export const serializeNotice = (
  notice: HarnessNotice,
): SerializedNotice | undefined => {
  switch (notice.type) {
    case "turn_start":
      return undefined;
    case "retry_transient":
      return {
        type: "retry_transient",
        attempt: notice.attempt,
        max: notice.max,
        error: errorMessage(notice.error),
      };
    case "model_fallback":
      return {
        type: "model_fallback",
        from: notice.from,
        to: notice.to,
        error: errorMessage(notice.error),
      };
    case "retry_empty":
    case "transcript_edited":
    case "post_turn_error":
      return notice;
    case "transcript_reverted":
      return {
        type: "transcript_reverted",
        error: errorMessage(notice.error),
      };
  }
};

/** Serializes a `RunnerEvent` into JSON-safe form (shared by `--mode rpc` and `--emit-events`). */
export const serializeRunnerEvent = (
  ev: RunnerEvent,
): SerializedRunnerEvent | undefined => {
  if (ev.type === "notice") {
    const notice = serializeNotice(ev.notice);
    return notice
      ? {
          ...(ev.ts !== undefined && { ts: ev.ts }),
          ...(ev.traceId !== undefined && { traceId: ev.traceId }),
          ...(ev.spanId !== undefined && { spanId: ev.spanId }),
          ...(ev.parentSpanId !== undefined && {
            parentSpanId: ev.parentSpanId,
          }),
          type: "notice",
          notice,
        }
      : undefined;
  }
  return ev;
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
  available: boolean,
  authSource: "env" | "auth" | "config" | "none",
  envVar?: string,
  missingEnv?: string,
): string => {
  let base: string;
  switch (authSource) {
    case "env":
      base = envVar ? `env ($${envVar})` : "env";
      break;
    case "auth":
      base = "stored auth";
      break;
    case "config":
      base = "models.json";
      break;
    case "none":
      return missingEnv ? `missing $${missingEnv}` : "no credentials";
  }
  if (!available && missingEnv) {
    return `${base}, missing $${missingEnv}`;
  }
  return base;
};

/** Resolves a model ref (including provider shorthand like `openai` or variant suffix) to its base `<provider>/<model>` ID. */
const resolveModelBaseId = (
  catalog: ResolvedCatalog,
  ref?: string,
): string | undefined => {
  const trimmed = ref?.trim();
  if (!trimmed) return undefined;
  const items = catalog.list();
  if (!trimmed.includes("/")) {
    return items.find((item) => item.providerId === trimmed)?.id;
  }
  return items.find(
    (item) => trimmed === item.id || trimmed.startsWith(`${item.id}:`),
  )?.id;
};

const refsMatch = (
  catalog: ResolvedCatalog,
  a: string,
  b: string,
): boolean => {
  if (a === b) return true;
  const baseA = resolveModelBaseId(catalog, a);
  const baseB = resolveModelBaseId(catalog, b);
  return baseA !== undefined && baseA === baseB;
};

export function formatModelsList(
  catalog: ResolvedCatalog,
  selectedDefault?: string,
): string {
  const items = catalog.list();
  if (items.length === 0) return "No models configured.\n";
  const explicitDefault = selectedDefault?.trim() || undefined;
  const effectiveDefault =
    explicitDefault ?? catalog.pickAvailableDefault() ?? catalog.defaultId;
  const defaultBaseId = resolveModelBaseId(catalog, effectiveDefault);
  const lines: string[] = [];
  for (const item of items) {
    const status = item.available ? "✓" : "✗";
    const isDefault = defaultBaseId !== undefined && item.id === defaultBaseId;
    const defaultTag = isDefault ? " (default)" : "";
    const metaParts: string[] = [];
    if (item.variants.length > 0) {
      metaParts.push(`variants: ${item.variants.join(",")}`);
    }
    const ctx = formatContextWindow(item.meta?.contextWindow);
    if (ctx) metaParts.push(ctx);
    metaParts.push(
      formatAuthLabel(
        item.available,
        item.authSource,
        item.envVar,
        item.missingEnv,
      ),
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
  readonly envModel?: string;
  readonly cliModel?: string;
  readonly envFallbacks?: readonly string[];
  readonly cliFallbacks?: readonly string[];
  readonly baseEnv: NodeJS.ProcessEnv;
  readonly mergedEnv: NodeJS.ProcessEnv;
  readonly dotEnvLoaded: boolean;
  readonly dotEnvError?: string;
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
  const dotEnvStatus = info.dotEnvError
    ? `failed to load (${dotEnvPath}): ${info.dotEnvError}`
    : info.dotEnvLoaded
      ? `loaded (${dotEnvPath})`
      : `not found (${dotEnvPath})`;
  lines.push(`Project:    .env ${dotEnvStatus}`);
  lines.push("");
  lines.push("Paths:");
  lines.push(
    `  models:   ${info.modelsFile} (${fileStatus(info.modelsFile)})`,
  );
  lines.push(
    `  sessions: ${sessionsDir} (${info.sessionCount} ${info.sessionCount === 1 ? "session" : "sessions"})`,
  );
  lines.push("");

  const cliModel = info.cliModel?.trim() || undefined;
  const envModel = info.envModel?.trim() || undefined;
  const catalogDefault = info.catalog.defaultId?.trim() || undefined;

  let effectiveModel: string;
  let modelSource: string;
  if (cliModel) {
    effectiveModel = cliModel;
    modelSource = "--model";
  } else if (envModel) {
    effectiveModel = envModel;
    modelSource = "AI_PATTERNS_MODEL";
  } else {
    const picked = info.catalog.pickAvailableDefault();
    if (picked) {
      effectiveModel = picked;
      if (
        catalogDefault &&
        refsMatch(info.catalog, picked, catalogDefault)
      ) {
        modelSource = "catalog default";
      } else {
        modelSource = "first available";
      }
    } else if (catalogDefault) {
      effectiveModel = catalogDefault;
      modelSource = "catalog default, unavailable";
    } else {
      effectiveModel = "(none)";
      modelSource = "none";
    }
  }
  lines.push(`Model:      ${effectiveModel} (${modelSource})`);
  const fallbackRefs =
    info.cliFallbacks && info.cliFallbacks.length > 0
      ? { refs: info.cliFallbacks, source: "--fallback" }
      : info.envFallbacks && info.envFallbacks.length > 0
        ? { refs: info.envFallbacks, source: "AI_PATTERNS_FALLBACK" }
        : undefined;
  if (fallbackRefs) {
    lines.push(
      `Fallbacks:  ${fallbackRefs.refs.join(", ")} (${fallbackRefs.source})`,
    );
  }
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
      const envLabel = fromDotEnv
        ? `.env ($${p.envVar})`
        : `env ($${p.envVar})`;
      credSource =
        !p.available && p.missingEnv
          ? `${envLabel}, missing $${p.missingEnv}`
          : envLabel;
    } else {
      credSource = formatAuthLabel(
        p.available,
        p.authSource,
        p.envVar,
        p.missingEnv,
      );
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
