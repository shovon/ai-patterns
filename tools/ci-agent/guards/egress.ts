// Uniform egress guard: secret redaction + spill-to-disk output clipping (`Execute -> Execute`).
// Secret scrubbing always runs BEFORE spilling to disk or returning results to the model,
// and exports pure `redactText()` / `redactMessages()` helpers for artifact & comment hygiene.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  isReasoning,
  isText,
  isToolCall,
  textPart,
  type AnyMessage,
  type Part,
  type ToolResult,
} from "@ai-patterns/conversation";
import type { Execute } from "@ai-patterns/agent-loop";

export const DEFAULT_MAX_OUTPUT_CHARS = 12_000;
const MIN_LITERAL_SECRET_LEN = 8;

/** High-confidence built-in secret token patterns. */
export const BUILTIN_SECRET_PATTERNS: readonly RegExp[] = [
  // GitHub tokens (classic PAT, OAuth, app/installation, fine-grained PAT)
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  // Google API keys (Gemini / GCP)
  /\bAIza[0-9A-Za-z_-]{35}\b/g,
  // Anthropic API keys
  /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g,
  // OpenAI API keys
  /\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{20,}\b/g,
  // AWS Access Key IDs
  /\bAKIA[0-9A-Z]{16}\b/g,
  // Bearer tokens in Authorization headers
  /\bBearer\s+[A-Za-z0-9._~+/=-]{20,}\b/g,
  // PEM private key blocks
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
];

export type RedactOptions = {
  /** Exact secret values (e.g. env vars) to scrub; values shorter than 8 chars are ignored. */
  readonly secrets?: readonly (string | undefined)[];
  /** Additional regex patterns to scrub alongside built-ins. */
  readonly patterns?: readonly RegExp[];
  /** Disable built-in token regexes if you only want explicit `secrets`/`patterns`. Default: true. */
  readonly includeBuiltinPatterns?: boolean;
  /** Replacement string. Default: `"[REDACTED]"`. */
  readonly replacement?: string;
};

export type SpillWriter = (
  callId: string,
  redactedText: string,
  partIndex: number,
) => Promise<string> | string;

export type EgressGuardOptions = RedactOptions & {
  /** Maximum characters kept inline per `TextPart`. Default: 12_000. */
  readonly maxChars?: number;
  /** Fraction of `maxChars` kept from the start (rest kept from the tail). Default: 0.4. */
  readonly headRatio?: number;
  /** Directory to spill truncated outputs into (ignored if `writeSpill` is supplied). */
  readonly spillDir?: string;
  /** Custom spill sink returning the path/reference shown in the truncation notice. */
  readonly writeSpill?: SpillWriter;
  /** Optional telemetry hook when output is redacted or clipped. */
  readonly onEvent?: (event: {
    readonly callId: string;
    readonly redacted: boolean;
    readonly clipped: boolean;
    readonly originalChars: number;
    readonly spillPath?: string;
  }) => void;
};

const escapeRegex = (s: string): string =>
  s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const ensureGlobal = (pattern: RegExp): RegExp =>
  pattern.flags.includes("g")
    ? new RegExp(pattern.source, pattern.flags)
    : new RegExp(pattern.source, `${pattern.flags}g`);

/** Pure secret scrubber over plain strings. */
export const redactText = (
  input: string,
  opts: RedactOptions = {},
): string => {
  const replacement = opts.replacement ?? "[REDACTED]";
  let out = input;

  const literals = (opts.secrets ?? [])
    .filter((s): s is string => typeof s === "string" && s.length >= MIN_LITERAL_SECRET_LEN)
    .sort((a, b) => b.length - a.length);

  for (const secret of literals) {
    out = out.replace(new RegExp(escapeRegex(secret), "g"), replacement);
  }

  const patterns: RegExp[] = [];
  if (opts.includeBuiltinPatterns ?? true) {
    patterns.push(...BUILTIN_SECRET_PATTERNS);
  }
  if (opts.patterns) {
    patterns.push(...opts.patterns);
  }

  for (const raw of patterns) {
    out = out.replace(ensureGlobal(raw), replacement);
  }

  return out;
};

const redactUnknown = (value: unknown, opts: RedactOptions): unknown => {
  if (typeof value === "string") return redactText(value, opts);
  if (Array.isArray(value)) return value.map((item) => redactUnknown(item, opts));
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = redactUnknown(v, opts);
    }
    return out;
  }
  return value;
};

const redactPart = <P extends Part>(part: P, opts: RedactOptions): P => {
  if (isText(part) || isReasoning(part)) {
    const scrubbed = redactText(part.text, opts);
    return scrubbed === part.text ? part : ({ ...part, text: scrubbed } as P);
  }
  if (isToolCall(part)) {
    return { ...part, input: redactUnknown(part.input, opts) } as P;
  }
  return part;
};

/** Pure secret scrubber over a full conversation history (for artifact/transcript upload). */
export const redactMessages = (
  messages: readonly AnyMessage[],
  opts: RedactOptions = {},
): AnyMessage[] =>
  messages.map((msg): AnyMessage => {
    if (msg.from === "tool") {
      return {
        ...msg,
        content: msg.content.map((res) => ({
          ...res,
          content: res.content.map((p) => redactPart(p, opts)),
        })),
      };
    }
    if (msg.from === "model") {
      return {
        ...msg,
        content: msg.content.map((p) => redactPart(p, opts)),
      };
    }
    return {
      ...msg,
      content: msg.content.map((p) => redactPart(p, opts)),
    };
  });

const sanitizeFilename = (id: string): string =>
  id.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 80) || "tool";

export const createDiskSpillWriter =
  (spillDir: string): SpillWriter =>
  (callId, redactedText, partIndex) => {
    mkdirSync(spillDir, { recursive: true });
    const suffix = partIndex > 0 ? `-${partIndex}` : "";
    const filePath = join(spillDir, `${sanitizeFilename(callId)}${suffix}.log`);
    writeFileSync(filePath, redactedText, "utf8");
    return filePath;
  };

/** Clips `text` preserving head + tail (tail-weighted for test/compiler diagnostics). */
export const clipText = (
  text: string,
  maxChars = DEFAULT_MAX_OUTPUT_CHARS,
  headRatio = 0.4,
  spillPath?: string,
): string => {
  if (text.length <= maxChars) return text;
  const headLen = Math.max(0, Math.floor(maxChars * headRatio));
  const tailLen = Math.max(0, maxChars - headLen);
  const omitted = text.length - headLen - tailLen;
  const where = spillPath ? `; full redacted output saved to ${spillPath}` : "";
  return `${text.slice(0, headLen)}\n... [truncated ${omitted} chars${where}] ...\n${text.slice(text.length - tailLen)}`;
};

/**
 * `Execute -> Execute` combinator that scrubs secrets from every `ToolResult`
 * and clips oversized text outputs (optionally spilling the redacted full log to disk).
 */
export const withEgressGuard =
  (opts: EgressGuardOptions = {}) =>
  (inner: Execute): Execute => {
    const maxChars = opts.maxChars ?? DEFAULT_MAX_OUTPUT_CHARS;
    const headRatio = opts.headRatio ?? 0.4;
    const writer: SpillWriter | undefined =
      opts.writeSpill ??
      (opts.spillDir ? createDiskSpillWriter(opts.spillDir) : undefined);

    return async function* (calls, signal) {
      for await (const result of inner(calls, signal)) {
        let changed = false;
        const nextContent = await Promise.all(
          result.content.map(async (part, idx) => {
            if (!isText(part)) return part;

            const originalChars = part.text.length;
            const scrubbed = redactText(part.text, opts);
            const redacted = scrubbed !== part.text;
            const clipped = scrubbed.length > maxChars;

            if (!redacted && !clipped) return part;
            changed = true;

            let spillPath: string | undefined;
            if (clipped && writer) {
              spillPath = await writer(result.id, scrubbed, idx);
            }

            const finalText = clipped
              ? clipText(scrubbed, maxChars, headRatio, spillPath)
              : scrubbed;

            opts.onEvent?.({
              callId: result.id,
              redacted,
              clipped,
              originalChars,
              ...(spillPath !== undefined && { spillPath }),
            });

            return { ...part, ...textPart(finalText) };
          }),
        );

        yield changed
          ? ({ ...result, content: nextContent } satisfies ToolResult)
          : result;
      }
    };
  };
