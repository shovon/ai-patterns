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
} from "@ai-patterns/conversation";

// ── Wire types (OpenAI Responses API /v1/responses) ─────────────────────────

export type OpenAIErrorType =
  | "invalid_request_error"
  | "authentication_error"
  | "permission_error"
  | "not_found_error"
  | "rate_limit_error"
  | "server_error";

export type OpenAIErrorPayload = {
  error: {
    message: string;
    type: OpenAIErrorType;
    param: string | null;
    code: string | null;
  };
};

export type OpenAIResponseStatus = "in_progress" | "completed" | "incomplete" | "failed";

export type OpenAIIncompleteDetails = {
  reason: "max_output_tokens" | "content_filter" | "max_messages" | "steered";
};

export type OpenAIResponseUsage = {
  input_tokens: number;
  input_tokens_details: {
    cached_tokens: number;
    cache_write_tokens?: number;
  };
  output_tokens: number;
  output_tokens_details: {
    reasoning_tokens: number;
  };
  total_tokens: number;
};

export type OpenAIOutputTextPart = {
  type: "output_text";
  text: string;
  annotations: Record<string, unknown>[];
};

export type OpenAIRefusalPart = {
  type: "refusal";
  refusal: string;
};

export type OpenAIMessageItem = {
  id: string;
  type: "message";
  status: "in_progress" | "completed" | "incomplete";
  role: "assistant";
  content: (OpenAIOutputTextPart | OpenAIRefusalPart)[];
  phase?: "commentary" | "final_answer";
};

export type OpenAIReasoningSummaryPart = {
  type: "summary_text";
  text: string;
};

export type OpenAIReasoningItem = {
  id: string;
  type: "reasoning";
  status?: "in_progress" | "completed" | "incomplete";
  summary: OpenAIReasoningSummaryPart[];
  encrypted_content?: string | null;
};

export type OpenAIFunctionCallItem = {
  id: string;
  type: "function_call";
  status: "in_progress" | "completed" | "incomplete";
  call_id: string;
  name: string;
  arguments: string;
};

export type OpenAIOutputItem =
  | OpenAIMessageItem
  | OpenAIReasoningItem
  | OpenAIFunctionCallItem
  | { id: string; type: string; [key: string]: unknown };

export type OpenAIResponseObject = {
  id: string;
  object: "response";
  created_at: number;
  status: OpenAIResponseStatus;
  error: { code: string; message: string } | null;
  incomplete_details: OpenAIIncompleteDetails | null;
  model: string;
  output: OpenAIOutputItem[];
  parallel_tool_calls: boolean;
  tool_choice: unknown;
  tools: unknown[];
  usage: OpenAIResponseUsage | null;
};

export type OpenAIStreamEvent =
  | {
      type: "response.created";
      response: OpenAIResponseObject;
      sequence_number: number;
    }
  | {
      type: "response.in_progress";
      response: OpenAIResponseObject;
      sequence_number: number;
    }
  | {
      type: "response.completed";
      response: OpenAIResponseObject;
      sequence_number: number;
    }
  | {
      type: "response.incomplete";
      response: OpenAIResponseObject;
      sequence_number: number;
    }
  | {
      type: "response.output_item.added";
      output_index: number;
      item: OpenAIOutputItem;
      sequence_number: number;
    }
  | {
      type: "response.output_item.done";
      output_index: number;
      item: OpenAIOutputItem;
      sequence_number: number;
    }
  | {
      type: "response.content_part.added";
      item_id: string;
      output_index: number;
      content_index: number;
      part: OpenAIOutputTextPart | OpenAIRefusalPart;
      sequence_number: number;
    }
  | {
      type: "response.content_part.done";
      item_id: string;
      output_index: number;
      content_index: number;
      part: OpenAIOutputTextPart | OpenAIRefusalPart;
      sequence_number: number;
    }
  | {
      type: "response.output_text.delta";
      item_id: string;
      output_index: number;
      content_index: number;
      delta: string;
      sequence_number: number;
    }
  | {
      type: "response.output_text.done";
      item_id: string;
      output_index: number;
      content_index: number;
      text: string;
      sequence_number: number;
    }
  | {
      type: "response.output_text.annotation.added";
      item_id: string;
      output_index: number;
      content_index: number;
      annotation_index: number;
      annotation: Record<string, unknown>;
      sequence_number: number;
    }
  | {
      type: "response.refusal.delta";
      item_id: string;
      output_index: number;
      content_index: number;
      delta: string;
      sequence_number: number;
    }
  | {
      type: "response.refusal.done";
      item_id: string;
      output_index: number;
      content_index: number;
      refusal: string;
      sequence_number: number;
    }
  | {
      type: "response.reasoning_summary_part.added";
      item_id: string;
      output_index: number;
      summary_index: number;
      part: OpenAIReasoningSummaryPart;
      sequence_number: number;
    }
  | {
      type: "response.reasoning_summary_part.done";
      item_id: string;
      output_index: number;
      summary_index: number;
      part: OpenAIReasoningSummaryPart;
      sequence_number: number;
    }
  | {
      type: "response.reasoning_summary_text.delta";
      item_id: string;
      output_index: number;
      summary_index: number;
      delta: string;
      sequence_number: number;
    }
  | {
      type: "response.reasoning_summary_text.done";
      item_id: string;
      output_index: number;
      summary_index: number;
      text: string;
      sequence_number: number;
    }
  | {
      type: "response.function_call_arguments.delta";
      item_id: string;
      output_index: number;
      delta: string;
      sequence_number: number;
    }
  | {
      type: "response.function_call_arguments.done";
      item_id: string;
      output_index: number;
      name: string;
      arguments: string;
      sequence_number: number;
    }
  | {
      type: "error";
      code: string | null;
      message: string;
      param: string | null;
      sequence_number: number;
    };

// ── Endpoint types ──────────────────────────────────────────────────────────

/** Settings extracted from an OpenAI `/v1/responses` request body. */
export type OpenAIRequestSettings = {
  model: string;
  [key: string]: unknown;
};

/** A `@ai-patterns/conversation` request decoded from an OpenAI `/v1/responses` body. */
export type OpenAIEndpointRequest = ConversationRequest<PortableMessage> & {
  settings: OpenAIRequestSettings;
};

/** Result of decoding an OpenAI `/v1/responses` request body. */
export type DecodedOpenAIRequest = {
  request: OpenAIEndpointRequest;
  stream: boolean;
  model: string;
};

/**
 * How multi-turn streams (such as `@ai-patterns/agent-loop`) are emitted:
 * - `"stream"` (default for `encodeEvents` / streaming requests): streams chunks
 *   with zero buffering, skips `ToolResult` chunks, sums usage across turns, and
 *   closes with the final turn's status.
 * - `"final"` (default for `encodeResponse` / non-streaming requests): emits
 *   only the final model turn (plus any immediately preceding paused turns),
 *   hiding internal agent tool calls while summing total usage.
 * - `"all"`: includes all model turns in order.
 */
export type MultiTurnMode = "stream" | "final" | "all";

export type DecodeOptions = {
  /** Provider name used in `settings`, `details`, and `native` parts. Defaults to `"openai"`. */
  providerName?: string;
};

export type EncodeOptions = {
  /** Model name used when the provider's `End` does not report one. */
  model?: string;
  /** Provider name matched for `native` parts, annotations, and response details. Defaults to `"openai"`. */
  providerName?: string;
  /** Custom response id generator. Defaults to `resp_<24 hex chars>`. */
  id?: () => string;
  /** Custom Unix timestamp generator (seconds). Defaults to `Math.floor(Date.now() / 1000)`. */
  createdAt?: () => number;
  /** How multi-turn streams are represented. */
  turns?: MultiTurnMode;
};

export type ErrorMapping = {
  status: number;
  type: OpenAIErrorType;
  message: string;
  param?: string | null;
  code?: string | null;
};

export type OpenAIEndpointOptions = {
  /** Provider name used in `settings`, `details`, and `native` parts. Defaults to `"openai"`. */
  providerName?: string;
  /** Custom response id generator. Defaults to `resp_<24 hex chars>`. */
  id?: () => string;
  /** Custom Unix timestamp generator (seconds). Defaults to `Math.floor(Date.now() / 1000)`. */
  createdAt?: () => number;
  /** Custom request id generator for the `x-request-id` response header. Defaults to `req_<24 hex chars>`. */
  requestId?: () => string;
  /** How multi-turn streams are represented. Defaults to `"stream"` for streaming and `"final"` for non-streaming. */
  turns?: MultiTurnMode;
  /** Optional hook to map provider errors to custom HTTP status, OpenAI error type, and message. */
  onError?: (error: unknown) => ErrorMapping | undefined;
};

/** Standard Web Fetch handler signature (`(request: Request) => Promise<Response>`). */
export type FetchHandler = (request: Request) => Promise<Response>;

/** Error carrying an HTTP status code and OpenAI API error type. */
export class OpenAIEndpointError extends Error {
  readonly status: number;
  readonly errorType: OpenAIErrorType;
  readonly param: string | null;
  readonly code: string | null;

  constructor(
    message: string,
    status = 400,
    errorType: OpenAIErrorType = errorTypeForStatus(status),
    param: string | null = null,
    code: string | null = null,
  ) {
    super(message);
    this.name = "OpenAIEndpointError";
    this.status = status;
    this.errorType = errorType;
    this.param = param;
    this.code = code;
  }
}

// ── Small helpers ───────────────────────────────────────────────────────────

const DEFAULT_PROVIDER = "openai";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const randomHex = (): string => crypto.randomUUID().replaceAll("-", "").slice(0, 24);
const defaultResponseId = (): string => `resp_${randomHex()}`;
const defaultRequestId = (): string => `req_${randomHex()}`;
const defaultItemId = (prefix: string): string => `${prefix}_${randomHex()}`;
const defaultCreatedAt = (): number => Math.floor(Date.now() / 1000);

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
  throw new OpenAIEndpointError(message, 400, "invalid_request_error", param);
}

const errorTypeForStatus = (status: number): OpenAIErrorType => {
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
  if (error instanceof OpenAIEndpointError) {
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

const drawnFormats: Record<string, string> = {
  png: "image/png",
  webp: "image/webp",
  jpeg: "image/jpeg",
  gif: "image/gif",
  svg: "image/svg+xml",
};

const mediaTypeToDrawnFormat = (mediaType: string): string => {
  for (const [ext, mime] of Object.entries(drawnFormats)) {
    if (mime === mediaType) return ext;
  }
  return "png";
};

// ── Inbound decoding: OpenAI /v1/responses JSON -> Conversation Request ─────

const decodeInputImage = (
  part: Record<string, unknown>,
  providerName: string,
): FilePart => {
  if (typeof part.image_url !== "string" || part.image_url === "")
    badRequest("input_image requires a non-empty string image_url", "input");

  const vendorSettings: Record<string, unknown> = {};
  if (part.detail !== undefined) vendorSettings.detail = part.detail;
  if (part.prompt_cache_breakpoint !== undefined)
    vendorSettings.prompt_cache_breakpoint = part.prompt_cache_breakpoint;
  const settings =
    Object.keys(vendorSettings).length > 0
      ? { settings: under(providerName, vendorSettings) }
      : {};

  const parsed = parseDataUrl(part.image_url);
  if (parsed) {
    return {
      type: "file",
      mediaType: parsed.mediaType,
      data: parsed.data,
      ...settings,
    };
  }
  return {
    type: "file",
    mediaType: inferMediaTypeFromPath(part.image_url, "image/png"),
    url: part.image_url,
    ...settings,
  };
};

const decodeInputFile = (
  part: Record<string, unknown>,
  providerName: string,
): FilePart => {
  const vendorSettings: Record<string, unknown> = {};
  if (typeof part.filename === "string") vendorSettings.filename = part.filename;
  if (part.detail !== undefined) vendorSettings.detail = part.detail;
  if (part.prompt_cache_breakpoint !== undefined)
    vendorSettings.prompt_cache_breakpoint = part.prompt_cache_breakpoint;
  const settings =
    Object.keys(vendorSettings).length > 0
      ? { settings: under(providerName, vendorSettings) }
      : {};

  if (typeof part.file_url === "string" && part.file_url !== "") {
    const mediaType = inferMediaTypeFromPath(
      typeof part.filename === "string" ? part.filename : part.file_url,
      "application/pdf",
    );
    return { type: "file", mediaType, url: part.file_url, ...settings };
  }
  if (typeof part.file_data === "string" && part.file_data !== "") {
    const parsed = parseDataUrl(part.file_data);
    if (parsed) {
      return {
        type: "file",
        mediaType: parsed.mediaType,
        data: parsed.data,
        ...settings,
      };
    }
    const mediaType = inferMediaTypeFromPath(
      typeof part.filename === "string" ? part.filename : "",
      "application/octet-stream",
    );
    return { type: "file", mediaType, data: part.file_data, ...settings };
  }
  return badRequest("input_file requires file_url or file_data", "input");
};

const decodeUserContent = (
  content: unknown,
  providerName: string,
): (TextPart | FilePart)[] => {
  if (typeof content === "string") return [textPart(content)];
  if (!Array.isArray(content) || content.length === 0)
    badRequest("user message content must be a string or non-empty array", "input");

  const parts: (TextPart | FilePart)[] = [];
  for (const part of content) {
    if (!isRecord(part) || typeof part.type !== "string")
      badRequest("user content parts must be objects with a string type", "input");
    switch (part.type) {
      case "input_text":
      case "text":
        if (typeof part.text !== "string")
          badRequest("input_text requires a string text", "input");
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
      case "input_image":
        parts.push(decodeInputImage(part, providerName));
        break;
      case "input_file":
        parts.push(decodeInputFile(part, providerName));
        break;
      default:
        badRequest(`unsupported user content part type "${part.type}"`, "input");
    }
  }
  return parts;
};

const decodeAnnotation = (
  annotation: Record<string, unknown>,
  providerName: string,
): SourcePart => {
  const title =
    typeof annotation.title === "string"
      ? annotation.title
      : typeof annotation.filename === "string"
        ? annotation.filename
        : undefined;
  return {
    type: "source",
    ...(title !== undefined && { title }),
    ...(typeof annotation.url === "string" && { url: annotation.url }),
    details: under(providerName, annotation),
  };
};

const decodeAssistantMessageParts = (
  item: Record<string, unknown>,
  providerName: string,
): (TextPart | SourcePart)[] => {
  const msgDetails: Record<string, unknown> = {};
  if (typeof item.id === "string") msgDetails.id = item.id;
  if (item.phase === "commentary" || item.phase === "final_answer")
    msgDetails.phase = item.phase;
  const details =
    Object.keys(msgDetails).length > 0
      ? { details: under(providerName, msgDetails) }
      : {};

  if (typeof item.content === "string") {
    return [{ type: "text", text: item.content, ...details }];
  }
  if (!Array.isArray(item.content))
    badRequest("assistant message content must be a string or array", "input");

  const parts: (TextPart | SourcePart)[] = [];
  let attachedDetails = false;
  for (const part of item.content) {
    if (!isRecord(part) || typeof part.type !== "string")
      badRequest("assistant content parts must be objects with a string type", "input");
    if (part.type === "output_text" || part.type === "text") {
      if (typeof part.text !== "string")
        badRequest("output_text requires a string text", "input");
      parts.push({
        type: "text",
        text: part.text,
        ...(!attachedDetails ? details : {}),
      });
      attachedDetails = true;
      if (Array.isArray(part.annotations)) {
        for (const annotation of part.annotations) {
          if (isRecord(annotation))
            parts.push(decodeAnnotation(annotation, providerName));
        }
      }
    } else if (part.type === "refusal") {
      if (typeof part.refusal !== "string")
        badRequest("refusal part requires a string refusal", "input");
      parts.push({
        type: "text",
        text: part.refusal,
        ...(!attachedDetails ? details : {}),
      });
      attachedDetails = true;
    } else {
      badRequest(`unsupported assistant content part type "${part.type}"`, "input");
    }
  }
  return parts;
};

const decodeToolOutputContent = (
  output: unknown,
  providerName: string,
): (TextPart | FilePart)[] => {
  if (typeof output === "string") return [textPart(output)];
  if (Array.isArray(output)) {
    const parts: (TextPart | FilePart)[] = [];
    for (const item of output) {
      if (!isRecord(item) || typeof item.type !== "string")
        badRequest("function_call_output array items must be objects with a type", "input");
      if (item.type === "input_text" || item.type === "text") {
        if (typeof item.text !== "string")
          badRequest("function_call_output input_text requires a string text", "input");
        parts.push(textPart(item.text));
      } else if (item.type === "input_image") {
        parts.push(decodeInputImage(item, providerName));
      } else if (item.type === "input_file") {
        parts.push(decodeInputFile(item, providerName));
      } else {
        badRequest(`unsupported tool output item type "${item.type}"`, "input");
      }
    }
    return parts;
  }
  return badRequest("function_call_output requires string or array output", "input");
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
    if (typeof entry.name !== "string" || entry.name === "")
      badRequest("function tool requires a non-empty string name", "tools");
    const {
      type: _type,
      name,
      description,
      parameters,
      ...extra
    } = entry;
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

const decodeTextConfig = (
  textConfig: unknown,
  providerName: string,
): { shape?: ShapeSpec; remainingText?: unknown } => {
  if (textConfig === undefined) return {};
  if (!isRecord(textConfig)) return { remainingText: textConfig };
  const { format, ...rest } = textConfig;
  if (
    isRecord(format) &&
    format.type === "json_schema" &&
    isRecord(format.schema)
  ) {
    const { type: _type, schema, ...formatSettings } = format;
    return {
      shape: {
        schema,
        ...(Object.keys(formatSettings).length > 0 && {
          settings: under(providerName, formatSettings),
        }),
      },
      ...(Object.keys(rest).length > 0 && { remainingText: rest }),
    };
  }
  return { remainingText: textConfig };
};

const isToolOutputItem = (item: Record<string, unknown>): boolean =>
  item.type === "function_call_output" ||
  item.type === "custom_tool_call_output" ||
  item.type === "shell_call_output" ||
  item.type === "apply_patch_call_output" ||
  item.type === "computer_call_output";

const decodeToolOutputItem = (
  item: Record<string, unknown>,
  providerName: string,
): ToolResult => {
  if (typeof item.call_id !== "string" || item.call_id === "")
    badRequest(`${String(item.type)} requires a non-empty string call_id`, "input");

  switch (item.type) {
    case "function_call_output":
      return {
        type: "tool_result",
        id: item.call_id,
        content: decodeToolOutputContent(item.output, providerName),
      };
    case "custom_tool_call_output":
      return {
        type: "tool_result",
        id: item.call_id,
        content: decodeToolOutputContent(item.output, providerName),
      };
    case "shell_call_output":
      return {
        type: "tool_result",
        id: item.call_id,
        content: [],
        settings: under(providerName, { output: item.output }),
      };
    case "apply_patch_call_output":
      return {
        type: "tool_result",
        id: item.call_id,
        content:
          typeof item.output === "string" && item.output !== ""
            ? [textPart(item.output)]
            : [],
        ...(item.status === "failed" && { error: true }),
      };
    case "computer_call_output": {
      const output = item.output;
      const content: FilePart[] = [];
      if (isRecord(output) && typeof output.image_url === "string") {
        content.push(decodeInputImage(output, providerName));
      }
      return {
        type: "tool_result",
        id: item.call_id,
        content,
        ...(Array.isArray(item.acknowledged_safety_checks) && {
          settings: under(providerName, {
            acknowledged_safety_checks: item.acknowledged_safety_checks,
          }),
        }),
      };
    }
    default:
      return badRequest(`unsupported tool output type "${String(item.type)}"`, "input");
  }
};

const decodeAssistantItem = (
  item: Record<string, unknown>,
  providerName: string,
): (TextPart | FilePart | SourcePart | ToolCall | NativePart)[] => {
  if (item.role === "assistant" && (item.type === undefined || item.type === "message")) {
    return decodeAssistantMessageParts(item, providerName);
  }
  switch (item.type) {
    case "function_call": {
      if (typeof item.call_id !== "string" || typeof item.name !== "string")
        badRequest("function_call requires string call_id and name", "input");
      const { call_id, name, arguments: rawArgs, ...rest } = item;
      const args = typeof rawArgs === "string" ? parseJsonOrString(rawArgs) : {};
      return [
        {
          type: "tool_call",
          id: call_id,
          name,
          input: args,
          details: under(providerName, rest),
        },
      ];
    }
    case "custom_tool_call": {
      if (typeof item.call_id !== "string" || typeof item.name !== "string")
        badRequest("custom_tool_call requires string call_id and name", "input");
      const { call_id, name, input, ...rest } = item;
      return [
        {
          type: "tool_call",
          id: call_id,
          name,
          input: input ?? "",
          details: under(providerName, rest),
        },
      ];
    }
    case "shell_call": {
      if (
        isRecord(item.environment) &&
        item.environment.type === "container_reference"
      ) {
        return [{ type: "native", provider: providerName, value: item }];
      }
      if (typeof item.call_id !== "string")
        badRequest("shell_call requires string call_id", "input");
      const { call_id, action, ...rest } = item;
      return [
        {
          type: "tool_call",
          id: call_id,
          name: "shell",
          input: action,
          details: under(providerName, rest),
        },
      ];
    }
    case "apply_patch_call": {
      if (typeof item.call_id !== "string")
        badRequest("apply_patch_call requires string call_id", "input");
      const { call_id, operation, ...rest } = item;
      return [
        {
          type: "tool_call",
          id: call_id,
          name: "apply_patch",
          input: operation,
          details: under(providerName, rest),
        },
      ];
    }
    case "computer_call": {
      if (typeof item.call_id !== "string")
        badRequest("computer_call requires string call_id", "input");
      const { call_id, action, actions, ...rest } = item;
      return [
        {
          type: "tool_call",
          id: call_id,
          name: "computer",
          input: actions ?? action,
          details: under(providerName, rest),
        },
      ];
    }
    case "image_generation_call": {
      if (typeof item.result === "string") {
        const { result, ...rest } = item;
        const format =
          typeof rest.output_format === "string" ? rest.output_format : "png";
        return [
          {
            type: "file",
            mediaType: drawnFormats[format] ?? "image/png",
            data: result,
            details: under(providerName, rest),
          },
        ];
      }
      return [{ type: "native", provider: providerName, value: item }];
    }
    default:
      return [{ type: "native", provider: providerName, value: item }];
  }
};

/**
 * Decodes an OpenAI `/v1/responses` JSON request body into a
 * `@ai-patterns/conversation` request plus the `stream` transport flag.
 *
 * Throws `OpenAIEndpointError` (status 400, `invalid_request_error`) when
 * required fields are missing or malformed.
 */
export const decode = (
  body: unknown,
  options: DecodeOptions = {},
): DecodedOpenAIRequest => {
  const providerName = options.providerName ?? DEFAULT_PROVIDER;
  if (!isRecord(body)) badRequest("request body must be a JSON object");

  const {
    model,
    input: rawInput,
    instructions: rawInstructions,
    tools: rawTools,
    text: rawText,
    stream: rawStream,
    ...rest
  } = body;

  if (typeof model !== "string" || model === "")
    badRequest("model must be a non-empty string", "model");
  if (rawStream !== undefined && typeof rawStream !== "boolean")
    badRequest("stream must be a boolean", "stream");
  if (rawInstructions !== undefined && rawInstructions !== null && typeof rawInstructions !== "string")
    badRequest("instructions must be a string", "instructions");

  const systemParts: TextPart[] = [];
  if (typeof rawInstructions === "string" && rawInstructions !== "") {
    systemParts.push(textPart(rawInstructions));
  }

  const messages: PortableMessage[] = [];

  if (typeof rawInput === "string") {
    messages.push({ from: "user", content: [textPart(rawInput)] });
  } else if (Array.isArray(rawInput)) {
    let modelParts: (TextPart | FilePart | SourcePart | ToolCall | NativePart)[] = [];
    let toolResults: ToolResult[] = [];

    const flushModel = () => {
      if (modelParts.length > 0) {
        messages.push({ from: "model", content: modelParts });
        modelParts = [];
      }
    };
    const flushTools = () => {
      if (toolResults.length > 0) {
        messages.push({ from: "tool", content: toolResults });
        toolResults = [];
      }
    };

    for (const item of rawInput) {
      if (!isRecord(item))
        badRequest("each input item must be an object", "input");

      if (
        (item.role === "system" || item.role === "developer") &&
        (item.type === undefined || item.type === "message")
      ) {
        flushModel();
        flushTools();
        const content = decodeUserContent(item.content, providerName);
        for (const part of content) {
          if (part.type === "text") {
            if (systemParts.length > 0) systemParts.push(textPart("\n\n"));
            systemParts.push(part);
          }
        }
        continue;
      }

      if (item.role === "user" && (item.type === undefined || item.type === "message")) {
        flushModel();
        flushTools();
        messages.push({
          from: "user",
          content: decodeUserContent(item.content, providerName),
        });
        continue;
      }

      if (isToolOutputItem(item)) {
        flushModel();
        toolResults.push(decodeToolOutputItem(item, providerName));
        continue;
      }

      flushTools();
      modelParts.push(...decodeAssistantItem(item, providerName));
    }

    flushTools();
    flushModel();
  } else {
    badRequest("input must be a string or an array of items", "input");
  }

  if (messages.length === 0)
    badRequest("input must contain at least one conversation message", "input");

  const { tools, ownTools } = decodeTools(rawTools, providerName);
  const { shape, remainingText } = decodeTextConfig(rawText, providerName);

  const settings: OpenAIRequestSettings = {
    ...rest,
    model,
    ...(ownTools !== undefined && { tools: ownTools }),
    ...(remainingText !== undefined && { text: remainingText }),
  };

  const request: OpenAIEndpointRequest = {
    ...(systemParts.length > 0 && { system: systemParts }),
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

const toOpenAIUsage = (usage: Usage | undefined): OpenAIResponseUsage => {
  if (!usage) {
    return {
      input_tokens: 0,
      input_tokens_details: { cached_tokens: 0 },
      output_tokens: 0,
      output_tokens_details: { reasoning_tokens: 0 },
      total_tokens: 0,
    };
  }
  const cacheRead = usage.cacheRead ?? 0;
  const cacheWrite = usage.cacheWrite ?? 0;
  return {
    input_tokens: usage.input,
    input_tokens_details: {
      cached_tokens: cacheRead,
      ...(cacheWrite > 0 && { cache_write_tokens: cacheWrite }),
    },
    output_tokens: usage.output,
    output_tokens_details: {
      reasoning_tokens: usage.reasoning ?? 0,
    },
    total_tokens: usage.input + usage.output,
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

const toStatusAndIncomplete = (
  reason: Reason,
  hasRefusalContent: boolean,
  vendorDetails: unknown,
): {
  status: OpenAIResponseStatus;
  incomplete_details: OpenAIIncompleteDetails | null;
} => {
  if (
    isRecord(vendorDetails) &&
    isRecord(vendorDetails.incomplete_details) &&
    typeof vendorDetails.incomplete_details.reason === "string"
  ) {
    const r = vendorDetails.incomplete_details.reason;
    if (
      (reason === "length" && (r === "max_output_tokens" || r === "max_messages")) ||
      (reason === "refusal" && r === "content_filter") ||
      (reason === "unknown" && r === "steered")
    ) {
      return {
        status: "incomplete",
        incomplete_details: { reason: r as OpenAIIncompleteDetails["reason"] },
      };
    }
  }
  switch (reason) {
    case "stop":
      return { status: "completed", incomplete_details: null };
    case "length":
      return {
        status: "incomplete",
        incomplete_details: { reason: "max_output_tokens" },
      };
    case "refusal":
      return hasRefusalContent
        ? { status: "completed", incomplete_details: null }
        : {
            status: "incomplete",
            incomplete_details: { reason: "content_filter" },
          };
    case "pause":
    case "unknown":
      return {
        status: "incomplete",
        incomplete_details: { reason: "max_output_tokens" },
      };
  }
};

const isOpenAIReasoningNative = (
  part: Part | undefined,
  providerName: string,
): part is NativePart =>
  part !== undefined &&
  isNative(part) &&
  part.provider === providerName &&
  isRecord(part.value) &&
  part.value.type === "reasoning";

const toAnnotation = (
  source: SourcePart,
  providerName: string,
  textLength: number,
): Record<string, unknown> | undefined => {
  const native = entryOf(source.details, providerName);
  if (isRecord(native) && typeof native.type === "string") return native;
  if (typeof source.url === "string") {
    const tail =
      source.inset !== undefined && source.inset > 0 ? source.inset : 0;
    const end = Math.max(0, textLength - tail);
    const start =
      source.span !== undefined && source.span > 0 && source.span < end
        ? end - source.span
        : 0;
    return {
      type: "url_citation",
      url: source.url,
      title: source.title ?? source.url,
      start_index: start,
      end_index: end,
    };
  }
  return undefined;
};

const toolCallToItem = (
  call: ToolCall,
  providerName: string,
  itemId?: string,
): OpenAIOutputItem => {
  const details = entryOf(call.details, providerName);
  const said = isRecord(details) ? details : undefined;
  const id =
    itemId ??
    (typeof said?.id === "string" && said.id !== ""
      ? said.id
      : defaultItemId("fc"));

  switch (said?.type) {
    case "custom_tool_call":
      return {
        ...said,
        id,
        type: "custom_tool_call",
        call_id: call.id,
        name: call.name,
        input:
          typeof call.input === "string"
            ? call.input
            : JSON.stringify(call.input ?? ""),
      };
    case "shell_call":
      return {
        ...said,
        id,
        type: "shell_call",
        status: "completed",
        call_id: call.id,
        action: call.input,
      };
    case "apply_patch_call":
      return {
        ...said,
        id,
        type: "apply_patch_call",
        status: "completed",
        call_id: call.id,
        operation: call.input,
      };
    case "computer_call":
      return {
        ...said,
        id,
        type: "computer_call",
        status: "completed",
        call_id: call.id,
        ...(Array.isArray(call.input)
          ? { actions: call.input }
          : { action: call.input }),
      };
    default:
      return {
        id,
        type: "function_call",
        status: "completed",
        call_id: call.id,
        name: call.name,
        arguments:
          typeof call.input === "string"
            ? call.input
            : JSON.stringify(call.input ?? {}),
      };
  }
};

const fileToItem = (
  part: FilePart,
  providerName: string,
): OpenAIOutputItem | undefined => {
  if (!("data" in part) || typeof part.data !== "string") return undefined;
  const details = entryOf(part.details, providerName);
  if (isRecord(details) && details.type === "image_generation_call") {
    const id =
      typeof details.id === "string" && details.id !== ""
        ? details.id
        : defaultItemId("ig");
    return {
      ...details,
      id,
      type: "image_generation_call",
      status: "completed",
      result: part.data,
    };
  }
  if (part.mediaType.startsWith("image/")) {
    return {
      id: defaultItemId("ig"),
      type: "image_generation_call",
      status: "completed",
      output_format: mediaTypeToDrawnFormat(part.mediaType),
      result: part.data,
    };
  }
  return undefined;
};

const nativeToItem = (
  part: NativePart,
  providerName: string,
): OpenAIOutputItem | undefined => {
  if (
    part.provider !== providerName ||
    !isRecord(part.value) ||
    typeof part.value.type !== "string"
  ) {
    return undefined;
  }
  const id =
    typeof part.value.id === "string" && part.value.id !== ""
      ? part.value.id
      : defaultItemId("item");
  return { ...part.value, id, type: part.value.type };
};

const partsToOutputItems = (
  parts: readonly Part[],
  providerName: string,
  refusal: boolean,
): OpenAIOutputItem[] => {
  const items: OpenAIOutputItem[] = [];
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!;
    if (isText(part)) {
      const annotations: Record<string, unknown>[] = [];
      let j = i + 1;
      while (j < parts.length) {
        const next = parts[j]!;
        if (!isSource(next)) break;
        const ann = toAnnotation(next, providerName, part.text.length);
        if (ann) annotations.push(ann);
        j++;
      }
      i = j - 1;
      const details = entryOf(part.details, providerName);
      const id =
        isRecord(details) && typeof details.id === "string" && details.id !== ""
          ? details.id
          : defaultItemId("msg");
      const phase =
        isRecord(details) &&
        (details.phase === "commentary" || details.phase === "final_answer")
          ? details.phase
          : undefined;

      items.push({
        id,
        type: "message",
        status: "completed",
        role: "assistant",
        content: refusal
          ? [{ type: "refusal", refusal: part.text }]
          : [{ type: "output_text", text: part.text, annotations }],
        ...(phase !== undefined && { phase }),
      });
      continue;
    }
    if (isReasoning(part)) {
      if (isOpenAIReasoningNative(parts[i + 1], providerName)) continue;
      if (part.text !== "") {
        items.push({
          id: defaultItemId("rs"),
          type: "reasoning",
          status: "completed",
          summary: [{ type: "summary_text", text: part.text }],
        });
      }
      continue;
    }
    if (isToolCall(part)) {
      items.push(toolCallToItem(part, providerName));
      continue;
    }
    if (part.type === "file") {
      const item = fileToItem(part as FilePart, providerName);
      if (item) items.push(item);
      continue;
    }
    if (isNative(part)) {
      const item = nativeToItem(part, providerName);
      if (item) items.push(item);
      continue;
    }
  }
  return items;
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

const baseResponse = (
  id: string,
  createdAt: number,
  model: string,
  status: OpenAIResponseStatus,
  output: OpenAIOutputItem[],
  usage: OpenAIResponseUsage | null,
  incomplete_details: OpenAIIncompleteDetails | null,
): OpenAIResponseObject => ({
  id,
  object: "response",
  created_at: createdAt,
  status,
  error: null,
  incomplete_details,
  model,
  output,
  parallel_tool_calls: true,
  tool_choice: "auto",
  tools: [],
  usage,
});

// ── Outbound non-streaming: Conversation stream -> OpenAI Response JSON ─────

/**
 * Folds a `@ai-patterns/conversation` stream into a complete OpenAI Responses
 * API `Response` JSON object (for `stream: false` responses).
 */
export const encodeResponse = async <Out extends Part>(
  stream: AsyncIterable<Out | ToolResult | End>,
  options: EncodeOptions = {},
): Promise<OpenAIResponseObject> => {
  const providerName = options.providerName ?? DEFAULT_PROVIDER;
  const turnsMode = options.turns ?? "final";
  const reply = await collect(stream);
  const selected = selectModelTurns(reply, turnsMode);
  const lastTurn = selected.at(-1)!;
  const endReason = lastTurn.end ?? "stop";
  const vendorDetails = entryOf(lastTurn.details, providerName);

  const combinedParts = selected.flatMap((turn) => turn.content);
  const refusal = endReason === "refusal";
  const output = partsToOutputItems(combinedParts, providerName, refusal);
  const hasRefusalContent =
    refusal &&
    output.some(
      (item) =>
        item.type === "message" &&
        Array.isArray(item.content) &&
        item.content.some(
          (c) => isRecord(c) && c.type === "refusal" && typeof c.refusal === "string" && c.refusal !== "",
        ),
    );
  const { status, incomplete_details } = toStatusAndIncomplete(
    endReason,
    hasRefusalContent,
    vendorDetails,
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

  return baseResponse(
    lastTurn.id ?? options.id?.() ?? defaultResponseId(),
    options.createdAt?.() ?? defaultCreatedAt(),
    lastTurn.model ?? options.model ?? "unknown",
    status,
    output,
    toOpenAIUsage(usage),
    incomplete_details,
  );
};

// ── Outbound streaming: Conversation stream -> OpenAI Responses SSE events ──

const responseToEvents = function* (
  finalResponse: OpenAIResponseObject,
): Iterable<OpenAIStreamEvent> {
  let seq = 0;
  const initial = baseResponse(
    finalResponse.id,
    finalResponse.created_at,
    finalResponse.model,
    "in_progress",
    [],
    null,
    null,
  );
  yield { type: "response.created", response: initial, sequence_number: seq++ };
  yield { type: "response.in_progress", response: initial, sequence_number: seq++ };

  for (let outputIndex = 0; outputIndex < finalResponse.output.length; outputIndex++) {
    const item = finalResponse.output[outputIndex]!;
    if (item.type === "message" && Array.isArray(item.content)) {
      const msg = item as OpenAIMessageItem;
      yield {
        type: "response.output_item.added",
        output_index: outputIndex,
        item: { ...msg, status: "in_progress", content: [] },
        sequence_number: seq++,
      };
      for (let contentIndex = 0; contentIndex < msg.content.length; contentIndex++) {
        const part = msg.content[contentIndex]!;
        if (part.type === "output_text") {
          yield {
            type: "response.content_part.added",
            item_id: msg.id,
            output_index: outputIndex,
            content_index: contentIndex,
            part: { type: "output_text", text: "", annotations: [] },
            sequence_number: seq++,
          };
          if (part.text !== "") {
            yield {
              type: "response.output_text.delta",
              item_id: msg.id,
              output_index: outputIndex,
              content_index: contentIndex,
              delta: part.text,
              sequence_number: seq++,
            };
          }
          for (let annIndex = 0; annIndex < part.annotations.length; annIndex++) {
            yield {
              type: "response.output_text.annotation.added",
              item_id: msg.id,
              output_index: outputIndex,
              content_index: contentIndex,
              annotation_index: annIndex,
              annotation: part.annotations[annIndex]!,
              sequence_number: seq++,
            };
          }
          yield {
            type: "response.output_text.done",
            item_id: msg.id,
            output_index: outputIndex,
            content_index: contentIndex,
            text: part.text,
            sequence_number: seq++,
          };
          yield {
            type: "response.content_part.done",
            item_id: msg.id,
            output_index: outputIndex,
            content_index: contentIndex,
            part,
            sequence_number: seq++,
          };
        } else {
          yield {
            type: "response.content_part.added",
            item_id: msg.id,
            output_index: outputIndex,
            content_index: contentIndex,
            part: { type: "refusal", refusal: "" },
            sequence_number: seq++,
          };
          if (part.refusal !== "") {
            yield {
              type: "response.refusal.delta",
              item_id: msg.id,
              output_index: outputIndex,
              content_index: contentIndex,
              delta: part.refusal,
              sequence_number: seq++,
            };
          }
          yield {
            type: "response.refusal.done",
            item_id: msg.id,
            output_index: outputIndex,
            content_index: contentIndex,
            refusal: part.refusal,
            sequence_number: seq++,
          };
          yield {
            type: "response.content_part.done",
            item_id: msg.id,
            output_index: outputIndex,
            content_index: contentIndex,
            part,
            sequence_number: seq++,
          };
        }
      }
      yield {
        type: "response.output_item.done",
        output_index: outputIndex,
        item: msg,
        sequence_number: seq++,
      };
    } else if (item.type === "reasoning" && Array.isArray(item.summary)) {
      const rs = item as OpenAIReasoningItem;
      yield {
        type: "response.output_item.added",
        output_index: outputIndex,
        item: { id: rs.id, type: "reasoning", status: "in_progress", summary: [] },
        sequence_number: seq++,
      };
      for (let summaryIndex = 0; summaryIndex < rs.summary.length; summaryIndex++) {
        const part = rs.summary[summaryIndex]!;
        yield {
          type: "response.reasoning_summary_part.added",
          item_id: rs.id,
          output_index: outputIndex,
          summary_index: summaryIndex,
          part: { type: "summary_text", text: "" },
          sequence_number: seq++,
        };
        if (part.text !== "") {
          yield {
            type: "response.reasoning_summary_text.delta",
            item_id: rs.id,
            output_index: outputIndex,
            summary_index: summaryIndex,
            delta: part.text,
            sequence_number: seq++,
          };
        }
        yield {
          type: "response.reasoning_summary_text.done",
          item_id: rs.id,
          output_index: outputIndex,
          summary_index: summaryIndex,
          text: part.text,
          sequence_number: seq++,
        };
        yield {
          type: "response.reasoning_summary_part.done",
          item_id: rs.id,
          output_index: outputIndex,
          summary_index: summaryIndex,
          part,
          sequence_number: seq++,
        };
      }
      yield {
        type: "response.output_item.done",
        output_index: outputIndex,
        item: rs,
        sequence_number: seq++,
      };
    } else if (item.type === "function_call") {
      const fc = item as OpenAIFunctionCallItem;
      yield {
        type: "response.output_item.added",
        output_index: outputIndex,
        item: { ...fc, status: "in_progress", arguments: "" },
        sequence_number: seq++,
      };
      if (fc.arguments !== "") {
        yield {
          type: "response.function_call_arguments.delta",
          item_id: fc.id,
          output_index: outputIndex,
          delta: fc.arguments,
          sequence_number: seq++,
        };
      }
      yield {
        type: "response.function_call_arguments.done",
        item_id: fc.id,
        output_index: outputIndex,
        name: fc.name,
        arguments: fc.arguments,
        sequence_number: seq++,
      };
      yield {
        type: "response.output_item.done",
        output_index: outputIndex,
        item: fc,
        sequence_number: seq++,
      };
    } else {
      yield {
        type: "response.output_item.added",
        output_index: outputIndex,
        item,
        sequence_number: seq++,
      };
      yield {
        type: "response.output_item.done",
        output_index: outputIndex,
        item,
        sequence_number: seq++,
      };
    }
  }

  if (finalResponse.status === "incomplete") {
    yield {
      type: "response.incomplete",
      response: finalResponse,
      sequence_number: seq++,
    };
  } else {
    yield {
      type: "response.completed",
      response: finalResponse,
      sequence_number: seq++,
    };
  }
};

type OpenItem =
  | {
      kind: "message";
      outputIndex: number;
      id: string;
      phase?: "commentary" | "final_answer";
      text: string;
      annotations: Record<string, unknown>[];
    }
  | {
      kind: "reasoning";
      outputIndex: number;
      id: string;
      text: string;
    }
  | {
      kind: "function_call";
      outputIndex: number;
      id: string;
      callId: string;
      name: string;
      arguments: string;
    };

/**
 * Translates a `@ai-patterns/conversation` stream into OpenAI Responses API
 * SSE events (`response.created`, `response.in_progress`,
 * `response.output_item.*`, `response.output_text.*`,
 * `response.function_call_arguments.*`, `response.reasoning_summary_text.*`,
 * `response.completed` / `response.incomplete`).
 *
 * In `"stream"` mode (default), chunks are emitted with zero buffering as they
 * arrive. `response.created` is emitted lazily on the first chunk so immediate
 * provider failures return proper HTTP error status codes.
 */
export const encodeEvents = async function* <Out extends Part>(
  stream: AsyncIterable<Out | ToolResult | End>,
  options: EncodeOptions = {},
): AsyncIterable<OpenAIStreamEvent> {
  if (options.turns === "final") {
    const finalResponse = await encodeResponse(stream, {
      ...options,
      turns: "final",
    });
    yield* responseToEvents(finalResponse);
    return;
  }

  const providerName = options.providerName ?? DEFAULT_PROVIDER;
  const makeId = options.id ?? defaultResponseId;
  const createdAt = (options.createdAt ?? defaultCreatedAt)();
  const fallbackModel = options.model ?? "unknown";

  let seq = 0;
  let started = false;
  let responseId = "";
  let responseModel = fallbackModel;
  let outputIndex = 0;
  let open: OpenItem | null = null;
  const completedOutput: OpenAIOutputItem[] = [];
  let lastEnd: End | undefined;
  let totalTurnUsage: Usage | undefined;

  const ensureStarted = function* (
    id?: string,
    model?: string,
  ): Generator<OpenAIStreamEvent> {
    if (started) return;
    started = true;
    responseId = id ?? makeId();
    responseModel = model ?? fallbackModel;
    const initial = baseResponse(
      responseId,
      createdAt,
      responseModel,
      "in_progress",
      [],
      null,
      null,
    );
    yield { type: "response.created", response: initial, sequence_number: seq++ };
    yield { type: "response.in_progress", response: initial, sequence_number: seq++ };
  };

  const closeOpen = function* (
    overrideReasoning?: Record<string, unknown>,
  ): Generator<OpenAIStreamEvent> {
    if (!open) return;
    const current = open;
    open = null;
    outputIndex = current.outputIndex + 1;

    if (current.kind === "message") {
      const part: OpenAIOutputTextPart = {
        type: "output_text",
        text: current.text,
        annotations: current.annotations,
      };
      const doneItem: OpenAIMessageItem = {
        id: current.id,
        type: "message",
        status: "completed",
        role: "assistant",
        content: [part],
        ...(current.phase !== undefined && { phase: current.phase }),
      };
      completedOutput.push(doneItem);
      yield {
        type: "response.output_text.done",
        item_id: current.id,
        output_index: current.outputIndex,
        content_index: 0,
        text: current.text,
        sequence_number: seq++,
      };
      yield {
        type: "response.content_part.done",
        item_id: current.id,
        output_index: current.outputIndex,
        content_index: 0,
        part,
        sequence_number: seq++,
      };
      yield {
        type: "response.output_item.done",
        output_index: current.outputIndex,
        item: doneItem,
        sequence_number: seq++,
      };
      return;
    }

    if (current.kind === "reasoning") {
      const summaryPart: OpenAIReasoningSummaryPart = {
        type: "summary_text",
        text: current.text,
      };
      const doneItem: OpenAIOutputItem = overrideReasoning
        ? {
            ...overrideReasoning,
            // Keep the same item id emitted in `response.output_item.added`.
            id: current.id,
            type: "reasoning",
            status: "completed",
            summary: Array.isArray(overrideReasoning.summary)
              ? overrideReasoning.summary
              : current.text !== ""
                ? [summaryPart]
                : [],
          }
        : {
            id: current.id,
            type: "reasoning",
            status: "completed",
            summary: current.text !== "" ? [summaryPart] : [],
          };
      completedOutput.push(doneItem);
      yield {
        type: "response.reasoning_summary_text.done",
        item_id: current.id,
        output_index: current.outputIndex,
        summary_index: 0,
        text: current.text,
        sequence_number: seq++,
      };
      yield {
        type: "response.reasoning_summary_part.done",
        item_id: current.id,
        output_index: current.outputIndex,
        summary_index: 0,
        part: summaryPart,
        sequence_number: seq++,
      };
      yield {
        type: "response.output_item.done",
        output_index: current.outputIndex,
        item: doneItem,
        sequence_number: seq++,
      };
      return;
    }

    // function_call
    const doneItem: OpenAIFunctionCallItem = {
      id: current.id,
      type: "function_call",
      status: "completed",
      call_id: current.callId,
      name: current.name,
      arguments: current.arguments,
    };
    completedOutput.push(doneItem);
    yield {
      type: "response.function_call_arguments.done",
      item_id: current.id,
      output_index: current.outputIndex,
      name: current.name,
      arguments: current.arguments,
      sequence_number: seq++,
    };
    yield {
      type: "response.output_item.done",
      output_index: current.outputIndex,
      item: doneItem,
      sequence_number: seq++,
    };
  };

  for await (const chunk of stream) {
    if (isToolResult(chunk)) {
      yield* closeOpen();
      continue;
    }

    if (isEnd(chunk)) {
      yield* closeOpen();
      lastEnd = chunk;
      totalTurnUsage = addUsage(totalTurnUsage, chunk.usage);
      continue;
    }

    if (isText(chunk)) {
      yield* ensureStarted();
      const details = entryOf(chunk.details, providerName);
      const nextMsgId =
        isRecord(details) && typeof details.id === "string" && details.id !== ""
          ? details.id
          : undefined;
      const nextPhase =
        isRecord(details) &&
        (details.phase === "commentary" || details.phase === "final_answer")
          ? details.phase
          : undefined;

      const differentMessage =
        open?.kind === "message" &&
        nextMsgId !== undefined &&
        nextMsgId !== open.id;

      if (open?.kind !== "message" || differentMessage) {
        yield* closeOpen();
        const id = nextMsgId ?? defaultItemId("msg");
        const index = outputIndex;
        open = {
          kind: "message",
          outputIndex: index,
          id,
          phase: nextPhase,
          text: "",
          annotations: [],
        };
        yield {
          type: "response.output_item.added",
          output_index: index,
          item: {
            id,
            type: "message",
            status: "in_progress",
            role: "assistant",
            content: [],
            ...(nextPhase !== undefined && { phase: nextPhase }),
          },
          sequence_number: seq++,
        };
        yield {
          type: "response.content_part.added",
          item_id: id,
          output_index: index,
          content_index: 0,
          part: { type: "output_text", text: "", annotations: [] },
          sequence_number: seq++,
        };
      }
      if (chunk.text !== "") {
        open.text += chunk.text;
        yield {
          type: "response.output_text.delta",
          item_id: open.id,
          output_index: open.outputIndex,
          content_index: 0,
          delta: chunk.text,
          sequence_number: seq++,
        };
      }
      continue;
    }

    if (isSource(chunk)) {
      if (open?.kind === "message") {
        const ann = toAnnotation(chunk, providerName, open.text.length);
        if (ann) {
          const annotationIndex = open.annotations.length;
          open.annotations.push(ann);
          yield {
            type: "response.output_text.annotation.added",
            item_id: open.id,
            output_index: open.outputIndex,
            content_index: 0,
            annotation_index: annotationIndex,
            annotation: ann,
            sequence_number: seq++,
          };
        }
      }
      continue;
    }

    if (isReasoning(chunk)) {
      if (open?.kind === "reasoning") {
        if (chunk.text !== "") {
          open.text += chunk.text;
          yield {
            type: "response.reasoning_summary_text.delta",
            item_id: open.id,
            output_index: open.outputIndex,
            summary_index: 0,
            delta: chunk.text,
            sequence_number: seq++,
          };
        }
        continue;
      }
      if (chunk.text === "") {
        yield* closeOpen();
        continue;
      }
      yield* ensureStarted();
      yield* closeOpen();
      const id = defaultItemId("rs");
      const index = outputIndex;
      open = { kind: "reasoning", outputIndex: index, id, text: chunk.text };
      yield {
        type: "response.output_item.added",
        output_index: index,
        item: { id, type: "reasoning", status: "in_progress", summary: [] },
        sequence_number: seq++,
      };
      yield {
        type: "response.reasoning_summary_part.added",
        item_id: id,
        output_index: index,
        summary_index: 0,
        part: { type: "summary_text", text: "" },
        sequence_number: seq++,
      };
      yield {
        type: "response.reasoning_summary_text.delta",
        item_id: id,
        output_index: index,
        summary_index: 0,
        delta: chunk.text,
        sequence_number: seq++,
      };
      continue;
    }

    if (isToolInput(chunk)) {
      yield* ensureStarted();
      if (open?.kind !== "function_call" || open.callId !== chunk.id) {
        yield* closeOpen();
        const id = defaultItemId("fc");
        const index = outputIndex;
        open = {
          kind: "function_call",
          outputIndex: index,
          id,
          callId: chunk.id,
          name: chunk.name,
          arguments: "",
        };
        yield {
          type: "response.output_item.added",
          output_index: index,
          item: {
            id,
            type: "function_call",
            status: "in_progress",
            call_id: chunk.id,
            name: chunk.name,
            arguments: "",
          },
          sequence_number: seq++,
        };
      }
      if (chunk.text !== "") {
        open.arguments += chunk.text;
        yield {
          type: "response.function_call_arguments.delta",
          item_id: open.id,
          output_index: open.outputIndex,
          delta: chunk.text,
          sequence_number: seq++,
        };
      }
      continue;
    }

    if (isToolCall(chunk)) {
      yield* ensureStarted();
      if (open?.kind === "function_call" && open.callId === chunk.id) {
        if (open.arguments === "") {
          const serialized =
            typeof chunk.input === "string"
              ? chunk.input
              : JSON.stringify(chunk.input ?? {});
          open.arguments = serialized;
          if (serialized !== "") {
            yield {
              type: "response.function_call_arguments.delta",
              item_id: open.id,
              output_index: open.outputIndex,
              delta: serialized,
              sequence_number: seq++,
            };
          }
        }
        yield* closeOpen();
      } else {
        yield* closeOpen();
        const item = toolCallToItem(chunk, providerName);
        const index = outputIndex;
        outputIndex = index + 1;
        if (item.type === "function_call") {
          const fc = item as OpenAIFunctionCallItem;
          completedOutput.push(fc);
          yield {
            type: "response.output_item.added",
            output_index: index,
            item: { ...fc, status: "in_progress", arguments: "" },
            sequence_number: seq++,
          };
          if (fc.arguments !== "") {
            yield {
              type: "response.function_call_arguments.delta",
              item_id: fc.id,
              output_index: index,
              delta: fc.arguments,
              sequence_number: seq++,
            };
          }
          yield {
            type: "response.function_call_arguments.done",
            item_id: fc.id,
            output_index: index,
            name: fc.name,
            arguments: fc.arguments,
            sequence_number: seq++,
          };
          yield {
            type: "response.output_item.done",
            output_index: index,
            item: fc,
            sequence_number: seq++,
          };
        } else {
          completedOutput.push(item);
          yield {
            type: "response.output_item.added",
            output_index: index,
            item,
            sequence_number: seq++,
          };
          yield {
            type: "response.output_item.done",
            output_index: index,
            item,
            sequence_number: seq++,
          };
        }
      }
      continue;
    }

    if (chunk.type === "file") {
      const item = fileToItem(chunk as unknown as FilePart, providerName);
      if (!item) continue;
      yield* ensureStarted();
      yield* closeOpen();
      const index = outputIndex;
      outputIndex = index + 1;
      completedOutput.push(item);
      yield {
        type: "response.output_item.added",
        output_index: index,
        item,
        sequence_number: seq++,
      };
      yield {
        type: "response.output_item.done",
        output_index: index,
        item,
        sequence_number: seq++,
      };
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
      if (chunk.value.type === "reasoning" && open?.kind === "reasoning") {
        yield* closeOpen(chunk.value);
        continue;
      }
      const item = nativeToItem(chunk, providerName);
      if (!item) continue;
      yield* ensureStarted();
      yield* closeOpen();
      const index = outputIndex;
      outputIndex = index + 1;
      completedOutput.push(item);
      yield {
        type: "response.output_item.added",
        output_index: index,
        item,
        sequence_number: seq++,
      };
      yield {
        type: "response.output_item.done",
        output_index: index,
        item,
        sequence_number: seq++,
      };
    }
  }

  if (!lastEnd) throw new Error("stream finished without an end chunk");

  yield* ensureStarted(lastEnd.id, lastEnd.model);
  yield* closeOpen();

  const vendorDetails = entryOf(lastEnd.details, providerName);
  const { status, incomplete_details } = toStatusAndIncomplete(
    lastEnd.reason,
    false,
    vendorDetails,
  );
  const finalResponse = baseResponse(
    responseId,
    createdAt,
    lastEnd.model ?? responseModel,
    status,
    completedOutput,
    toOpenAIUsage(totalTurnUsage),
    incomplete_details,
  );

  if (status === "incomplete") {
    yield {
      type: "response.incomplete",
      response: finalResponse,
      sequence_number: seq++,
    };
  } else {
    yield {
      type: "response.completed",
      response: finalResponse,
      sequence_number: seq++,
    };
  }
};

// ── SSE serialization ───────────────────────────────────────────────────────

const formatEvent = (event: OpenAIStreamEvent): string =>
  `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;

/**
 * Serializes OpenAI Responses API stream events into a UTF-8 SSE
 * `ReadableStream`.
 *
 * Errors thrown while pulling events after streaming starts are emitted as
 * standard OpenAI `event: error` SSE frames. Cancelling the stream closes the
 * underlying iterator.
 */
export const sse = (
  events: AsyncIterable<OpenAIStreamEvent>,
  options: {
    onError?: (error: unknown) => ErrorMapping | undefined;
    onCancel?: () => void;
  } = {},
): ReadableStream<Uint8Array> => {
  const encoder = new TextEncoder();
  const iterator = events[Symbol.asyncIterator]();
  let lastSeq = 0;

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const next = await iterator.next();
        if (next.done) {
          controller.close();
          return;
        }
        lastSeq = next.value.sequence_number + 1;
        controller.enqueue(encoder.encode(formatEvent(next.value)));
      } catch (error) {
        const mapped = mapError(error, options.onError);
        const frame: OpenAIStreamEvent = {
          type: "error",
          code: mapped.code ?? null,
          message: mapped.message,
          param: mapped.param ?? null,
          sequence_number: lastSeq,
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
  const payload: OpenAIErrorPayload = {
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
 * provider, or `@ai-patterns/agent-loop` as a stateless OpenAI Responses API
 * (`/v1/responses`) Web Fetch handler (`(request: Request) => Promise<Response>`).
 *
 * Performs no socket or server I/O of its own: feed the returned handler into
 * `Deno.serve`, `Bun.serve`, Cloudflare Workers, Hono, Next.js, or `node:http`.
 */
export const openaiEndpoint = <Out extends Part>(
  provider: Takes<OpenAIEndpointRequest, Out | ToolResult>,
  options: OpenAIEndpointOptions = {},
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

    let decoded: DecodedOpenAIRequest;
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

    const request: OpenAIEndpointRequest = {
      ...decoded.request,
      signal: abortController.signal,
    };

    if (!decoded.stream) {
      try {
        const response = await encodeResponse(provider(request), {
          model: decoded.model,
          providerName,
          id: options.id,
          createdAt: options.createdAt,
          turns: options.turns ?? "final",
        });
        return new Response(JSON.stringify(response), {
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

    const events = encodeEvents(provider(request), {
      model: decoded.model,
      providerName,
      id: options.id,
      createdAt: options.createdAt,
      turns: options.turns ?? "stream",
    });
    const iterator = events[Symbol.asyncIterator]();

    let first: IteratorResult<OpenAIStreamEvent>;
    try {
      first = await iterator.next();
    } catch (error) {
      cleanup();
      return jsonErrorResponse(mapError(error, options.onError), requestId);
    }

    const remaining: AsyncIterable<OpenAIStreamEvent> = {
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
