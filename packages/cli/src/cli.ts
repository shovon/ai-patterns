// CLI entry point for `@ai-patterns/cli`:
// - Default one-shot mode drives `createRunner()` directly (positional prompt and/or piped stdin)
// - `--mode rpc` starts the Pi-style JSONL stdio RPC server (`src/rpc.ts`)

import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { constants as osConstants, homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import type { Writable } from "node:stream";
import { parseArgs } from "node:util";
import {
  stripForStorage,
  type AnyMessage,
  type FilePart,
  type Reason,
  type ShapeSpec,
  type TextPart,
  type ToolCall,
} from "@ai-patterns/conversation";
import {
  buildCatalog,
  EMPTY_SPENT,
  type ModelEntry,
  type ResolvedCatalog,
} from "@ai-patterns/catalog";
import { defaultProtocols, loadCatalogConfig } from "@ai-patterns/catalog/defaults";
import {
  isFailoverError,
  isRunTimeoutError,
  RunTimeoutError,
  type ResilientOptions,
} from "./decorators.ts";
import {
  clipTextParts,
  loadToolServers,
  mapMcpContentBlocks,
  parseToolAssessmentResponse,
  parseToolCommand,
  RollingByteBuffer,
  staticAssessmentForMcpTool,
  type LoadedToolServers,
  type LoadToolServersOptions,
  type McpToolAnnotations,
  type McpToolDefinition,
} from "./tool-server.ts";
import {
  extractTrailingModelEndReason,
  extractTrailingModelText,
  formatDoctorReport,
  formatModelsList,
  formatSessionsList,
  parseFallbackEnv,
  parseMessagesStdin,
  parsePartsStdin,
  resolveStartupFallbacks,
  serializeRunnerEvent,
  validateSchemaDefinition,
  validateStructuredOutput,
  type DoctorInfo,
  type ParsedMessagesInput,
  type PrintEvent,
  type PrintResult,
  type PrintRunEndEvent,
  type PrintRunStartEvent,
  type SerializedNotice,
  type SerializedRunnerEvent,
} from "./io.ts";
import { defaultLine } from "./meter.ts";
import {
  encodeObserverEnv,
  NOOP_OBSERVER,
  parseObserverCommand,
  parseObserverEnv,
  resolveObserverCommands,
  startObservers,
  type ObserverSink,
  type ResolveObserversOptions,
  type StartObserversOptions,
} from "./observer.ts";
import {
  classifyTranscript,
  createRunner,
  resolveShapeForModel,
  type RunnerEvent,
  type RunnerTools,
  type TranscriptState,
} from "./runner.ts";
import { diskSession, readTranscript } from "./session.ts";
import {
  createEphemeralSessionFile,
  latestSession,
  listSessions,
  newSessionFile,
  resolveXdgPaths,
} from "./store.ts";
import { resolvePresentation, type HarnessTool } from "./tools.ts";
import {
  createRunTrace,
  formatTraceparent,
  generateSpanId,
  generateTraceId,
  parseTraceparent,
  sanitizePromptInput,
  type ParsedTraceparent,
  type RunTrace,
  type RunTraceOptions,
  type SanitizedPromptInput,
  type SanitizedPromptPart,
  type TraceFields,
} from "./trace.ts";

export {
  classifyTranscript,
  clipTextParts,
  createRunTrace,
  encodeObserverEnv,
  extractTrailingModelEndReason,
  extractTrailingModelText,
  formatDoctorReport,
  formatModelsList,
  formatSessionsList,
  formatTraceparent,
  generateSpanId,
  generateTraceId,
  isFailoverError,
  isRunTimeoutError,
  loadToolServers,
  mapMcpContentBlocks,
  NOOP_OBSERVER,
  parseFallbackEnv,
  parseMessagesStdin,
  parseObserverCommand,
  parseObserverEnv,
  parsePartsStdin,
  parseToolAssessmentResponse,
  parseToolCommand,
  parseTraceparent,
  resolveObserverCommands,
  resolveShapeForModel,
  resolveStartupFallbacks,
  RollingByteBuffer,
  RunTimeoutError,
  sanitizePromptInput,
  serializeRunnerEvent,
  startObservers,
  staticAssessmentForMcpTool,
  validateSchemaDefinition,
  validateStructuredOutput,
  type DoctorInfo,
  type LoadedToolServers,
  type LoadToolServersOptions,
  type McpToolAnnotations,
  type McpToolDefinition,
  type ObserverSink,
  type ParsedMessagesInput,
  type ParsedTraceparent,
  type PrintEvent,
  type PrintResult,
  type PrintRunEndEvent,
  type PrintRunStartEvent,
  type ResolveObserversOptions,
  type RunTrace,
  type RunTraceOptions,
  type SanitizedPromptInput,
  type SanitizedPromptPart,
  type SerializedNotice,
  type SerializedRunnerEvent,
  type StartObserversOptions,
  type TraceFields,
  type TranscriptState,
};

export type {
  RpcCommand,
  RpcEvent,
  RpcModelData,
  RpcNotice,
  RpcOutgoing,
  RpcResponse,
  RpcRunEndEvent,
  RpcRunStartEvent,
  RpcSessionListItem,
  RpcStateData,
} from "./rpc.ts";

const readPackageVersion = (): string => {
  try {
    const raw = readFileSync(new URL("../package.json", import.meta.url), "utf8");
    const parsed = JSON.parse(raw) as { version?: unknown };
    return typeof parsed.version === "string" ? parsed.version : "0.0.0";
  } catch {
    return "0.0.0";
  }
};

export const CLI_VERSION = readPackageVersion();

export type CliArgs = {
  mode?: string;
  model?: string;
  fallbacks?: readonly string[];
  system?: string;
  appendSystem?: string;
  schema?: string;
  postTurn?: string;
  toolServers?: readonly string[];
  observers?: readonly string[];
  noObserver: boolean;
  continueLast: boolean;
  resumeFile?: string;
  noSession: boolean;
  cwd?: string;
  maxTurns?: number;
  maxDollars?: number;
  timeoutMs?: number;
  timeoutLabel?: string;
  quiet: boolean;
  autoApprove: boolean;
  modelsFile?: string;
  listModels: boolean;
  listSessions: boolean;
  doctor: boolean;
  parts: boolean;
  messages: boolean;
  emitMessages: boolean;
  emitResult: boolean;
  emitEvents: boolean;
  version: boolean;
  help: boolean;
  prompt: string;
};

const parsePositiveIntFlag = (name: string, raw: string): number => {
  if (!/^[1-9]\d*$/.test(raw)) {
    throw new Error(
      `Invalid ${name} value "${raw}": expected a positive integer.`,
    );
  }
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n <= 0) {
    throw new Error(
      `Invalid ${name} value "${raw}": expected a positive integer.`,
    );
  }
  return n;
};

const parsePositiveNumberFlag = (name: string, raw: string): number => {
  const trimmed = raw.trim();
  const n = Number(trimmed);
  if (trimmed.length === 0 || !Number.isFinite(n) || n <= 0) {
    throw new Error(
      `Invalid ${name} value "${raw}": expected a positive number.`,
    );
  }
  return n;
};

export const MAX_TIMEOUT_MS = 2_147_483_647;
export const EXIT_CODE_TIMEOUT = 124;

const DURATION_RE = /^(\d+(?:\.\d+)?|\.\d+)(ms|s|m|h|d)?$/;
const DURATION_UNITS_MS = {
  ms: 1,
  s: 1_000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
} as const;

export type ParsedTimeout = {
  readonly ms: number;
  readonly label: string;
};

export const formatTimeoutDuration = (ms: number): string => {
  if (ms < 1_000) return `${ms}ms`;
  if (ms % 86_400_000 === 0) return `${ms / 86_400_000}d`;
  if (ms % 3_600_000 === 0) return `${ms / 3_600_000}h`;
  if (ms % 60_000 === 0) return `${ms / 60_000}m`;
  return `${ms / 1_000}s`;
};

export const parseTimeoutDuration = (
  raw: string,
  flagName = "--timeout",
): ParsedTimeout => {
  const trimmed = raw.trim();
  const match = DURATION_RE.exec(trimmed);
  if (!match) {
    throw new Error(
      `Invalid ${flagName} value "${raw}": expected a positive duration with optional unit suffix (ms, s, m, h, d; bare numbers default to seconds).`,
    );
  }
  const num = Number(match[1]);
  const unit = (match[2] ?? "s") as keyof typeof DURATION_UNITS_MS;
  const rawMs = num * DURATION_UNITS_MS[unit];
  if (!Number.isFinite(rawMs) || rawMs < 1 || rawMs > MAX_TIMEOUT_MS) {
    throw new Error(
      `Invalid ${flagName} value "${raw}": duration must be between 1ms and ${MAX_TIMEOUT_MS}ms.`,
    );
  }
  const ms = Math.round(rawMs);
  const numText = String(num);
  const label =
    unit === "ms"
      ? `${ms}ms`
      : numText.includes("e") || numText.includes("E")
        ? formatTimeoutDuration(ms)
        : `${numText}${unit}`;
  return { ms, label };
};

export function parseCliArgs(argv: readonly string[]): CliArgs {
  const { values, positionals } = parseArgs({
    args: [...argv],
    strict: true,
    allowPositionals: true,
    options: {
      mode: { type: "string" },
      model: { type: "string", short: "m" },
      fallback: { type: "string", multiple: true },
      system: { type: "string" },
      "append-system": { type: "string" },
      schema: { type: "string" },
      "post-turn": { type: "string" },
      "tool-server": { type: "string", multiple: true },
      observer: { type: "string", multiple: true },
      "no-observer": { type: "boolean", default: false },
      continue: { type: "boolean", short: "c", default: false },
      resume: { type: "string" },
      "no-session": { type: "boolean", default: false },
      cwd: { type: "string", short: "C" },
      "max-turns": { type: "string" },
      "max-dollars": { type: "string" },
      timeout: { type: "string" },
      quiet: { type: "boolean", short: "q", default: false },
      "auto-approve": { type: "boolean", default: false },
      yolo: { type: "boolean", default: false },
      "models-file": { type: "string" },
      "list-models": { type: "boolean", default: false },
      "list-sessions": { type: "boolean", default: false },
      doctor: { type: "boolean", default: false },
      parts: { type: "boolean", default: false },
      messages: { type: "boolean", default: false },
      "emit-messages": { type: "boolean", default: false },
      "emit-result": { type: "boolean", default: false },
      "emit-events": { type: "boolean", default: false },
      version: { type: "boolean", short: "V", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });

  const maxTurns =
    values["max-turns"] !== undefined
      ? parsePositiveIntFlag("--max-turns", values["max-turns"])
      : undefined;
  const maxDollars =
    values["max-dollars"] !== undefined
      ? parsePositiveNumberFlag("--max-dollars", values["max-dollars"])
      : undefined;
  const timeout =
    values.timeout !== undefined
      ? parseTimeoutDuration(values.timeout, "--timeout")
      : undefined;

  const fallbacks =
    values.fallback !== undefined && values.fallback.length > 0
      ? values.fallback.map((raw) => {
          const trimmed = raw.trim();
          if (trimmed.length === 0) {
            throw new Error("--fallback requires a non-empty model ref.");
          }
          return trimmed;
        })
      : undefined;

  const toolServers =
    values["tool-server"] !== undefined && values["tool-server"].length > 0
      ? values["tool-server"].map((raw) => {
          parseToolCommand(raw);
          return raw;
        })
      : undefined;

  const observers =
    values.observer !== undefined && values.observer.length > 0
      ? values.observer.map((raw) => {
          parseObserverCommand(raw);
          return raw;
        })
      : undefined;

  return {
    ...(values.mode !== undefined && { mode: values.mode }),
    ...(values.model !== undefined && { model: values.model }),
    ...(fallbacks !== undefined && { fallbacks }),
    ...(values.system !== undefined && { system: values.system }),
    ...(values["append-system"] !== undefined && {
      appendSystem: values["append-system"],
    }),
    ...(values.schema !== undefined && { schema: values.schema }),
    ...(values["post-turn"] !== undefined && {
      postTurn: values["post-turn"],
    }),
    ...(toolServers !== undefined && { toolServers }),
    ...(observers !== undefined && { observers }),
    noObserver: values["no-observer"],
    continueLast: values.continue,
    ...(values.resume !== undefined && { resumeFile: values.resume }),
    noSession: values["no-session"],
    ...(values.cwd !== undefined && { cwd: values.cwd }),
    ...(maxTurns !== undefined && { maxTurns }),
    ...(maxDollars !== undefined && { maxDollars }),
    ...(timeout !== undefined && {
      timeoutMs: timeout.ms,
      timeoutLabel: timeout.label,
    }),
    quiet: values.quiet,
    autoApprove: values["auto-approve"] || values.yolo,
    ...(values["models-file"] !== undefined && {
      modelsFile: values["models-file"],
    }),
    listModels: values["list-models"],
    listSessions: values["list-sessions"],
    doctor: values.doctor,
    parts: values.parts,
    messages: values.messages,
    emitMessages: values["emit-messages"],
    emitResult: values["emit-result"],
    emitEvents: values["emit-events"],
    version: values.version,
    help: values.help,
    prompt: positionals.join(" ").trim(),
  };
}

const expandHome = (p: string): string =>
  p === "~" ? homedir() : p.startsWith("~/") ? join(homedir(), p.slice(2)) : p;

/**
 * Resolves a `--system` / `--append-system` argument:
 * - `@<path>`: strict file read (throws if missing or not a file)
 * - existing regular file path: reads file contents
 * - otherwise: treated verbatim as inline prompt text
 */
export const resolvePromptArg = (raw: string, baseDir = process.cwd()): string => {
  if (raw.startsWith("@")) {
    const file = resolve(baseDir, expandHome(raw.slice(1)));
    if (!existsSync(file) || !statSync(file).isFile()) {
      throw new Error(`prompt file not found: ${file}`);
    }
    return readFileSync(file, "utf8");
  }
  if (raw.length > 0) {
    const candidate = resolve(baseDir, expandHome(raw));
    if (existsSync(candidate) && statSync(candidate).isFile()) {
      return readFileSync(candidate, "utf8");
    }
  }
  return raw;
};

export const resolvePostTurnCmd = (raw?: string): string | undefined => {
  if (raw === undefined) return undefined;
  if (raw.trim().length === 0) {
    throw new Error("--post-turn must be a non-empty shell command.");
  }
  return raw;
};

const isRegularFile = (filePath: string): boolean => {
  try {
    return statSync(filePath).isFile();
  } catch {
    return false;
  }
};

export const defaultSchemaName = (filePath?: string): string => {
  if (!filePath) return "response";
  const base = basename(filePath);
  const stem = base.toLowerCase().endsWith(".schema.json")
    ? base.slice(0, -".schema.json".length)
    : base.replace(/\.[^.]+$/, "");
  const sanitized = stem
    .replace(/[^a-zA-Z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 64);
  return sanitized.length > 0 ? sanitized : "response";
};

export type ResolvedSchema = {
  readonly shape: ShapeSpec;
  readonly defaultName: string;
};

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const SHAPE_ENVELOPE_KEYS = new Set(["schema", "settings", "details"]);

/**
 * Resolves a `--schema <json|@file>` argument into a validated `ShapeSpec` and
 * sanitized default format name:
 * - Trimmed value starting with `{`: parsed directly as inline JSON (skips filesystem checks)
 * - Starting with `@`: strict file read relative to `baseDir` (with `~/` expansion)
 * - Bare file path: reads an existing regular file relative to `baseDir` (with `~/` expansion)
 *
 * Accepts either a raw JSON Schema object (normalized to `{ schema }`) or an
 * exact `ShapeSpec` envelope (`{ schema, settings?, details? }`), failing fast
 * on malformed JSON, unknown envelope keys, or unsupported JSON Schema keywords.
 */
export const resolveSchemaArg = (
  raw: string,
  baseDir = process.cwd(),
): ResolvedSchema => {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new Error("--schema must be a non-empty JSON object or file path.");
  }

  let jsonText: string;
  let sourceFile: string | undefined;

  if (trimmed.startsWith("{")) {
    jsonText = trimmed;
  } else if (trimmed.startsWith("@")) {
    const rel = trimmed.slice(1);
    if (rel.length === 0) {
      throw new Error("--schema file path after '@' cannot be empty.");
    }
    const file = resolve(baseDir, expandHome(rel));
    if (!isRegularFile(file)) {
      throw new Error(`schema file not found: ${file}`);
    }
    jsonText = readFileSync(file, "utf8");
    sourceFile = file;
  } else {
    const candidate = resolve(baseDir, expandHome(trimmed));
    if (isRegularFile(candidate)) {
      jsonText = readFileSync(candidate, "utf8");
      sourceFile = candidate;
    } else {
      let maybeJson = false;
      try {
        JSON.parse(trimmed);
        maybeJson = true;
      } catch {
        // Not valid JSON; report missing schema file below.
      }
      if (maybeJson) {
        throw new Error("--schema must be a JSON object.");
      }
      throw new Error(`schema file not found: ${candidate}`);
    }
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch (err) {
    const where = sourceFile ? ` in ${sourceFile}` : "";
    throw new Error(
      `Invalid JSON for --schema${where}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  if (!isPlainObject(parsed)) {
    const where = sourceFile ? ` in ${sourceFile}` : "";
    throw new Error(`--schema${where} must be a JSON object.`);
  }

  let shape: ShapeSpec;
  if (Object.hasOwn(parsed, "schema")) {
    const unknownKeys = Object.keys(parsed).filter(
      (k) => !SHAPE_ENVELOPE_KEYS.has(k),
    );
    if (unknownKeys.length > 0) {
      throw new Error(
        `Invalid --schema ShapeSpec envelope: unexpected top-level key${unknownKeys.length === 1 ? "" : "s"} ${unknownKeys.map((k) => `"${k}"`).join(", ")} (allowed keys: schema, settings, details).`,
      );
    }
    if (!isPlainObject(parsed.schema)) {
      throw new Error(
        'Invalid --schema ShapeSpec envelope: "schema" must be a JSON object.',
      );
    }
    if (parsed.settings !== undefined && !isPlainObject(parsed.settings)) {
      throw new Error(
        'Invalid --schema ShapeSpec envelope: "settings" must be a JSON object.',
      );
    }
    if (parsed.details !== undefined && !isPlainObject(parsed.details)) {
      throw new Error(
        'Invalid --schema ShapeSpec envelope: "details" must be a JSON object.',
      );
    }
    shape = {
      schema: parsed.schema,
      ...(parsed.settings !== undefined && { settings: parsed.settings }),
      ...(parsed.details !== undefined && { details: parsed.details }),
    };
  } else {
    shape = { schema: parsed };
  }

  validateSchemaDefinition(shape.schema);
  return {
    shape,
    defaultName: defaultSchemaName(sourceFile),
  };
};

const USAGE = `Usage: aip [options] [--] [prompt]
       npx @ai-patterns/cli [options] [--] [prompt]

Modes:
  (default)                  One-shot headless mode (positional prompt and/or piped stdin)
      --mode rpc             Run as a bidirectional JSONL RPC server over stdin/stdout

Options:
  -m, --model <ref>          Model ref (<provider>[/<model>[:variant]]), e.g. openai/gpt-6-astra:high
      --fallback <ref>       Fallback model ref on pre-chunk outage/quota/auth errors (repeatable; overrides AI_PATTERNS_FALLBACK)
      --system <text|@file>  Replace the default system prompt (inline text or file path)
      --append-system <text|@file>
                             Append to the system prompt (inline text or file path)
      --schema <json|@file>  Constrain final output to a JSON Schema or ShapeSpec (inline JSON, @path, or file path)
      --post-turn <cmd>      Run hook after each completed turn (JSON on stdin + AIP_* env; stdout footer, exit 2 stops)
      --tool-server <cmd>    Persistent stdio MCP tool server (repeatable; wrap remote HTTP MCP servers with a stdio bridge)
      --observer <cmd>       Persistent stdio NDJSON monitor (repeatable; falls back to AIP_OBSERVER)
      --no-observer          Disable inherited AIP_OBSERVER / --observer monitors
  -C, --cwd <dir>            Working directory for commands, .env, and session scoping
  -c, --continue             Resume the most recent session for the working directory (continues interrupted turns if no prompt is given)
      --resume <path>        Resume a specific transcript.json file (continues interrupted turns if no prompt is given)
      --no-session           Run ephemerally without saving a persistent session transcript
      --max-turns <n>        Maximum model turns per prompt (default: 40)
      --max-dollars <usd>    Maximum cumulative session spend in USD (default: 20)
      --timeout <duration>   Wall-clock timeout for one-shot runs (e.g. 120, 30s, 2m; bare numbers are seconds)
  -q, --quiet                Suppress non-error status/tool output on stderr in one-shot mode
      --auto-approve, --yolo Auto-approve all tool calls without prompting
      --models-file <path>   Override models.json path (default: ~/.config/ai-patterns/models.json)

Structured I/O (one-shot mode):
      --parts                Read stdin as JSON (TextPart | FilePart)[] for one user turn
      --messages             Read stdin as JSON AnyMessage[] history (ephemeral by default)
      --emit-messages        Write full updated portable AnyMessage[] to stdout
      --emit-result          Write run summary { status, text, output?, model?, primaryModel?, sessionFile?, stats, error?, messages? } to stdout
      --emit-events          Stream LF-delimited NDJSON run_start, RunnerEvent, and run_end records to stdout

Inspection:
      --list-models          List configured models, variants, and credential status
      --list-sessions        List saved sessions for the working directory
      --doctor               Print runtime, XDG paths, provider credential sources, and warnings
  -V, --version              Show CLI version
  -h, --help                 Show this help message

Built on @ai-patterns/* — https://shovon.github.io/ai-patterns/
`;

/**
 * Platform compatibility check (now cross-platform—including native Windows—
 * since built-in `bash` was removed in favor of caller-supplied `--tool-server`).
 * Retained as a compatibility export for `@ai-patterns/freehand`.
 */
export const assertSupportedPlatform = (
  _platform: NodeJS.Platform = process.platform,
  _stderr?: Pick<NodeJS.WriteStream, "write">,
): boolean => true;

export type DotEnvResult = {
  readonly loaded: boolean;
  readonly error?: string;
};

export const loadDotEnvIfPresent = (cwd = process.cwd()): DotEnvResult => {
  const file = resolve(cwd, ".env");
  if (!existsSync(file)) return { loaded: false };
  try {
    process.loadEnvFile(file);
    return { loaded: true };
  } catch (err) {
    return {
      loaded: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
};

const readRawPipedStdin = async (): Promise<string> => {
  if (process.stdin.isTTY) return "";
  try {
    const chunks: Buffer[] = [];
    for await (const chunk of process.stdin) {
      chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
    }
    return Buffer.concat(chunks).toString("utf8");
  } catch {
    return "";
  }
};

const SIGNAL_NUMBERS: Partial<Record<NodeJS.Signals, number>> =
  osConstants.signals;

export const signalExitCode = (sig: NodeJS.Signals): number => {
  const num = SIGNAL_NUMBERS[sig];
  return num !== undefined ? 128 + num : 1;
};

export type RunDeadline = {
  readonly signal: AbortSignal;
  readonly startedAt: number;
  readonly timeoutMs?: number;
  readonly label?: string;
  readonly isTimedOut: () => boolean;
  readonly exitSignal: () => NodeJS.Signals | undefined;
  readonly abortFromPipe: (err: NodeJS.ErrnoException) => void;
  readonly disarm: () => void;
  readonly dispose: () => void;
};

export type CreateRunDeadlineOptions = {
  readonly timeoutMs?: number;
  readonly timeoutLabel?: string;
  readonly attachSignals?: boolean;
  readonly onSignal?: (sig: NodeJS.Signals) => void;
};

export function createRunDeadline(
  options: CreateRunDeadlineOptions = {},
): RunDeadline {
  if (
    options.timeoutMs !== undefined &&
    (!Number.isFinite(options.timeoutMs) ||
      options.timeoutMs < 1 ||
      options.timeoutMs > MAX_TIMEOUT_MS)
  ) {
    throw new Error(
      `Invalid --timeout value "${options.timeoutMs}": duration must be between 1ms and ${MAX_TIMEOUT_MS}ms.`,
    );
  }
  const timeoutMs =
    options.timeoutMs !== undefined
      ? Math.round(options.timeoutMs)
      : undefined;
  const label =
    timeoutMs !== undefined
      ? (options.timeoutLabel ?? formatTimeoutDuration(timeoutMs))
      : undefined;
  const ac = new AbortController();
  const startedAt = Date.now();
  let timedOut = false;
  let caughtSignal: NodeJS.Signals | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;

  const clearTimer = () => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
  };

  if (timeoutMs !== undefined) {
    timer = setTimeout(() => {
      timer = undefined;
      if (ac.signal.aborted || caughtSignal !== undefined) return;
      timedOut = true;
      ac.abort(new RunTimeoutError(timeoutMs, label!));
    }, timeoutMs);
    timer.unref();
  }

  const onSignal = (sig: NodeJS.Signals) => {
    if (caughtSignal !== undefined || timedOut || ac.signal.aborted) return;
    caughtSignal = sig;
    clearTimer();
    options.onSignal?.(sig);
    ac.abort(new DOMException(`Received ${sig}`, "AbortError"));
  };
  const onSigint = () => onSignal("SIGINT");
  const onSigterm = () => onSignal("SIGTERM");
  const onSighup = () => onSignal("SIGHUP");

  const attachSignals = options.attachSignals ?? false;
  if (attachSignals) {
    process.on("SIGINT", onSigint);
    process.on("SIGTERM", onSigterm);
    process.on("SIGHUP", onSighup);
  }

  return {
    signal: ac.signal,
    startedAt,
    ...(timeoutMs !== undefined && { timeoutMs }),
    ...(label !== undefined && { label }),
    isTimedOut: () => timedOut,
    exitSignal: () => caughtSignal,
    abortFromPipe(err) {
      clearTimer();
      if (!caughtSignal && !timedOut && err.code === "EPIPE") {
        caughtSignal = "SIGPIPE";
      }
      if (!ac.signal.aborted) {
        ac.abort(
          new DOMException(
            err.code === "EPIPE" ? "Broken pipe" : err.message,
            "AbortError",
          ),
        );
      }
    },
    disarm() {
      clearTimer();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      clearTimer();
      if (attachSignals) {
        process.removeListener("SIGINT", onSigint);
        process.removeListener("SIGTERM", onSigterm);
        process.removeListener("SIGHUP", onSighup);
      }
    },
  };
}

export type RunPrintOptions = {
  readonly tools?: RunnerTools;
  readonly fallbacks?: readonly string[];
  readonly system?: string;
  readonly appendSystem?: string;
  readonly shape?: ShapeSpec;
  readonly shapeDefaultName?: string;
  readonly postTurnCmd?: string;
  readonly postTurnTimeoutMs?: number;
  readonly maxTurns?: number;
  readonly maxDollars?: number;
  readonly timeoutMs?: number;
  readonly timeoutLabel?: string;
  readonly deadline?: RunDeadline;
  readonly maxToolConcurrency?: number;
  readonly resilient?: ResilientOptions;
  readonly quiet?: boolean;
  readonly ephemeral?: boolean;
  readonly emitMessages?: boolean;
  readonly emitResult?: boolean;
  readonly emitEvents?: boolean;
  readonly env?: NodeJS.ProcessEnv;
  readonly observer?: ObserverSink;
  readonly observerEnv?: string;
  readonly now?: () => number;
  readonly makeTraceId?: () => string;
  readonly makeSpanId?: () => string;
  readonly stdout?: Pick<NodeJS.WriteStream, "write">;
  readonly stderr?: Pick<NodeJS.WriteStream, "write">;
};

const isWritableStream = (
  s: Pick<NodeJS.WriteStream, "write">,
): s is Writable =>
  typeof (s as Partial<Writable>).once === "function" &&
  typeof (s as Partial<Writable>).off === "function" &&
  "writableEnded" in s;

const writeStreamChunk = (
  target: Pick<NodeJS.WriteStream, "write">,
  chunk: string,
  signal?: AbortSignal,
  flush = false,
): Promise<void> => {
  if (signal?.aborted) return Promise.resolve();
  if (!isWritableStream(target)) {
    target.write(chunk);
    return Promise.resolve();
  }
  if (target.writableEnded || target.destroyed) {
    return Promise.resolve();
  }
  return new Promise<void>((resolveWrite) => {
    let settled = false;
    let writeDone = false;
    let writeReturned = false;
    let needDrain = false;
    const done = () => {
      if (settled) return;
      settled = true;
      target.off("drain", onDrain);
      target.off("close", done);
      target.off("error", done);
      signal?.removeEventListener("abort", done);
      resolveWrite();
    };
    const onDrain = () => {
      needDrain = false;
      if (!flush || writeDone) done();
    };
    target.once("close", done);
    target.once("error", done);
    signal?.addEventListener("abort", done, { once: true });
    const ok = target.write(chunk, (err) => {
      if (err) {
        done();
        return;
      }
      writeDone = true;
      if (writeReturned && !needDrain) done();
    });
    writeReturned = true;
    if (!ok) {
      needDrain = true;
      target.once("drain", onDrain);
    } else if (!flush || writeDone) {
      done();
    }
  });
};

const formatSignalNotice = (sig: NodeJS.Signals): string =>
  sig === "SIGINT"
    ? "\n[harness] interrupting…\n"
    : `\n[harness] received ${sig}, shutting down…\n`;

export async function runPrint(
  cwd: string,
  catalog: ResolvedCatalog,
  sessionFile: string,
  fullPrompt: string | readonly (TextPart | FilePart)[] | undefined,
  initialModel?: string,
  autoApprove = false,
  options: RunPrintOptions = {},
): Promise<number> {
  const quiet = options.quiet ?? false;
  const ephemeral = options.ephemeral ?? false;
  const emitMessages = options.emitMessages ?? false;
  const emitResult = options.emitResult ?? false;
  const emitEvents = options.emitEvents ?? false;
  if (emitEvents && emitResult) {
    throw new Error("runPrint: emitEvents and emitResult cannot be combined.");
  }
  const shape = options.shape;
  const structuredOut = emitMessages || emitResult || emitEvents;
  const bufferPlainStdout = !structuredOut && shape !== undefined;
  const stdout = options.stdout ?? process.stdout;
  const stderr = options.stderr ?? process.stderr;
  const log = (text: string) => {
    if (!quiet) stderr.write(text);
  };

  const stdoutStream = isWritableStream(stdout) ? stdout : undefined;
  let brokenPipe = false;

  const invalidTimeoutMsg =
    !options.deadline &&
    options.timeoutMs !== undefined &&
    (!Number.isFinite(options.timeoutMs) ||
      options.timeoutMs < 1 ||
      options.timeoutMs > MAX_TIMEOUT_MS)
      ? `Invalid --timeout value "${options.timeoutMs}": duration must be between 1ms and ${MAX_TIMEOUT_MS}ms.`
      : undefined;

  const ownsDeadline = options.deadline === undefined;
  const deadline =
    options.deadline ??
    createRunDeadline({
      ...(invalidTimeoutMsg === undefined &&
        options.timeoutMs !== undefined && { timeoutMs: options.timeoutMs }),
      ...(options.timeoutLabel !== undefined && {
        timeoutLabel: options.timeoutLabel,
      }),
      attachSignals: true,
      onSignal: (sig) => log(formatSignalNotice(sig)),
    });
  const runSignal = deadline.signal;

  const onStdoutError = (err: NodeJS.ErrnoException) => {
    brokenPipe = true;
    deadline.abortFromPipe(err);
  };
  stdoutStream?.on("error", onStdoutError);

  try {
  const writeStdout = (
    chunk: string,
    signal?: AbortSignal,
    flush = false,
  ): Promise<void> => {
    if (brokenPipe || signal?.aborted) return Promise.resolve();
    if (stdoutStream && (stdoutStream.writableEnded || stdoutStream.destroyed)) {
      brokenPipe = true;
      return Promise.resolve();
    }
    return writeStreamChunk(stdout, chunk, signal, flush);
  };

  const writeResult = (payload: PrintResult): Promise<void> =>
    writeStdout(`${JSON.stringify(payload, null, 2)}\n`, undefined, true);
  const writeEvent = (ev: PrintEvent, signal?: AbortSignal, flush = false): Promise<void> =>
    writeStdout(`${JSON.stringify(ev)}\n`, signal, flush);

  const observer = options.observer;
  const traceEnv = options.env ?? process.env;
  const runTrace = createRunTrace({
    ...(traceEnv.TRACEPARENT !== undefined && {
      traceparent: traceEnv.TRACEPARENT,
    }),
    ...(options.now !== undefined && { now: options.now }),
    ...(options.makeTraceId !== undefined && {
      makeTraceId: options.makeTraceId,
    }),
    ...(options.makeSpanId !== undefined && {
      makeSpanId: options.makeSpanId,
    }),
  });

  const emitEarlyError = async (
    errMsg: string,
    modelId?: string,
  ): Promise<number> => {
    deadline.disarm();
    stderr.write(`[harness] error: ${errMsg}\n`);
    const endTrace = runTrace.endRun();
    if (emitResult || emitEvents || observer) {
      const baseOutcome: PrintResult = {
        status: "error",
        text: "",
        ...(modelId !== undefined && { model: modelId }),
        ...(!ephemeral && { sessionFile }),
        stats: { ...EMPTY_SPENT, elapsedMs: 0 },
        error: errMsg,
      };
      observer?.emit({
        type: "run_end",
        ...endTrace,
        ...baseOutcome,
      } satisfies PrintRunEndEvent);
      if (emitResult || emitEvents) {
        let existingMessages: readonly AnyMessage[] | undefined;
        if (emitMessages) {
          try {
            existingMessages = stripForStorage(readTranscript(sessionFile));
          } catch {
            existingMessages = [];
          }
        }
        const outcome: PrintResult = {
          ...baseOutcome,
          ...(emitMessages && { messages: existingMessages ?? [] }),
        };
        if (emitEvents) {
          await writeEvent(
            { type: "run_end", ...endTrace, ...outcome },
            undefined,
            true,
          );
        } else {
          await writeResult(outcome);
        }
      }
    }
    return 1;
  };

  const emitEarlyAbort = async (modelId?: string): Promise<number> => {
    deadline.disarm();
    const timedOut = deadline.isTimedOut();
    const errMsg = timedOut ? `timed out after ${deadline.label}` : undefined;
    if (timedOut) {
      log(`[harness] ${errMsg}.\n`);
    } else {
      log("[harness] aborted.\n");
    }
    const endTrace = runTrace.endRun();
    const elapsedMs = Math.max(0, Date.now() - deadline.startedAt);
    const baseOutcome: PrintResult = {
      status: "aborted",
      ...(timedOut && { reason: "timeout" as const }),
      text: "",
      ...(modelId !== undefined && { model: modelId }),
      ...(!ephemeral && existsSync(sessionFile) && { sessionFile }),
      stats: { ...EMPTY_SPENT, elapsedMs },
      ...(errMsg !== undefined && { error: errMsg }),
    };
    observer?.emit({
      type: "run_end",
      ...endTrace,
      ...baseOutcome,
    } satisfies PrintRunEndEvent);
    if (!brokenPipe && (emitResult || emitEvents)) {
      let existingMsgs: readonly AnyMessage[] | undefined;
      if (emitMessages) {
        try {
          existingMsgs = stripForStorage(readTranscript(sessionFile));
        } catch {
          existingMsgs = [];
        }
      }
      const outcome: PrintResult = {
        ...baseOutcome,
        ...(emitMessages && { messages: existingMsgs ?? [] }),
      };
      if (emitEvents) {
        await writeEvent(
          { type: "run_end", ...endTrace, ...outcome },
          undefined,
          true,
        );
      } else {
        await writeResult(outcome);
      }
    }
    if (timedOut) return EXIT_CODE_TIMEOUT;
    const sig = deadline.exitSignal();
    return sig ? signalExitCode(sig) : 130;
  };

  if (invalidTimeoutMsg !== undefined) {
    return emitEarlyError(invalidTimeoutMsg);
  }

  if (shape !== undefined) {
    try {
      validateSchemaDefinition(shape.schema);
    } catch (err) {
      return emitEarlyError(err instanceof Error ? err.message : String(err));
    }
  }

  let entry: ModelEntry;
  try {
    entry = catalog.resolve(initialModel);
  } catch (err) {
    return emitEarlyError(err instanceof Error ? err.message : String(err));
  }

  let fallbackEntries: readonly ModelEntry[];
  try {
    fallbackEntries = resolveStartupFallbacks(catalog, options.fallbacks);
  } catch (err) {
    return emitEarlyError(
      err instanceof Error ? err.message : String(err),
      entry.id,
    );
  }
  const effectiveFallbacks = fallbackEntries.filter((fb) => fb.id !== entry.id);
  const effectiveFallbackIds = effectiveFallbacks.map((fb) => fb.id);

  let session;
  let existingMessages: readonly AnyMessage[];
  try {
    session = diskSession(sessionFile);
    existingMessages = await session.messages();
  } catch (err) {
    return emitEarlyError(
      err instanceof Error ? err.message : String(err),
      entry.id,
    );
  }

  if (fullPrompt === undefined) {
    const state = classifyTranscript(existingMessages);
    if (state === "empty") {
      return emitEarlyError(
        "Cannot continue an empty session; pass a prompt to start a conversation.",
        entry.id,
      );
    }
    if (state === "completed") {
      if (deadline.isTimedOut() || runSignal.aborted) {
        return emitEarlyAbort(entry.id);
      }
      // Disarm the wall-clock deadline before validating/serializing an
      // already-completed transcript so output flushing never falsely exits 124.
      deadline.disarm();
      const completedText = extractTrailingModelText(existingMessages);
      const completedEndReason =
        extractTrailingModelEndReason(existingMessages);
      const startEv: PrintRunStartEvent = {
        type: "run_start",
        ...runTrace.startRun(),
        model: entry.id,
        ...(effectiveFallbackIds.length > 0 && {
          fallbacks: effectiveFallbackIds,
        }),
        ...(!ephemeral && { sessionFile }),
        cwd,
      };
      observer?.emit(startEv);
      if (emitEvents) {
        await writeEvent(startEv, runSignal, true);
      }
      let validatedOutput: { readonly value: unknown } | undefined;
      let validationError: string | undefined;
      if (!brokenPipe && !runSignal.aborted && shape !== undefined) {
        try {
          validatedOutput = {
            value: validateStructuredOutput(
              shape,
              completedText,
              completedEndReason,
            ),
          };
        } catch (err) {
          validationError = err instanceof Error ? err.message : String(err);
          stderr.write(`[harness] error: ${validationError}\n`);
        }
      }
      if (
        validationError === undefined &&
        !structuredOut &&
        completedText.length > 0 &&
        !brokenPipe &&
        !runSignal.aborted
      ) {
        await writeStdout(`${completedText}\n`, runSignal, true);
      }
      const endTrace = runTrace.endRun();
      const abortedBeforeEnd = brokenPipe || runSignal.aborted;
      const status: PrintResult["status"] = abortedBeforeEnd
        ? "aborted"
        : validationError !== undefined
          ? "error"
          : "done";
      const baseOutcome: PrintResult = {
        status,
        text: completedText,
        ...(validatedOutput !== undefined &&
          status === "done" && { output: validatedOutput.value }),
        model: entry.id,
        ...(!ephemeral && { sessionFile }),
        stats: { ...EMPTY_SPENT, elapsedMs: 0 },
        ...(validationError !== undefined &&
          status === "error" && { error: validationError }),
      };
      observer?.emit({
        type: "run_end",
        ...endTrace,
        ...baseOutcome,
      } satisfies PrintRunEndEvent);
      if (!abortedBeforeEnd) {
        const msgs = emitMessages ? stripForStorage(existingMessages) : undefined;
        if (emitEvents) {
          await writeEvent(
            {
              type: "run_end",
              ...endTrace,
              ...baseOutcome,
              ...(msgs !== undefined && { messages: msgs }),
            },
            undefined,
            true,
          );
        } else if (emitResult) {
          await writeResult({
            ...baseOutcome,
            ...(msgs !== undefined && { messages: msgs }),
          });
        } else if (emitMessages && status === "done") {
          await writeStdout(`${JSON.stringify(msgs, null, 2)}\n`, undefined, true);
        }
      }
      if (abortedBeforeEnd) {
        const sig = deadline.exitSignal();
        return sig ? signalExitCode(sig) : 130;
      }
      return validationError !== undefined ? 1 : 0;
    }
  }

  if (deadline.isTimedOut() || runSignal.aborted) {
    return emitEarlyAbort(entry.id);
  }

  const tools = options.tools ?? [];
  const runner = createRunner({
    cwd,
    session,
    tools,
    model: entry,
    ...(effectiveFallbacks.length > 0 && { fallbacks: effectiveFallbacks }),
    ...(options.system !== undefined && { system: options.system }),
    ...(options.appendSystem !== undefined && {
      appendSystem: options.appendSystem,
    }),
    ...(shape !== undefined && { shape }),
    ...(options.shapeDefaultName !== undefined && {
      shapeDefaultName: options.shapeDefaultName,
    }),
    ...(options.postTurnCmd !== undefined && {
      postTurnCmd: options.postTurnCmd,
    }),
    ...(options.postTurnTimeoutMs !== undefined && {
      postTurnTimeoutMs: options.postTurnTimeoutMs,
    }),
    autoApprove,
    ...(options.maxTurns !== undefined && { maxTurns: options.maxTurns }),
    ...(options.maxDollars !== undefined && { maxDollars: options.maxDollars }),
    ...(options.maxToolConcurrency !== undefined && {
      maxToolConcurrency: options.maxToolConcurrency,
    }),
    ...(options.resilient !== undefined && { resilient: options.resilient }),
    ...(options.env !== undefined && { env: options.env }),
    ...(options.observerEnv !== undefined && {
      observerEnv: options.observerEnv,
    }),
  });

  log(`[harness] model: ${entry.id}\n`);
  if (effectiveFallbackIds.length > 0) {
    log(`[harness] fallbacks: ${effectiveFallbackIds.join(", ")}\n`);
  }
  const runStartEv: PrintRunStartEvent = {
    type: "run_start",
    ...runTrace.startRun(),
    model: entry.id,
    ...(effectiveFallbackIds.length > 0 && {
      fallbacks: effectiveFallbackIds,
    }),
    ...(!ephemeral && { sessionFile }),
    cwd,
    ...(fullPrompt !== undefined && { input: sanitizePromptInput(fullPrompt) }),
  };
  observer?.emit(runStartEv);
  if (emitEvents) {
    await writeEvent(runStartEv, runSignal);
  }
  const lastExisting = existingMessages.at(-1);
  const resumingPausedTurn =
    fullPrompt === undefined &&
    lastExisting?.from === "model" &&
    lastExisting.end === "pause";
  let inReasoning = false;
  let wroteText = false;
  let currentTurnText = resumingPausedTurn
    ? extractTrailingModelText(existingMessages)
    : "";
  let finalText = currentTurnText;
  let continueTextAfterPause = resumingPausedTurn;
  let lastEndReason: Reason | undefined;
  const toolStates = new Map<
    string,
    { streamed: string; hasStdout: boolean; readonly label: string }
  >();
  let lastPrintedCallId: string | undefined;

  const printDenyReply = {
    kind: "deny" as const,
    reason:
      "one-shot mode; pass --auto-approve (or --yolo) to auto-approve tool calls",
  };

  const drainStream = async (initial: AsyncIterable<RunnerEvent>) => {
    let stream = initial;
    for (;;) {
      let pending: ToolCall | undefined;
      for await (const ev of stream) {
        if (emitEvents || observer) {
          const serialized = serializeRunnerEvent(ev);
          if (serialized) {
            observer?.emit(serialized);
            if (
              emitEvents &&
              serialized.type !== "approval_needed" &&
              serialized.type !== "steer_applied"
            ) {
              await writeEvent(serialized, runSignal);
            }
          }
        }
        switch (ev.type) {
          case "turn_start":
            lastPrintedCallId = undefined;
            if (continueTextAfterPause) {
              continueTextAfterPause = false;
            } else {
              currentTurnText = "";
            }
            log(`\n[turn ${ev.turn} · waiting…]\n`);
            break;
          case "notice":
            switch (ev.notice.type) {
              case "retry_transient":
                log(
                  `[harness] transient error, retrying (${ev.notice.attempt}/${ev.notice.max})…\n`,
                );
                break;
              case "retry_empty":
                log(
                  `[harness] empty reply, retrying (${ev.notice.attempt}/${ev.notice.max})…\n`,
                );
                break;
              case "model_fallback":
                log(
                  `[harness] model fallback (${ev.notice.from} → ${ev.notice.to}): ${ev.notice.error instanceof Error ? ev.notice.error.message : String(ev.notice.error)}\n`,
                );
                break;
              case "transcript_edited":
                log(
                  `[harness] transcript edited (${ev.notice.before} → ${ev.notice.after} msgs)\n`,
                );
                break;
              case "transcript_reverted":
                stderr.write(
                  `[harness] transcript edit reverted: ${ev.notice.error instanceof Error ? ev.notice.error.message : String(ev.notice.error)}\n`,
                );
                break;
              case "post_turn_error":
                stderr.write(`[harness] ${ev.notice.message}\n`);
                break;
            }
            break;
          case "reasoning_delta":
            if (!inReasoning) {
              inReasoning = true;
              log("[thinking] ");
            }
            log(ev.text);
            break;
          case "text_delta":
            if (inReasoning) {
              inReasoning = false;
              log("\n");
            }
            currentTurnText += ev.text;
            if (currentTurnText.length > 0) {
              finalText = currentTurnText;
            }
            if (!structuredOut && !bufferPlainStdout) {
              wroteText = true;
              await writeStdout(ev.text, runSignal);
            }
            break;
          case "tool_start": {
            const label = resolvePresentation(
              ev.call,
              ev.assessment ?? runner.describeCall(ev.call),
            ).label;
            toolStates.set(ev.call.id, { streamed: "", hasStdout: false, label });
            log(`\n${label}\n`);
            lastPrintedCallId = ev.call.id;
            break;
          }
          case "tool_output": {
            const state = toolStates.get(ev.callId);
            if (state) {
              state.streamed += ev.text;
              if (ev.stream === "stdout") state.hasStdout = true;
              if (lastPrintedCallId !== ev.callId) {
                log(`\n${state.label}\n`);
                lastPrintedCallId = ev.callId;
              }
            }
            log(ev.text);
            break;
          }
          case "tool_done": {
            const state = toolStates.get(ev.call.id);
            toolStates.delete(ev.call.id);
            const streamedTrimmed = (state?.streamed ?? "").trim();
            const hasUnstreamedOutput =
              ev.output.length > 0 &&
              ev.output !== "(no output)" &&
              (streamedTrimmed.length === 0 ||
                (!state?.hasStdout && !ev.output.startsWith(streamedTrimmed)));
            const label =
              state?.label ??
              resolvePresentation(ev.call, runner.describeCall(ev.call)).label;
            const needsHeader = lastPrintedCallId !== ev.call.id;
            if (ev.denied) {
              stderr.write(
                `\n${label}\n[${ev.call.name} denied] ${ev.output}\n`,
              );
            } else if (!ev.ok) {
              if (quiet) {
                stderr.write(
                  `${label}\n${ev.output ? `${ev.output}\n` : ""}[${ev.call.name} error · ${(ev.elapsedMs / 1000).toFixed(1)}s]\n`,
                );
              } else {
                const header = needsHeader ? `\n${label}\n` : "";
                stderr.write(
                  `${header}${hasUnstreamedOutput ? `${ev.output}\n` : ""}[${ev.call.name} error · ${(ev.elapsedMs / 1000).toFixed(1)}s]\n`,
                );
              }
            } else {
              if (needsHeader) {
                log(`\n${label}\n`);
              }
              if (hasUnstreamedOutput) {
                log(`${ev.output}\n`);
              }
              log(
                `[${ev.call.name} ok · ${(ev.elapsedMs / 1000).toFixed(1)}s]\n`,
              );
            }
            lastPrintedCallId = ev.call.id;
            break;
          }
          case "approval_needed":
            pending = ev.call;
            break;
          case "turn_end":
            lastEndReason = ev.end.reason;
            lastPrintedCallId = undefined;
            continueTextAfterPause = ev.end.reason === "pause";
            if (inReasoning) {
              inReasoning = false;
              log("\n");
            }
            if (!structuredOut && !bufferPlainStdout && wroteText) {
              await writeStdout("\n", runSignal, true);
              wroteText = false;
            }
            log(`${defaultLine(runner.snapshot().stats)}\n`);
            break;
          case "tool_call":
          case "steer_applied":
            break;
        }
      }
      if (!pending) break;
      stream = runner.resume(
        pending.id,
        autoApprove ? { kind: "allow" } : printDenyReply,
        runSignal,
        { trace: runTrace },
      );
    }
  };

  const emitStructuredOutcome = async (
    status: "done" | "aborted" | "error",
    error?: string,
    validatedOutput?: { readonly value: unknown },
    reason?: PrintResult["reason"],
  ): Promise<void> => {
    const endTrace = runTrace.endRun();
    const snap = runner.snapshot();
    const servedModelId = snap.lastServedModelId ?? entry.id;
    const primaryModelField =
      servedModelId !== entry.id ? { primaryModel: entry.id } : {};
    const outputField =
      validatedOutput !== undefined && status === "done"
        ? { output: validatedOutput.value }
        : {};
    const reasonField = reason !== undefined ? { reason } : {};
    if (observer) {
      observer.emit({
        type: "run_end",
        ...endTrace,
        status,
        ...reasonField,
        text: finalText,
        ...outputField,
        model: servedModelId,
        ...primaryModelField,
        ...(!ephemeral && { sessionFile }),
        stats: snap.stats,
        ...(error !== undefined && { error }),
      } satisfies PrintRunEndEvent);
    }
    if (brokenPipe) return;
    if (emitEvents) {
      const msgs = emitMessages
        ? stripForStorage(await runner.messages())
        : undefined;
      await writeEvent(
        {
          type: "run_end",
          ...endTrace,
          status,
          ...reasonField,
          text: finalText,
          ...outputField,
          model: servedModelId,
          ...primaryModelField,
          ...(!ephemeral && { sessionFile }),
          stats: snap.stats,
          ...(error !== undefined && { error }),
          ...(msgs !== undefined && { messages: msgs }),
        },
        undefined,
        true,
      );
      return;
    }
    if (emitResult) {
      const msgs = emitMessages
        ? stripForStorage(await runner.messages())
        : undefined;
      await writeResult({
        status,
        ...reasonField,
        text: finalText,
        ...outputField,
        model: servedModelId,
        ...primaryModelField,
        ...(!ephemeral && { sessionFile }),
        stats: snap.stats,
        ...(error !== undefined && { error }),
        ...(msgs !== undefined && { messages: msgs }),
      });
      return;
    }
    if (emitMessages && status === "done") {
      const msgs = stripForStorage(await runner.messages());
      await writeStdout(`${JSON.stringify(msgs, null, 2)}\n`, undefined, true);
    }
  };

  const finishAborted = async (): Promise<number> => {
    if (deadline.isTimedOut()) {
      const errMsg = `timed out after ${deadline.label}`;
      log(`[harness] ${errMsg}.\n`);
      await emitStructuredOutcome("aborted", errMsg, undefined, "timeout");
      return EXIT_CODE_TIMEOUT;
    }
    log("[harness] aborted.\n");
    await emitStructuredOutcome("aborted");
    const sig = deadline.exitSignal();
    return sig ? signalExitCode(sig) : 130;
  };

  try {
    if (fullPrompt === undefined) {
      await drainStream(runner.continue(runSignal, { trace: runTrace }));
    } else {
      const persisted = await runner.pendingApproval(runSignal);
      if (persisted) {
        await drainStream(
          runner.resume(
            persisted.id,
            autoApprove ? { kind: "allow" } : printDenyReply,
            runSignal,
            { trace: runTrace },
          ),
        );
      }
      if (!runSignal.aborted) {
        await drainStream(
          runner.run(fullPrompt, runSignal, { trace: runTrace }),
        );
      }
    }
    // Disarm immediately after execution finishes so `--schema` validation and
    // final stdout flushing cannot spuriously trigger a 124 timeout exit.
    deadline.disarm();
    if (runSignal.aborted) {
      return await finishAborted();
    }
    let validatedOutput: { readonly value: unknown } | undefined;
    if (shape !== undefined) {
      const finalMessages = await runner.messages();
      const completedText = extractTrailingModelText(finalMessages);
      const finalEndReason = extractTrailingModelEndReason(
        finalMessages,
        lastEndReason,
      );
      finalText = completedText;
      validatedOutput = {
        value: validateStructuredOutput(shape, completedText, finalEndReason),
      };
      if (bufferPlainStdout) {
        await writeStdout(`${completedText}\n`, runSignal, true);
        if (brokenPipe || runSignal.aborted) {
          return await finishAborted();
        }
      }
    }
    if (!ephemeral) {
      log(`[harness] transcript: ${sessionFile}\n`);
    }
    await emitStructuredOutcome("done", undefined, validatedOutput);
    return 0;
  } catch (err) {
    deadline.disarm();
    if (runSignal.aborted) {
      return await finishAborted();
    }
    const errMsg = err instanceof Error ? err.message : String(err);
    stderr.write(`[harness] error: ${errMsg}\n`);
    await emitStructuredOutcome("error", errMsg);
    return 1;
  }
  } finally {
    deadline.disarm();
    if (ownsDeadline) {
      deadline.dispose();
    }
    stdoutStream?.off("error", onStdoutError);
  }
}

export async function main(
  argv: readonly string[] = process.argv.slice(2),
): Promise<void> {
  let args: CliArgs;
  try {
    args = parseCliArgs(argv);
  } catch (err) {
    process.stderr.write(
      `Error: ${err instanceof Error ? err.message : String(err)}\n\n` + USAGE,
    );
    process.exit(1);
  }

  if (args.help) {
    process.stdout.write(USAGE);
    process.exit(0);
  }
  if (args.version) {
    process.stdout.write(`${CLI_VERSION}\n`);
    process.exit(0);
  }

  const inspectFlags = [
    args.listModels ? "--list-models" : undefined,
    args.listSessions ? "--list-sessions" : undefined,
    args.doctor ? "--doctor" : undefined,
  ].filter((f): f is string => f !== undefined);
  if (inspectFlags.length > 1) {
    process.stderr.write(
      `Error: ${inspectFlags.join(" and ")} cannot be combined.\n\n` + USAGE,
    );
    process.exit(1);
  }
  if (inspectFlags.length === 1) {
    if (
      args.mode !== undefined ||
      args.timeoutMs !== undefined ||
      args.parts ||
      args.messages ||
      args.emitMessages ||
      args.emitResult ||
      args.emitEvents ||
      args.noSession ||
      args.continueLast ||
      args.resumeFile !== undefined ||
      args.prompt.length > 0
    ) {
      process.stderr.write(
        `Error: ${inspectFlags[0]} cannot be combined with run modes, --timeout, session flags, or a prompt.\n\n` +
          USAGE,
      );
      process.exit(1);
    }
  }

  if (args.mode !== undefined && args.mode !== "rpc") {
    process.stderr.write(
      `Error: unsupported --mode "${args.mode}". Supported modes: rpc.\n\n` +
        USAGE,
    );
    process.exit(1);
  }
  if (args.mode === "rpc" && args.timeoutMs !== undefined) {
    process.stderr.write(
      "Error: --timeout is not supported with --mode rpc.\n\n" + USAGE,
    );
    process.exit(1);
  }
  if (
    args.mode === "rpc" &&
    (args.parts ||
      args.messages ||
      args.emitMessages ||
      args.emitResult ||
      args.emitEvents ||
      args.prompt.length > 0)
  ) {
    process.stderr.write(
      "Error: --mode rpc cannot be combined with structured I/O flags or a positional prompt.\n\n" +
        USAGE,
    );
    process.exit(1);
  }
  if (args.emitEvents && args.emitResult) {
    process.stderr.write(
      "Error: --emit-events and --emit-result cannot be combined.\n\n" + USAGE,
    );
    process.exit(1);
  }
  if (args.continueLast && args.resumeFile !== undefined) {
    process.stderr.write(
      "Error: --continue (-c) and --resume cannot be combined.\n\n" + USAGE,
    );
    process.exit(1);
  }
  if (args.noSession && (args.continueLast || args.resumeFile !== undefined)) {
    process.stderr.write(
      "Error: --no-session cannot be combined with --continue (-c) or --resume.\n\n" +
        USAGE,
    );
    process.exit(1);
  }
  if (args.parts && args.messages) {
    process.stderr.write(
      "Error: --parts and --messages cannot be combined.\n\n" + USAGE,
    );
    process.exit(1);
  }
  if (args.messages && (args.continueLast || args.resumeFile !== undefined)) {
    process.stderr.write(
      "Error: --messages cannot be combined with --continue (-c) or --resume.\n\n" +
        USAGE,
    );
    process.exit(1);
  }

  const cwd = args.cwd ? resolve(args.cwd) : process.cwd();
  if (!existsSync(cwd) || !statSync(cwd).isDirectory()) {
    process.stderr.write(
      `Error: --cwd path is not an existing directory: ${cwd}\n`,
    );
    process.exit(1);
  }

  let resolvedResumeFile: string | undefined;
  if (args.resumeFile !== undefined) {
    resolvedResumeFile = resolve(args.resumeFile);
    if (
      !existsSync(resolvedResumeFile) ||
      !statSync(resolvedResumeFile).isFile()
    ) {
      process.stderr.write(
        `Error: session file not found: ${resolvedResumeFile}\n`,
      );
      process.exit(1);
    }
  }

  let postTurnCmd: string | undefined;
  let resolvedSystem: string | undefined;
  let resolvedAppendSystem: string | undefined;
  let resolvedSchema: ResolvedSchema | undefined;
  try {
    postTurnCmd = resolvePostTurnCmd(args.postTurn);
    if (args.system !== undefined) {
      resolvedSystem = resolvePromptArg(args.system);
    }
    if (args.appendSystem !== undefined) {
      resolvedAppendSystem = resolvePromptArg(args.appendSystem);
    }
    if (args.schema !== undefined) {
      resolvedSchema = resolveSchemaArg(args.schema, cwd);
    }
  } catch (err) {
    process.stderr.write(
      `Error: ${err instanceof Error ? err.message : String(err)}\n\n` + USAGE,
    );
    process.exit(1);
  }

  // Snapshot the host environment BEFORE loading workspace `.env` so project
  // `.env` files can supply provider credentials without poisoning XDG paths
  // or subprocess environments (`NODE_OPTIONS`, `PYTHONPATH`, `HTTP_PROXY`, etc.).
  const baseEnv: NodeJS.ProcessEnv = { ...process.env };
  const dotEnv = loadDotEnvIfPresent(cwd);
  const xdgPaths = resolveXdgPaths(baseEnv);
  const modelsFile = args.modelsFile
    ? resolve(args.modelsFile)
    : xdgPaths.modelsFile;
  const { config, overlayError } = loadCatalogConfig(modelsFile);
  const catalog = buildCatalog(config, await defaultProtocols(), process.env);

  const configWarnings: string[] = [];
  if (dotEnv.error) {
    configWarnings.push(`failed loading ${resolve(cwd, ".env")}: ${dotEnv.error}`);
  }
  if (overlayError) {
    configWarnings.push(`failed loading ${modelsFile}: ${overlayError}`);
  }

  let observerCommands: readonly string[] = [];
  let observerWarning: string | undefined;
  try {
    observerCommands = resolveObserverCommands({
      ...(args.observers !== undefined && { cliObservers: args.observers }),
      noObserver: args.noObserver,
      env: baseEnv,
    });
  } catch (err) {
    observerWarning = `ignoring invalid AIP_OBSERVER: ${err instanceof Error ? err.message : String(err)}`;
  }
  const observerEnv = encodeObserverEnv(observerCommands);

  const emitStartupWarnings = () => {
    for (const w of configWarnings) {
      process.stderr.write(`[catalog] warning: ${w}\n`);
    }
    if (observerWarning) {
      process.stderr.write(`[observer] warning: ${observerWarning}\n`);
    }
  };

  const envModel = process.env.AI_PATTERNS_MODEL?.trim() || undefined;
  const initialModel = args.model ?? envModel;
  let envFallbacks: readonly string[] | undefined;
  let envFallbacksError: string | undefined;
  try {
    envFallbacks = parseFallbackEnv(process.env.AI_PATTERNS_FALLBACK);
  } catch (err) {
    envFallbacksError = err instanceof Error ? err.message : String(err);
  }

  if (args.listModels) {
    emitStartupWarnings();
    process.stdout.write(formatModelsList(catalog, initialModel));
    process.exit(0);
  }
  if (args.listSessions) {
    process.stdout.write(
      formatSessionsList(cwd, listSessions(cwd, xdgPaths)),
    );
    process.exit(0);
  }
  if (args.doctor) {
    const doctorWarnings = [
      ...configWarnings,
      ...(observerWarning ? [observerWarning] : []),
      ...(args.fallbacks === undefined && envFallbacksError
        ? [envFallbacksError]
        : []),
    ];
    process.stdout.write(
      formatDoctorReport({
        version: CLI_VERSION,
        cwd,
        modelsFile,
        xdgPaths,
        catalog,
        ...(envModel !== undefined && { envModel }),
        ...(args.model !== undefined && { cliModel: args.model }),
        ...(envFallbacks !== undefined && { envFallbacks }),
        ...(args.fallbacks !== undefined && { cliFallbacks: args.fallbacks }),
        baseEnv,
        mergedEnv: process.env,
        dotEnvLoaded: dotEnv.loaded,
        ...(dotEnv.error !== undefined && { dotEnvError: dotEnv.error }),
        sessionCount: listSessions(cwd, xdgPaths).length,
        configWarnings: doctorWarnings,
      }),
    );
    process.exit(0);
  }

  if (args.fallbacks === undefined && envFallbacksError !== undefined) {
    process.stderr.write(`Error: ${envFallbacksError}\n`);
    process.exit(1);
  }
  const configuredFallbacks = args.fallbacks ?? envFallbacks;
  if (configuredFallbacks !== undefined && configuredFallbacks.length > 0) {
    try {
      resolveStartupFallbacks(catalog, configuredFallbacks);
    } catch (err) {
      process.stderr.write(
        `Error: ${err instanceof Error ? err.message : String(err)}\n`,
      );
      process.exit(1);
    }
  }

  const startConfiguredTools = async (
    signal?: AbortSignal,
  ): Promise<{
    readonly tools: RunnerTools;
    readonly dispose: () => Promise<void>;
  }> => {
    if (!args.toolServers || args.toolServers.length === 0) {
      return {
        tools: [],
        dispose: async () => {},
      };
    }
    const loaded = await loadToolServers(args.toolServers, {
      cwd,
      env: baseEnv,
      ...(observerEnv !== undefined && { observerEnv }),
      clientVersion: CLI_VERSION,
      quiet: args.quiet,
      ...(signal !== undefined && { signal }),
    });
    return {
      tools: loaded,
      dispose: loaded.dispose,
    };
  };

  // Branch into RPC mode BEFORE touching `stdin` — RPC clients always spawn with a piped non-TTY stdin.
  if (args.mode === "rpc") {
    emitStartupWarnings();
    const startupDeadline = createRunDeadline({ attachSignals: true });
    let activeTools: RunnerTools = [];
    let disposeTools: () => Promise<void> = async () => {};
    try {
      const loaded = await startConfiguredTools(startupDeadline.signal);
      activeTools = loaded.tools;
      disposeTools = loaded.dispose;
    } catch (err) {
      const sig = startupDeadline.exitSignal();
      startupDeadline.dispose();
      if (sig) {
        process.exit(signalExitCode(sig));
      }
      process.stderr.write(
        `Error: ${err instanceof Error ? err.message : String(err)}\n`,
      );
      process.exit(1);
    } finally {
      startupDeadline.dispose();
    }
    const observer = startObservers(observerCommands, {
      cwd,
      env: baseEnv,
      quiet: args.quiet,
    });
    let ephemeral: ReturnType<typeof createEphemeralSessionFile> | undefined;
    let exitCode = 0;
    try {
      ephemeral = args.noSession ? createEphemeralSessionFile() : undefined;
      const sessionFile = ephemeral
        ? ephemeral.file
        : resolvedResumeFile
          ? resolvedResumeFile
          : args.continueLast
            ? (latestSession(cwd, xdgPaths)?.file ?? newSessionFile(cwd, xdgPaths))
            : newSessionFile(cwd, xdgPaths);
      const { startRpc } = await import("./rpc.ts");
      const exitSignal = await startRpc(catalog, xdgPaths, {
        cwd,
        sessionFile,
        ...(ephemeral !== undefined && {
          ephemeral: true,
          createSessionFile: ephemeral.nextFile,
        }),
        tools: activeTools,
        ...(initialModel !== undefined && { initialModel }),
        ...(configuredFallbacks !== undefined && {
          fallbacks: configuredFallbacks,
        }),
        ...(resolvedSystem !== undefined && { system: resolvedSystem }),
        ...(resolvedAppendSystem !== undefined && {
          appendSystem: resolvedAppendSystem,
        }),
        ...(resolvedSchema !== undefined && {
          shape: resolvedSchema.shape,
          shapeDefaultName: resolvedSchema.defaultName,
        }),
        ...(postTurnCmd !== undefined && { postTurnCmd }),
        autoApprove: args.autoApprove,
        ...(args.maxTurns !== undefined && { maxTurns: args.maxTurns }),
        ...(args.maxDollars !== undefined && { maxDollars: args.maxDollars }),
        env: baseEnv,
        ...(observerCommands.length > 0 && { observer }),
        ...(observerEnv !== undefined && { observerEnv }),
      });
      exitCode = exitSignal ? signalExitCode(exitSignal) : 0;
    } finally {
      await disposeTools();
      await observer.dispose();
      ephemeral?.cleanup();
    }
    process.exit(exitCode);
  }

  if ((args.parts || args.messages) && process.stdin.isTTY) {
    const flag = args.parts ? "--parts" : "--messages";
    process.stderr.write(
      `Error: ${flag} requires piped JSON on stdin (stdin is a TTY).\n`,
    );
    process.exit(1);
  }

  const rawPiped = await readRawPipedStdin();

  let printPrompt: string | readonly (TextPart | FilePart)[] | undefined;
  let seedMessages: readonly AnyMessage[] | undefined;

  if (args.parts) {
    try {
      printPrompt = parsePartsStdin(rawPiped, args.prompt);
    } catch (err) {
      process.stderr.write(
        `Error: ${err instanceof Error ? err.message : String(err)}\n`,
      );
      process.exit(1);
    }
  } else if (args.messages) {
    try {
      const parsed = parseMessagesStdin(rawPiped, args.prompt);
      seedMessages = parsed.seedMessages;
      printPrompt = parsed.prompt;
    } catch (err) {
      process.stderr.write(
        `Error: ${err instanceof Error ? err.message : String(err)}\n`,
      );
      process.exit(1);
    }
  } else {
    const joined = [rawPiped.trim(), args.prompt].filter(Boolean).join("\n\n");
    printPrompt = joined.length > 0 ? joined : undefined;
  }

  const latestSavedSession =
    args.continueLast && !resolvedResumeFile && !args.noSession && !args.messages
      ? latestSession(cwd, xdgPaths)
      : undefined;

  if (printPrompt === undefined && !args.messages) {
    if (!resolvedResumeFile && !args.continueLast) {
      process.stderr.write(
        "Error: a prompt argument or piped stdin is required (or pass --mode rpc).\n\n" +
          USAGE,
      );
      process.exit(1);
    }
    if (args.continueLast && !latestSavedSession) {
      process.stderr.write(
        `Error: no saved sessions for ${cwd}; pass a prompt to start a new session.\n`,
      );
      process.exit(1);
    }
  }
  if (!args.quiet) {
    emitStartupWarnings();
  }

  const observer = startObservers(observerCommands, {
    cwd,
    env: baseEnv,
    quiet: args.quiet,
  });
  const deadline = createRunDeadline({
    ...(args.timeoutMs !== undefined && { timeoutMs: args.timeoutMs }),
    ...(args.timeoutLabel !== undefined && { timeoutLabel: args.timeoutLabel }),
    attachSignals: true,
    onSignal: (sig) => {
      if (!args.quiet) process.stderr.write(formatSignalNotice(sig));
    },
  });
  let disposeTools: () => Promise<void> = async () => {};
  let ephemeral: ReturnType<typeof createEphemeralSessionFile> | undefined;
  let exitCode = 0;
  try {
    let activeTools: RunnerTools;
    try {
      const loaded = await startConfiguredTools(deadline.signal);
      activeTools = loaded.tools;
      disposeTools = loaded.dispose;
    } catch (err) {
      if (deadline.isTimedOut()) {
        const errMsg = `timed out after ${deadline.label}`;
        if (!args.quiet) {
          process.stderr.write(`[harness] ${errMsg}.\n`);
        }
        let bestEffortModel: string | undefined;
        try {
          bestEffortModel = catalog.resolve(initialModel).id;
        } catch {
          // Omit model if it cannot be resolved cleanly.
        }
        const isEphemeralRun = args.noSession || args.messages;
        const existingSessionFile = !isEphemeralRun
          ? (resolvedResumeFile ??
            (args.continueLast ? latestSavedSession?.file : undefined))
          : undefined;
        const startupTrace = createRunTrace({
          ...(baseEnv.TRACEPARENT !== undefined && {
            traceparent: baseEnv.TRACEPARENT,
          }),
        });
        const endTrace = startupTrace.endRun();
        const baseOutcome: PrintResult = {
          status: "aborted",
          reason: "timeout",
          text: "",
          ...(bestEffortModel !== undefined && { model: bestEffortModel }),
          ...(existingSessionFile !== undefined && {
            sessionFile: existingSessionFile,
          }),
          stats: {
            ...EMPTY_SPENT,
            elapsedMs: Math.max(0, Date.now() - deadline.startedAt),
          },
          error: errMsg,
        };
        if (observerCommands.length > 0) {
          observer.emit({
            type: "run_end",
            ...endTrace,
            ...baseOutcome,
          } satisfies PrintRunEndEvent);
        }
        if (args.emitResult || args.emitEvents) {
          let msgs: readonly AnyMessage[] | undefined;
          if (args.emitMessages) {
            if (seedMessages !== undefined) {
              msgs = stripForStorage(seedMessages);
            } else if (existingSessionFile !== undefined) {
              try {
                msgs = stripForStorage(readTranscript(existingSessionFile));
              } catch {
                msgs = [];
              }
            } else {
              msgs = [];
            }
          }
          const outcome: PrintResult = {
            ...baseOutcome,
            ...(msgs !== undefined && { messages: msgs }),
          };
          const payload = args.emitEvents
            ? `${JSON.stringify({ type: "run_end", ...endTrace, ...outcome } satisfies PrintRunEndEvent)}\n`
            : `${JSON.stringify(outcome, null, 2)}\n`;
          await writeStreamChunk(process.stdout, payload, undefined, true);
        }
        exitCode = EXIT_CODE_TIMEOUT;
      } else {
        const sig = deadline.exitSignal();
        if (sig) {
          exitCode = signalExitCode(sig);
        } else {
          process.stderr.write(
            `Error: ${err instanceof Error ? err.message : String(err)}\n`,
          );
          exitCode = 1;
        }
      }
      activeTools = [];
    }

    if (exitCode === 0) {
      ephemeral =
        args.noSession || args.messages ? createEphemeralSessionFile() : undefined;
      const sessionFile = ephemeral
        ? ephemeral.file
        : resolvedResumeFile
          ? resolvedResumeFile
          : args.continueLast
            ? (latestSavedSession?.file ?? newSessionFile(cwd, xdgPaths))
            : newSessionFile(cwd, xdgPaths);
      if (seedMessages !== undefined) {
        writeFileSync(sessionFile, JSON.stringify(seedMessages, null, 2), "utf8");
      }
      exitCode = await runPrint(
        cwd,
        catalog,
        sessionFile,
        printPrompt,
        initialModel,
        args.autoApprove,
        {
          tools: activeTools,
          ...(configuredFallbacks !== undefined && {
            fallbacks: configuredFallbacks,
          }),
          ...(resolvedSystem !== undefined && { system: resolvedSystem }),
          ...(resolvedAppendSystem !== undefined && {
            appendSystem: resolvedAppendSystem,
          }),
          ...(resolvedSchema !== undefined && {
            shape: resolvedSchema.shape,
            shapeDefaultName: resolvedSchema.defaultName,
          }),
          ...(postTurnCmd !== undefined && { postTurnCmd }),
          quiet: args.quiet,
          ephemeral: ephemeral !== undefined,
          emitMessages: args.emitMessages,
          emitResult: args.emitResult,
          emitEvents: args.emitEvents,
          ...(args.maxTurns !== undefined && { maxTurns: args.maxTurns }),
          ...(args.maxDollars !== undefined && { maxDollars: args.maxDollars }),
          deadline,
          env: baseEnv,
          ...(observerCommands.length > 0 && { observer }),
          ...(observerEnv !== undefined && { observerEnv }),
        },
      );
    }
  } finally {
    deadline.dispose();
    await disposeTools();
    await observer.dispose();
    ephemeral?.cleanup();
  }
  process.exit(exitCode);
}
