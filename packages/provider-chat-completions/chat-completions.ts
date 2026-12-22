// The only file that imports OpenAI's SDK.
import type OpenAI from "openai";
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

// The provider speaks the Chat Completions API, and every SDK type here is
// that API's own. It is the older of OpenAI's two, and the form most other
// vendors serve. OpenAI's Responses API is another dialect, with a request
// and a stream of another shape, and is `@ai-patterns/provider-openai`.

/**
 * What OpenAI's SDK is asked: the body `client.chat.completions.create` takes
 * for a reply that streams. It is the SDK's own type, so a field OpenAI adds
 * later arrives with a newer SDK.
 */
export type ChatCompletionsBody = OpenAI.Chat.ChatCompletionCreateParamsStreaming;

/** One chunk of the SDK's stream, as it was sent. */
export type ChatCompletionsChunk = OpenAI.Chat.ChatCompletionChunk;

// ── The name ────────────────────────────────────────────────────────────────
//
// A provider goes by one name. It is the one entry it reads in the `settings`
// of a part, a tool or a shape, and the one it writes in a `details`. A
// request's own `settings` are not under it: they are this provider's, as
// they are.
//
// Many vendors serve this form of API, and none of them is this package's
// own. So there is no provider here under a name of its own: one is always
// made by `named`, under the name of whoever serves the API. That keeps one
// vendor's settings, and what it said, from being taken for another's, and
// for those of OpenAI's Responses API, which goes by "openai".
//
// Each type below that holds the name takes it as `Name`. Where a comment says
// "under the provider's name", that is the name meant.

/**
 * One entry under a provider's name, as a `settings` or a `details` holds it.
 *
 * Where the name is one the compiler can see, a literal such as "anthropic",
 * that entry is typed. Where it is not, such as a name read from a setting and
 * typed `string`, the type lets go: any name, and anything under it. Typed as
 * an entry under every name, it would refuse a part that holds some other
 * provider's, which is every part of a history that crosses two.
 */
type Under<Name extends string, Entry> = string extends Name
  ? ByProvider
  : { [N in Name]: Entry };
/** The same, where the entry may be left out. */
type MaybeUnder<Name extends string, Entry> = string extends Name
  ? ByProvider
  : { [N in Name]?: Entry };

type Sent = OpenAI.Chat.ChatCompletionMessageParam;
type Choice = OpenAI.Chat.ChatCompletionChunk.Choice;
type Finish = NonNullable<Choice["finish_reason"]>;
type Breakpoint = OpenAI.Chat.ChatCompletionContentPartText["prompt_cache_breakpoint"];

/**
 * What a call carries under the provider's name in `details`: its kind where
 * it is no call to a function, and any vendor-specific fields received on the
 * streamed tool call piece (`unread`) so they go back untouched on replay.
 */
export type ChatCompletionsToolCallDetails = {
  type?: "custom";
  unread?: { [field: string]: unknown };
};

/**
 * A call as this API makes one: the shared fields, and in its `details`,
 * under the provider's name, its kind where it is no call to a function and
 * any vendor-specific fields the streamed call carried. A call to a custom
 * tool takes text where a function takes JSON, and it goes back as the kind it
 * was alongside any unread fields under this provider's name.
 */
export type ChatCompletionsToolCall<Name extends string> = ToolCall & {
  details?: MaybeUnder<Name, ChatCompletionsToolCallDetails>;
};

/**
 * What a turn from this provider holds: text, and calls. A call's input is
 * told in pieces as it is written, and then the call arrives whole.
 */
export type ChatCompletionsOut<Name extends string> =
  | TextPart
  | ToolInputPart
  | ChatCompletionsToolCall<Name>;

/**
 * Instructions for this provider alone, carried in a shared part's `settings`,
 * under the provider's name. They change cost, never meaning, so every other
 * provider ignores them. Read on the parts of the system prompt and of a user
 * message.
 */
export type ChatCompletionsHints<Name extends string> = {
  settings?: MaybeUnder<
    Name,
    {
      /** Marks the end of a part of the request that may be cached. */
      prompt_cache_breakpoint?: Breakpoint;
    }
  >;
};

/**
 * This API's own settings for a file, carried in the file's `settings`, under
 * the provider's name.
 *
 * - `filename` is the file's name. The API takes a file that is no image with
 *   one, and a file part has none. So it has to be said here, and such a file
 *   without it is refused before anything is sent.
 * - `detail` is how closely an image is looked at.
 *
 * Every other provider ignores the entry and is given the same file.
 */
export type ChatCompletionsFileHints<Name extends string> = {
  settings?: MaybeUnder<
    Name,
    {
      detail?: OpenAI.Chat.ChatCompletionContentPartImage.ImageURL["detail"];
      filename?: string;
      prompt_cache_breakpoint?: Breakpoint;
    }
  >;
};

/**
 * What the stream said of a reply besides its words and its calls. A stream
 * has no one object that holds the reply, so this is gathered from its
 * chunks, each field as it came.
 *
 * `unread` is whatever a chunk held that the provider reads nothing from: a
 * field a vendor adds of its own, such as the text of a model's working, the
 * upstream provider name, or how long a reply took. It may sit on the chunk,
 * on the chunk's choice, or in what the choice adds, and is kept from all
 * three, under the name the vendor gave it. String pieces on `delta` are
 * joined in order; top-level chunk fields, choice fields, and non-string
 * values keep the last non-null value. None of it is read as anything, and
 * none is sent back.
 */
export type ChatCompletionsReply = Pick<
  ChatCompletionsChunk,
  "id" | "model" | "created" | "service_tier" | "system_fingerprint"
> & {
  finish_reason: Finish;
  /** Usage as the API counted it, if the request asked for it. */
  usage?: NonNullable<ChatCompletionsChunk["usage"]>;
  unread?: { [field: string]: unknown };
};

/** The End of a turn from this provider: the shared End, and in its `details`, under the provider's name, what the stream said of the reply. */
export type ChatCompletionsEnd<Name extends string> = End<
  Under<Name, ChatCompletionsReply>
>;

/**
 * Any portable history, optionally with hints. Any provider's native parts,
 * sources and reasoning are accepted in a model turn, and none is sent: this
 * API takes back words and calls.
 *
 * A call may say, in its `details` under the provider's name, that it is a
 * call to a custom tool. It goes back as one.
 */
export type ChatCompletionsMessage<Name extends string> =
  | UserMessage<
      | (TextPart & ChatCompletionsHints<Name>)
      | (FilePart & ChatCompletionsFileHints<Name>)
    >
  | (ModelMessage<ModelPart<Name>> & {
      details?: MaybeUnder<Name, ChatCompletionsReply>;
    })
  | { from: "tool"; content: readonly ToolResult[] };
type ModelPart<Name extends string> =
  | TextPart
  | ChatCompletionsToolCall<Name>
  | FilePart
  | SourcePart
  | ReasoningPart
  | ToolInputPart
  | NativePart;

/** This API's own settings for a function you define: every one but what the function is. */
type ToolSettings = Partial<
  Omit<OpenAI.FunctionDefinition, "name" | "description" | "parameters">
>;

/**
 * This API's own settings for a tool, carried in the tool's `settings`, under
 * the provider's name, such as `strict`. They are sent as they are. What the
 * tool is, its name, description and schema, is not among them.
 *
 * Every other provider ignores the entry and is told the same tool.
 */
export type ChatCompletionsToolHints<Name extends string> = {
  settings?: MaybeUnder<Name, ToolSettings>;
};
/** A tool, optionally with this API's settings for it. */
export type ChatCompletionsTool<Name extends string> = ToolSpec &
  ChatCompletionsToolHints<Name>;

/**
 * A tool the API defines and that is no function of yours. In OpenAI's types
 * that is a custom tool, which takes text where a function takes JSON.
 */
export type ChatCompletionsOwnTool = Exclude<
  OpenAI.Chat.ChatCompletionTool,
  OpenAI.Chat.ChatCompletionFunctionTool
>;

/**
 * This API's own settings for a request: everything it takes besides what the
 * request itself is. `model` is among them, and so are `stream_options`,
 * `tool_choice`, `temperature` and `max_completion_tokens`. It is the SDK's
 * own type.
 *
 * `tools` there holds the tools the API defines, and only those. They are
 * sent as they are, before the request's own tools. A function you define is
 * the request's own: it goes in the request's `tools`.
 *
 * A vendor may take a setting OpenAI's types do not have. It is sent as it
 * is, and the type has to be told of it where the settings are written.
 */
export type ChatCompletionsSettings = Omit<
  ChatCompletionsBody,
  "messages" | "tools" | "stream"
> & { tools?: readonly ChatCompletionsOwnTool[] };

/** This API's own settings for a shape: every one its format has but the schema. */
type ShapeSettings = Omit<OpenAI.ResponseFormatJSONSchema["json_schema"], "schema">;

/**
 * This API's own settings for a shape, carried in the shape's `settings`,
 * under the provider's name: the format's `name` and `description`, and
 * whether the model is held to the schema, as `strict`. Each is sent as it is.
 *
 * The API takes a shape only with a `name`, and a shape has none. So it has
 * to be said here, and a shape without it is refused before anything is sent.
 * The type does not ask for the entry: a request made for any provider may
 * hold a shape with none, and is found out when it is sent.
 */
export type ChatCompletionsShapeHints<Name extends string> = {
  settings?: MaybeUnder<Name, Partial<ShapeSettings>>;
};

/**
 * A request as this provider takes one. Its system prompt, its messages and
 * its tools may carry hints, and its shape says its name for this API.
 *
 * It holds the API's settings, in `settings`, as they are, and they are sent
 * as they are. There is no name around them: a request is given to one
 * provider. The provider is made with none of its own.
 *
 * The type still takes the name, for the hints and details in its messages.
 */
export type ChatCompletionsRequest<Name extends string> = Omit<
  Request<
    ChatCompletionsMessage<Name>,
    TextPart & ChatCompletionsHints<Name>,
    ChatCompletionsTool<Name>
  >,
  "shape"
> & {
  shape?: ShapeSpec & ChatCompletionsShapeHints<Name>;
  settings: ChatCompletionsSettings;
};

/**
 * What `read` needs of a stream: its chunks, and nothing else. What
 * `client.chat.completions.create` gives for a reply that streams is one.
 */
export type ChatCompletionsStream = AsyncIterable<ChatCompletionsChunk>;

/**
 * What the provider needs of a client: the one call it makes. OpenAI's own
 * client is one, pointed at OpenAI or at another vendor's address. So is
 * anything else with this call, such as a client of yours that wraps the
 * SDK's.
 */
export type ChatCompletionsClient = {
  readonly chat: {
    readonly completions: {
      create(
        body: ChatCompletionsBody,
        options?: { signal?: AbortSignal },
      ): PromiseLike<ChatCompletionsStream>;
    };
  };
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const images = ["image/jpeg", "image/png", "image/gif", "image/webp"];
const isImage = (mediaType: string) => images.includes(mediaType);

// ── What `cleaned` is made of ───────────────────────────────────────────────
//
// The provider sends the history it is given. `cleaned` is for a caller who
// wants a history changed so that a vendor of this form will take it.

/**
 * The result for a call that was never given one: it says the call was not
 * run. Some vendors of this form reject a history in which a call is never
 * answered: OpenAI's own API and Anthropic's endpoint both did. It is what
 * `answerToolCalls` is given as `missing`.
 */
export const notRun = (call: ToolCall): ToolResult =>
  toolResult(
    call,
    [textPart("Not run: this call was never given a result.")],
    { error: true },
  );

// Every reason the API gives for a reply's end, by name. When the SDK gains
// one, this stops compiling until it is given a meaning. One the SDK does not
// know yet, from another vendor, arrives as "unknown", never as "stop".
const reasons: Record<Finish, Reason> = {
  stop: "stop",
  // The turn ended on its calls. It ended as the model meant it to.
  tool_calls: "stop",
  function_call: "stop",
  length: "length",
  content_filter: "refusal",
};
const reason = (finish: string): Reason =>
  Object.hasOwn(reasons, finish) ? reasons[finish as Finish] : "unknown";

// The same value as plain JSON, with nothing undefined in it: a history has
// to come back equal from JSON.stringify and JSON.parse.
const plain = <T extends object>(value: T): T =>
  JSON.parse(JSON.stringify(value));

// The API counts cached tokens within prompt_tokens, and reasoning within
// completion_tokens. That is from OpenAI's account of them, and has not been
// tried.
const spent = (usage: NonNullable<ChatCompletionsChunk["usage"]>): Usage => ({
  input: usage.prompt_tokens,
  output: usage.completion_tokens,
  cacheRead: usage.prompt_tokens_details?.cached_tokens ?? 0,
  cacheWrite: usage.prompt_tokens_details?.cache_write_tokens ?? 0,
  ...(usage.completion_tokens_details?.reasoning_tokens !== undefined && {
    reasoning: usage.completion_tokens_details.reasoning_tokens,
  }),
});

// A function's input as it was written. It is JSON. One that is not, because
// the model wrote it wrong or was cut off, is kept as the text it is, so the
// call is still there to be answered.
const written = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
};

// What a chunk holds that the provider reads, or passes over on purpose: the
// fields OpenAI's API has, on the chunk, on its choice, and in what the
// choice adds. Anything else in any of the three is a vendor's own, and is
// kept unread.
const known = {
  chunk: new Set([
    "id",
    "object",
    "created",
    "model",
    "choices",
    "usage",
    "service_tier",
    "system_fingerprint",
    "moderation",
    "obfuscation",
  ]),
  choice: new Set(["index", "delta", "finish_reason", "logprobs"]),
  delta: new Set([
    "role",
    "content",
    "refusal",
    "tool_calls",
    // The older form of a call, which `tool_calls` replaced.
    "function_call",
    // Sound. It is not read here.
    "audio",
  ]),
  toolCall: new Set(["index", "id", "type", "function", "custom"]),
};

/**
 * The provider for an API that takes and gives what OpenAI's Chat Completions
 * API does, under the name of whoever serves it: `params`, `read` and what
 * makes a provider from a client.
 *
 * The name is the one entry the provider reads in the `settings` of a part,
 * a tool or a shape, and writes in a `details`. So one history can pass
 * between this vendor's provider and any other: each reads what is under its
 * own name, and leaves the rest. A request's own `settings` are not under it.
 *
 * Nothing here knows the vendor. Where its API is, is the client's to say, as
 * its `baseURL`. The types are the SDK's under every name: what another
 * vendor's API takes besides, and sends, is that vendor's to say.
 */
export const named = <Name extends string>(
  name: Name,
): {
  /** What the SDK is asked, made from a request: the first half of the provider. */
  params: (request: ChatCompletionsRequest<Name>) => ChatCompletionsBody;
  /** The library's parts, read from the SDK's stream: the second half. One turn, closed by one End. */
  read: (
    stream: ChatCompletionsStream,
  ) => AsyncIterable<ChatCompletionsOut<Name> | ChatCompletionsEnd<Name>>;
  /** The two halves put together, around a client's call. It is made with a client and nothing else. */
  provider: (
    client: ChatCompletionsClient,
  ) => Takes<ChatCompletionsRequest<Name>, ChatCompletionsOut<Name>, ChatCompletionsEnd<Name>>;
  /**
   * A history changed so that the vendor will take it, for a caller who asks:
   * a turn that would send nothing left out, and every call with no result
   * given one. The provider does none of it.
   */
  cleaned: <M extends AnyMessage>(
    messages: readonly M[],
  ) => readonly (M | ToolMessage)[];
} => {
  // An entry under this provider's name. A key that is computed is typed as
  // any string, so that it is this one name is said here, once.
  const under = <Entry>(entry: Entry) =>
    ({ [name]: entry }) as Under<Name, Entry>;

  const unsendable = (part: Part) =>
    new Error(`${name}: cannot send a "${part.type}" part`);

  // What a value carries under this provider's name, in its `settings` or its
  // `details`. A history may come from storage, written by anything, so it is
  // read with care: an entry that is no object is no entry.
  const entry = (
    by: { readonly [provider: string]: unknown } | undefined,
  ): Record<string, unknown> | undefined => {
    // Only an entry that is the object's own: every object inherits something
    // under a name such as `__proto__`, and that is no entry.
    const own = by !== undefined && Object.hasOwn(by, name) ? by[name] : undefined;
    return isRecord(own) ? own : undefined;
  };

  // A file's content is sent as is, so it is the one thing checked: never
  // send a file with nothing in it. The API takes bytes as a data URL.
  const linked = (part: FilePart): string => {
    if ("url" in part && typeof part.url === "string") return part.url;
    if ("data" in part && typeof part.data === "string")
      return `data:${part.mediaType};base64,${part.data}`;
    throw new Error(
      `${name}: a file part needs base64 "data" or a "url", as a string`,
    );
  };

  /**
   * A file as the API takes it in a user message: an image, by link or as
   * its bytes, or a file of any other kind, as its bytes with a name.
   *
   * The API's types have no place for a link to a file that is no image, and
   * a file part has no name. Neither is made up: such a file is refused here,
   * where the error can say what is missing.
   */
  const fileSent = (
    part: FilePart & ChatCompletionsFileHints<Name>,
  ): OpenAI.Chat.ChatCompletionContentPart => {
    const settings = entry(part.settings) ?? {};
    const hint = settings.prompt_cache_breakpoint as Breakpoint | undefined;
    if (isImage(part.mediaType))
      return {
        type: "image_url",
        image_url: {
          url: linked(part),
          ...(settings.detail !== undefined && {
            detail:
              settings.detail as OpenAI.Chat.ChatCompletionContentPartImage.ImageURL["detail"],
          }),
        },
        ...(hint !== undefined && { prompt_cache_breakpoint: hint }),
      };
    if ("url" in part)
      throw new Error(
        `${name}: a ${part.mediaType} file can be sent as its bytes, not by link: only an image goes by link`,
      );
    if (typeof settings.filename !== "string")
      throw new Error(
        `${name}: a ${part.mediaType} file sent as bytes needs a name, in the file's settings.${name}.filename`,
      );
    return {
      type: "file",
      file: { file_data: linked(part), filename: settings.filename },
      ...(hint !== undefined && { prompt_cache_breakpoint: hint }),
    };
  };

  /** A text part as the API takes it, with what its hint says. */
  const textSent = (
    part: TextPart & ChatCompletionsHints<Name>,
  ): OpenAI.Chat.ChatCompletionContentPartText => {
    const hint = entry(part.settings)?.prompt_cache_breakpoint as
      | Breakpoint
      | undefined;
    return {
      type: "text",
      text: part.text,
      ...(hint !== undefined && { prompt_cache_breakpoint: hint }),
    };
  };

  // Whether a part says anything for this provider alone.
  const hinted = (part: { settings?: { readonly [provider: string]: unknown } }) =>
    entry(part.settings) !== undefined;

  /**
   * The system prompt as the API takes it: a message from the system.
   *
   * Parts concatenate exactly, so with no hint on any of them they go as one
   * string, which every vendor takes. Where a part carries a hint for this
   * provider, the parts go as parts, so the hint has its place.
   */
  const instructions = (
    system: ChatCompletionsRequest<Name>["system"],
  ): Sent[] => {
    if (system === undefined || system.length === 0) return [];
    for (const part of system) if (part.type !== "text") throw unsendable(part);
    if (system.some(hinted))
      return [{ role: "system", content: system.map(textSent) }];
    const text = system.map((part) => part.text).join("");
    return text === "" ? [] : [{ role: "system", content: text }];
  };

  /**
   * A user message as the API takes it. One piece of text with no hint goes
   * as a string, which every vendor takes. Anything more goes as parts.
   */
  const asked = (
    content: readonly (
      | (TextPart & ChatCompletionsHints<Name>)
      | (FilePart & ChatCompletionsFileHints<Name>)
    )[],
  ): Sent => {
    const [only] = content;
    if (content.length === 1 && only?.type === "text" && !hinted(only))
      return { role: "user", content: only.text };
    return {
      role: "user",
      content: content.map((part) => {
        switch (part.type) {
          case "text":
            return textSent(part);
          case "file":
            return fileSent(part);
          default:
            throw unsendable(part);
        }
      }),
    };
  };

  /**
   * A call as the API takes it back: as a call to a custom tool where it was
   * made as one, and as a call to a function otherwise. A function's input
   * goes as JSON text, and a custom tool's as the text it is. Any vendor-owned
   * fields kept under this provider's `details[name].unread` go back on the
   * call without ever replacing its standard fields.
   */
  const called = (call: ToolCall): OpenAI.Chat.ChatCompletionMessageToolCall => {
    const { id, input } = call;
    const own = entry(call.details);
    const extra = isRecord(own?.unread) ? own.unread : undefined;
    const text = typeof input === "string" ? input : JSON.stringify(input);
    const base: OpenAI.Chat.ChatCompletionMessageToolCall =
      own?.type === "custom"
        ? { id, type: "custom", custom: { name: call.name, input: text } }
        : {
            id,
            type: "function",
            // A function's input is JSON. One kept as the text the model wrote,
            // because it was no JSON, goes back as that text.
            function: {
              name: call.name,
              arguments:
                typeof input === "string" ? input : JSON.stringify(input ?? {}),
            },
          };
    return extra
      ? ({ ...extra, ...base } as OpenAI.Chat.ChatCompletionMessageToolCall)
      : base;
  };

  /**
   * A model turn as the API takes it back: one message from the assistant,
   * with its words and its calls. Text concatenates exactly, so the turn's
   * text is joined. A turn that said nothing and called nothing is sent with
   * neither: the provider takes no turn out.
   *
   * Reasoning, tool input and sources send nothing. Neither does a native
   * part, under any name: this API has no item of a vendor's own to take
   * back. A file is refused: the API takes none in a model turn.
   */
  const turn = (content: readonly ModelPart<Name>[]): Sent[] => {
    let text = "";
    const calls: OpenAI.Chat.ChatCompletionMessageToolCall[] = [];
    for (const part of content) {
      switch (part.type) {
        case "text":
          text += part.text;
          break;
        case "tool_call":
          calls.push(called(part));
          break;
        // Shown, never sent.
        case "reasoning":
        case "tool_input":
        case "source":
        case "native":
          break;
        case "file":
          throw new Error(`${name}: cannot send a file in a model turn`);
        default:
          throw unsendable(part);
      }
    }
    // A turn with nothing to send is sent with nothing in it. `cleaned`
    // leaves such a turn out, for a caller who asks.
    return [
      {
        role: "assistant",
        ...(text !== "" && { content: text }),
        ...(calls.length > 0 && { tool_calls: calls }),
      },
    ];
  };

  /**
   * A tool's result as the API takes it: a message from the tool, whose
   * content is text. A file has nowhere to go there, and is not moved
   * anywhere else: a result that holds one is refused.
   *
   * The API has no place to say that a result is a failure. Its text is all
   * the model is told.
   */
  const answered = (result: ToolResult): Sent => {
    let text = "";
    for (const part of result.content) {
      if (part.type === "file")
        throw new Error(
          `${name}: a tool's result is text here, so the ${part.mediaType} file in the result of call ${result.id} cannot be sent`,
        );
      if (part.type !== "text") throw unsendable(part);
      text += part.text;
    }
    return { role: "tool", tool_call_id: result.id, content: text };
  };

  const toolResultOf = (part: unknown): ToolResult => {
    if (!isRecord(part) || part.type !== "tool_result") {
      const kind =
        isRecord(part) && typeof part.type === "string"
          ? `"${part.type}" part`
          : "non-tool_result value";
      throw new Error(`${name}: cannot send a ${kind} in a tool message`);
    }
    if (!Array.isArray(part.content))
      throw new Error(`${name}: a tool_result needs a content list`);
    for (const item of part.content)
      if (!isRecord(item))
        throw new Error(`${name}: each part has to be an object`);
    return part as ToolResult;
  };

  const message = (m: ChatCompletionsMessage<Name>): Sent[] => {
    if (!isRecord(m))
      throw new Error(`${name}: each message has to be an object`);
    if (m.from !== "user" && m.from !== "model" && m.from !== "tool")
      throw new Error(
        `${name}: cannot send a message from "${(m as { from: string }).from}"`,
      );
    if (!Array.isArray(m.content))
      throw new Error(`${name}: a "${m.from}" message needs a content list`);
    if (m.from === "tool")
      return m.content.map((part) => answered(toolResultOf(part)));
    for (const part of m.content)
      if (!isRecord(part))
        throw new Error(`${name}: each part has to be an object`);
    if (m.from === "user") return [asked(m.content)];
    return turn(m.content);
  };

  /**
   * This provider's settings for a request. The name is the only evidence a
   * request offers about whose settings they are. A request may come from
   * storage, or from code that knows nothing of this vendor, so one with no
   * settings is refused here: there is no model to send it to.
   *
   * A provider's stream is one turn. A request that asks for several choices
   * would be answered with several, and all but the first would be passed
   * over without a word, so it is refused.
   */
  const settingsOf = (settings: unknown): ChatCompletionsSettings => {
    if (!isRecord(settings))
      throw new Error(
        `${name}: a request needs this provider's settings, in settings: a model at least`,
      );
    if (typeof settings.n === "number" && settings.n > 1)
      throw new Error(
        `${name}: a reply is one turn, so settings.n cannot ask for ${settings.n} choices`,
      );
    return settings as ChatCompletionsSettings;
  };

  /**
   * The tools the API defines, as a request's settings give them. Each goes
   * as it is. The settings may come from storage, so what is there is checked
   * for the one thing that would change what the request is: a function of
   * the caller's own is refused, and so is anything that is no tool at all.
   */
  const ownTools = (given: unknown): ChatCompletionsOwnTool[] => {
    if (given === undefined) return [];
    if (!Array.isArray(given))
      throw new Error(`${name}: settings.tools has to be a list`);
    return given.map((tool: unknown) => {
      if (
        isRecord(tool) &&
        typeof tool.type === "string" &&
        tool.type !== "function"
      )
        return tool as unknown as ChatCompletionsOwnTool;
      const fn = isRecord(tool) && isRecord(tool.function) ? tool.function : {};
      const called = typeof fn.name === "string" ? ` "${fn.name}"` : "";
      throw new Error(
        `${name}: settings.tools holds only tools the API defines; a function of your own${called} goes in the request's tools`,
      );
    });
  };

  /**
   * The tools a request is sent with: the API's own from the settings, then
   * the request's, each in the order given.
   *
   * A request tool's settings for this provider are addressed to it by name,
   * so they go as they are. What the tool is comes after, so nothing there
   * can replace it. Whether the model is held to the tool's schema is one of
   * those settings, `strict`. With none, the field is left out.
   *
   * No tools at all is said by leaving the field out.
   */
  const toolsSent = (
    theirs: readonly ChatCompletionsOwnTool[],
    yours: readonly ChatCompletionsTool<Name>[] = [],
  ): OpenAI.Chat.ChatCompletionTool[] | undefined => {
    const sent: OpenAI.Chat.ChatCompletionTool[] = [
      ...theirs,
      ...yours.map(
        (tool): OpenAI.Chat.ChatCompletionFunctionTool => ({
          type: "function",
          function: {
            ...(entry(tool.settings) as ToolSettings | undefined),
            name: tool.name,
            description: tool.description,
            parameters: tool.schema as Record<string, unknown>,
          },
        }),
      ),
    ];
    return sent.length > 0 ? sent : undefined;
  };

  /**
   * The format a request is sent with. A shape on the request is used in
   * place of a `response_format` in the settings.
   *
   * The shape's settings for this provider are addressed to it by name, so
   * they go as they are: its `name`, and `strict` if it is said. The schema
   * is sent as it was written. The API takes no shape without a name, and a
   * shape has none, so one whose settings say none is refused here, where the
   * error can say what is missing.
   */
  const format = (
    given: ChatCompletionsSettings["response_format"],
    shape: ShapeSpec | undefined,
  ): ChatCompletionsSettings["response_format"] => {
    if (!shape) return given;
    const settings = entry(shape.settings);
    if (typeof settings?.name !== "string")
      throw new Error(
        `${name}: a shape needs a name, in the shape's settings.${name}.name`,
      );
    return {
      type: "json_schema",
      json_schema: {
        ...(settings as ShapeSettings),
        // Built from the schema alone: the shape itself is never forwarded.
        schema: shape.schema as Record<string, unknown>,
      },
    };
  };

  // The first half: what the SDK is asked, made from a request.
  const params = ({
    system,
    messages,
    tools,
    shape,
    settings,
  }: ChatCompletionsRequest<Name>): ChatCompletionsBody => {
    const { tools: theirs, response_format, ...own } = settingsOf(settings);
    const sent = format(response_format, shape);
    const told = toolsSent(ownTools(theirs), tools);
    return {
      ...own,
      ...(sent !== undefined && { response_format: sent }),
      // The history as it was given: nothing is added to it, and nothing is
      // taken from it. See `cleaned`.
      messages: [...instructions(system), ...messages.flatMap(message)],
      ...(told !== undefined && { tools: told }),
      stream: true,
    };
  };

  /** Whether a model turn, sent as it is, would hold neither words nor calls. */
  const sendsNothing = (m: AnyMessage): boolean => {
    if (m.from !== "model") return false;
    try {
      const [sent] = turn(m.content as never) as {
        content?: unknown;
        tool_calls?: unknown;
      }[];
      return sent?.content === undefined && sent?.tool_calls === undefined;
    } catch {
      // What cannot be sent at all is not nothing: the provider says why when it is sent.
      return false;
    }
  };

  /**
   * A history changed so that a vendor of this form will take it. The provider
   * does none of this itself: it sends what it is given. Put this before the
   * provider where you want it:
   *
   *     acme({ ...request, messages: cleaned(request.messages) })
   *
   * - A turn that would send nothing is left out: one that holds neither words
   *   nor calls, such as one that is only another provider's `native` parts.
   * - Every call with no result is given one that says it was not run.
   *
   * No id is replaced: what an id may be is each vendor's to say, and
   * `fitToolIds` is there for one that refuses some. It gives back a copy and
   * leaves the history as it was. A history that needs none of it is given
   * back as it is, and cleaned twice is cleaned once.
   */
  const cleaned = <M extends AnyMessage>(
    messages: readonly M[],
  ): readonly (M | ToolMessage)[] => {
    const kept = messages.filter((m) => !sendsNothing(m));
    const answered = answerToolCalls(kept, notRun);
    return answered.length === messages.length &&
      answered.every((m, i) => m === messages[i])
      ? messages
      : answered;
  };

  // The second half: the library's parts, read from the SDK's stream.
  const read = async function* (
    stream: ChatCompletionsStream,
  ): AsyncIterable<ChatCompletionsOut<Name> | ChatCompletionsEnd<Name>> {
    // A call's input arrives in pieces, each naming the call by its place
    // among the turn's calls. Only the first piece of a call need say its id
    // and its name. None of this outlives the stream.
    type Calling = {
      id: string;
      name: string;
      custom: boolean;
      text: string;
      unread: { [field: string]: unknown };
    };
    const calling = new Map<number, Calling>();
    // The call being written, by its place. A whole call follows its own
    // pieces directly, so each is closed before another begins.
    let open: number | undefined;
    const closed = new Set<number>();

    let said: Partial<ChatCompletionsReply> = {};
    let finish: Finish | undefined;
    let usage: ChatCompletionsReply["usage"];
    let refused = false;
    const unread: { [field: string]: unknown } = {};
    const unreadContent: unknown[] = [];
    // Whatever a chunk or call piece holds that is a vendor's own is kept as
    // it came, and read as nothing. Only incremental delta fields (`choice.delta`
    // and `delta.tool_calls` pieces) concatenate strings across chunks; top-level
    // chunk and choice fields are per-chunk metadata and keep their last value.
    const keep = (
      held: object,
      fields: ReadonlySet<string>,
      {
        into = unread,
        join = false,
      }: { into?: { [field: string]: unknown }; join?: boolean } = {},
    ) => {
      for (const [field, value] of Object.entries(held)) {
        if (fields.has(field) || value === undefined || value === null) continue;
        const before = Object.hasOwn(into, field) ? into[field] : undefined;
        into[field] =
          join && typeof value === "string" && typeof before === "string"
            ? before + value
            : value;
      }
    };

    // The call that was being written, whole.
    const close = function* (): Generator<ChatCompletionsToolCall<Name>> {
      if (open === undefined) return;
      const call = calling.get(open)!;
      closed.add(open);
      open = undefined;
      if (call.id === "")
        throw new Error(
          `${name}: a call to "${call.name}" came with no id, so it could not be answered`,
        );
      const hasUnread = Object.keys(call.unread).length > 0;
      const detail: ChatCompletionsToolCallDetails | undefined =
        call.custom || hasUnread
          ? {
              ...(call.custom && { type: "custom" as const }),
              ...(hasUnread && { unread: call.unread }),
            }
          : undefined;
      yield {
        type: "tool_call",
        id: call.id,
        name: call.name,
        input: call.custom
          ? call.text
          : written(call.text === "" ? "{}" : call.text),
        ...(detail && { details: under(plain(detail)) }),
      };
    };

    for await (const chunk of stream) {
      // What the stream says of the reply is on every chunk, or on some of
      // them. Each is kept as it last came.
      for (const field of [
        "id",
        "model",
        "created",
        "service_tier",
        "system_fingerprint",
      ] as const) {
        const value = chunk[field];
        if (value !== undefined && value !== null && value !== "")
          said = { ...said, [field]: value };
      }
      // Usage comes on a chunk of its own, after the reply has ended, and
      // only where the request asked for it.
      if (chunk.usage) usage = chunk.usage;
      keep(chunk, known.chunk);

      // A reply is one turn: the first choice. A request that asks for more
      // is refused before it is sent, so there is no other here to read.
      const choice = (chunk.choices ?? []).find(
        (one) => (one.index ?? 0) === 0,
      );
      if (!choice) continue;
      const delta: Choice["delta"] = choice.delta ?? {};
      keep(choice, known.choice);
      keep(delta, known.delta, { join: true });

      if (typeof delta.content === "string" && delta.content !== "") {
        yield* close();
        yield { type: "text", text: delta.content };
      } else if (Array.isArray(delta.content)) {
        // Some OpenAI-compatible vendors (such as Mistral) stream structured
        // content arrays in `delta.content` and mix vendor items (e.g.
        // `{ type: "thinking" }`) with `{ type: "text" }` in transition chunks.
        for (const item of delta.content as unknown[]) {
          if (
            isRecord(item) &&
            item.type === "text" &&
            typeof item.text === "string"
          ) {
            if (item.text !== "") {
              yield* close();
              yield { type: "text", text: item.text };
            }
          } else if (item !== undefined && item !== null) {
            unreadContent.push(item);
          }
        }
      }
      // A refusal is the model's own words for why it declined. They are
      // what it said, so they are text, and the turn ends as a refusal.
      if (typeof delta.refusal === "string" && delta.refusal !== "") {
        refused = true;
        yield* close();
        yield { type: "text", text: delta.refusal };
      }

      for (const piece of delta.tool_calls ?? []) {
        const at = piece.index ?? 0;
        if (closed.has(at))
          throw new Error(
            `${name}: more of a call's input came after the next call had begun`,
          );
        const more = piece.function?.arguments ?? piece.custom?.input ?? "";
        let call = calling.get(at);
        if (!call) {
          // A new call begins, so the one before it is whole.
          yield* close();
          call = {
            id: piece.id ?? "",
            name: piece.function?.name ?? piece.custom?.name ?? "",
            custom: piece.type === "custom" || piece.custom !== undefined,
            text: "",
            unread: {},
          };
          calling.set(at, call);
          open = at;
          // That the call has begun is told before any of its input.
          yield { type: "tool_input", id: call.id, name: call.name, text: "" };
        }
        keep(piece, known.toolCall, { into: call.unread, join: true });
        if (more !== "") {
          call.text += more;
          yield { type: "tool_input", id: call.id, name: call.name, text: more };
        }
      }

      if (choice.finish_reason) finish = choice.finish_reason;
    }

    yield* close();
    // The chunks ran out before the API said how the reply ended. Nothing is
    // made up to tidy that.
    if (finish === undefined)
      throw new Error(`${name}: the stream ended before the reply did`);
    if ((finish as string) === "error")
      throw new Error(`${name}: the stream ended with finish_reason "error"`);

    if (unreadContent.length > 0) unread.content = unreadContent;
    const reply = {
      ...said,
      finish_reason: finish,
      ...(usage && { usage }),
      ...(Object.keys(unread).length > 0 && { unread }),
    } as ChatCompletionsReply;
    yield {
      type: "end",
      reason: refused ? "refusal" : reason(finish),
      ...(usage && { usage: spent(usage) }),
      ...(reply.id !== undefined && { id: reply.id }),
      ...(reply.model !== undefined && { model: reply.model }),
      details: under(plain(reply)),
    };
  };

  // The two halves put together, around the client's call. Nothing is sent
  // until this stream is first read: a generator's body does not start until then.
  const provider = (
    client: ChatCompletionsClient,
  ): Takes<ChatCompletionsRequest<Name>, ChatCompletionsOut<Name>, ChatCompletionsEnd<Name>> =>
    async function* (request) {
      yield* read(
        await client.chat.completions.create(params(request), {
          signal: request.signal,
        }),
      );
    };

  return { params, read, provider, cleaned };
};
