// The only file that imports Cohere's SDK.
import type { Cohere } from "cohere-ai";
import {
  answerToolCalls,
  textPart,
  toolResult,
  type AnyMessage,
  type ByProvider,
  type End,
  type FilePart,
  type ModelMessage,
  type NativePart,
  type Part,
  type Reason,
  type ReasoningPart,
  type Request,
  type ShapeSpec,
  type SourcePart,
  type Takes,
  type TextPart,
  type ToolCall,
  type ToolInputPart,
  type ToolMessage,
  type ToolResult,
  type ToolSpec,
  type Usage,
  type UserMessage,
} from "@ai-patterns/conversation";

/** Request body passed to `CohereClientV2.chatStream`. */
export type CohereBody = Cohere.V2ChatStreamRequest;

/** Single streamed event yielded by `CohereClientV2.chatStream`. */
export type CohereEvent = Cohere.V2ChatStreamResponse;

/** Stream returned by `CohereClientV2.chatStream`. */
export type CohereStream = AsyncIterable<CohereEvent>;

/**
 * Minimal structural client accepted by `cohere()` and `named(vendor).provider()`.
 * Satisfied directly by `new CohereClientV2()` from `cohere-ai` or any custom wrapper.
 */
export type CohereClient = {
  chatStream(
    request: CohereBody,
    requestOptions?: { abortSignal?: AbortSignal },
  ): PromiseLike<CohereStream> | CohereStream;
};

type Under<Name extends string, Entry> = string extends Name
  ? ByProvider
  : { readonly [N in Name]: Entry };

type MaybeUnder<Name extends string, Entry> = string extends Name
  ? ByProvider
  : { readonly [N in Name]?: Entry };

/**
 * Per-request Cohere settings (`request.settings`). Includes every parameter
 * of `Cohere.V2ChatStreamRequest` except `messages` and user-defined function
 * tools (which live on `request.tools`). Structured RAG `documents`,
 * `citationOptions`, `thinking`, `safetyMode`, and `model` all pass through here.
 */
export type CohereSettings = Omit<CohereBody, "messages" | "tools"> & {
  tools?: readonly Cohere.ToolV2[];
};

/** Optional per-image detail hint under `file.settings[name]`. */
export type CohereFileHints<Name extends string = "cohere"> = {
  settings?: MaybeUnder<Name, { detail?: Cohere.ImageUrlDetail }>;
};

/** Thinking block stored in `NativePart` for exact Cohere replay. */
export type CohereNativeValue = {
  readonly type: "thinking";
  readonly thinking: string;
};

export type CohereNative<Name extends string = "cohere"> = NativePart<
  Name,
  CohereNativeValue
>;

/** Vendor-specific citation payload preserved under `source.details[name]`. */
export type CohereSourceDetails = {
  readonly citation: Cohere.Citation;
  readonly source?: Cohere.Source;
};

export type CohereSource<Name extends string = "cohere"> = SourcePart & {
  details?: MaybeUnder<Name, CohereSourceDetails>;
};

/** Terminal metadata preserved under `turn.details[name]` and `end.details[name]`. */
export type CohereEndDetails = {
  readonly id?: string;
  readonly model?: string;
  readonly finishReason?: Cohere.ChatFinishReason;
  readonly usage?: Cohere.Usage;
  readonly error?: string;
};

export type CohereEnd<Name extends string = "cohere"> = End<
  Under<Name, CohereEndDetails>
>;

/** Parts yielded by the Cohere provider stream. */
export type CohereOut<Name extends string = "cohere"> =
  | TextPart
  | ReasoningPart
  | ToolInputPart
  | ToolCall
  | CohereSource<Name>
  | CohereNative<Name>;

/** User parts accepted by the Cohere provider. */
export type CohereUserPart<Name extends string = "cohere"> =
  | TextPart
  | (FilePart & CohereFileHints<Name>);

/** Model parts accepted by the Cohere provider on outbound histories. */
export type CohereModelPart<Name extends string = "cohere"> =
  | TextPart
  | ReasoningPart
  | ToolInputPart
  | ToolCall
  | CohereSource<Name>
  | CohereNative<Name>
  | NativePart;

/** Conversation messages accepted by the Cohere provider. */
export type CohereMessage<Name extends string = "cohere"> =
  | UserMessage<CohereUserPart<Name>>
  | (ModelMessage<CohereModelPart<Name>> & {
      details?: MaybeUnder<Name, CohereEndDetails>;
    })
  | { from: "tool"; content: readonly ToolResult[] };

/** Request accepted by `cohere()` / `named(vendor).provider()`. */
export type CohereRequest<
  Name extends string = "cohere",
  Settings = CohereSettings,
> = Omit<Request<CohereMessage<Name>>, "settings"> & {
  settings: Settings;
};

/** Provider function type for Cohere v2 Chat. */
export type CohereProvider<
  Name extends string = "cohere",
  Settings = CohereSettings,
> = Takes<CohereRequest<Name, Settings>, CohereOut<Name>, CohereEnd<Name>>;

/** Result of `named(name)`: a scoped provider, `params`, `read`, and `cleaned`. */
export type CohereKit<
  Name extends string = "cohere",
  Settings = CohereSettings,
> = {
  readonly provider: (client: CohereClient) => CohereProvider<Name, Settings>;
  readonly params: (request: CohereRequest<Name, Settings>) => CohereBody;
  readonly read: (
    events: CohereStream,
    model?: string,
  ) => AsyncIterable<CohereOut<Name> | CohereEnd<Name>>;
  readonly cleaned: <M extends AnyMessage>(
    messages: readonly M[],
  ) => readonly (M | ToolMessage)[];
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isThinkingNative = (value: unknown): value is CohereNativeValue =>
  isRecord(value) &&
  value.type === "thinking" &&
  typeof value.thinking === "string";

/**
 * Convert a Unicode code-point index into a UTF-16 code-unit index (`string.length`).
 * Cohere's citation `start` and `end` offsets count Unicode code points.
 */
const codePointOffset = (text: string, target: number): number => {
  if (target <= 0) return 0;
  let cp = 0;
  let idx = 0;
  while (idx < text.length && cp < target) {
    const code = text.codePointAt(idx)!;
    idx += code > 0xffff ? 2 : 1;
    cp++;
  }
  return idx;
};

const toImageUrl = (part: FilePart, name: string, where: string): string => {
  if (!part.mediaType.startsWith("image/")) {
    throw new Error(
      `${name}: unsupported file mediaType "${part.mediaType}" in ${where} (Cohere v2 accepts image/* files; pass structured documents via request.settings.documents)`,
    );
  }
  if ("url" in part) return part.url;
  return `data:${part.mediaType};base64,${part.data}`;
};

const finishToReason = (finishReason: Cohere.ChatFinishReason | undefined): Reason => {
  switch (finishReason) {
    case "COMPLETE":
    case "STOP_SEQUENCE":
    case "TOOL_CALL":
      return "stop";
    case "MAX_TOKENS":
      return "length";
    default:
      return "unknown";
  }
};

const readUsage = (raw: Cohere.Usage | undefined): Usage | undefined => {
  if (!raw) return undefined;
  const tokens = raw.tokens as
    | (Cohere.UsageTokens & {
        reasoning_tokens?: unknown;
        reasoningTokens?: unknown;
      })
    | undefined;
  const input = tokens?.inputTokens ?? raw.billedUnits?.inputTokens;
  const output = tokens?.outputTokens ?? raw.billedUnits?.outputTokens;
  if (typeof input !== "number" || typeof output !== "number") return undefined;

  const reasoningRaw =
    typeof tokens?.reasoning_tokens === "number"
      ? tokens.reasoning_tokens
      : typeof tokens?.reasoningTokens === "number"
        ? tokens.reasoningTokens
        : undefined;

  return {
    input,
    output,
    ...(typeof raw.cachedTokens === "number" && { cacheRead: raw.cachedTokens }),
    ...(reasoningRaw !== undefined && { reasoning: reasoningRaw }),
  };
};

const parseToolArgs = (raw: string): unknown => {
  if (raw === "") return {};
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
};

/**
 * Fallback tool result inserted by `cleaned()` when a history contains an
 * unanswered `tool_call`. Cohere v2 rejects unanswered tool calls with
 * `400 TOOL_CALLS_MISSING_RESULTS`.
 */
export const notRun = (call: ToolCall): ToolResult =>
  toolResult(call, [textPart("Not run: this call was never given a result.")], {
    error: true,
  });

/**
 * Create a Cohere v2 provider kit under a custom provider namespace.
 * Use `cohere()` for the default `"cohere"` namespace; use `named(vendor)` when
 * connecting to another Cohere-compatible endpoint or isolating multiple dialects.
 */
export const named = <
  Name extends string,
  Settings = CohereSettings,
>(
  name: Name,
): CohereKit<Name, Settings> => {
  const under = <Entry>(value: Entry): Under<Name, Entry> =>
    ({ [name]: value }) as Under<Name, Entry>;

  const entryOf = <Entry>(by: ByProvider | undefined): Entry | undefined =>
    isRecord(by) && Object.hasOwn(by, name) ? (by[name] as Entry) : undefined;

  const serializeUser = (
    message: UserMessage<CohereUserPart<Name>>,
  ): Cohere.ChatMessageV2.User => {
    if (
      message.content.length === 1 &&
      message.content[0]!.type === "text"
    ) {
      return { role: "user", content: message.content[0]!.text };
    }
    const content: Cohere.Content[] = [];
    for (const part of message.content) {
      if (part.type === "text") {
        content.push({ type: "text", text: part.text });
      } else if (part.type === "file") {
        const url = toImageUrl(part, name, "user message");
        const hint = entryOf<{ detail?: Cohere.ImageUrlDetail }>(part.settings);
        const detail =
          isRecord(hint) && typeof hint.detail === "string"
            ? (hint.detail as Cohere.ImageUrlDetail)
            : undefined;
        content.push({
          type: "image_url",
          imageUrl: { url, ...(detail !== undefined && { detail }) },
        });
      } else {
        throw new Error(
          `${name}: unsupported part type "${(part as Part).type}" in user message`,
        );
      }
    }
    return { role: "user", content };
  };

  const serializeModel = (
    message: ModelMessage<CohereModelPart<Name>>,
  ): Cohere.ChatMessageV2.Assistant => {
    const blocks: Cohere.AssistantMessageV2ContentOneItem[] = [];
    const toolCalls: Cohere.ToolCallV2[] = [];

    for (const part of message.content) {
      if (part.type === "text") {
        if (part.text !== "") {
          blocks.push({ type: "text", text: part.text });
        }
      } else if (part.type === "native") {
        if (part.provider === name && isThinkingNative(part.value)) {
          blocks.push({ type: "thinking", thinking: part.value.thinking });
        }
      } else if (part.type === "tool_call") {
        toolCalls.push({
          id: part.id,
          type: "function",
          function: {
            name: part.name,
            arguments:
              typeof part.input === "string"
                ? part.input
                : JSON.stringify(part.input ?? {}),
          },
        });
      } else if (
        part.type === "reasoning" ||
        part.type === "tool_input" ||
        part.type === "source"
      ) {
        // Display-only or never replayed to Cohere v2.
      } else {
        throw new Error(
          `${name}: unsupported part type "${(part as Part).type}" in model message`,
        );
      }
    }

    return {
      role: "assistant",
      ...(blocks.length > 0 && { content: blocks }),
      ...(toolCalls.length > 0 && { toolCalls }),
    };
  };

  const serializeTool = (
    message: { from: "tool"; content: readonly ToolResult[] },
  ): Cohere.ChatMessageV2.Tool[] => {
    const out: Cohere.ChatMessageV2.Tool[] = [];
    for (const part of message.content) {
      if (part.type !== "tool_result") {
        throw new Error(
          `${name}: tool message cannot contain "${(part as Part).type}" part`,
        );
      }
      const hasFile = part.content.some((item) => item.type === "file");
      if (!hasFile) {
        const text = part.content
          .map((item) => {
            if (item.type !== "text") {
              throw new Error(
                `${name}: unsupported part type "${(item as Part).type}" in tool result`,
              );
            }
            return item.text;
          })
          .join("");
        out.push({
          role: "tool",
          toolCallId: part.id,
          content: text,
        });
      } else {
        const blocks: Cohere.ToolContent[] = [];
        for (const item of part.content) {
          if (item.type === "text") {
            blocks.push({ type: "text", text: item.text });
          } else if (item.type === "file") {
            const url = toImageUrl(item, name, "tool result");
            // Cohere's Fern serializer passes unknown ToolContent union variants
            // through untransformed, so snake_case `image_url` is required here.
            blocks.push({
              type: "image_url",
              image_url: { url },
            } as unknown as Cohere.ToolContent);
          } else {
            throw new Error(
              `${name}: unsupported part type "${(item as Part).type}" in tool result`,
            );
          }
        }
        out.push({
          role: "tool",
          toolCallId: part.id,
          content: blocks,
        });
      }
    }
    return out;
  };

  const serializeToolSpec = (spec: ToolSpec): Cohere.ToolV2 => ({
    type: "function",
    function: {
      name: spec.name,
      description: spec.description,
      parameters: spec.schema as Record<string, unknown>,
    },
  });

  const serializeShape = (shape: ShapeSpec): Cohere.ResponseFormatV2 => ({
    type: "json_object",
    jsonSchema: shape.schema as Record<string, unknown>,
  });

  const params = (request: CohereRequest<Name, Settings>): CohereBody => {
    if (!isRecord(request.settings)) {
      throw new Error(`${name}: request.settings is required`);
    }
    const { tools: extraTools, ...own } = request.settings as unknown as CohereSettings;

    const messages: Cohere.ChatMessageV2[] = [];
    if (request.system && request.system.length > 0) {
      const systemText = request.system.map((part) => part.text).join("");
      if (systemText !== "") {
        messages.push({ role: "system", content: systemText });
      }
    }

    for (const message of request.messages) {
      if (message.from === "user") {
        messages.push(serializeUser(message));
      } else if (message.from === "model") {
        messages.push(serializeModel(message));
      } else if (message.from === "tool") {
        messages.push(...serializeTool(message));
      } else {
        throw new Error(
          `${name}: unsupported message sender "${String((message as { from?: unknown }).from)}"`,
        );
      }
    }

    const userTools = (request.tools ?? []).map(serializeToolSpec);
    const combinedTools = [
      ...userTools,
      ...(extraTools ?? []),
    ];

    const body: CohereBody = {
      ...own,
      messages,
      ...(combinedTools.length > 0 && { tools: combinedTools }),
      ...(request.shape !== undefined && {
        responseFormat: serializeShape(request.shape),
      }),
    };

    return body;
  };

  const read = async function* (
    events: CohereStream,
    model?: string,
  ): AsyncIterable<CohereOut<Name> | CohereEnd<Name>> {
    let messageId: string | undefined;
    const blocks = new Map<
      number,
      { type: "thinking" | "text" | "unknown"; text: string }
    >();
    const activeCalls = new Map<
      number,
      { id: string; name: string; args: string }
    >();
    let ended = false;

    for await (const event of events) {
      switch (event.type) {
        case "message-start": {
          if (typeof event.id === "string" && event.id !== "") {
            messageId = event.id;
          }
          break;
        }
        case "content-start": {
          const idx = event.index ?? 0;
          const content = event.delta?.message?.content;
          const kind: "thinking" | "text" | "unknown" =
            content?.type === "thinking" || content?.type === "text"
              ? content.type
              : "unknown";
          const block = { type: kind, text: "" };
          blocks.set(idx, block);
          if (typeof content?.thinking === "string" && content.thinking !== "") {
            block.text += content.thinking;
            yield { type: "reasoning", text: content.thinking };
          }
          if (typeof content?.text === "string" && content.text !== "") {
            block.text += content.text;
            yield { type: "text", text: content.text };
          }
          break;
        }
        case "content-delta": {
          const idx = event.index ?? 0;
          const content = event.delta?.message?.content;
          let block = blocks.get(idx);
          if (!block) {
            block = {
              type:
                content?.thinking !== undefined
                  ? "thinking"
                  : content?.text !== undefined
                    ? "text"
                    : "unknown",
              text: "",
            };
            blocks.set(idx, block);
          }
          if (typeof content?.thinking === "string" && content.thinking !== "") {
            block.text += content.thinking;
            yield { type: "reasoning", text: content.thinking };
          }
          if (typeof content?.text === "string" && content.text !== "") {
            block.text += content.text;
            yield { type: "text", text: content.text };
          }
          break;
        }
        case "content-end": {
          const idx = event.index ?? 0;
          const block = blocks.get(idx);
          if (block && block.type === "thinking" && block.text !== "") {
            yield {
              type: "native",
              provider: name,
              value: { type: "thinking", thinking: block.text },
            };
          }
          break;
        }
        case "tool-plan-delta": {
          const plan = event.delta?.message?.toolPlan;
          if (typeof plan === "string" && plan !== "") {
            yield { type: "reasoning", text: plan };
          }
          break;
        }
        case "tool-call-start": {
          const idx = event.index ?? 0;
          const tc = event.delta?.message?.toolCalls;
          const id = tc?.id;
          const fnName = tc?.function?.name;
          if (typeof id !== "string" || id === "") {
            throw new Error(`${name}: tool-call-start event missing tool call id`);
          }
          if (typeof fnName !== "string" || fnName === "") {
            throw new Error(`${name}: tool-call-start event missing function name`);
          }
          const initialArgs = tc?.function?.arguments ?? "";
          activeCalls.set(idx, { id, name: fnName, args: initialArgs });
          yield {
            type: "tool_input",
            id,
            name: fnName,
            text: initialArgs,
          };
          break;
        }
        case "tool-call-delta": {
          const idx = event.index ?? 0;
          const call = activeCalls.get(idx);
          if (!call) break;
          const chunk = event.delta?.message?.toolCalls?.function?.arguments;
          if (typeof chunk === "string" && chunk !== "") {
            call.args += chunk;
            yield {
              type: "tool_input",
              id: call.id,
              name: call.name,
              text: chunk,
            };
          }
          break;
        }
        case "tool-call-end": {
          const idx = event.index ?? 0;
          const finished = activeCalls.get(idx);
          if (!finished) break;
          activeCalls.delete(idx);
          yield {
            type: "tool_call",
            id: finished.id,
            name: finished.name,
            input: parseToolArgs(finished.args),
          };
          break;
        }
        case "citation-start": {
          const citation = event.delta?.message?.citations;
          if (!citation) break;
          const isTextCitation =
            citation.type === undefined || citation.type === "TEXT_CONTENT";
          const block = blocks.get(citation.contentIndex ?? 0);
          let span = 0;
          let inset = 0;
          if (
            isTextCitation &&
            block &&
            block.type === "text" &&
            typeof citation.start === "number" &&
            typeof citation.end === "number"
          ) {
            const startUtf16 = codePointOffset(block.text, citation.start);
            const endUtf16 = Math.min(
              block.text.length,
              Math.max(startUtf16, codePointOffset(block.text, citation.end)),
            );
            span = endUtf16 - startUtf16;
            inset = block.text.length - endUtf16;
          }

          const sources: readonly (Cohere.Source | undefined)[] =
            citation.sources && citation.sources.length > 0
              ? citation.sources
              : [undefined];

          for (const src of sources) {
            let title: string | undefined;
            let url: string | undefined;
            if (src?.type === "document") {
              const doc = isRecord(src.document) ? src.document : undefined;
              if (doc && typeof doc.title === "string") {
                title = doc.title;
              } else if (typeof src.id === "string") {
                title = src.id;
              }
              if (doc && typeof doc.url === "string") {
                url = doc.url;
              }
            } else if (src?.type === "tool") {
              if (typeof src.id === "string") {
                title = src.id;
              }
            }

            yield {
              type: "source",
              ...(span > 0 && { span }),
              ...(span > 0 && inset > 0 && { inset }),
              ...(typeof citation.text === "string" && { quote: citation.text }),
              ...(title !== undefined && { title }),
              ...(url !== undefined && { url }),
              details: under<CohereSourceDetails>({
                citation,
                ...(src !== undefined && { source: src }),
              }),
            };
          }
          break;
        }
        case "citation-end":
        case "debug":
          break;
        case "message-end": {
          ended = true;
          const finishReason = event.delta?.finishReason;
          const error = event.delta?.error;
          if (finishReason === "ERROR" || (typeof error === "string" && error !== "")) {
            throw new Error(
              `${name}: ${typeof error === "string" && error !== "" ? error : "stream ended with ERROR"}`,
            );
          }
          const rawUsage = event.delta?.usage;
          const usage = readUsage(rawUsage);
          const details: CohereEndDetails = {
            ...(messageId !== undefined && { id: messageId }),
            ...(model !== undefined && { model }),
            ...(finishReason !== undefined && { finishReason }),
            ...(rawUsage !== undefined && { usage: rawUsage }),
          };
          yield {
            type: "end",
            reason: finishToReason(finishReason),
            ...(messageId !== undefined && { id: messageId }),
            ...(model !== undefined && { model }),
            ...(usage !== undefined && { usage }),
            details: under(details),
          };
          break;
        }
      }
    }

    if (!ended) {
      throw new Error(`${name}: stream ended before message-end`);
    }
  };

  const provider =
    (client: CohereClient): CohereProvider<Name, Settings> =>
    (request) =>
      (async function* () {
        const body = params(request);
        const stream = await client.chatStream(
          body,
          request.signal ? { abortSignal: request.signal } : undefined,
        );
        yield* read(stream, body.model);
      })();

  const hasSendableModelContent = (content: readonly Part[]): boolean =>
    content.some(
      (part) =>
        (part.type === "text" && (part as TextPart).text !== "") ||
        part.type === "tool_call" ||
        (part.type === "native" &&
          (part as NativePart).provider === name &&
          isThinkingNative((part as NativePart).value)),
    );

  const cleaned = <M extends AnyMessage>(
    messages: readonly M[],
  ): readonly (M | ToolMessage)[] => {
    const answered = answerToolCalls(messages, notRun);
    let changed = answered !== messages;
    const out: (M | ToolMessage)[] = [];

    for (const message of answered) {
      if (message.from !== "model") {
        out.push(message);
        continue;
      }
      const kept = message.content.filter(
        (part) =>
          part.type !== "native" || (part as NativePart).provider === name,
      );
      if (!hasSendableModelContent(kept)) {
        changed = true;
        continue;
      }
      if (kept.length !== message.content.length) {
        changed = true;
        out.push({ ...message, content: kept });
      } else {
        out.push(message);
      }
    }

    return changed ? out : messages;
  };

  return { provider, params, read, cleaned };
};

const defaultKit = named("cohere");

/** Construct a Cohere v2 provider under the default `"cohere"` namespace. */
export const cohere: (client: CohereClient) => CohereProvider = defaultKit.provider;

/** Build a `Cohere.V2ChatStreamRequest` body from a `CohereRequest`. */
export const params: (request: CohereRequest) => CohereBody = defaultKit.params;

/** Translate a Cohere v2 event stream into `@ai-patterns/conversation` chunks. */
export const read: (
  events: CohereStream,
  model?: string,
) => AsyncIterable<CohereOut | CohereEnd> = defaultKit.read;

/**
 * Clean a conversation history for Cohere v2: answers unanswered `tool_call`s
 * with `notRun`, drops foreign `native` parts, and removes model turns that
 * would serialize as empty. Non-mutating and idempotent.
 */
export const cleaned: <M extends AnyMessage>(
  messages: readonly M[],
) => readonly (M | ToolMessage)[] = defaultKit.cleaned;
