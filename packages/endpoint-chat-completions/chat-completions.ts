// No runtime dependencies beyond `@ai-patterns/conversation`.
// Everything here uses plain values, functions, and Web Standard Fetch APIs
// (`Request`, `Response`, `ReadableStream`, `AbortController`, `TextEncoder`).

import {
  collect,
  isEnd,
  isReasoning,
  isText,
  isToolCall,
  isToolInput,
  isToolResult,
  textPart,
  totalUsage,
  type AnyMessage,
  type ByProvider,
  type End,
  type FilePart,
  type ModelMessage,
  type Part,
  type PortableMessage,
  type Reason,
  type Request as ConversationRequest,
  type ShapeSpec,
  type Takes,
  type TextPart,
  type ToolCall,
  type ToolMessage,
  type ToolResult,
  type ToolSpec,
  type Usage,
} from "@ai-patterns/conversation";

// ── Wire types (OpenAI-compatible Chat Completions /v1/chat/completions) ────

export type ChatCompletionsErrorType =
  | "invalid_request_error"
  | "authentication_error"
  | "permission_error"
  | "not_found_error"
  | "rate_limit_error"
  | "server_error";

export type ChatCompletionsErrorPayload = {
  error: {
    message: string;
    type: ChatCompletionsErrorType;
    param: string | null;
    code: string | null;
  };
};

export type ChatCompletionsFinishReason =
  | "stop"
  | "length"
  | "tool_calls"
  | "content_filter";

export type ChatCompletionsUsage = {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  prompt_tokens_details?: {
    cached_tokens: number;
    cache_write_tokens?: number;
  };
  completion_tokens_details?: {
    reasoning_tokens: number;
  };
};

export type ChatCompletionsMessageToolCall =
  | {
      id: string;
      type: "function";
      function: {
        name: string;
        arguments: string;
      };
    }
  | {
      id: string;
      type: "custom";
      custom: {
        name: string;
        input: string;
      };
    };

export type ChatCompletionMessage = {
  role: "assistant";
  content: string | null;
  refusal: string | null;
  reasoning_content?: string;
  tool_calls?: ChatCompletionsMessageToolCall[];
};

export type ChatCompletionObject = {
  id: string;
  object: "chat.completion";
  created: number;
  model: string;
  choices: [
    {
      index: 0;
      message: ChatCompletionMessage;
      logprobs: null;
      finish_reason: ChatCompletionsFinishReason;
    },
  ];
  usage: ChatCompletionsUsage;
};

export type ChatCompletionChunkToolCallDelta =
  | {
      index: number;
      id?: string;
      type?: "function";
      function: {
        name?: string;
        arguments: string;
      };
    }
  | {
      index: number;
      id?: string;
      type?: "custom";
      custom: {
        name?: string;
        input: string;
      };
    };

export type ChatCompletionChunkDelta = {
  role?: "assistant";
  content?: string | null;
  refusal?: string | null;
  reasoning_content?: string;
  tool_calls?: ChatCompletionChunkToolCallDelta[];
};

export type ChatCompletionChunk = {
  id: string;
  object: "chat.completion.chunk";
  created: number;
  model: string;
  choices: Array<{
    index: 0;
    delta: ChatCompletionChunkDelta;
    logprobs: null;
    finish_reason: ChatCompletionsFinishReason | null;
  }>;
  usage?: ChatCompletionsUsage | null;
};

// ── Endpoint types ──────────────────────────────────────────────────────────

/** Settings extracted from a `/v1/chat/completions` request body. */
export type ChatCompletionsRequestSettings = {
  model: string;
  [key: string]: unknown;
};

/** A `@ai-patterns/conversation` request decoded from a `/v1/chat/completions` body. */
export type ChatCompletionsEndpointRequest =
  ConversationRequest<PortableMessage> & {
    settings: ChatCompletionsRequestSettings;
  };

/** Result of decoding a `/v1/chat/completions` request body. */
export type DecodedChatCompletionsRequest = {
  request: ChatCompletionsEndpointRequest;
  stream: boolean;
  includeUsage: boolean;
  model: string;
};

/**
 * How multi-turn streams (such as `@ai-patterns/agent-loop`) are emitted:
 * - `"stream"` (default for `encodeChunks` / streaming requests): streams chunks
 *   with zero buffering, skips `ToolResult` chunks, sums usage across turns, and
 *   uses the final turn's `finish_reason`.
 * - `"final"` (default for `encodeCompletion` / non-streaming requests): emits
 *   only the final model turn (plus any immediately preceding paused turns),
 *   hiding internal agent tool calls while summing total usage.
 * - `"all"`: includes all model turns in order.
 */
export type MultiTurnMode = "stream" | "final" | "all";

export type DecodeOptions = {
  /** Provider name used in `settings` and `details`. Defaults to `"chat-completions"`. */
  providerName?: string;
};

export type EncodeOptions = {
  /** Model name used when the provider's `End` does not report one. */
  model?: string;
  /** Provider name matched for `details`. Defaults to `"chat-completions"`. */
  providerName?: string;
  /** Custom completion id generator. Defaults to `chatcmpl-<24 hex chars>`. */
  id?: () => string;
  /** Custom Unix timestamp generator (seconds). Defaults to `Math.floor(Date.now() / 1000)`. */
  created?: () => number;
  /** Whether to emit a trailing usage chunk in streaming mode. Defaults to `true`. */
  includeUsage?: boolean;
  /** How multi-turn streams are represented. */
  turns?: MultiTurnMode;
};

export type ErrorMapping = {
  status: number;
  type: ChatCompletionsErrorType;
  message: string;
  param?: string | null;
  code?: string | null;
};

export type ChatCompletionsEndpointOptions = {
  /** Provider name used in `settings` and `details`. Defaults to `"chat-completions"`. */
  providerName?: string;
  /** Custom completion id generator. Defaults to `chatcmpl-<24 hex chars>`. */
  id?: () => string;
  /** Custom Unix timestamp generator (seconds). Defaults to `Math.floor(Date.now() / 1000)`. */
  created?: () => number;
  /** Custom request id generator for the `x-request-id` response header. Defaults to `req_<24 hex chars>`. */
  requestId?: () => string;
  /** How multi-turn streams are represented. Defaults to `"stream"` for streaming and `"final"` for non-streaming. */
  turns?: MultiTurnMode;
  /** Optional hook to map provider errors to custom HTTP status, OpenAI error type, and message. */
  onError?: (error: unknown) => ErrorMapping | undefined;
};

/** Standard Web Fetch handler signature (`(request: Request) => Promise<Response>`). */
export type FetchHandler = (request: Request) => Promise<Response>;

/** Error carrying an HTTP status code and OpenAI-compatible error type. */
export class ChatCompletionsEndpointError extends Error {
  readonly status: number;
  readonly errorType: ChatCompletionsErrorType;
  readonly param: string | null;
  readonly code: string | null;

  constructor(
    message: string,
    status = 400,
    errorType: ChatCompletionsErrorType = errorTypeForStatus(status),
    param: string | null = null,
    code: string | null = null,
  ) {
    super(message);
    this.name = "ChatCompletionsEndpointError";
    this.status = status;
    this.errorType = errorType;
    this.param = param;
    this.code = code;
  }
}

// ── Small helpers ───────────────────────────────────────────────────────────

const DEFAULT_PROVIDER = "chat-completions";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const randomHex = (): string => crypto.randomUUID().replaceAll("-", "").slice(0, 24);
const defaultCompletionId = (): string => `chatcmpl-${randomHex()}`;
const defaultRequestId = (): string => `req_${randomHex()}`;
const defaultCreated = (): number => Math.floor(Date.now() / 1000);

const under = (providerName: string, entry: unknown): ByProvider => ({
  [providerName]: entry,
});

const entryOf = (
  by: ByProvider | undefined,
  providerName: string,
): unknown =>
  by !== undefined && Object.hasOwn(by, providerName)
    ? by[providerName]
    : undefined;

function badRequest(message: string, param: string | null = null): never {
  throw new ChatCompletionsEndpointError(
    message,
    400,
    "invalid_request_error",
    param,
  );
}

const errorTypeForStatus = (status: number): ChatCompletionsErrorType => {
  switch (status) {
    case 400:
    case 405:
    case 413:
      return "invalid_request_error";
    case 401:
      return "authentication_error";
    case 403:
      return "permission_error";
    case 404:
      return "not_found_error";
    case 429:
      return "rate_limit_error";
    default:
      return "server_error";
  }
};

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
  if (error instanceof ChatCompletionsEndpointError) {
    return {
      status: error.status,
      type: error.errorType,
      message: error.message,
      param: error.param,
      code: error.code,
    };
  }
  if (
    isRecord(error) &&
    typeof error.status === "number" &&
    Number.isInteger(error.status) &&
    error.status >= 400 &&
    error.status <= 599
  ) {
    return {
      status: error.status,
      type: errorTypeForStatus(error.status),
      message: errorMessage(error),
      param: typeof error.param === "string" ? error.param : null,
      code: typeof error.code === "string" ? error.code : null,
    };
  }
  return {
    status: 500,
    type: "server_error",
    message: errorMessage(error),
    param: null,
    code: null,
  };
};

const parseJsonOrString = (raw: string): unknown => {
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
};

const parseDataUrl = (
  value: string,
): { mediaType: string; data: string } | undefined => {
  const match = /^data:([^;,]+);base64,([\s\S]*)$/i.exec(value);
  if (!match) return undefined;
  return { mediaType: match[1]!, data: match[2]! };
};

const inferMediaTypeFromPath = (
  pathOrUrl: string,
  fallback: string,
): string => {
  const clean = pathOrUrl.split(/[?#]/, 1)[0]?.toLowerCase() ?? "";
  if (clean.endsWith(".jpg") || clean.endsWith(".jpeg")) return "image/jpeg";
  if (clean.endsWith(".png")) return "image/png";
  if (clean.endsWith(".gif")) return "image/gif";
  if (clean.endsWith(".webp")) return "image/webp";
  if (clean.endsWith(".pdf")) return "application/pdf";
  if (clean.endsWith(".txt")) return "text/plain";
  if (clean.endsWith(".json")) return "application/json";
  return fallback;
};

// ── Inbound decoding: /v1/chat/completions JSON -> Conversation Request ─────

const decodeSystemContent = (
  content: unknown,
  providerName: string,
): TextPart[] => {
  if (typeof content === "string")
    return content === "" ? [] : [textPart(content)];
  if (!Array.isArray(content))
    badRequest("system message content must be a string or array", "messages");
  const parts: TextPart[] = [];
  for (const part of content) {
    if (!isRecord(part) || part.type !== "text" || typeof part.text !== "string")
      badRequest("system content parts must be text objects", "messages");
    parts.push({
      type: "text",
      text: part.text,
      ...(part.prompt_cache_breakpoint !== undefined && {
        settings: under(providerName, {
          prompt_cache_breakpoint: part.prompt_cache_breakpoint,
        }),
      }),
    });
  }
  return parts;
};

const decodeUserContent = (
  content: unknown,
  providerName: string,
): (TextPart | FilePart)[] => {
  if (typeof content === "string") return [textPart(content)];
  if (!Array.isArray(content) || content.length === 0)
    badRequest("user message content must be a string or non-empty array", "messages");

  const parts: (TextPart | FilePart)[] = [];
  for (const part of content) {
    if (!isRecord(part) || typeof part.type !== "string")
      badRequest("user content parts must be objects with a string type", "messages");
    switch (part.type) {
      case "text":
        if (typeof part.text !== "string")
          badRequest("text content part requires a string text", "messages");
        parts.push({
          type: "text",
          text: part.text,
          ...(part.prompt_cache_breakpoint !== undefined && {
            settings: under(providerName, {
              prompt_cache_breakpoint: part.prompt_cache_breakpoint,
            }),
          }),
        });
        break;
      case "image_url": {
        const img = part.image_url;
        if (!isRecord(img) || typeof img.url !== "string" || img.url === "")
          badRequest("image_url part requires an image_url object with a string url", "messages");
        const vendorSettings: Record<string, unknown> = {};
        if (img.detail !== undefined) vendorSettings.detail = img.detail;
        if (part.prompt_cache_breakpoint !== undefined)
          vendorSettings.prompt_cache_breakpoint = part.prompt_cache_breakpoint;
        const settings =
          Object.keys(vendorSettings).length > 0
            ? { settings: under(providerName, vendorSettings) }
            : {};
        const parsed = parseDataUrl(img.url);
        if (parsed) {
          parts.push({
            type: "file",
            mediaType: parsed.mediaType,
            data: parsed.data,
            ...settings,
          });
        } else {
          parts.push({
            type: "file",
            mediaType: inferMediaTypeFromPath(img.url, "image/png"),
            url: img.url,
            ...settings,
          });
        }
        break;
      }
      case "file": {
        const fileObj = part.file;
        if (!isRecord(fileObj) || typeof fileObj.file_data !== "string")
          badRequest("file content part requires a file object with string file_data", "messages");
        const vendorSettings: Record<string, unknown> = {};
        if (typeof fileObj.filename === "string")
          vendorSettings.filename = fileObj.filename;
        if (part.prompt_cache_breakpoint !== undefined)
          vendorSettings.prompt_cache_breakpoint = part.prompt_cache_breakpoint;
        const settings =
          Object.keys(vendorSettings).length > 0
            ? { settings: under(providerName, vendorSettings) }
            : {};
        const parsed = parseDataUrl(fileObj.file_data);
        if (parsed) {
          parts.push({
            type: "file",
            mediaType: parsed.mediaType,
            data: parsed.data,
            ...settings,
          });
        } else {
          parts.push({
            type: "file",
            mediaType: inferMediaTypeFromPath(
              typeof fileObj.filename === "string" ? fileObj.filename : "",
              "application/octet-stream",
            ),
            data: fileObj.file_data,
            ...settings,
          });
        }
        break;
      }
      default:
        badRequest(`unsupported user content part type "${part.type}"`, "messages");
    }
  }
  return parts;
};

const decodeAssistantMessage = (
  msg: Record<string, unknown>,
  providerName: string,
): ModelMessage<TextPart | ToolCall> => {
  const parts: (TextPart | ToolCall)[] = [];

  if (typeof msg.content === "string" && msg.content !== "") {
    parts.push(textPart(msg.content));
  } else if (Array.isArray(msg.content)) {
    for (const part of msg.content) {
      if (!isRecord(part) || typeof part.type !== "string")
        badRequest("assistant content parts must be objects with a type", "messages");
      if (part.type === "text" && typeof part.text === "string") {
        parts.push(textPart(part.text));
      } else if (part.type === "refusal" && typeof part.refusal === "string") {
        parts.push(textPart(part.refusal));
      }
    }
  } else if (msg.content !== undefined && msg.content !== null) {
    badRequest("assistant content must be a string, array, or null", "messages");
  }

  if (typeof msg.refusal === "string" && msg.refusal !== "") {
    parts.push(textPart(msg.refusal));
  }

  if (Array.isArray(msg.tool_calls)) {
    for (const rawCall of msg.tool_calls) {
      if (!isRecord(rawCall) || typeof rawCall.id !== "string" || rawCall.id === "")
        badRequest("each assistant tool_call requires a non-empty string id", "messages");
      if (rawCall.type === "custom" && isRecord(rawCall.custom)) {
        if (typeof rawCall.custom.name !== "string")
          badRequest("custom tool_call requires a string name", "messages");
        parts.push({
          type: "tool_call",
          id: rawCall.id,
          name: rawCall.custom.name,
          input:
            typeof rawCall.custom.input === "string" ? rawCall.custom.input : "",
          details: under(providerName, { type: "custom" }),
        });
      } else if (
        (rawCall.type === undefined || rawCall.type === "function") &&
        isRecord(rawCall.function)
      ) {
        if (typeof rawCall.function.name !== "string")
          badRequest("function tool_call requires a string name", "messages");
        const rawArgs =
          typeof rawCall.function.arguments === "string"
            ? rawCall.function.arguments
            : "{}";
        parts.push({
          type: "tool_call",
          id: rawCall.id,
          name: rawCall.function.name,
          input: parseJsonOrString(rawArgs === "" ? "{}" : rawArgs),
        });
      } else {
        badRequest("unsupported assistant tool_call format", "messages");
      }
    }
  }

  return { from: "model", content: parts };
};

const decodeToolMessage = (msg: Record<string, unknown>): ToolResult => {
  if (typeof msg.tool_call_id !== "string" || msg.tool_call_id === "")
    badRequest("tool message requires a non-empty string tool_call_id", "messages");

  const parts: TextPart[] = [];
  if (typeof msg.content === "string") {
    parts.push(textPart(msg.content));
  } else if (Array.isArray(msg.content)) {
    for (const item of msg.content) {
      if (!isRecord(item) || item.type !== "text" || typeof item.text !== "string")
        badRequest("tool message array content must contain text objects", "messages");
      parts.push(textPart(item.text));
    }
  } else if (msg.content !== undefined && msg.content !== null) {
    badRequest("tool message content must be a string or array of text parts", "messages");
  }

  return {
    type: "tool_result",
    id: msg.tool_call_id,
    content: parts,
  };
};

const decodeTools = (
  rawTools: unknown,
  providerName: string,
): { tools?: ToolSpec[]; ownTools?: Record<string, unknown>[] } => {
  if (rawTools === undefined) return {};
  if (!Array.isArray(rawTools)) badRequest("tools must be an array", "tools");

  const custom: ToolSpec[] = [];
  const own: Record<string, unknown>[] = [];

  for (const entry of rawTools) {
    if (!isRecord(entry) || typeof entry.type !== "string")
      badRequest("each tool must be an object with a string type", "tools");
    if (entry.type !== "function") {
      own.push(entry);
      continue;
    }
    if (!isRecord(entry.function) || typeof entry.function.name !== "string" || entry.function.name === "")
      badRequest("function tool requires a function object with a non-empty name", "tools");
    const { name, description, parameters, ...extra } = entry.function;
    custom.push({
      name,
      description: typeof description === "string" ? description : "",
      schema: isRecord(parameters)
        ? parameters
        : { type: "object", properties: {} },
      ...(Object.keys(extra).length > 0 && {
        settings: under(providerName, extra),
      }),
    });
  }

  return {
    ...(custom.length > 0 && { tools: custom }),
    ...(own.length > 0 && { ownTools: own }),
  };
};

const decodeResponseFormat = (
  rawFormat: unknown,
  providerName: string,
): { shape?: ShapeSpec; remainingFormat?: unknown } => {
  if (rawFormat === undefined) return {};
  if (
    isRecord(rawFormat) &&
    rawFormat.type === "json_schema" &&
    isRecord(rawFormat.json_schema) &&
    isRecord(rawFormat.json_schema.schema)
  ) {
    const { schema, ...schemaSettings } = rawFormat.json_schema;
    return {
      shape: {
        schema,
        ...(Object.keys(schemaSettings).length > 0 && {
          settings: under(providerName, schemaSettings),
        }),
      },
    };
  }
  return { remainingFormat: rawFormat };
};

/**
 * Decodes an OpenAI-compatible `/v1/chat/completions` JSON request body into a
 * `@ai-patterns/conversation` request plus `stream` and `includeUsage` flags.
 *
 * Throws `ChatCompletionsEndpointError` (status 400, `invalid_request_error`)
 * when required fields are missing or malformed.
 */
export const decode = (
  body: unknown,
  options: DecodeOptions = {},
): DecodedChatCompletionsRequest => {
  const providerName = options.providerName ?? DEFAULT_PROVIDER;
  if (!isRecord(body)) badRequest("request body must be a JSON object");

  const {
    model,
    messages: rawMessages,
    tools: rawTools,
    response_format: rawFormat,
    stream: rawStream,
    stream_options: rawStreamOptions,
    ...rest
  } = body;

  if (typeof model !== "string" || model === "")
    badRequest("model must be a non-empty string", "model");
  if (!Array.isArray(rawMessages) || rawMessages.length === 0)
    badRequest("messages must be a non-empty array", "messages");
  if (rawStream !== undefined && typeof rawStream !== "boolean")
    badRequest("stream must be a boolean", "stream");
  if (typeof rest.n === "number" && rest.n > 1)
    badRequest(`n=${rest.n} is not supported; only n=1 is supported`, "n");

  const includeUsage =
    isRecord(rawStreamOptions) && rawStreamOptions.include_usage === false
      ? false
      : true;

  const systemParts: TextPart[] = [];
  const messages: PortableMessage[] = [];
  let toolResults: ToolResult[] = [];

  const flushTools = () => {
    if (toolResults.length > 0) {
      messages.push({ from: "tool", content: toolResults });
      toolResults = [];
    }
  };

  for (const item of rawMessages) {
    if (!isRecord(item) || typeof item.role !== "string")
      badRequest("each message must be an object with a string role", "messages");
    switch (item.role) {
      case "system":
      case "developer": {
        flushTools();
        const parts = decodeSystemContent(item.content, providerName);
        if (parts.length > 0) {
          if (systemParts.length > 0) systemParts.push(textPart("\n\n"));
          systemParts.push(...parts);
        }
        break;
      }
      case "user":
        flushTools();
        messages.push({
          from: "user",
          content: decodeUserContent(item.content, providerName),
        });
        break;
      case "assistant":
        flushTools();
        messages.push(decodeAssistantMessage(item, providerName));
        break;
      case "tool":
        toolResults.push(decodeToolMessage(item));
        break;
      default:
        badRequest(`unsupported message role "${item.role}"`, "messages");
    }
  }
  flushTools();

  if (messages.length === 0)
    badRequest("messages must contain at least one non-system message", "messages");

  const { tools, ownTools } = decodeTools(rawTools, providerName);
  const { shape, remainingFormat } = decodeResponseFormat(rawFormat, providerName);

  const settings: ChatCompletionsRequestSettings = {
    ...rest,
    model,
    ...(rawStreamOptions !== undefined && { stream_options: rawStreamOptions }),
    ...(ownTools !== undefined && { tools: ownTools }),
    ...(remainingFormat !== undefined && { response_format: remainingFormat }),
  };

  const request: ChatCompletionsEndpointRequest = {
    ...(systemParts.length > 0 && { system: systemParts }),
    messages,
    ...(tools !== undefined && { tools }),
    ...(shape !== undefined && { shape }),
    settings,
  };

  return {
    request,
    stream: rawStream ?? false,
    includeUsage,
    model,
  };
};

// ── Outbound encoding helpers ───────────────────────────────────────────────

const toChatUsage = (usage: Usage | undefined): ChatCompletionsUsage => {
  if (!usage) {
    return {
      prompt_tokens: 0,
      completion_tokens: 0,
      total_tokens: 0,
      prompt_tokens_details: { cached_tokens: 0 },
      completion_tokens_details: { reasoning_tokens: 0 },
    };
  }
  const cacheRead = usage.cacheRead ?? 0;
  const cacheWrite = usage.cacheWrite ?? 0;
  return {
    prompt_tokens: usage.input,
    completion_tokens: usage.output,
    total_tokens: usage.input + usage.output,
    prompt_tokens_details: {
      cached_tokens: cacheRead,
      ...(cacheWrite > 0 && { cache_write_tokens: cacheWrite }),
    },
    completion_tokens_details: {
      reasoning_tokens: usage.reasoning ?? 0,
    },
  };
};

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
  hasToolCall: boolean,
  hasRefusalText: boolean,
): ChatCompletionsFinishReason => {
  switch (reason) {
    case "stop":
      return hasToolCall ? "tool_calls" : "stop";
    case "length":
      return "length";
    case "refusal":
      return hasRefusalText ? "stop" : "content_filter";
    case "pause":
    case "unknown":
      return "stop";
  }
};

const isCustomCall = (call: ToolCall, providerName: string): boolean => {
  const details = entryOf(call.details, providerName);
  return isRecord(details) && details.type === "custom";
};

const toWireToolCall = (
  call: ToolCall,
  providerName: string,
): ChatCompletionsMessageToolCall => {
  if (isCustomCall(call, providerName)) {
    return {
      id: call.id,
      type: "custom",
      custom: {
        name: call.name,
        input:
          typeof call.input === "string"
            ? call.input
            : JSON.stringify(call.input ?? ""),
      },
    };
  }
  return {
    id: call.id,
    type: "function",
    function: {
      name: call.name,
      arguments:
        typeof call.input === "string"
          ? call.input
          : JSON.stringify(call.input ?? {}),
    },
  };
};

const isPausedTurn = (message: AnyMessage | undefined): boolean =>
  message?.from === "model" && message.end === "pause";

const selectModelTurns = <Out extends Part>(
  reply: readonly (ModelMessage<Out> | ToolMessage)[],
  turns: MultiTurnMode,
): ModelMessage<Out>[] => {
  const last = reply.at(-1);
  if (!last || last.from !== "model")
    throw new Error("reply did not end on a model turn");

  if (turns === "all" || turns === "stream") {
    return reply.filter(
      (message): message is ModelMessage<Out> => message.from === "model",
    );
  }
  let first = reply.length - 1;
  while (isPausedTurn(reply[first - 1])) first--;
  return reply
    .slice(first)
    .filter((message): message is ModelMessage<Out> => message.from === "model");
};

// ── Outbound non-streaming: Conversation stream -> ChatCompletion JSON ──────

/**
 * Folds a `@ai-patterns/conversation` stream into a complete OpenAI-compatible
 * `ChatCompletion` JSON object (for `stream: false` responses).
 */
export const encodeCompletion = async <Out extends Part>(
  stream: AsyncIterable<Out | ToolResult | End>,
  options: EncodeOptions = {},
): Promise<ChatCompletionObject> => {
  const providerName = options.providerName ?? DEFAULT_PROVIDER;
  const turnsMode = options.turns ?? "final";
  const reply = await collect(stream);
  const selected = selectModelTurns(reply, turnsMode);
  const lastTurn = selected.at(-1)!;
  const endReason = lastTurn.end ?? "stop";

  const combinedParts = selected.flatMap((turn) => turn.content);
  let text = "";
  let reasoning = "";
  const toolCalls: ChatCompletionsMessageToolCall[] = [];

  for (const part of combinedParts) {
    if (isText(part)) text += part.text;
    else if (isReasoning(part)) reasoning += part.text;
    else if (isToolCall(part)) toolCalls.push(toWireToolCall(part, providerName));
  }

  const isRefusal = endReason === "refusal";
  const refusalText = isRefusal && text !== "" ? text : null;
  const contentText = isRefusal ? null : text !== "" ? text : toolCalls.length > 0 ? null : "";
  const finishReason = toFinishReason(
    endReason,
    lastTurn.content.some(isToolCall),
    refusalText !== null,
  );

  const hasUsage = reply.some(
    (message) => message.from === "model" && message.usage !== undefined,
  );
  const aggregatedUsage = hasUsage ? totalUsage(reply) : undefined;
  const hasReasoningUsage = reply.some(
    (message) =>
      message.from === "model" && message.usage?.reasoning !== undefined,
  );
  const usage: Usage | undefined = aggregatedUsage
    ? {
        input: aggregatedUsage.input,
        output: aggregatedUsage.output,
        cacheRead: aggregatedUsage.cacheRead,
        cacheWrite: aggregatedUsage.cacheWrite,
        ...(hasReasoningUsage && { reasoning: aggregatedUsage.reasoning }),
      }
    : undefined;

  const message: ChatCompletionMessage = {
    role: "assistant",
    content: contentText,
    refusal: refusalText,
    ...(reasoning !== "" && { reasoning_content: reasoning }),
    ...(toolCalls.length > 0 && { tool_calls: toolCalls }),
  };

  return {
    id: lastTurn.id ?? options.id?.() ?? defaultCompletionId(),
    object: "chat.completion",
    created: options.created?.() ?? defaultCreated(),
    model: lastTurn.model ?? options.model ?? "unknown",
    choices: [
      {
        index: 0,
        message,
        logprobs: null,
        finish_reason: finishReason,
      },
    ],
    usage: toChatUsage(usage),
  };
};

// ── Outbound streaming: Conversation stream -> ChatCompletionChunk stream ───

const completionToChunks = function* (
  completion: ChatCompletionObject,
  includeUsage: boolean,
): Iterable<ChatCompletionChunk> {
  const { id, created, model, usage } = completion;
  const choice = completion.choices[0];
  const { message, finish_reason } = choice;

  const makeChunk = (
    delta: ChatCompletionChunkDelta,
    finish: ChatCompletionsFinishReason | null = null,
  ): ChatCompletionChunk => ({
    id,
    object: "chat.completion.chunk",
    created,
    model,
    choices: [{ index: 0, delta, logprobs: null, finish_reason: finish }],
  });

  let sentRole = false;
  const withRole = (
    delta: ChatCompletionChunkDelta,
  ): ChatCompletionChunkDelta => {
    if (sentRole) return delta;
    sentRole = true;
    return { role: "assistant", ...delta };
  };

  if (message.reasoning_content) {
    yield makeChunk(withRole({ reasoning_content: message.reasoning_content }));
  }
  if (message.refusal !== null) {
    yield makeChunk(withRole({ refusal: message.refusal }));
  } else if (message.content !== null && message.content !== "") {
    yield makeChunk(withRole({ content: message.content }));
  }
  if (message.tool_calls) {
    for (let index = 0; index < message.tool_calls.length; index++) {
      const call = message.tool_calls[index]!;
      const toolDelta: ChatCompletionChunkToolCallDelta =
        call.type === "custom"
          ? { index, id: call.id, type: "custom", custom: call.custom }
          : { index, id: call.id, type: "function", function: call.function };
      yield makeChunk(withRole({ tool_calls: [toolDelta] }));
    }
  }
  if (!sentRole) {
    yield makeChunk(withRole({ content: "" }));
  }

  yield makeChunk({}, finish_reason);

  if (includeUsage) {
    yield {
      id,
      object: "chat.completion.chunk",
      created,
      model,
      choices: [],
      usage,
    };
  }
};

/**
 * Translates a `@ai-patterns/conversation` stream into OpenAI-compatible
 * `ChatCompletionChunk` objects (`object: "chat.completion.chunk"`).
 *
 * In `"stream"` mode (default), chunks are emitted with zero buffering as they
 * arrive; nothing is yielded until the first chunk from the provider arrives so
 * immediate provider failures return proper HTTP error responses.
 */
export const encodeChunks = async function* <Out extends Part>(
  stream: AsyncIterable<Out | ToolResult | End>,
  options: EncodeOptions = {},
): AsyncIterable<ChatCompletionChunk> {
  const includeUsage = options.includeUsage ?? true;

  if (options.turns === "final") {
    const completion = await encodeCompletion(stream, {
      ...options,
      turns: "final",
    });
    yield* completionToChunks(completion, includeUsage);
    return;
  }

  const providerName = options.providerName ?? DEFAULT_PROVIDER;
  const id = (options.id ?? defaultCompletionId)();
  const created = (options.created ?? defaultCreated)();
  let model = options.model ?? "unknown";

  let sentRole = false;
  let nextToolIndex = 0;
  let openCall:
    | { index: number; id: string; name: string; emittedArgs: boolean }
    | undefined;
  let turnHasToolCall = false;
  let lastTurnHadToolCall = false;
  let lastEnd: End | undefined;
  let totalTurnUsage: Usage | undefined;

  const makeChunk = (
    delta: ChatCompletionChunkDelta,
    finish: ChatCompletionsFinishReason | null = null,
  ): ChatCompletionChunk => ({
    id,
    object: "chat.completion.chunk",
    created,
    model,
    choices: [{ index: 0, delta, logprobs: null, finish_reason: finish }],
  });

  const withRole = (
    delta: ChatCompletionChunkDelta,
  ): ChatCompletionChunkDelta => {
    if (sentRole) return delta;
    sentRole = true;
    return { role: "assistant", ...delta };
  };

  for await (const chunk of stream) {
    if (isToolResult(chunk)) {
      openCall = undefined;
      continue;
    }

    if (isEnd(chunk)) {
      openCall = undefined;
      lastEnd = chunk;
      if (chunk.model) model = chunk.model;
      totalTurnUsage = addUsage(totalTurnUsage, chunk.usage);
      lastTurnHadToolCall = turnHasToolCall;
      turnHasToolCall = false;
      continue;
    }

    if (isText(chunk)) {
      openCall = undefined;
      if (chunk.text !== "") {
        yield makeChunk(withRole({ content: chunk.text }));
      }
      continue;
    }

    if (isReasoning(chunk)) {
      openCall = undefined;
      if (chunk.text !== "") {
        yield makeChunk(withRole({ reasoning_content: chunk.text }));
      }
      continue;
    }

    if (isToolInput(chunk)) {
      if (!openCall || openCall.id !== chunk.id) {
        const index = nextToolIndex++;
        openCall = {
          index,
          id: chunk.id,
          name: chunk.name,
          emittedArgs: chunk.text !== "",
        };
        yield makeChunk(
          withRole({
            tool_calls: [
              {
                index,
                id: chunk.id,
                type: "function",
                function: { name: chunk.name, arguments: chunk.text },
              },
            ],
          }),
        );
      } else if (chunk.text !== "") {
        openCall.emittedArgs = true;
        yield makeChunk({
          tool_calls: [
            {
              index: openCall.index,
              function: { arguments: chunk.text },
            },
          ],
        });
      }
      continue;
    }

    if (isToolCall(chunk)) {
      turnHasToolCall = true;
      if (openCall && openCall.id === chunk.id) {
        if (!openCall.emittedArgs) {
          const args =
            typeof chunk.input === "string"
              ? chunk.input
              : JSON.stringify(chunk.input ?? {});
          yield makeChunk({
            tool_calls: [
              {
                index: openCall.index,
                function: { arguments: args },
              },
            ],
          });
        }
        openCall = undefined;
      } else {
        openCall = undefined;
        const index = nextToolIndex++;
        const wire = toWireToolCall(chunk, providerName);
        const toolDelta: ChatCompletionChunkToolCallDelta =
          wire.type === "custom"
            ? { index, id: wire.id, type: "custom", custom: wire.custom }
            : { index, id: wire.id, type: "function", function: wire.function };
        yield makeChunk(withRole({ tool_calls: [toolDelta] }));
      }
      continue;
    }
  }

  if (!lastEnd) throw new Error("stream finished without an end chunk");

  if (!sentRole) {
    yield makeChunk(withRole({ content: "" }));
  }

  const finishReason = toFinishReason(
    lastEnd.reason,
    lastTurnHadToolCall,
    false,
  );
  yield makeChunk({}, finishReason);

  if (includeUsage && totalTurnUsage) {
    yield {
      id,
      object: "chat.completion.chunk",
      created,
      model,
      choices: [],
      usage: toChatUsage(totalTurnUsage),
    };
  }
};

// ── SSE serialization ───────────────────────────────────────────────────────

/**
 * Serializes Chat Completions chunks into a standard UTF-8 SSE
 * `ReadableStream` (`data: {...}\n\n`, terminating with `data: [DONE]\n\n`).
 *
 * Errors thrown while pulling chunks after streaming starts are emitted as an
 * OpenAI error JSON frame and the stream closes cleanly. Cancelling the stream
 * closes the underlying iterator.
 */
export const sse = (
  chunks: AsyncIterable<ChatCompletionChunk>,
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
        const frame: ChatCompletionsErrorPayload = {
          error: {
            message: mapped.message,
            type: mapped.type,
            param: mapped.param ?? null,
            code: mapped.code ?? null,
          },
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

// ── Web Fetch Handler ───────────────────────────────────────────────────────

const jsonErrorResponse = (
  mapped: ErrorMapping,
  requestId: string,
  extraHeaders?: Record<string, string>,
): Response => {
  const payload: ChatCompletionsErrorPayload = {
    error: {
      message: mapped.message,
      type: mapped.type,
      param: mapped.param ?? null,
      code: mapped.code ?? null,
    },
  };
  return new Response(JSON.stringify(payload), {
    status: mapped.status,
    headers: {
      "content-type": "application/json",
      "x-request-id": requestId,
      ...extraHeaders,
    },
  });
};

/**
 * Exposes any `@ai-patterns/conversation` provider, fallback chain, traced
 * provider, or `@ai-patterns/agent-loop` as a stateless OpenAI-compatible Chat
 * Completions (`/v1/chat/completions`) Web Fetch handler
 * (`(request: Request) => Promise<Response>`).
 *
 * Performs no socket or server I/O of its own: feed the returned handler into
 * `Deno.serve`, `Bun.serve`, Cloudflare Workers, Hono, Next.js, or `node:http`.
 */
export const chatCompletionsEndpoint = <Out extends Part>(
  provider: Takes<ChatCompletionsEndpointRequest, Out | ToolResult>,
  options: ChatCompletionsEndpointOptions = {},
): FetchHandler => {
  const providerName = options.providerName ?? DEFAULT_PROVIDER;
  const makeRequestId = options.requestId ?? defaultRequestId;

  return async (httpRequest: Request): Promise<Response> => {
    const requestId = makeRequestId();

    if (httpRequest.method !== "POST") {
      return jsonErrorResponse(
        {
          status: 405,
          type: "invalid_request_error",
          message: `Method ${httpRequest.method} not allowed; expected POST`,
        },
        requestId,
        { allow: "POST" },
      );
    }

    let rawBody: unknown;
    try {
      rawBody = await httpRequest.json();
    } catch {
      return jsonErrorResponse(
        {
          status: 400,
          type: "invalid_request_error",
          message: "Request body must be valid JSON",
        },
        requestId,
      );
    }

    let decoded: DecodedChatCompletionsRequest;
    try {
      decoded = decode(rawBody, { providerName });
    } catch (error) {
      return jsonErrorResponse(mapError(error, options.onError), requestId);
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

    const request: ChatCompletionsEndpointRequest = {
      ...decoded.request,
      signal: abortController.signal,
    };

    if (!decoded.stream) {
      try {
        const completion = await encodeCompletion(provider(request), {
          model: decoded.model,
          providerName,
          id: options.id,
          created: options.created,
          turns: options.turns ?? "final",
        });
        return new Response(JSON.stringify(completion), {
          status: 200,
          headers: {
            "content-type": "application/json",
            "x-request-id": requestId,
          },
        });
      } catch (error) {
        return jsonErrorResponse(mapError(error, options.onError), requestId);
      } finally {
        cleanup();
      }
    }

    const chunks = encodeChunks(provider(request), {
      model: decoded.model,
      providerName,
      id: options.id,
      created: options.created,
      includeUsage: decoded.includeUsage,
      turns: options.turns ?? "stream",
    });
    const iterator = chunks[Symbol.asyncIterator]();

    let first: IteratorResult<ChatCompletionChunk>;
    try {
      first = await iterator.next();
    } catch (error) {
      cleanup();
      return jsonErrorResponse(mapError(error, options.onError), requestId);
    }

    const remaining: AsyncIterable<ChatCompletionChunk> = {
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
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache",
        "x-request-id": requestId,
      },
    });
  };
};
