// Live OpenTelemetry (OTel) GenAI instrumentation for `tools/ci-agent`,
// exporting over OTLP HTTP to Braintrust (or any standard OTLP backend).
//
// Zero vendor SDK monkey-patching: wraps `Provider`, `Answer`, and outer
// lifecycle phases directly around `iter.next()` / `iter.return()` and
// `context.with(...)`, and scrubs all captured content via `redactText()`.

import {
  context,
  SpanStatusCode,
  trace,
  type Attributes,
  type Span,
  type Tracer,
} from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { defaultResource, resourceFromAttributes } from "@opentelemetry/resources";
import { BatchSpanProcessor, TracerProvider } from "@opentelemetry/sdk-trace";
import {
  isEnd,
  isReasoning,
  isText,
  isToolCall,
  type AnyMessage,
  type Part,
  type Request,
  type Takes,
  type TextPart,
  type ToolResult,
} from "@ai-patterns/conversation";
import type { Answer } from "@ai-patterns/agent-loop";
import { redactText, type RedactOptions } from "./guards/egress.ts";

export const DEFAULT_BRAINTRUST_OTLP_URL =
  "https://api.braintrust.dev/otel/v1/traces";
export const DEFAULT_BRAINTRUST_PROJECT_NAME = "ai-patterns-ci-agent";
export const DEFAULT_SERVICE_NAME = "ai-patterns-ci-agent";
export const TRACER_NAME = "ai-patterns.ci-agent";

export type ResolvedOtelConfig =
  | { readonly enabled: false }
  | {
      readonly enabled: true;
      readonly url: string;
      readonly headers: Readonly<Record<string, string>>;
      readonly backend: "braintrust" | "otlp";
      readonly parent?: string;
    };

export const parseOtlpHeaders = (
  raw: string | undefined,
): Record<string, string> => {
  if (!raw) return {};
  const headers: Record<string, string> = {};
  for (const pair of raw.split(",")) {
    const eq = pair.indexOf("=");
    if (eq <= 0) continue;
    const key = pair.slice(0, eq).trim();
    const value = pair.slice(eq + 1).trim();
    if (!key || !value) continue;
    try {
      headers[key] = decodeURIComponent(value);
    } catch {
      headers[key] = value;
    }
  }
  return headers;
};

/**
 * Resolves OTLP export configuration from environment variables.
 * - Explicit `OTEL_EXPORTER_OTLP_ENDPOINT` (+ optional `OTEL_EXPORTER_OTLP_HEADERS`)
 *   takes precedence for generic OTLP backends.
 * - Otherwise, when `BRAINTRUST_API_KEY` is set, configures live OTLP HTTP export
 *   to Braintrust (`https://api.braintrust.dev/otel/v1/traces`) with `x-bt-parent`
 *   derived from `BRAINTRUST_PARENT`, `BRAINTRUST_PROJECT_ID`, or `BRAINTRUST_PROJECT_NAME`
 *   (default: `project_name:ai-patterns-ci-agent`).
 */
export const resolveOtelConfig = (
  env: NodeJS.ProcessEnv = process.env,
): ResolvedOtelConfig => {
  const explicitEndpoint = env.OTEL_EXPORTER_OTLP_ENDPOINT?.trim();
  if (explicitEndpoint) {
    const url = explicitEndpoint.endsWith("/v1/traces")
      ? explicitEndpoint
      : `${explicitEndpoint.replace(/\/+$/, "")}/v1/traces`;
    return {
      enabled: true,
      url,
      headers: parseOtlpHeaders(env.OTEL_EXPORTER_OTLP_HEADERS),
      backend: "otlp",
    };
  }

  const btKey = env.BRAINTRUST_API_KEY?.trim();
  if (btKey) {
    const parent =
      env.BRAINTRUST_PARENT?.trim() ||
      (env.BRAINTRUST_PROJECT_ID?.trim()
        ? `project_id:${env.BRAINTRUST_PROJECT_ID.trim()}`
        : `project_name:${env.BRAINTRUST_PROJECT_NAME?.trim() || DEFAULT_BRAINTRUST_PROJECT_NAME}`);
    return {
      enabled: true,
      url: DEFAULT_BRAINTRUST_OTLP_URL,
      headers: {
        Authorization: `Bearer ${btKey}`,
        "x-bt-parent": parent,
      },
      backend: "braintrust",
      parent,
    };
  }

  return { enabled: false };
};

export type OtelHandle = {
  readonly enabled: boolean;
  readonly backend?: "braintrust" | "otlp";
  readonly endpoint?: string;
  readonly parent?: string;
  readonly tracer: Tracer;
  readonly flush: (timeoutMs?: number) => Promise<void>;
  readonly shutdown: (timeoutMs?: number) => Promise<void>;
};

export type StartOtelOptions = {
  readonly env?: NodeJS.ProcessEnv;
  readonly serviceName?: string;
  readonly scheduledDelayMillis?: number;
  readonly exportTimeoutMillis?: number;
  readonly resourceAttributes?: Attributes;
};

const withTimeout = async (
  work: Promise<unknown>,
  timeoutMs: number,
  label: string,
): Promise<void> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`${label} timed out after ${timeoutMs}ms`)),
          timeoutMs,
        );
        timer.unref();
      }),
    ]);
  } catch (err) {
    process.stderr.write(
      `[ci-agent:otel] warning: ${label} failed (${err instanceof Error ? err.message : String(err)})\n`,
    );
  } finally {
    if (timer) clearTimeout(timer);
  }
};

let activeHandle: OtelHandle | undefined;

/**
 * Bootstraps live OpenTelemetry OTLP trace export once per process.
 * No-ops cleanly when neither `OTEL_EXPORTER_OTLP_ENDPOINT` nor `BRAINTRUST_API_KEY` is set.
 */
export function startOtel(options: StartOtelOptions = {}): OtelHandle {
  if (activeHandle) return activeHandle;

  const cfg = resolveOtelConfig(options.env ?? process.env);
  if (!cfg.enabled) {
    activeHandle = {
      enabled: false,
      tracer: trace.getTracer(TRACER_NAME),
      flush: async () => {},
      shutdown: async () => {},
    };
    return activeHandle;
  }

  const contextManager = new AsyncLocalStorageContextManager().enable();
  context.setGlobalContextManager(contextManager);

  const exporter = new OTLPTraceExporter({
    url: cfg.url,
    headers: { ...cfg.headers },
    timeoutMillis: options.exportTimeoutMillis ?? 10_000,
  });

  const processor = new BatchSpanProcessor({
    exporter,
    // Short batch delay so spans stream live into Braintrust during multi-minute CI runs.
    scheduledDelayMillis: options.scheduledDelayMillis ?? 1_000,
    exportTimeoutMillis: options.exportTimeoutMillis ?? 10_000,
  });

  const provider = new TracerProvider({
    resource: defaultResource().merge(
      resourceFromAttributes({
        "service.name": options.serviceName ?? DEFAULT_SERVICE_NAME,
        ...options.resourceAttributes,
      }),
    ),
    spanProcessors: [processor],
  });
  trace.setGlobalTracerProvider(provider);

  const tracer = provider.getTracer(TRACER_NAME);
  let shutDown = false;

  activeHandle = {
    enabled: true,
    backend: cfg.backend,
    endpoint: cfg.url,
    ...(cfg.parent !== undefined && { parent: cfg.parent }),
    tracer,
    flush: (timeoutMs = 5_000) =>
      withTimeout(provider.forceFlush({ timeoutMillis: timeoutMs }), timeoutMs, "flush"),
    shutdown: async (timeoutMs = 5_000) => {
      if (shutDown) return;
      shutDown = true;
      await withTimeout(provider.shutdown(), timeoutMs, "shutdown");
      contextManager.disable();
    },
  };
  return activeHandle;
}

// ── Redacted content serialization for Braintrust / OTel GenAI UIs ──────────

export const captureContentEnabled = (
  env: NodeJS.ProcessEnv = process.env,
): boolean => env.OTEL_CAPTURE_CONTENT !== "false";

const truncate = (value: string, max = 16_000): string =>
  value.length > max ? `${value.slice(0, max)}…` : value;

const scrubAndTruncate = (
  value: string,
  redactOpts: RedactOptions | undefined,
  max = 16_000,
): string => truncate(redactText(value, redactOpts), max);

export function summarizeRequestInput(
  request: unknown,
  redactOpts?: RedactOptions,
): string | undefined {
  if (!request || typeof request !== "object") return undefined;
  const req = request as Partial<Request<AnyMessage>>;
  if (!Array.isArray(req.messages)) return undefined;

  const messages: { role: string; content: string }[] = [];
  if (Array.isArray(req.system) && req.system.length > 0) {
    const sysText = req.system
      .filter(isText)
      .map((p) => p.text)
      .join("\n")
      .trim();
    if (sysText) {
      messages.push({
        role: "system",
        content: scrubAndTruncate(sysText, redactOpts, 4_000),
      });
    }
  }

  for (const m of req.messages) {
    if (m.from === "user" || m.from === "model") {
      const parts: string[] = [];
      for (const p of m.content) {
        if (isText(p)) {
          parts.push(p.text);
        } else if (isToolCall(p)) {
          parts.push(`[tool_call ${p.name}(${JSON.stringify(p.input)})]`);
        }
      }
      const joined = parts.join("\n").trim();
      if (joined) {
        messages.push({
          role: m.from === "model" ? "assistant" : "user",
          content: scrubAndTruncate(joined, redactOpts, 6_000),
        });
      }
    } else if (m.from === "tool") {
      const summary = (m.content as readonly ToolResult[])
        .map((r) => {
          const body = r.content
            .filter((p): p is TextPart => isText(p))
            .map((p) => p.text)
            .join("\n");
          return `[tool_result ${r.id}${r.error ? " ERROR" : ""}] ${scrubAndTruncate(body, redactOpts, 2_500)}`;
        })
        .join("\n");
      if (summary) messages.push({ role: "tool", content: summary });
    }
  }

  return messages.length > 0
    ? scrubAndTruncate(JSON.stringify(messages), redactOpts, 24_000)
    : undefined;
}

// ── Provider, Answer & Phase OTel Wrappers ──────────────────────────────────

export type OtelSpanOptions = {
  readonly attributes?: Attributes;
  readonly kind?: "llm" | "agent" | "task";
  readonly tracer?: Tracer;
  readonly redactOpts?: RedactOptions;
  readonly captureContent?: boolean;
};

/**
 * Wraps any `@ai-patterns/conversation` `Provider` (leaf LLM or composite agent)
 * in an OpenTelemetry span with GenAI + Braintrust attributes.
 * Keeps `context.active()` bound across lazy `iter.next()` and `iter.return()`.
 */
export const withOtelSpan = <R, Out extends Part>(
  name: string,
  provider: Takes<R, Out>,
  options: OtelSpanOptions = {},
): Takes<R, Out> => {
  const tracer = options.tracer ?? trace.getTracer(TRACER_NAME);
  const spanKind = options.kind ?? "agent";
  const capture = options.captureContent ?? captureContentEnabled();
  const redactOpts = options.redactOpts;

  return async function* (request) {
    const baseAttrs: Attributes = {
      ...(spanKind === "llm"
        ? { "gen_ai.operation.name": "chat" }
        : { "gen_ai.operation.name": "invoke_agent" }),
      "braintrust.span_attributes": JSON.stringify({
        type: spanKind === "llm" ? "llm" : "task",
      }),
      ...options.attributes,
    };

    const span = tracer.startSpan(name, { attributes: baseAttrs });
    const ctx = trace.setSpan(context.active(), span);

    if (capture) {
      const inputJson = summarizeRequestInput(request, redactOpts);
      if (inputJson) {
        span.setAttribute(
          spanKind === "llm" ? "gen_ai.input.messages" : "braintrust.input_json",
          inputJson,
        );
      }
    }

    const iter = context.with(ctx, () =>
      provider(request)[Symbol.asyncIterator](),
    );
    const startedAt = Date.now();
    let sawFirstChunk = false;
    let textOut = "";
    let reasoningOut = "";
    const toolCallsOut: { id: string; name: string; input: unknown }[] = [];

    try {
      for (;;) {
        const step = await context.with(ctx, () => iter.next());
        if (step.done) break;

        if (!sawFirstChunk) {
          sawFirstChunk = true;
          span.setAttribute("gen_ai.client.ttft_ms", Date.now() - startedAt);
        }

        const chunk = step.value;
        if (isText(chunk)) {
          textOut += chunk.text;
        } else if (isReasoning(chunk)) {
          reasoningOut += chunk.text;
        } else if (isToolCall(chunk)) {
          toolCallsOut.push({
            id: chunk.id,
            name: chunk.name,
            input: chunk.input,
          });
        } else if (isEnd(chunk)) {
          span.setAttribute("gen_ai.response.finish_reasons", [chunk.reason]);
          if (chunk.model) span.setAttribute("gen_ai.response.model", chunk.model);
          if (chunk.id) span.setAttribute("gen_ai.response.id", chunk.id);
          if (chunk.usage) {
            span.setAttributes({
              "gen_ai.usage.input_tokens": chunk.usage.input,
              "gen_ai.usage.output_tokens": chunk.usage.output,
              ...(chunk.usage.cacheRead
                ? { "gen_ai.usage.cache_read.input_tokens": chunk.usage.cacheRead }
                : {}),
              ...(chunk.usage.cacheWrite
                ? {
                    "gen_ai.usage.cache_creation.input_tokens":
                      chunk.usage.cacheWrite,
                  }
                : {}),
              ...(chunk.usage.reasoning
                ? {
                    "gen_ai.usage.reasoning.output_tokens":
                      chunk.usage.reasoning,
                  }
                : {}),
            });
          }
        }
        yield chunk;
      }

      if (capture) {
        if (spanKind === "llm") {
          const outMsg: Record<string, unknown> = {
            role: "assistant",
            content: scrubAndTruncate(textOut, redactOpts, 16_000),
          };
          if (toolCallsOut.length > 0) {
            outMsg.tool_calls = JSON.parse(
              redactText(JSON.stringify(toolCallsOut), redactOpts),
            );
          }
          if (reasoningOut) {
            outMsg.reasoning = scrubAndTruncate(reasoningOut, redactOpts, 4_000);
          }
          span.setAttribute("gen_ai.output.messages", JSON.stringify([outMsg]));
        } else if (textOut) {
          span.setAttribute(
            "braintrust.output_json",
            JSON.stringify({ text: scrubAndTruncate(textOut, redactOpts, 16_000) }),
          );
        }
      }
      span.setStatus({ code: SpanStatusCode.OK });
    } catch (err) {
      const safeMessage = redactText(
        err instanceof Error ? err.message : String(err),
        redactOpts,
      );
      span.recordException(new Error(safeMessage));
      span.setStatus({
        code: SpanStatusCode.ERROR,
        message: safeMessage,
      });
      throw err;
    } finally {
      try {
        await context.with(ctx, () => iter.return?.());
      } finally {
        span.end();
      }
    }
  };
};

export type OtelAnswerOptions = {
  readonly tracer?: Tracer;
  readonly redactOpts?: RedactOptions;
  readonly captureContent?: boolean;
};

/**
 * Wraps an `@ai-patterns/agent-loop` `Answer` callback so every tool execution
 * emits an `execute_tool <name>` child span under the active OTel parent context.
 */
export const withOtelAnswer = (
  inner: Answer,
  options: OtelAnswerOptions = {},
): Answer => {
  const tracer = options.tracer ?? trace.getTracer(TRACER_NAME);
  const capture = options.captureContent ?? captureContentEnabled();
  const redactOpts = options.redactOpts;

  return async (call, signal) =>
    tracer.startActiveSpan(
      `execute_tool ${call.name}`,
      {
        attributes: {
          "gen_ai.operation.name": "execute_tool",
          "gen_ai.tool.name": call.name,
          "gen_ai.tool.call.id": call.id,
          "braintrust.span_attributes": JSON.stringify({ type: "tool" }),
          ...(capture
            ? {
                "gen_ai.tool.call.arguments": scrubAndTruncate(
                  JSON.stringify(call.input ?? {}),
                  redactOpts,
                  4_000,
                ),
                "braintrust.input_json": scrubAndTruncate(
                  JSON.stringify(call.input ?? {}),
                  redactOpts,
                  4_000,
                ),
              }
            : {}),
        },
      },
      async (span) => {
        try {
          const res = await inner(call, signal);
          if (res === null) {
            span.end();
            return null;
          }
          if (capture) {
            const outText = res.content
              .filter(isText)
              .map((p) => p.text)
              .join("\n");
            const safeOut = scrubAndTruncate(outText, redactOpts, 6_000);
            span.setAttribute("gen_ai.tool.call.result", safeOut);
            span.setAttribute(
              "braintrust.output_json",
              JSON.stringify({
                error: Boolean(res.error),
                result: safeOut,
              }),
            );
          }
          if (res.error) {
            span.setStatus({
              code: SpanStatusCode.ERROR,
              message: "Tool returned error",
            });
          } else {
            span.setStatus({ code: SpanStatusCode.OK });
          }
          span.end();
          return res;
        } catch (err) {
          const safeMessage = redactText(
            err instanceof Error ? err.message : String(err),
            redactOpts,
          );
          span.recordException(new Error(safeMessage));
          span.setStatus({
            code: SpanStatusCode.ERROR,
            message: safeMessage,
          });
          span.end();
          throw err;
        }
      },
    );
};

export type OtelPhaseOptions = {
  readonly tracer?: Tracer;
  readonly attributes?: Attributes;
  readonly spanType?: "task" | "tool";
  readonly input?: unknown;
  readonly redactOpts?: RedactOptions;
  readonly captureContent?: boolean;
};

/**
 * Runs an async phase (such as an outer CI run or the deterministic verification gate)
 * inside an active OTel span with Braintrust metadata and automatic error recording.
 */
export const runInOtelSpan = async <T>(
  name: string,
  fn: (span: Span) => Promise<T>,
  options: OtelPhaseOptions = {},
): Promise<T> => {
  const tracer = options.tracer ?? trace.getTracer(TRACER_NAME);
  const capture = options.captureContent ?? captureContentEnabled();
  const redactOpts = options.redactOpts;

  const attrs: Attributes = {
    "braintrust.span_attributes": JSON.stringify({
      type: options.spanType ?? "task",
    }),
    ...options.attributes,
  };
  if (capture && options.input !== undefined) {
    attrs["braintrust.input_json"] = scrubAndTruncate(
      JSON.stringify(options.input),
      redactOpts,
      8_000,
    );
  }

  return tracer.startActiveSpan(name, { attributes: attrs }, async (span) => {
    try {
      return await fn(span);
    } catch (err) {
      const safeMessage = redactText(
        err instanceof Error ? err.message : String(err),
        redactOpts,
      );
      span.recordException(new Error(safeMessage));
      span.setStatus({
        code: SpanStatusCode.ERROR,
        message: safeMessage,
      });
      throw err;
    } finally {
      span.end();
    }
  });
};

export const setRedactedOutput = (
  span: Span,
  output: unknown,
  redactOpts?: RedactOptions,
  capture = captureContentEnabled(),
): void => {
  if (!capture) return;
  span.setAttribute(
    "braintrust.output_json",
    scrubAndTruncate(JSON.stringify(output), redactOpts, 12_000),
  );
};
