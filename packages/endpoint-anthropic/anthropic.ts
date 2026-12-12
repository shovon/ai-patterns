// No runtime dependencies beyond `@ai-patterns/conversation`.
// Everything here uses plain values, functions, and Web Standard Fetch APIs
// (`Request`, `Response`, `ReadableStream`, `AbortController`, `TextEncoder`).

import {
  collect,
  isEnd,
  isNative,
  isReasoning,
  isSource,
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
  type NativePart,
  type Part,
  type PortableMessage,
  type Reason,
  type Request as ConversationRequest,
  type ShapeSpec,
  type SourcePart,
  type Takes,
  type TextPart,
  type ToolCall,
  type ToolMessage,
  type ToolResult,
  type ToolSpec,
  type Usage,
  type UserMessage,
} from "@ai-patterns/conversation";

// ── Wire types (Anthropic Messages API /v1/messages) ────────────────────────

export type AnthropicErrorType =
  | "invalid_request_error"
  | "authentication_error"
  | "permission_error"
  | "not_found_error"
  | "request_too_large"
  | "rate_limit_error"
  | "api_error"
  | "overloaded_error";

export type AnthropicErrorPayload = {
  type: "error";
  error: {
    type: AnthropicErrorType;
    message: string;
  };
};

export type AnthropicStopReason =
  | "end_turn"
  | "max_tokens"
  | "stop_sequence"
  | "tool_use"
  | "pause_turn"
  | "refusal"
  | "model_context_window_exceeded"
  | "compaction";

export type AnthropicUsage = {
  input_tokens: number;
  output_tokens: number;
  cache_creation_input_tokens: number;
  cache_read_input_tokens: number;
  output_tokens_details?: { thinking_tokens: number } | null;
};

export type AnthropicTextBlock = {
  type: "text";
  text: string;
  citations?: unknown[] | null;
};

export type AnthropicThinkingBlock = {
  type: "thinking";
  thinking: string;
  signature: string;
};

export type AnthropicRedactedThinkingBlock = {
  type: "redacted_thinking";
  data: string;
};

export type AnthropicToolUseBlock = {
  type: "tool_use";
  id: string;
  name: string;
  input: unknown;
  toolset_name?: string;
};

export type AnthropicContentBlock =
  | AnthropicTextBlock
  | AnthropicThinkingBlock
  | AnthropicRedactedThinkingBlock
  | AnthropicToolUseBlock
  | { type: string; [key: string]: unknown };

export type AnthropicMessageResponse = {
  id: string;
  type: "message";
  role: "assistant";
  content: AnthropicContentBlock[];
  model: string;
  stop_reason: AnthropicStopReason | null;
  stop_sequence: string | null;
  stop_details?: Record<string, unknown> | null;
  container?: Record<string, unknown> | null;
  usage: AnthropicUsage;
};

export type AnthropicContentBlockDelta =
  | { type: "text_delta"; text: string }
  | { type: "thinking_delta"; thinking: string }
  | { type: "signature_delta"; signature: string }
  | { type: "input_json_delta"; partial_json: string }
  | { type: "citations_delta"; citation: Record<string, unknown> };

export type AnthropicStreamEvent =
  | { type: "message_start"; message: AnthropicMessageResponse }
  | {
      type: "content_block_start";
      index: number;
      content_block: AnthropicContentBlock;
    }
  | {
      type: "content_block_delta";
      index: number;
      delta: AnthropicContentBlockDelta;
    }
  | { type: "content_block_stop"; index: number }
  | {
      type: "message_delta";
      delta: {
        stop_reason: AnthropicStopReason | null;
        stop_sequence: string | null;
        stop_details?: Record<string, unknown> | null;
        container?: Record<string, unknown> | null;
      };
      usage: AnthropicUsage;
    }
  | { type: "message_stop" }
  | AnthropicErrorPayload;

// ── Endpoint types ──────────────────────────────────────────────────────────

/** Settings extracted from an Anthropic `/v1/messages` request body. */
export type AnthropicRequestSettings = {
  model: string;
  max_tokens: number;
  [key: string]: unknown;
};

/** A `@ai-patterns/conversation` request decoded from an Anthropic `/v1/messages` body. */
export type AnthropicEndpointRequest = ConversationRequest<PortableMessage> & {
  settings: AnthropicRequestSettings;
};

/** Result of decoding an Anthropic `/v1/messages` request body. */
export type DecodedAnthropicRequest = {
  request: AnthropicEndpointRequest;
  stream: boolean;
  model: string;
};

/**
 * How multi-turn streams (such as `@ai-patterns/agent-loop`, which emit `ToolResult`
 * and multiple `End` chunks) are emitted:
 * - `"stream"` (default for `encodeEvents` / streaming requests): streams chunks
 *   with zero buffering, skips `ToolResult` chunks, sums usage across turns, and
 *   uses the final turn's `stop_reason`.
 * - `"final"` (default for `encodeMessage` / non-streaming requests): emits only
 *   the final model turn (plus any immediately preceding paused turns), hiding
 *   internal agent tool calls and their results while still summing total usage.
 * - `"all"`: includes all model turns in order (only differs from `"stream"` on
 *   non-streaming calls).
 */
export type MultiTurnMode = "stream" | "final" | "all";

export type DecodeOptions = {
  /** Provider name used in `settings`, `details`, and `native` parts. Defaults to `"anthropic"`. */
  providerName?: string;
};

export type EncodeOptions = {
  /** Model name used when the provider's `End` does not report one. */
  model?: string;
  /** Provider name matched for `native` parts, citations, and response details. Defaults to `"anthropic"`. */
  providerName?: string;
  /** Custom message id generator. Defaults to `msg_<24 hex chars>`. */
  id?: () => string;
  /** How multi-turn streams are represented. */
  turns?: MultiTurnMode;
};

export type ErrorMapping = {
  status: number;
  type: AnthropicErrorType;
  message: string;
};

export type AnthropicEndpointOptions = {
  /** Provider name used in `settings`, `details`, and `native` parts. Defaults to `"anthropic"`. */
  providerName?: string;
  /** Custom message id generator. Defaults to `msg_<24 hex chars>`. */
  id?: () => string;
  /** Custom request id generator for the `request-id` response header. Defaults to `req_<24 hex chars>`. */
  requestId?: () => string;
  /** How multi-turn streams are represented. Defaults to `"stream"` for streaming and `"final"` for non-streaming. */
  turns?: MultiTurnMode;
  /** Optional hook to map provider errors to custom HTTP status, Anthropic error type, and message. */
  onError?: (error: unknown) => ErrorMapping | undefined;
};

/** Standard Web Fetch handler signature (`(request: Request) => Promise<Response>`). */
export type FetchHandler = (request: Request) => Promise<Response>;

/** Error carrying an HTTP status code and Anthropic API error type. */
export class AnthropicEndpointError extends Error {
  readonly status: number;
  readonly errorType: AnthropicErrorType;

  constructor(
    message: string,
    status = 400,
    errorType: AnthropicErrorType = errorTypeForStatus(status),
  ) {
    super(message);
    this.name = "AnthropicEndpointError";
    this.status = status;
    this.errorType = errorType;
  }
}

// ── Small helpers ───────────────────────────────────────────────────────────

const DEFAULT_PROVIDER = "anthropic";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const randomHex = (): string => crypto.randomUUID().replaceAll("-", "").slice(0, 24);
const defaultMessageId = (): string => `msg_${randomHex()}`;
const defaultRequestId = (): string => `req_${randomHex()}`;

const base64Encode = (bytes: Uint8Array): string => {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
};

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

function badRequest(message: string): never {
  throw new AnthropicEndpointError(message, 400, "invalid_request_error");
}

const errorTypeForStatus = (status: number): AnthropicErrorType => {
  switch (status) {
    case 400:
    case 405:
      return "invalid_request_error";
    case 401:
      return "authentication_error";
    case 403:
      return "permission_error";
    case 404:
      return "not_found_error";
    case 413:
      return "request_too_large";
    case 429:
      return "rate_limit_error";
    case 529:
      return "overloaded_error";
    default:
      return "api_error";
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
  if (error instanceof AnthropicEndpointError) {
    return {
      status: error.status,
      type: error.errorType,
      message: error.message,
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
    };
  }
  return {
    status: 500,
    type: "api_error",
    message: errorMessage(error),
  };
};

const inferImageMediaType = (url: string): string => {
  const path = url.split(/[?#]/, 1)[0]?.toLowerCase() ?? "";
  if (path.endsWith(".jpg") || path.endsWith(".jpeg")) return "image/jpeg";
  if (path.endsWith(".gif")) return "image/gif";
  if (path.endsWith(".webp")) return "image/webp";
  return "image/png";
};

// ── Inbound decoding: Anthropic /v1/messages JSON -> Conversation Request ───

const decodeImageBlock = (
  block: Record<string, unknown>,
  providerName: string,
): FilePart => {
  const { source, cache_control } = block;
  if (!isRecord(source) || typeof source.type !== "string")
    badRequest("image block requires a source object with a type");

  const settings =
    cache_control !== undefined
      ? { settings: under(providerName, { cache_control }) }
      : {};

  if (source.type === "base64") {
    if (typeof source.media_type !== "string" || typeof source.data !== "string")
      badRequest("base64 image source requires string media_type and data");
    return {
      type: "file",
      mediaType: source.media_type,
      data: source.data,
      ...settings,
    };
  }
  if (source.type === "url") {
    if (typeof source.url !== "string")
      badRequest("url image source requires a string url");
    return {
      type: "file",
      mediaType: inferImageMediaType(source.url),
      url: source.url,
      ...settings,
    };
  }
  return badRequest(`unsupported image source type "${source.type}"`);
};

const decodeDocumentBlock = (
  block: Record<string, unknown>,
  providerName: string,
): FilePart => {
  const { type: _type, source, ...rest } = block;
  if (!isRecord(source) || typeof source.type !== "string")
    badRequest("document block requires a source object with a type");

  const settings =
    Object.keys(rest).length > 0 ? { settings: under(providerName, rest) } : {};

  if (source.type === "base64") {
    if (typeof source.media_type !== "string" || typeof source.data !== "string")
      badRequest("base64 document source requires string media_type and data");
    return {
      type: "file",
      mediaType: source.media_type,
      data: source.data,
      ...settings,
    };
  }
  if (source.type === "url") {
    if (typeof source.url !== "string")
      badRequest("url document source requires a string url");
    return {
      type: "file",
      mediaType: "application/pdf",
      url: source.url,
      ...settings,
    };
  }
  if (source.type === "text") {
    if (typeof source.data !== "string")
      badRequest("text document source requires a string data field");
    const mediaType =
      typeof source.media_type === "string" ? source.media_type : "text/plain";
    const bytes = new TextEncoder().encode(source.data);
    return {
      type: "file",
      mediaType,
      data: base64Encode(bytes),
      ...settings,
    };
  }
  return badRequest(`unsupported document source type "${source.type}"`);
};

const decodeToolResultBlock = (
  block: Record<string, unknown>,
  providerName: string,
): ToolResult => {
  if (typeof block.tool_use_id !== "string" || block.tool_use_id === "")
    badRequest("tool_result block requires a non-empty string tool_use_id");

  const parts: (TextPart | FilePart)[] = [];
  let browserState: Record<string, unknown> | undefined;

  if (typeof block.content === "string") {
    parts.push(textPart(block.content));
  } else if (Array.isArray(block.content)) {
    for (const item of block.content) {
      if (!isRecord(item) || typeof item.type !== "string")
        badRequest("tool_result content items must be objects with a type");
      switch (item.type) {
        case "text":
          if (typeof item.text !== "string")
            badRequest("tool_result text block requires a string text");
          parts.push(textPart(item.text));
          break;
        case "image":
          parts.push(decodeImageBlock(item, providerName));
          break;
        case "document":
          parts.push(decodeDocumentBlock(item, providerName));
          break;
        case "browser_state": {
          const { type: _t, ...state } = item;
          browserState = state;
          break;
        }
        default:
          badRequest(`unsupported tool_result content block type "${item.type}"`);
      }
    }
  } else if (block.content !== undefined) {
    badRequest("tool_result content must be a string or an array of blocks");
  }

  const vendorSettings: Record<string, unknown> = {};
  if (block.cache_control !== undefined)
    vendorSettings.cache_control = block.cache_control;
  if (browserState !== undefined) vendorSettings.browser_state = browserState;

  return {
    type: "tool_result",
    id: block.tool_use_id,
    content: parts,
    ...(block.is_error === true && { error: true }),
    ...(Object.keys(vendorSettings).length > 0 && {
      settings: under(providerName, vendorSettings),
    }),
  };
};

const decodeCitation = (
  citation: Record<string, unknown>,
  span: number,
  providerName: string,
): SourcePart => {
  const title =
    typeof citation.document_title === "string"
      ? citation.document_title
      : typeof citation.title === "string"
        ? citation.title
        : undefined;
  return {
    type: "source",
    span,
    ...(typeof citation.cited_text === "string" && { quote: citation.cited_text }),
    ...(title !== undefined && { title }),
    ...(typeof citation.url === "string" && { url: citation.url }),
    details: under(providerName, citation),
  };
};

const decodeUserMessage = (
  content: unknown,
  providerName: string,
): PortableMessage[] => {
  if (typeof content === "string")
    return [{ from: "user", content: [textPart(content)] }];
  if (!Array.isArray(content) || content.length === 0)
    badRequest("user message content must be a string or a non-empty array");

  const out: PortableMessage[] = [];
  let userParts: (TextPart | FilePart)[] = [];
  let toolResults: ToolResult[] = [];

  const flushUser = () => {
    if (userParts.length > 0) {
      out.push({ from: "user", content: userParts });
      userParts = [];
    }
  };
  const flushTools = () => {
    if (toolResults.length > 0) {
      out.push({ from: "tool", content: toolResults });
      toolResults = [];
    }
  };

  for (const block of content) {
    if (!isRecord(block) || typeof block.type !== "string")
      badRequest("user content blocks must be objects with a string type");
    switch (block.type) {
      case "tool_result":
        flushUser();
        toolResults.push(decodeToolResultBlock(block, providerName));
        break;
      case "text":
        flushTools();
        if (typeof block.text !== "string")
          badRequest("text block requires a string text");
        userParts.push({
          type: "text",
          text: block.text,
          ...(block.cache_control !== undefined && {
            settings: under(providerName, { cache_control: block.cache_control }),
          }),
        });
        break;
      case "image":
        flushTools();
        userParts.push(decodeImageBlock(block, providerName));
        break;
      case "document":
        flushTools();
        userParts.push(decodeDocumentBlock(block, providerName));
        break;
      default:
        badRequest(`unsupported user content block type "${block.type}"`);
    }
  }
  flushTools();
  flushUser();
  return out;
};

const decodeAssistantMessage = (
  content: unknown,
  providerName: string,
): ModelMessage<
  TextPart | FilePart | SourcePart | ToolCall | NativePart
> => {
  if (typeof content === "string")
    return { from: "model", content: [textPart(content)] };
  if (!Array.isArray(content))
    badRequest("assistant message content must be a string or an array");

  const parts: (TextPart | FilePart | SourcePart | ToolCall | NativePart)[] = [];
  for (const block of content) {
    if (!isRecord(block) || typeof block.type !== "string")
      badRequest("assistant content blocks must be objects with a string type");
    switch (block.type) {
      case "text": {
        if (typeof block.text !== "string")
          badRequest("assistant text block requires a string text");
        parts.push({
          type: "text",
          text: block.text,
          ...(block.cache_control !== undefined && {
            settings: under(providerName, { cache_control: block.cache_control }),
          }),
        });
        if (Array.isArray(block.citations)) {
          for (const citation of block.citations) {
            if (isRecord(citation))
              parts.push(decodeCitation(citation, block.text.length, providerName));
          }
        }
        break;
      }
      case "tool_use": {
        if (typeof block.id !== "string" || block.id === "")
          badRequest("tool_use block requires a non-empty string id");
        if (typeof block.name !== "string" || block.name === "")
          badRequest("tool_use block requires a non-empty string name");
        parts.push({
          type: "tool_call",
          id: block.id,
          name: block.name,
          input: block.input ?? {},
          ...(typeof block.toolset_name === "string" && {
            details: under(providerName, { toolset_name: block.toolset_name }),
          }),
          ...(block.cache_control !== undefined && {
            settings: under(providerName, { cache_control: block.cache_control }),
          }),
        });
        break;
      }
      default:
        // Thinking, redacted_thinking, server_tool_use, and other Anthropic blocks
        // travel as native parts under `providerName`.
        parts.push({
          type: "native",
          provider: providerName,
          value: block,
        });
        break;
    }
  }
  return { from: "model", content: parts };
};

const decodeSystem = (
  system: unknown,
  providerName: string,
): TextPart[] | undefined => {
  if (system === undefined) return undefined;
  if (typeof system === "string")
    return system === "" ? undefined : [textPart(system)];
  if (!Array.isArray(system))
    badRequest("system must be a string or an array of text blocks");

  const parts: TextPart[] = [];
  for (const block of system) {
    if (!isRecord(block) || block.type !== "text" || typeof block.text !== "string")
      badRequest("each system block must be a text block with a string text");
    parts.push({
      type: "text",
      text: block.text,
      ...(block.cache_control !== undefined && {
        settings: under(providerName, { cache_control: block.cache_control }),
      }),
    });
  }
  return parts.length > 0 ? parts : undefined;
};

const decodeTools = (
  rawTools: unknown,
  providerName: string,
): { tools?: ToolSpec[]; ownTools?: Record<string, unknown>[] } => {
  if (rawTools === undefined) return {};
  if (!Array.isArray(rawTools)) badRequest("tools must be an array");

  const custom: ToolSpec[] = [];
  const own: Record<string, unknown>[] = [];

  for (const entry of rawTools) {
    if (!isRecord(entry)) badRequest("each tool must be an object");
    if (typeof entry.type === "string" && entry.type !== "custom") {
      own.push(entry);
      continue;
    }
    if (typeof entry.name !== "string" || entry.name === "")
      badRequest("each custom tool requires a non-empty string name");
    if (!isRecord(entry.input_schema))
      badRequest(`tool "${entry.name}" requires an input_schema object`);
    const {
      name,
      description,
      input_schema,
      type: _type,
      ...extra
    } = entry;
    custom.push({
      name,
      description: typeof description === "string" ? description : "",
      schema: input_schema,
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

const decodeOutputConfig = (
  outputConfig: unknown,
): { shape?: ShapeSpec; remainingOutputConfig?: unknown } => {
  if (outputConfig === undefined) return {};
  if (!isRecord(outputConfig))
    return { remainingOutputConfig: outputConfig };
  const { format, ...rest } = outputConfig;
  if (
    isRecord(format) &&
    format.type === "json_schema" &&
    isRecord(format.schema)
  ) {
    return {
      shape: { schema: format.schema },
      ...(Object.keys(rest).length > 0 && { remainingOutputConfig: rest }),
    };
  }
  return { remainingOutputConfig: outputConfig };
};

/**
 * Decodes an Anthropic `/v1/messages` JSON request body into a
 * `@ai-patterns/conversation` request plus the `stream` transport flag.
 *
 * Throws `AnthropicEndpointError` (status 400, `invalid_request_error`) when
 * required fields are missing or malformed.
 */
export const decode = (
  body: unknown,
  options: DecodeOptions = {},
): DecodedAnthropicRequest => {
  const providerName = options.providerName ?? DEFAULT_PROVIDER;
  if (!isRecord(body)) badRequest("request body must be a JSON object");

  const {
    model,
    max_tokens,
    messages: rawMessages,
    system: rawSystem,
    tools: rawTools,
    output_config: rawOutputConfig,
    stream: rawStream,
    ...rest
  } = body;

  if (typeof model !== "string" || model === "")
    badRequest("model must be a non-empty string");
  if (
    typeof max_tokens !== "number" ||
    !Number.isInteger(max_tokens) ||
    max_tokens <= 0
  )
    badRequest("max_tokens must be a positive integer");
  if (!Array.isArray(rawMessages) || rawMessages.length === 0)
    badRequest("messages must be a non-empty array");
  if (rawStream !== undefined && typeof rawStream !== "boolean")
    badRequest("stream must be a boolean");

  const messages: PortableMessage[] = [];
  for (const item of rawMessages) {
    if (!isRecord(item) || typeof item.role !== "string")
      badRequest("each message must be an object with a string role");
    if (item.role === "user") {
      messages.push(...decodeUserMessage(item.content, providerName));
    } else if (item.role === "assistant") {
      messages.push(decodeAssistantMessage(item.content, providerName));
    } else {
      badRequest(`unsupported message role "${item.role}"`);
    }
  }

  const system = decodeSystem(rawSystem, providerName);
  const { tools, ownTools } = decodeTools(rawTools, providerName);
  const { shape, remainingOutputConfig } = decodeOutputConfig(rawOutputConfig);

  const settings: AnthropicRequestSettings = {
    ...rest,
    model,
    max_tokens,
    ...(ownTools !== undefined && { tools: ownTools }),
    ...(remainingOutputConfig !== undefined && {
      output_config: remainingOutputConfig,
    }),
  };

  const request: AnthropicEndpointRequest = {
    ...(system !== undefined && { system }),
    messages,
    ...(tools !== undefined && { tools }),
    ...(shape !== undefined && { shape }),
    settings,
  };

  return {
    request,
    stream: rawStream ?? false,
    model,
  };
};

// ── Outbound encoding helpers ───────────────────────────────────────────────

const KNOWN_STOP_REASONS = new Set<string>([
  "end_turn",
  "max_tokens",
  "stop_sequence",
  "tool_use",
  "pause_turn",
  "refusal",
  "model_context_window_exceeded",
  "compaction",
]);

const toAnthropicUsage = (usage: Usage | undefined): AnthropicUsage => {
  if (!usage) {
    return {
      input_tokens: 0,
      output_tokens: 0,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 0,
    };
  }
  const cacheRead = usage.cacheRead ?? 0;
  const cacheWrite = usage.cacheWrite ?? 0;
  return {
    input_tokens: Math.max(0, usage.input - cacheRead - cacheWrite),
    output_tokens: usage.output,
    cache_creation_input_tokens: cacheWrite,
    cache_read_input_tokens: cacheRead,
    ...(usage.reasoning !== undefined && {
      output_tokens_details: { thinking_tokens: usage.reasoning },
    }),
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

const toStopReason = (
  reason: Reason,
  hasToolCall: boolean,
  vendorDetails: unknown,
): AnthropicStopReason => {
  if (
    isRecord(vendorDetails) &&
    typeof vendorDetails.stop_reason === "string" &&
    KNOWN_STOP_REASONS.has(vendorDetails.stop_reason)
  ) {
    const native = vendorDetails.stop_reason as AnthropicStopReason;
    // Preserve more specific Anthropic stop reasons when they agree with `reason`.
    if (
      (reason === "stop" &&
        (native === "stop_sequence" ||
          native === "end_turn" ||
          native === "tool_use")) ||
      (reason === "length" &&
        (native === "max_tokens" ||
          native === "model_context_window_exceeded")) ||
      (reason === "refusal" && native === "refusal") ||
      (reason === "pause" && native === "pause_turn") ||
      (reason === "unknown" && native === "compaction")
    ) {
      return native;
    }
  }
  switch (reason) {
    case "stop":
      return hasToolCall ? "tool_use" : "end_turn";
    case "length":
      return "max_tokens";
    case "refusal":
      return "refusal";
    case "pause":
      return "pause_turn";
    case "unknown":
      return "end_turn";
  }
};

const extraEndFields = (vendorDetails: unknown) => {
  if (!isRecord(vendorDetails)) return { stop_sequence: null as string | null };
  return {
    stop_sequence:
      typeof vendorDetails.stop_sequence === "string"
        ? vendorDetails.stop_sequence
        : null,
    ...(isRecord(vendorDetails.stop_details) && {
      stop_details: vendorDetails.stop_details,
    }),
    ...(isRecord(vendorDetails.container) && {
      container: vendorDetails.container,
    }),
  };
};

const isAnthropicThinkingNative = (
  part: Part | undefined,
  providerName: string,
): part is NativePart =>
  part !== undefined &&
  isNative(part) &&
  part.provider === providerName &&
  isRecord(part.value) &&
  (part.value.type === "thinking" || part.value.type === "redacted_thinking");

const toolsetOf = (call: ToolCall, providerName: string): string | undefined => {
  const details = entryOf(call.details, providerName);
  return isRecord(details) && typeof details.toolset_name === "string"
    ? details.toolset_name
    : undefined;
};

const partsToBlocks = (
  parts: readonly Part[],
  providerName: string,
): AnthropicContentBlock[] => {
  const blocks: AnthropicContentBlock[] = [];
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!;
    if (isText(part)) {
      const citations: Record<string, unknown>[] = [];
      let j = i + 1;
      while (j < parts.length && isSource(parts[j]!)) {
        const citation = entryOf(parts[j]!.details, providerName);
        if (isRecord(citation)) citations.push(citation);
        j++;
      }
      i = j - 1;
      blocks.push({
        type: "text",
        text: part.text,
        ...(citations.length > 0 && { citations }),
      });
      continue;
    }
    if (isReasoning(part)) {
      // When followed immediately by Anthropic's native thinking / redacted_thinking
      // block, let the native block emit once so signature/redaction is preserved
      // without duplicating the thinking block.
      if (isAnthropicThinkingNative(parts[i + 1], providerName)) continue;
      if (part.text !== "") {
        blocks.push({
          type: "thinking",
          thinking: part.text,
          signature: "",
        });
      }
      continue;
    }
    if (isToolCall(part)) {
      const toolset = toolsetOf(part, providerName);
      blocks.push({
        type: "tool_use",
        id: part.id,
        name: part.name,
        input: part.input ?? {},
        ...(toolset !== undefined && { toolset_name: toolset }),
      });
      continue;
    }
    if (isNative(part)) {
      if (
        part.provider === providerName &&
        isRecord(part.value) &&
        typeof part.value.type === "string"
      ) {
        blocks.push(part.value as AnthropicContentBlock);
      }
      continue;
    }
    // `tool_input`, standalone/foreign `source`, and model-generated `file` parts
    // have no Anthropic assistant output block and are ignored cleanly.
  }
  return blocks;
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
  // `"final"`: final turn plus any immediately preceding paused turns.
  let first = reply.length - 1;
  while (isPausedTurn(reply[first - 1])) first--;
  return reply
    .slice(first)
    .filter((message): message is ModelMessage<Out> => message.from === "model");
};

// ── Outbound non-streaming: Conversation stream -> Anthropic Message JSON ───

/**
 * Folds a `@ai-patterns/conversation` stream into a complete Anthropic
 * `Message` JSON object (for `stream: false` responses).
 */
export const encodeMessage = async <Out extends Part>(
  stream: AsyncIterable<Out | ToolResult | End>,
  options: EncodeOptions = {},
): Promise<AnthropicMessageResponse> => {
  const providerName = options.providerName ?? DEFAULT_PROVIDER;
  const turnsMode = options.turns ?? "final";
  const reply = await collect(stream);
  const selected = selectModelTurns(reply, turnsMode);
  const lastTurn = selected.at(-1)!;

  const combinedParts = selected.flatMap((turn) => turn.content);
  const content = partsToBlocks(combinedParts, providerName);
  const hasToolCall = lastTurn.content.some(isToolCall);
  const vendorDetails = entryOf(lastTurn.details, providerName);

  const hasUsage = reply.some(
    (message) => message.from === "model" && message.usage !== undefined,
  );
  const aggregatedUsage = hasUsage ? totalUsage(reply) : undefined;
  // Preserve whether `reasoning` was actually reported by any turn.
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

  return {
    id: lastTurn.id ?? options.id?.() ?? defaultMessageId(),
    type: "message",
    role: "assistant",
    content,
    model: lastTurn.model ?? options.model ?? "unknown",
    stop_reason: toStopReason(lastTurn.end ?? "stop", hasToolCall, vendorDetails),
    ...extraEndFields(vendorDetails),
    usage: toAnthropicUsage(usage),
  };
};

// ── Outbound streaming: Conversation stream -> Anthropic SSE events ─────────

const messageToEvents = function* (
  message: AnthropicMessageResponse,
): Iterable<AnthropicStreamEvent> {
  yield {
    type: "message_start",
    message: {
      id: message.id,
      type: "message",
      role: "assistant",
      content: [],
      model: message.model,
      stop_reason: null,
      stop_sequence: null,
      usage: {
        input_tokens: 0,
        output_tokens: 0,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 0,
      },
    },
  };

  for (let index = 0; index < message.content.length; index++) {
    const block = message.content[index]!;
    if (block.type === "text" && typeof block.text === "string") {
      yield {
        type: "content_block_start",
        index,
        content_block: { type: "text", text: "" },
      };
      if (block.text !== "") {
        yield {
          type: "content_block_delta",
          index,
          delta: { type: "text_delta", text: block.text },
        };
      }
      if (Array.isArray(block.citations)) {
        for (const citation of block.citations) {
          if (isRecord(citation)) {
            yield {
              type: "content_block_delta",
              index,
              delta: { type: "citations_delta", citation },
            };
          }
        }
      }
      yield { type: "content_block_stop", index };
    } else if (
      block.type === "thinking" &&
      typeof block.thinking === "string"
    ) {
      yield {
        type: "content_block_start",
        index,
        content_block: { type: "thinking", thinking: "", signature: "" },
      };
      if (block.thinking !== "") {
        yield {
          type: "content_block_delta",
          index,
          delta: { type: "thinking_delta", thinking: block.thinking },
        };
      }
      if (typeof block.signature === "string" && block.signature !== "") {
        yield {
          type: "content_block_delta",
          index,
          delta: { type: "signature_delta", signature: block.signature },
        };
      }
      yield { type: "content_block_stop", index };
    } else if (
      block.type === "tool_use" &&
      typeof block.id === "string" &&
      typeof block.name === "string"
    ) {
      yield {
        type: "content_block_start",
        index,
        content_block: {
          type: "tool_use",
          id: block.id,
          name: block.name,
          input: {},
          ...(typeof block.toolset_name === "string" && {
            toolset_name: block.toolset_name,
          }),
        },
      };
      yield {
        type: "content_block_delta",
        index,
        delta: {
          type: "input_json_delta",
          partial_json: JSON.stringify(block.input ?? {}),
        },
      };
      yield { type: "content_block_stop", index };
    } else {
      yield { type: "content_block_start", index, content_block: block };
      yield { type: "content_block_stop", index };
    }
  }

  yield {
    type: "message_delta",
    delta: {
      stop_reason: message.stop_reason,
      stop_sequence: message.stop_sequence,
      ...(message.stop_details !== undefined && {
        stop_details: message.stop_details,
      }),
      ...(message.container !== undefined && {
        container: message.container,
      }),
    },
    usage: message.usage,
  };
  yield { type: "message_stop" };
};

type OpenBlock =
  | { kind: "text"; index: number; cited: boolean }
  | { kind: "thinking"; index: number; hasText: boolean }
  | {
      kind: "tool_use";
      index: number;
      id: string;
      name: string;
      emittedJson: boolean;
    };

/**
 * Translates a `@ai-patterns/conversation` stream into Anthropic Messages API
 * SSE event objects (`message_start`, `content_block_*`, `message_delta`,
 * `message_stop`).
 *
 * In `"stream"` mode (default), chunks are emitted with zero buffering as they
 * arrive; `message_start` is emitted lazily on the first chunk so providers
 * that throw before yielding anything fail before streaming begins.
 */
export const encodeEvents = async function* <Out extends Part>(
  stream: AsyncIterable<Out | ToolResult | End>,
  options: EncodeOptions = {},
): AsyncIterable<AnthropicStreamEvent> {
  if (options.turns === "final") {
    const message = await encodeMessage(stream, { ...options, turns: "final" });
    yield* messageToEvents(message);
    return;
  }

  const providerName = options.providerName ?? DEFAULT_PROVIDER;
  const makeId = options.id ?? defaultMessageId;
  const fallbackModel = options.model ?? "unknown";

  let started = false;
  let blockIndex = 0;
  let open: OpenBlock | null = null;
  let turnHasToolCall = false;
  let lastTurnHadToolCall = false;
  let lastEnd: End | undefined;
  let totalTurnUsage: Usage | undefined;

  const ensureStarted = (
    id?: string,
    model?: string,
  ): AnthropicStreamEvent | undefined => {
    if (started) return undefined;
    started = true;
    return {
      type: "message_start",
      message: {
        id: id ?? makeId(),
        type: "message",
        role: "assistant",
        content: [],
        model: model ?? fallbackModel,
        stop_reason: null,
        stop_sequence: null,
        usage: {
          input_tokens: 0,
          output_tokens: 0,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 0,
        },
      },
    };
  };

  const closeOpen = (): AnthropicStreamEvent | undefined => {
    if (!open) return undefined;
    const { index } = open;
    open = null;
    blockIndex = index + 1;
    return { type: "content_block_stop", index };
  };

  for await (const chunk of stream) {
    if (isToolResult(chunk)) {
      const closed = closeOpen();
      if (closed) yield closed;
      continue;
    }

    if (isEnd(chunk)) {
      const closed = closeOpen();
      if (closed) yield closed;
      lastEnd = chunk;
      totalTurnUsage = addUsage(totalTurnUsage, chunk.usage);
      lastTurnHadToolCall = turnHasToolCall;
      turnHasToolCall = false;
      continue;
    }

    if (isText(chunk)) {
      const startEvent = ensureStarted();
      if (startEvent) yield startEvent;
      if (open?.kind !== "text" || open.cited) {
        const closed = closeOpen();
        if (closed) yield closed;
        const index = blockIndex;
        open = { kind: "text", index, cited: false };
        yield {
          type: "content_block_start",
          index,
          content_block: { type: "text", text: "" },
        };
      }
      if (chunk.text !== "") {
        yield {
          type: "content_block_delta",
          index: open.index,
          delta: { type: "text_delta", text: chunk.text },
        };
      }
      continue;
    }

    if (isSource(chunk)) {
      const citation = entryOf(chunk.details, providerName);
      if (isRecord(citation) && open?.kind === "text") {
        open.cited = true;
        yield {
          type: "content_block_delta",
          index: open.index,
          delta: { type: "citations_delta", citation },
        };
      }
      continue;
    }

    if (isReasoning(chunk)) {
      if (open?.kind === "thinking") {
        if (chunk.text !== "") {
          open.hasText = true;
          yield {
            type: "content_block_delta",
            index: open.index,
            delta: { type: "thinking_delta", thinking: chunk.text },
          };
        }
        continue;
      }
      if (chunk.text === "") {
        // Empty reasoning marks the start of thinking or redacted_thinking; wait
        // for thinking text or the native block before opening a block.
        const closed = closeOpen();
        if (closed) yield closed;
        continue;
      }
      const startEvent = ensureStarted();
      if (startEvent) yield startEvent;
      const closed = closeOpen();
      if (closed) yield closed;
      const index = blockIndex;
      open = { kind: "thinking", index, hasText: true };
      yield {
        type: "content_block_start",
        index,
        content_block: { type: "thinking", thinking: "", signature: "" },
      };
      yield {
        type: "content_block_delta",
        index,
        delta: { type: "thinking_delta", thinking: chunk.text },
      };
      continue;
    }

    if (isToolInput(chunk)) {
      const startEvent = ensureStarted();
      if (startEvent) yield startEvent;
      if (open?.kind !== "tool_use" || open.id !== chunk.id) {
        const closed = closeOpen();
        if (closed) yield closed;
        const index = blockIndex;
        open = {
          kind: "tool_use",
          index,
          id: chunk.id,
          name: chunk.name,
          emittedJson: false,
        };
        yield {
          type: "content_block_start",
          index,
          content_block: {
            type: "tool_use",
            id: chunk.id,
            name: chunk.name,
            input: {},
          },
        };
      }
      if (chunk.text !== "") {
        open.emittedJson = true;
        yield {
          type: "content_block_delta",
          index: open.index,
          delta: { type: "input_json_delta", partial_json: chunk.text },
        };
      }
      continue;
    }

    if (isToolCall(chunk)) {
      turnHasToolCall = true;
      const startEvent = ensureStarted();
      if (startEvent) yield startEvent;
      if (open?.kind === "tool_use" && open.id === chunk.id) {
        if (!open.emittedJson) {
          yield {
            type: "content_block_delta",
            index: open.index,
            delta: {
              type: "input_json_delta",
              partial_json: JSON.stringify(chunk.input ?? {}),
            },
          };
        }
        const closed = closeOpen();
        if (closed) yield closed;
      } else {
        const closed = closeOpen();
        if (closed) yield closed;
        const index = blockIndex;
        const toolset = toolsetOf(chunk, providerName);
        yield {
          type: "content_block_start",
          index,
          content_block: {
            type: "tool_use",
            id: chunk.id,
            name: chunk.name,
            input: {},
            ...(toolset !== undefined && { toolset_name: toolset }),
          },
        };
        yield {
          type: "content_block_delta",
          index,
          delta: {
            type: "input_json_delta",
            partial_json: JSON.stringify(chunk.input ?? {}),
          },
        };
        yield { type: "content_block_stop", index };
        blockIndex = index + 1;
      }
      continue;
    }

    if (isNative(chunk)) {
      if (
        chunk.provider !== providerName ||
        !isRecord(chunk.value) ||
        typeof chunk.value.type !== "string"
      ) {
        continue;
      }
      const startEvent = ensureStarted();
      if (startEvent) yield startEvent;

      if (chunk.value.type === "thinking") {
        if (open?.kind === "thinking") {
          if (
            !open.hasText &&
            typeof chunk.value.thinking === "string" &&
            chunk.value.thinking !== ""
          ) {
            yield {
              type: "content_block_delta",
              index: open.index,
              delta: { type: "thinking_delta", thinking: chunk.value.thinking },
            };
          }
          if (
            typeof chunk.value.signature === "string" &&
            chunk.value.signature !== ""
          ) {
            yield {
              type: "content_block_delta",
              index: open.index,
              delta: {
                type: "signature_delta",
                signature: chunk.value.signature,
              },
            };
          }
          const closed = closeOpen();
          if (closed) yield closed;
        } else {
          const closed = closeOpen();
          if (closed) yield closed;
          const index = blockIndex;
          yield {
            type: "content_block_start",
            index,
            content_block: { type: "thinking", thinking: "", signature: "" },
          };
          if (
            typeof chunk.value.thinking === "string" &&
            chunk.value.thinking !== ""
          ) {
            yield {
              type: "content_block_delta",
              index,
              delta: { type: "thinking_delta", thinking: chunk.value.thinking },
            };
          }
          if (
            typeof chunk.value.signature === "string" &&
            chunk.value.signature !== ""
          ) {
            yield {
              type: "content_block_delta",
              index,
              delta: {
                type: "signature_delta",
                signature: chunk.value.signature,
              },
            };
          }
          yield { type: "content_block_stop", index };
          blockIndex = index + 1;
        }
        continue;
      }

      const closed = closeOpen();
      if (closed) yield closed;
      const index = blockIndex;
      yield {
        type: "content_block_start",
        index,
        content_block: chunk.value as AnthropicContentBlock,
      };
      yield { type: "content_block_stop", index };
      blockIndex = index + 1;
    }
  }

  if (!lastEnd) throw new Error("stream finished without an end chunk");

  const startEvent = ensureStarted(lastEnd.id, lastEnd.model);
  if (startEvent) yield startEvent;

  const closed = closeOpen();
  if (closed) yield closed;

  const vendorDetails = entryOf(lastEnd.details, providerName);
  yield {
    type: "message_delta",
    delta: {
      stop_reason: toStopReason(
        lastEnd.reason,
        lastTurnHadToolCall,
        vendorDetails,
      ),
      ...extraEndFields(vendorDetails),
    },
    usage: toAnthropicUsage(totalTurnUsage),
  };
  yield { type: "message_stop" };
};

// ── SSE serialization ───────────────────────────────────────────────────────

const formatEvent = (event: AnthropicStreamEvent): string =>
  `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;

/**
 * Serializes Anthropic stream events into a standard UTF-8 SSE `ReadableStream`.
 *
 * Errors thrown while pulling events after the stream has started are emitted as
 * standard Anthropic `event: error` SSE frames instead of terminating with an
 * unframed stream error. Cancelling the stream closes the underlying iterator.
 */
export const sse = (
  events: AsyncIterable<AnthropicStreamEvent>,
  options: {
    onError?: (error: unknown) => ErrorMapping | undefined;
    onCancel?: () => void;
  } = {},
): ReadableStream<Uint8Array> => {
  const encoder = new TextEncoder();
  const iterator = events[Symbol.asyncIterator]();

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const next = await iterator.next();
        if (next.done) {
          controller.close();
          return;
        }
        controller.enqueue(encoder.encode(formatEvent(next.value)));
      } catch (error) {
        const mapped = mapError(error, options.onError);
        const frame: AnthropicErrorPayload = {
          type: "error",
          error: { type: mapped.type, message: mapped.message },
        };
        controller.enqueue(encoder.encode(formatEvent(frame)));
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
  const payload: AnthropicErrorPayload = {
    type: "error",
    error: { type: mapped.type, message: mapped.message },
  };
  return new Response(JSON.stringify(payload), {
    status: mapped.status,
    headers: {
      "content-type": "application/json",
      "request-id": requestId,
      ...extraHeaders,
    },
  });
};

const parseBetaHeader = (header: string | null): string[] | undefined => {
  if (!header) return undefined;
  const betas = header
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "");
  return betas.length > 0 ? betas : undefined;
};

/**
 * Exposes any `@ai-patterns/conversation` provider, fallback chain, traced
 * provider, or `@ai-patterns/agent-loop` as a stateless Anthropic Messages API
 * (`/v1/messages`) Web Fetch handler (`(request: Request) => Promise<Response>`).
 *
 * Performs no socket or server I/O of its own: feed the returned handler into
 * `Deno.serve`, `Bun.serve`, Cloudflare Workers, Hono, Next.js, or `node:http`.
 */
export const anthropicEndpoint = <Out extends Part>(
  provider: Takes<AnthropicEndpointRequest, Out | ToolResult>,
  options: AnthropicEndpointOptions = {},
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

    let decoded: DecodedAnthropicRequest;
    try {
      decoded = decode(rawBody, { providerName });
    } catch (error) {
      return jsonErrorResponse(mapError(error, options.onError), requestId);
    }

    const betas = parseBetaHeader(httpRequest.headers.get("anthropic-beta"));
    if (betas && decoded.request.settings.betas === undefined) {
      decoded.request.settings.betas = betas;
    }

    // Link cancellation from both incoming request abort and SSE client disconnect.
    const abortController = new AbortController();
    const onAbort = () => abortController.abort(httpRequest.signal.reason);
    if (httpRequest.signal.aborted) {
      abortController.abort(httpRequest.signal.reason);
    } else {
      httpRequest.signal.addEventListener("abort", onAbort, { once: true });
    }
    const cleanup = () =>
      httpRequest.signal.removeEventListener("abort", onAbort);

    const request: AnthropicEndpointRequest = {
      ...decoded.request,
      signal: abortController.signal,
    };

    if (!decoded.stream) {
      try {
        const message = await encodeMessage(provider(request), {
          model: decoded.model,
          providerName,
          id: options.id,
          turns: options.turns ?? "final",
        });
        return new Response(JSON.stringify(message), {
          status: 200,
          headers: {
            "content-type": "application/json",
            "request-id": requestId,
          },
        });
      } catch (error) {
        return jsonErrorResponse(mapError(error, options.onError), requestId);
      } finally {
        cleanup();
      }
    }

    // Streaming: pull the first event before sending HTTP 200 headers so
    // immediate provider failures return a proper HTTP 4xx/5xx error response.
    const events = encodeEvents(provider(request), {
      model: decoded.model,
      providerName,
      id: options.id,
      turns: options.turns ?? "stream",
    });
    const iterator = events[Symbol.asyncIterator]();

    let first: IteratorResult<AnthropicStreamEvent>;
    try {
      first = await iterator.next();
    } catch (error) {
      cleanup();
      return jsonErrorResponse(mapError(error, options.onError), requestId);
    }

    const remaining: AsyncIterable<AnthropicStreamEvent> = {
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
        "request-id": requestId,
      },
    });
  };
};
