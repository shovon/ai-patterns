// No runtime dependencies beyond `@ai-patterns/conversation` (no `ai` or `@ai-sdk/*`).
// Everything here uses plain values, functions, and Web Standard Fetch APIs
// (`Request`, `Response`, `ReadableStream`, `AbortController`, `TextEncoder`).

import {
  isEnd,
  isNative,
  isReasoning,
  isSource,
  isText,
  isToolCall,
  isToolInput,
  isToolResult,
  textPart,
  type End,
  type FilePart,
  type ModelMessage,
  type NativePart,
  type Part,
  type PortableMessage,
  type Reason,
  type ReasoningPart,
  type Request as ConversationRequest,
  type SourcePart,
  type Takes,
  type TextPart,
  type ToolCall,
  type ToolResult,
  type Usage,
} from "@ai-patterns/conversation";

// ── Wire headers & types (Vercel AI SDK UI Message Stream Protocol v1) ──────

/** Standard HTTP headers required by Vercel AI SDK `useChat` (`x-vercel-ai-ui-message-stream: v1`). */
export const UI_MESSAGE_STREAM_HEADERS = {
  "content-type": "text/event-stream; charset=utf-8",
  "cache-control": "no-cache",
  connection: "keep-alive",
  "x-vercel-ai-ui-message-stream": "v1",
  "x-accel-buffering": "no",
} as const;

export type UIFinishReason =
  | "stop"
  | "length"
  | "content-filter"
  | "tool-calls"
  | "error"
  | "interrupted"
  | "other";

export type UIMessageChunk =
  | { type: "start"; messageId?: string; messageMetadata?: unknown }
  | { type: "start-step" }
  | { type: "finish-step" }
  | {
      type: "finish";
      finishReason?: UIFinishReason;
      messageMetadata?: unknown;
    }
  | { type: "text-start"; id: string }
  | { type: "text-delta"; id: string; delta: string }
  | { type: "text-end"; id: string }
  | { type: "reasoning-start"; id: string }
  | { type: "reasoning-delta"; id: string; delta: string }
  | { type: "reasoning-end"; id: string }
  | { type: "tool-input-start"; toolCallId: string; toolName: string }
  | { type: "tool-input-delta"; toolCallId: string; inputTextDelta: string }
  | {
      type: "tool-input-available";
      toolCallId: string;
      toolName: string;
      input: unknown;
    }
  | { type: "tool-output-available"; toolCallId: string; output: unknown }
  | { type: "tool-output-error"; toolCallId: string; errorText: string }
  | { type: "source-url"; sourceId: string; url: string; title?: string }
  | {
      type: "source-document";
      sourceId: string;
      mediaType: string;
      title: string;
      filename?: string;
    }
  | { type: "file"; url: string; mediaType: string }
  | { type: `data-${string}`; id?: string; data: unknown; transient?: boolean }
  | { type: "error"; errorText: string }
  | { type: "abort"; reason?: string }
  | { type: "message-metadata"; messageMetadata: unknown };

export type UIMessageInput = {
  id?: string;
  role: "system" | "user" | "assistant";
  content?: string;
  parts?: readonly Record<string, unknown>[];
  metadata?: unknown;
};

// ── Endpoint types ──────────────────────────────────────────────────────────

/** A `@ai-patterns/conversation` request decoded from a `useChat` POST body. */
export type VercelUiEndpointRequest = ConversationRequest<PortableMessage> & {
  settings: Record<string, unknown>;
};

/** Result of decoding a `useChat` POST JSON body. */
export type DecodedVercelUiRequest = {
  request: VercelUiEndpointRequest;
  id?: string;
  trigger?: string;
  messageId?: string;
};

export type FromUIMessagesOptions = {
  /**
   * Whether to restore `{ type: "data-native", data: { provider, value } }`
   * parts back into `NativePart` entries. Defaults to `true`.
   */
  restoreNative?: boolean;
};

export type EncodeOptions = {
  /** Custom assistant message id generator for the `start` chunk. Defaults to `msg_<24 hex chars>`. */
  messageId?: () => string;
  /** Optional metadata attached to the `start` chunk. */
  startMetadata?: unknown;
  /** Optional callback producing metadata attached to the `finish` chunk (e.g. usage/model). */
  messageMetadata?: (context: {
    end: End;
    usage?: Usage;
  }) => unknown;
  /** Custom formatter for `ToolResult` payloads emitted in `tool-output-available`. */
  formatToolOutput?: (result: ToolResult) => unknown;
  /**
   * Emit `NativePart` values as `{ type: "data-native", data: { provider, value } }`
   * chunks. Defaults to `false`.
   */
  includeNative?: boolean;
  /**
   * Emit `@ai-patterns/observer` `Work` parts (`{ type: "work", by, part }`) as
   * `{ type: "data-work", data: { by, part } }` chunks. Defaults to `true`.
   */
  includeWork?: boolean;
  /** Optional escape hatch to map any part (including custom part types) into UIMessageChunk(s). */
  mapPart?: (part: Part) => UIMessageChunk | readonly UIMessageChunk[] | undefined;
};

export type ErrorMapping = {
  status: number;
  message: string;
};

export type VercelUiEndpointOptions = EncodeOptions & {
  /** Whether to restore `data-native` parts from inbound `UIMessage[]`. Defaults to `true`. */
  restoreNative?: boolean;
  /** Extra HTTP headers merged onto the SSE response. */
  headers?: Record<string, string>;
  /** Optional hook to map provider errors to custom HTTP status and message. */
  onError?: (error: unknown) => ErrorMapping | undefined;
};

/** Standard Web Fetch handler signature (`(request: Request) => Promise<Response>`). */
export type FetchHandler = (request: Request) => Promise<Response>;

/** Error carrying an HTTP status code for invalid `useChat` requests. */
export class VercelUiEndpointError extends Error {
  readonly status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.name = "VercelUiEndpointError";
    this.status = status;
  }
}

// ── Small helpers ───────────────────────────────────────────────────────────

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const randomHex = (): string => crypto.randomUUID().replaceAll("-", "").slice(0, 24);
const defaultMessageId = (): string => `msg_${randomHex()}`;

function badRequest(message: string): never {
  throw new VercelUiEndpointError(message, 400);
}

const errorMessage = (error: unknown): string => {
  if (error instanceof Error && error.message !== "") return error.message;
  if (isRecord(error) && typeof error.message === "string" && error.message !== "")
    return error.message;
  return "Internal server error";
};

const mapError = (
  error: unknown,
  onError?: (error: unknown) => ErrorMapping | undefined,
): ErrorMapping => {
  if (onError) {
    const mapped = onError(error);
    if (mapped) return mapped;
  }
  if (error instanceof VercelUiEndpointError) {
    return { status: error.status, message: error.message };
  }
  if (
    isRecord(error) &&
    typeof error.status === "number" &&
    Number.isInteger(error.status) &&
    error.status >= 400 &&
    error.status <= 599
  ) {
    return { status: error.status, message: errorMessage(error) };
  }
  return { status: 500, message: errorMessage(error) };
};

const parseDataUrl = (
  value: string,
): { mediaType: string; data: string } | undefined => {
  const match = /^data:([^;,]+);base64,([\s\S]*)$/i.exec(value);
  if (!match) return undefined;
  return { mediaType: match[1]!, data: match[2]! };
};

const filePartToUrl = (part: FilePart): string =>
  "url" in part ? part.url : `data:${part.mediaType};base64,${part.data}`;

const decodeFileUIPart = (part: Record<string, unknown>): FilePart => {
  if (typeof part.url !== "string" || part.url === "")
    badRequest("file UI part requires a non-empty string url");
  const parsed = parseDataUrl(part.url);
  if (parsed) {
    return {
      type: "file",
      mediaType:
        typeof part.mediaType === "string" && part.mediaType !== ""
          ? part.mediaType
          : parsed.mediaType,
      data: parsed.data,
    };
  }
  return {
    type: "file",
    mediaType:
      typeof part.mediaType === "string" && part.mediaType !== ""
        ? part.mediaType
        : "application/octet-stream",
    url: part.url,
  };
};

const outputToResultParts = (output: unknown): (TextPart | FilePart)[] => {
  if (typeof output === "string") return [textPart(output)];
  if (Array.isArray(output)) {
    const allStructured = output.every(
      (item) =>
        isRecord(item) && (item.type === "text" || item.type === "file"),
    );
    if (allStructured) {
      const parts: (TextPart | FilePart)[] = [];
      for (const item of output) {
        const rec = item as Record<string, unknown>;
        if (rec.type === "text" && typeof rec.text === "string") {
          parts.push(textPart(rec.text));
        } else if (rec.type === "file" && typeof rec.url === "string") {
          parts.push(decodeFileUIPart(rec));
        }
      }
      return parts;
    }
  }
  if (output === undefined) return [];
  return [textPart(JSON.stringify(output))];
};

const isToolUIPart = (
  part: Record<string, unknown>,
): { toolName: string; toolCallId: string } | undefined => {
  if (typeof part.toolCallId !== "string" || part.toolCallId === "")
    return undefined;
  if (part.type === "dynamic-tool" && typeof part.toolName === "string" && part.toolName !== "") {
    return { toolName: part.toolName, toolCallId: part.toolCallId };
  }
  if (typeof part.type === "string" && part.type.startsWith("tool-") && part.type.length > 5) {
    return { toolName: part.type.slice(5), toolCallId: part.toolCallId };
  }
  return undefined;
};

// ── Inbound decoding: Vercel UIMessage[] -> Conversation history ────────────

/**
 * Converts Vercel AI SDK `UIMessage[]` into `@ai-patterns/conversation`
 * `system` and `messages` arrays.
 *
 * Multi-step assistant `UIMessage`s (containing `step-start` and tool parts
 * with outputs) expand into alternating `ModelMessage` and `ToolMessage` turns.
 *
 * Note: `UIMessage[]` is a UI representation and does not retain vendor-native
 * blocks (`NativePart`s such as Anthropic thinking signatures or OpenAI
 * encrypted reasoning) unless carried via `data-native` parts or kept in a
 * server-owned canonical `@ai-patterns/conversation` history.
 */
export const fromUIMessages = (
  uiMessages: readonly unknown[],
  options: FromUIMessagesOptions = {},
): { system?: TextPart[]; messages: PortableMessage[] } => {
  const restoreNative = options.restoreNative ?? true;
  const systemParts: TextPart[] = [];
  const messages: PortableMessage[] = [];

  for (const raw of uiMessages) {
    if (!isRecord(raw) || typeof raw.role !== "string")
      badRequest("each UIMessage must be an object with a string role");

    const parts = Array.isArray(raw.parts)
      ? raw.parts
      : typeof raw.content === "string"
        ? [{ type: "text", text: raw.content }]
        : [];

    if (raw.role === "system") {
      const texts: TextPart[] = [];
      for (const part of parts) {
        if (isRecord(part) && part.type === "text" && typeof part.text === "string" && part.text !== "") {
          texts.push(textPart(part.text));
        }
      }
      if (texts.length > 0) {
        if (systemParts.length > 0) systemParts.push(textPart("\n\n"));
        systemParts.push(...texts);
      }
      continue;
    }

    if (raw.role === "user") {
      const content: (TextPart | FilePart)[] = [];
      for (const part of parts) {
        if (!isRecord(part) || typeof part.type !== "string")
          badRequest("each UIMessage part must be an object with a string type");
        if (part.type === "text" && typeof part.text === "string") {
          content.push(textPart(part.text));
        } else if (part.type === "file") {
          content.push(decodeFileUIPart(part));
        }
      }
      if (content.length > 0) {
        messages.push({ from: "user", content });
      }
      continue;
    }

    if (raw.role === "assistant") {
      let stepModelParts: (
        | TextPart
        | FilePart
        | SourcePart
        | ReasoningPart
        | ToolCall
        | NativePart
      )[] = [];
      let stepToolResults: ToolResult[] = [];

      const flushStep = () => {
        if (stepModelParts.length > 0) {
          const turn: ModelMessage<
            TextPart | FilePart | SourcePart | ReasoningPart | ToolCall | NativePart
          > = { from: "model", content: stepModelParts };
          messages.push(turn);
          stepModelParts = [];
        }
        if (stepToolResults.length > 0) {
          messages.push({ from: "tool", content: stepToolResults });
          stepToolResults = [];
        }
      };

      for (const part of parts) {
        if (!isRecord(part) || typeof part.type !== "string")
          badRequest("each UIMessage part must be an object with a string type");

        if (part.type === "step-start") {
          flushStep();
          continue;
        }
        if (part.type === "text" && typeof part.text === "string") {
          if (stepToolResults.length > 0) flushStep();
          stepModelParts.push(textPart(part.text));
          continue;
        }
        if (part.type === "reasoning" && typeof part.text === "string") {
          if (stepToolResults.length > 0) flushStep();
          stepModelParts.push({ type: "reasoning", text: part.text });
          continue;
        }
        if (part.type === "file") {
          if (stepToolResults.length > 0) flushStep();
          stepModelParts.push(decodeFileUIPart(part));
          continue;
        }
        if (part.type === "source-url" && typeof part.url === "string") {
          if (stepToolResults.length > 0) flushStep();
          stepModelParts.push({
            type: "source",
            url: part.url,
            ...(typeof part.title === "string" && { title: part.title }),
          });
          continue;
        }
        if (part.type === "source-document" && typeof part.title === "string") {
          if (stepToolResults.length > 0) flushStep();
          stepModelParts.push({
            type: "source",
            title: part.title,
          });
          continue;
        }
        if (
          restoreNative &&
          part.type === "data-native" &&
          isRecord(part.data) &&
          typeof part.data.provider === "string"
        ) {
          if (stepToolResults.length > 0) flushStep();
          stepModelParts.push({
            type: "native",
            provider: part.data.provider,
            value: part.data.value,
          });
          continue;
        }

        const toolInfo = isToolUIPart(part);
        if (toolInfo) {
          // Only include tool calls whose input is ready (skip incomplete streaming state).
          if (part.state === "input-streaming") continue;
          stepModelParts.push({
            type: "tool_call",
            id: toolInfo.toolCallId,
            name: toolInfo.toolName,
            input: part.input ?? {},
          });
          if (part.state === "output-available") {
            stepToolResults.push({
              type: "tool_result",
              id: toolInfo.toolCallId,
              content: outputToResultParts(part.output),
            });
          } else if (part.state === "output-error") {
            stepToolResults.push({
              type: "tool_result",
              id: toolInfo.toolCallId,
              content: [
                textPart(
                  typeof part.errorText === "string"
                    ? part.errorText
                    : "Tool execution error",
                ),
              ],
              error: true,
            });
          }
          continue;
        }
      }
      flushStep();
      continue;
    }

    badRequest(`unsupported UIMessage role "${raw.role}"`);
  }

  return {
    ...(systemParts.length > 0 && { system: systemParts }),
    messages,
  };
};

/**
 * Decodes a Vercel AI SDK `useChat` (`DefaultChatTransport`) POST JSON body
 * (`{ id?, messages, trigger?, messageId?, ... }`) into a
 * `@ai-patterns/conversation` request.
 *
 * Extra fields sent via `DefaultChatTransport`'s `body` option are forwarded
 * in `request.settings`.
 */
export const decode = (
  body: unknown,
  options: FromUIMessagesOptions = {},
): DecodedVercelUiRequest => {
  if (!isRecord(body)) badRequest("request body must be a JSON object");

  const { id, messages: rawMessages, trigger, messageId, ...rest } = body;

  if (!Array.isArray(rawMessages) || rawMessages.length === 0)
    badRequest("messages must be a non-empty array");

  const converted = fromUIMessages(rawMessages, options);
  if (converted.messages.length === 0)
    badRequest("messages must contain at least one non-system message");

  return {
    request: {
      ...(converted.system !== undefined && { system: converted.system }),
      messages: converted.messages,
      settings: rest,
    },
    ...(typeof id === "string" && { id }),
    ...(typeof trigger === "string" && { trigger }),
    ...(typeof messageId === "string" && { messageId }),
  };
};

// ── Outbound encoding: Conversation stream -> UIMessageChunk stream ─────────

const addUsage = (
  first: Usage | undefined,
  second: Usage | undefined,
): Usage | undefined => {
  if (!first) return second;
  if (!second) return first;
  const reasoning =
    first.reasoning !== undefined || second.reasoning !== undefined
      ? (first.reasoning ?? 0) + (second.reasoning ?? 0)
      : undefined;
  return {
    input: first.input + second.input,
    output: first.output + second.output,
    cacheRead: (first.cacheRead ?? 0) + (second.cacheRead ?? 0),
    cacheWrite: (first.cacheWrite ?? 0) + (second.cacheWrite ?? 0),
    ...(reasoning !== undefined && { reasoning }),
  };
};

const toFinishReason = (
  reason: Reason,
  hasPendingToolCall: boolean,
): UIFinishReason => {
  switch (reason) {
    case "stop":
      return hasPendingToolCall ? "tool-calls" : "stop";
    case "length":
      return "length";
    case "refusal":
      return "content-filter";
    case "pause":
    case "unknown":
      return "other";
  }
};

const defaultToolOutput = (result: ToolResult): unknown => {
  if (result.content.length === 0) return "";
  if (result.content.every(isText)) {
    return result.content.map((p) => p.text).join("");
  }
  return result.content.map((part) =>
    part.type === "text"
      ? { type: "text", text: part.text }
      : { type: "file", mediaType: part.mediaType, url: filePartToUrl(part) },
  );
};

const toolErrorText = (result: ToolResult): string => {
  const joined = result.content
    .filter(isText)
    .map((p) => p.text)
    .join("");
  return joined !== "" ? joined : "Tool execution failed";
};

const isWorkPart = (part: Part): part is Part & { type: "work"; by: string; part: Part } =>
  part.type === "work" &&
  "by" in part &&
  typeof part.by === "string" &&
  "part" in part &&
  isRecord(part.part);

/**
 * Translates any `@ai-patterns/conversation` stream (single-turn `Provider` or
 * multi-turn `@ai-patterns/agent`) into Vercel AI SDK UI Message Stream v1
 * chunks (`UIMessageChunk`).
 *
 * Enforces strict `*-start` → `*-delta` → `*-end` sequencing required by
 * `useChat` and `readUIMessageStream`. Multi-turn agent streams map naturally
 * into sequential `start-step` … `finish-step` blocks with inline
 * `tool-input-*` and `tool-output-*` chunks.
 */
export const encodeChunks = async function* <Out extends Part>(
  stream: AsyncIterable<Out | ToolResult | End>,
  options: EncodeOptions = {},
): AsyncIterable<UIMessageChunk> {
  const makeMessageId = options.messageId ?? defaultMessageId;
  const formatToolOutput = options.formatToolOutput ?? defaultToolOutput;
  const includeNative = options.includeNative ?? false;
  const includeWork = options.includeWork ?? true;

  let started = false;
  let stepOpen = false;
  let stepEnded = false;
  let partCounter = 0;
  let sourceCounter = 0;

  let openTextId: string | undefined;
  let openReasoningId: string | undefined;
  const startedToolInputs = new Set<string>();
  const pendingToolCalls = new Set<string>();

  let lastEnd: End | undefined;
  let totalTurnUsage: Usage | undefined;

  const ensureStarted = function* (): Generator<UIMessageChunk> {
    if (!started) {
      started = true;
      yield {
        type: "start",
        messageId: makeMessageId(),
        ...(options.startMetadata !== undefined && {
          messageMetadata: options.startMetadata,
        }),
      };
    }
  };

  const ensureStepOpen = function* (): Generator<UIMessageChunk> {
    yield* ensureStarted();
    if (stepEnded && stepOpen) {
      yield { type: "finish-step" };
      stepOpen = false;
      stepEnded = false;
    }
    if (!stepOpen) {
      stepOpen = true;
      stepEnded = false;
      yield { type: "start-step" };
    }
  };

  const closeOpenText = function* (): Generator<UIMessageChunk> {
    if (openTextId !== undefined) {
      const id = openTextId;
      openTextId = undefined;
      yield { type: "text-end", id };
    }
  };

  const closeOpenReasoning = function* (): Generator<UIMessageChunk> {
    if (openReasoningId !== undefined) {
      const id = openReasoningId;
      openReasoningId = undefined;
      yield { type: "reasoning-end", id };
    }
  };

  const closeOpenBlocks = function* (): Generator<UIMessageChunk> {
    yield* closeOpenText();
    yield* closeOpenReasoning();
  };

  for await (const chunk of stream) {
    if (isEnd(chunk)) {
      yield* ensureStarted();
      yield* closeOpenBlocks();
      lastEnd = chunk;
      totalTurnUsage = addUsage(totalTurnUsage, chunk.usage);
      stepEnded = true;
      continue;
    }

    if (isToolResult(chunk)) {
      yield* ensureStarted();
      yield* closeOpenBlocks();
      if (!stepOpen) {
        stepOpen = true;
        yield { type: "start-step" };
      }
      pendingToolCalls.delete(chunk.id);
      if (chunk.error) {
        yield {
          type: "tool-output-error",
          toolCallId: chunk.id,
          errorText: toolErrorText(chunk),
        };
      } else {
        yield {
          type: "tool-output-available",
          toolCallId: chunk.id,
          output: formatToolOutput(chunk),
        };
      }
      continue;
    }

    // Custom user mapper runs first if provided.
    if (options.mapPart) {
      const custom = options.mapPart(chunk);
      if (custom !== undefined) {
        yield* ensureStepOpen();
        yield* closeOpenBlocks();
        if (Array.isArray(custom)) {
          for (const item of custom) yield item;
        } else {
          yield custom as UIMessageChunk;
        }
        continue;
      }
    }

    if (isText(chunk)) {
      if (chunk.text === "") continue;
      yield* ensureStepOpen();
      yield* closeOpenReasoning();
      if (openTextId === undefined) {
        openTextId = `text_${partCounter++}`;
        yield { type: "text-start", id: openTextId };
      }
      yield { type: "text-delta", id: openTextId, delta: chunk.text };
      continue;
    }

    if (isReasoning(chunk)) {
      if (chunk.text === "") continue;
      yield* ensureStepOpen();
      yield* closeOpenText();
      if (openReasoningId === undefined) {
        openReasoningId = `reasoning_${partCounter++}`;
        yield { type: "reasoning-start", id: openReasoningId };
      }
      yield { type: "reasoning-delta", id: openReasoningId, delta: chunk.text };
      continue;
    }

    if (isToolInput(chunk)) {
      yield* ensureStepOpen();
      yield* closeOpenBlocks();
      if (!startedToolInputs.has(chunk.id)) {
        startedToolInputs.add(chunk.id);
        yield {
          type: "tool-input-start",
          toolCallId: chunk.id,
          toolName: chunk.name,
        };
      }
      if (chunk.text !== "") {
        yield {
          type: "tool-input-delta",
          toolCallId: chunk.id,
          inputTextDelta: chunk.text,
        };
      }
      continue;
    }

    if (isToolCall(chunk)) {
      yield* ensureStepOpen();
      yield* closeOpenBlocks();
      startedToolInputs.delete(chunk.id);
      pendingToolCalls.add(chunk.id);
      yield {
        type: "tool-input-available",
        toolCallId: chunk.id,
        toolName: chunk.name,
        input: chunk.input ?? {},
      };
      continue;
    }

    if (isSource(chunk)) {
      yield* ensureStepOpen();
      const sourceId = `source_${sourceCounter++}`;
      if (typeof chunk.url === "string" && chunk.url !== "") {
        yield {
          type: "source-url",
          sourceId,
          url: chunk.url,
          ...(chunk.title !== undefined && { title: chunk.title }),
        };
      } else {
        yield {
          type: "source-document",
          sourceId,
          mediaType: "text/plain",
          title: chunk.title ?? chunk.quote ?? "Source",
        };
      }
      continue;
    }

    if (chunk.type === "file") {
      const filePart = chunk as unknown as FilePart;
      yield* ensureStepOpen();
      yield* closeOpenBlocks();
      yield {
        type: "file",
        mediaType: filePart.mediaType,
        url: filePartToUrl(filePart),
      };
      continue;
    }

    if (includeWork && isWorkPart(chunk)) {
      yield* ensureStepOpen();
      yield {
        type: "data-work",
        data: { by: chunk.by, part: chunk.part },
      };
      continue;
    }

    if (includeNative && isNative(chunk)) {
      yield* ensureStepOpen();
      yield {
        type: "data-native",
        data: { provider: chunk.provider, value: chunk.value },
      };
    }
  }

  if (!lastEnd) throw new Error("stream finished without an end chunk");

  yield* ensureStarted();
  yield* closeOpenBlocks();
  if (stepOpen) {
    yield { type: "finish-step" };
    stepOpen = false;
  }

  const finishMetadata = options.messageMetadata?.({
    end: lastEnd,
    usage: totalTurnUsage,
  });
  yield {
    type: "finish",
    finishReason: toFinishReason(lastEnd.reason, pendingToolCalls.size > 0),
    ...(finishMetadata !== undefined && { messageMetadata: finishMetadata }),
  };
};

// ── SSE serialization ───────────────────────────────────────────────────────

/**
 * Serializes `UIMessageChunk` objects into a UTF-8 SSE `ReadableStream`
 * (`data: <json>\n\n`, ending with `data: [DONE]\n\n`).
 *
 * Mid-stream errors are emitted as `{ type: "error", errorText }` SSE frames.
 * Cancelling the stream closes the underlying iterator.
 */
export const sse = (
  chunks: AsyncIterable<UIMessageChunk>,
  options: {
    onError?: (error: unknown) => ErrorMapping | undefined;
    onCancel?: () => void;
  } = {},
): ReadableStream<Uint8Array> => {
  const encoder = new TextEncoder();
  const iterator = chunks[Symbol.asyncIterator]();

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const next = await iterator.next();
        if (next.done) {
          controller.enqueue(encoder.encode("data: [DONE]\n\n"));
          controller.close();
          return;
        }
        controller.enqueue(
          encoder.encode(`data: ${JSON.stringify(next.value)}\n\n`),
        );
      } catch (error) {
        const mapped = mapError(error, options.onError);
        const frame: UIMessageChunk = {
          type: "error",
          errorText: mapped.message,
        };
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(frame)}\n\n`));
        controller.close();
      }
    },
    async cancel() {
      options.onCancel?.();
      await iterator.return?.();
    },
  });
};

// ── Direct Response helper (for server-owned canonical history routes) ──────

/**
 * Wraps any `@ai-patterns/conversation` stream into a Web Standard `Response`
 * carrying `UI_MESSAGE_STREAM_HEADERS` (`x-vercel-ai-ui-message-stream: v1`).
 *
 * Ideal when your server owns canonical `@ai-patterns/conversation` history
 * (client sends only the latest user message via `DefaultChatTransport`'s
 * `prepareSendMessagesRequest`).
 */
export const toUIMessageStreamResponse = <Out extends Part>(
  stream: AsyncIterable<Out | ToolResult | End>,
  options: EncodeOptions & {
    status?: number;
    headers?: Record<string, string>;
    onError?: (error: unknown) => ErrorMapping | undefined;
    onCancel?: () => void;
  } = {},
): Response => {
  const body = sse(encodeChunks(stream, options), {
    onError: options.onError,
    onCancel: options.onCancel,
  });
  return new Response(body, {
    status: options.status ?? 200,
    headers: {
      ...UI_MESSAGE_STREAM_HEADERS,
      ...options.headers,
    },
  });
};

// ── Web Fetch Handler ───────────────────────────────────────────────────────

const jsonErrorResponse = (
  mapped: ErrorMapping,
  extraHeaders?: Record<string, string>,
): Response =>
  new Response(JSON.stringify({ error: mapped.message }), {
    status: mapped.status,
    headers: {
      "content-type": "application/json",
      ...extraHeaders,
    },
  });

/**
 * Exposes any `@ai-patterns/conversation` provider, fallback chain, traced
 * provider, or `@ai-patterns/agent` as a stateless Vercel AI SDK `useChat`
 * (UI Message Stream v1) Web Fetch handler (`(request: Request) => Promise<Response>`).
 *
 * Performs no socket or server I/O of its own: feed the returned handler into
 * `Deno.serve`, `Bun.serve`, Cloudflare Workers, Hono, Next.js (`export const POST = ...`),
 * or `node:http`.
 */
export const vercelUiEndpoint = <Out extends Part>(
  provider: Takes<VercelUiEndpointRequest, Out | ToolResult>,
  options: VercelUiEndpointOptions = {},
): FetchHandler => {
  return async (httpRequest: Request): Promise<Response> => {
    if (httpRequest.method !== "POST") {
      return jsonErrorResponse(
        {
          status: 405,
          message: `Method ${httpRequest.method} not allowed; expected POST`,
        },
        { allow: "POST" },
      );
    }

    let rawBody: unknown;
    try {
      rawBody = await httpRequest.json();
    } catch {
      return jsonErrorResponse({
        status: 400,
        message: "Request body must be valid JSON",
      });
    }

    let decoded: DecodedVercelUiRequest;
    try {
      decoded = decode(rawBody, { restoreNative: options.restoreNative });
    } catch (error) {
      return jsonErrorResponse(mapError(error, options.onError));
    }

    const abortController = new AbortController();
    const onAbort = () => abortController.abort(httpRequest.signal.reason);
    if (httpRequest.signal.aborted) {
      abortController.abort(httpRequest.signal.reason);
    } else {
      httpRequest.signal.addEventListener("abort", onAbort, { once: true });
    }
    const cleanup = () =>
      httpRequest.signal.removeEventListener("abort", onAbort);

    const request: VercelUiEndpointRequest = {
      ...decoded.request,
      signal: abortController.signal,
    };

    // Pull the first chunk before returning HTTP 200 headers so immediate
    // provider failures return a proper HTTP 4xx/5xx response.
    const chunks = encodeChunks(provider(request), options);
    const iterator = chunks[Symbol.asyncIterator]();

    let first: IteratorResult<UIMessageChunk>;
    try {
      first = await iterator.next();
    } catch (error) {
      cleanup();
      return jsonErrorResponse(mapError(error, options.onError));
    }

    const remaining: AsyncIterable<UIMessageChunk> = {
      [Symbol.asyncIterator]() {
        let emittedFirst = false;
        return {
          async next() {
            if (!emittedFirst) {
              emittedFirst = true;
              if (first.done) cleanup();
              return first;
            }
            try {
              const next = await iterator.next();
              if (next.done) cleanup();
              return next;
            } catch (error) {
              cleanup();
              throw error;
            }
          },
          async return() {
            cleanup();
            return (await iterator.return?.()) ?? { value: undefined, done: true };
          },
        };
      },
    };

    const body = sse(remaining, {
      onError: options.onError,
      onCancel: () => {
        abortController.abort();
        cleanup();
      },
    });

    return new Response(body, {
      status: 200,
      headers: {
        ...UI_MESSAGE_STREAM_HEADERS,
        ...options.headers,
      },
    });
  };
};
