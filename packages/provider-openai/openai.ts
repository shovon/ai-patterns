// The only file that imports OpenAI's SDK.
import type OpenAI from "openai";
import {
  answerToolCalls,
  fitToolIds,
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

// The provider speaks OpenAI's Responses API, and every SDK type here is that
// API's own. It is the one OpenAI advises for new work, and the one where all
// its API can do is in reach: reasoning that can be sent back, and the tools
// OpenAI defines. Chat Completions is another dialect, with a request and a
// stream of another shape, and is not read here.

/**
 * What OpenAI's SDK is asked: the body `client.responses.create` takes for a
 * reply that streams. It is the SDK's own type, so a field OpenAI adds later
 * arrives with a newer SDK. `client.responses.stream` takes it too.
 */
export type OpenAIBody = OpenAI.Responses.ResponseCreateParamsStreaming;

/** One event of the SDK's stream, as OpenAI sent it. */
export type OpenAIEvent = OpenAI.Responses.ResponseStreamEvent;

// ── The name ────────────────────────────────────────────────────────────────
//
// A provider goes by one name. It is the name on the native parts it yields,
// the one entry it reads in the `settings` of a part, a tool, a result or a
// shape, and the one it writes in a `details`. A request's own `settings` are
// not under it: they are this provider's, as they are. For OpenAI's API, on
// OpenAI or on Azure, the name is "openai".
//
// Another vendor may serve an API that takes and gives what OpenAI's does. A
// provider for it is made by `named`, under that vendor's name, so that
// neither vendor's parts and settings are taken for the other's.
//
// Each type below that holds the name takes it as `Name`, which is "openai"
// unless another is given. Where a comment says "under the provider's name",
// that is the name meant.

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

/** Each member of a union without some of its fields. */
type Without<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

type Item = OpenAI.Responses.ResponseOutputItem;
type InputItem = OpenAI.Responses.ResponseInputItem;
type Message = OpenAI.Responses.ResponseOutputMessage;
type Annotation = OpenAI.Responses.ResponseOutputText["annotations"][number];
type Drawn = OpenAI.Responses.ResponseOutputItem.ImageGenerationCall;
type Breakpoint = OpenAI.Responses.ResponseInputText.PromptCacheBreakpoint;

/**
 * A call OpenAI's API makes that is the caller's to run: to a function, to a
 * custom tool, and to the shell, patch and computer tools OpenAI defines. Each
 * is an item of its own kind in a reply.
 */
export type OpenAICall =
  | OpenAI.Responses.ResponseFunctionToolCall
  | OpenAI.Responses.ResponseCustomToolCall
  | OpenAI.Responses.ResponseFunctionShellToolCall
  | OpenAI.Responses.ResponseApplyPatchToolCall
  | OpenAI.Responses.ResponseComputerToolCall;

/**
 * What OpenAI said of a call besides what the call itself says: the item as
 * its API gave it, without the call's id, its name and its input. Its `type`
 * is the kind of call it is.
 */
export type OpenAICallDetails = Without<
  OpenAICall,
  "call_id" | "name" | "arguments" | "input" | "action" | "actions" | "operation"
>;

// OpenAI's own items (reasoning, what its tools did, ...) travel as native
// parts under this provider's name, so no other provider mistakes them for its
// own. A message is not one: its words are text. Neither is a call that is the
// caller's to run. A shell call is among them because OpenAI runs the shell
// itself when the shell is in a container of its own.
export type OpenAIItem = Exclude<
  Item,
  | Message
  | OpenAI.Responses.ResponseFunctionToolCall
  | OpenAI.Responses.ResponseCustomToolCall
  | OpenAI.Responses.ResponseApplyPatchToolCall
  | OpenAI.Responses.ResponseComputerToolCall
>;
export type OpenAINative<Name extends string = "openai"> = NativePart<
  Name,
  OpenAIItem
>;

/**
 * Text as OpenAI's model says it. Its `details`, under the provider's name,
 * hold what OpenAI said of the message the text is from: its id, and its
 * phase where the model gave one. The phase goes back with the text.
 */
export type OpenAIText<Name extends string = "openai"> = TextPart & {
  details?: MaybeUnder<Name, Pick<Message, "id" | "phase">>;
};
/**
 * A source as OpenAI cites one: the shared fields, and in its `details`,
 * under the provider's name, the annotation as its API gave it, with the file
 * or link it points at and where in the message's text it sits.
 */
export type OpenAISource<Name extends string = "openai"> = SourcePart & {
  details: Under<Name, Annotation>;
};
/**
 * A call as OpenAI makes one: the shared fields, and in its `details`, under
 * the provider's name, what OpenAI said of the call besides. It is what tells
 * a call to the shell from a call to a function, and it goes back to OpenAI
 * with the call.
 */
export type OpenAIToolCall<Name extends string = "openai"> = ToolCall & {
  details?: MaybeUnder<Name, OpenAICallDetails>;
};
/**
 * A picture OpenAI's model drew: a file, and in its `details`, under the
 * provider's name, the rest of what OpenAI said of the drawing. Sent back to
 * OpenAI, the two are put together again.
 */
export type OpenAIFile<Name extends string = "openai"> = FilePart & {
  details: Under<Name, Omit<Drawn, "result">>;
};
export type OpenAIOut<Name extends string = "openai"> =
  | OpenAIText<Name>
  | OpenAISource<Name>
  | ReasoningPart
  | ToolInputPart
  | OpenAIToolCall<Name>
  | OpenAIFile<Name>
  | OpenAINative<Name>;

/**
 * Instructions for this provider alone, carried in a shared part's `settings`,
 * under the provider's name. They change cost, never meaning, so every other
 * provider ignores them. Read on the parts of a user message, not on parts
 * inside a tool result.
 */
export type OpenAIHints<Name extends string = "openai"> = {
  settings?: MaybeUnder<
    Name,
    {
      /** Marks the end of a part of the request that may be cached. */
      prompt_cache_breakpoint?: Breakpoint;
    }
  >;
};

/**
 * OpenAI's own settings for a file, carried in the file's `settings`, under
 * the provider's name.
 *
 * - `filename` is the file's name. OpenAI takes the bytes of a file that is
 *   no image only with one, and a file part has none. So it has to be said
 *   here, and a file without it is refused before anything is sent. It is
 *   read wherever the file is, inside a tool result too.
 * - `detail` is how closely the file is looked at.
 *
 * `detail` and the cache breakpoint are hints. Like any hint, they are read
 * on a file in a user message, not on one inside a tool result. Every other
 * provider ignores the entry and is given the same file.
 */
export type OpenAIFileHints<Name extends string = "openai"> = {
  settings?: MaybeUnder<
    Name,
    {
      detail?: OpenAI.Responses.ImageDetail;
      filename?: string;
      prompt_cache_breakpoint?: Breakpoint;
    }
  >;
};

/**
 * OpenAI's own settings for a tool result, carried in the result's
 * `settings`, under the provider's name. They say what a result's text and
 * files cannot, for a call to one of the tools OpenAI defines.
 *
 * - `output` is what each command of a shell call gave: what it wrote, and
 *   how it ended. It is the whole of what OpenAI takes for a shell call, so
 *   the result of one has to say it, and its content is not sent.
 * - `acknowledged_safety_checks` are the safety checks of a computer call
 *   that were acknowledged.
 *
 * Every other provider ignores the entry and is given the result's content.
 */
export type OpenAIResultHints<Name extends string = "openai"> = {
  settings?: MaybeUnder<
    Name,
    {
      output?: readonly OpenAI.Responses.ResponseFunctionShellCallOutputContent[];
      acknowledged_safety_checks?: readonly OpenAI.Responses.ResponseInputItem.ComputerCallOutput.AcknowledgedSafetyCheck[];
    }
  >;
};

/**
 * What OpenAI said of a response besides its content: the response as its API
 * ended it, without its output. So it holds, among the rest, why a response
 * was left incomplete, and usage as OpenAI counts it.
 *
 * It is the API's own object, kept as it came, so whatever OpenAI adds to a
 * response arrives here with a newer SDK and nothing else.
 */
export type OpenAIResponse = Omit<
  OpenAI.Responses.Response,
  "output" | "output_text"
>;
/** The End of a turn from this provider: the shared End, and in its `details`, under the provider's name, OpenAI's own account of the response. */
export type OpenAIEnd<Name extends string = "openai"> = End<
  Under<Name, OpenAIResponse>
>;

/**
 * Any portable history, optionally with hints. Any provider's native parts are
 * accepted in a model turn; only this provider's own are sent.
 *
 * A turn this provider made holds OpenAI's account of the response in its
 * `details`, under the provider's name, where `append` put it. It is read here
 * and never sent.
 *
 * Any provider's sources are accepted in a model turn, and none is sent.
 *
 * A call may say, in its `details` under the provider's name, the kind of call
 * it is. It goes back as that kind, and so does its result. A result may
 * carry, in its `settings`, what its content cannot say.
 */
export type OpenAIMessage<Name extends string = "openai"> =
  | UserMessage<
      (TextPart & OpenAIHints<Name>) | (FilePart & OpenAIFileHints<Name>)
    >
  | (ModelMessage<ModelPart<Name>> & {
      details?: MaybeUnder<Name, OpenAIResponse>;
    })
  | {
      from: "tool";
      content: readonly (ToolResult & OpenAIResultHints<Name>)[];
    };
type ModelPart<Name extends string> =
  | (TextPart & { details?: MaybeUnder<Name, Pick<Message, "id" | "phase">> })
  | (ToolCall & { details?: MaybeUnder<Name, OpenAICallDetails> })
  | (FilePart & { details?: MaybeUnder<Name, Omit<Drawn, "result">> })
  | (SourcePart & { details?: MaybeUnder<Name, Annotation> })
  | ReasoningPart
  | ToolInputPart
  | NativePart;

/**
 * A value as it may be written in a constant: every list in it may be one
 * that cannot be changed. The SDK types a list as one that can, which a tool
 * written `as const` does not hold.
 */
type AsWritten<T> = T extends readonly (infer Item)[]
  ? readonly AsWritten<Item>[]
  : T extends object
    ? { [Key in keyof T]: AsWritten<T[Key]> }
    : T;

/** OpenAI's own settings for a function you define: every one but what the function is. */
type ToolSettings = AsWritten<
  Partial<
    Omit<
      OpenAI.Responses.FunctionTool,
      "name" | "description" | "parameters" | "type"
    >
  >
>;

/**
 * OpenAI's own settings for a tool, carried in the tool's `settings`, under
 * the provider's name: every one its API has for a function you define, such
 * as `strict`, `defer_loading` and `allowed_callers`. They are sent as they
 * are. What the tool is, its name, description and schema, is not among them
 * and cannot be set here.
 *
 * Every other provider ignores the entry and is told the same tool.
 */
export type OpenAIToolHints<Name extends string = "openai"> = {
  settings?: MaybeUnder<Name, ToolSettings>;
};
/** A tool, optionally with OpenAI's settings for it. */
export type OpenAITool<Name extends string = "openai"> = ToolSpec &
  OpenAIToolHints<Name>;

/**
 * A tool OpenAI defines: web search, file search, code interpreter, image
 * generation and MCP, which OpenAI runs, and those you run, such as the
 * shell, patches and the computer. A custom tool is one too: it is yours, but
 * it takes text where a function takes JSON. It is every tool the SDK knows
 * but a function you define, so a tool OpenAI adds later arrives with a newer
 * SDK.
 */
export type OpenAIOwnTool = Exclude<
  OpenAI.Responses.Tool,
  OpenAI.Responses.FunctionTool
>;

/**
 * OpenAI's own settings for a request: everything its API takes besides what
 * the request itself is. `model` is among them, and so are `reasoning`,
 * `include`, `store`, `previous_response_id`, `tool_choice` and
 * `max_output_tokens`. It is the SDK's own type, so a setting OpenAI adds
 * later arrives with a newer SDK.
 *
 * `tools` there holds the tools OpenAI defines, and only those. They are sent
 * as they are, before the request's own tools. A function you define is the
 * request's own: it goes in the request's `tools`, and where it has the name
 * of one here, it is the one sent.
 */
export type OpenAISettings = Omit<
  OpenAIBody,
  "input" | "instructions" | "tools" | "stream"
> & { tools?: readonly OpenAIOwnTool[] };

/** OpenAI's own settings for a shape: every one its output format has but the schema. */
type ShapeSettings = Omit<
  OpenAI.Responses.ResponseFormatTextJSONSchemaConfig,
  "schema" | "type"
>;

/**
 * OpenAI's own settings for a shape, carried in the shape's `settings`, under
 * the provider's name: the format's `name` and `description`, and whether the
 * model is held to the schema, as `strict`. Each is sent as it is.
 *
 * OpenAI takes a shape only with a `name`, and a shape has none. So it has to
 * be said here, and a shape without it is refused before anything is sent.
 * The type does not ask for the entry: a request made for any provider may
 * hold a shape with none, and is found out when it is sent.
 *
 * Every other provider ignores the entry and is asked for the same shape.
 */
export type OpenAIShapeHints<Name extends string = "openai"> = {
  settings?: MaybeUnder<Name, ShapeSettings>;
};

/**
 * A request as this provider takes one. Its messages and its tools may carry
 * hints, and its shape says its name for OpenAI.
 *
 * It holds OpenAI's settings, in `settings`, as they are, and they are sent
 * as they are. There is no name around them: a request is given to one
 * provider. The provider is made with none of its own: settings are plain
 * data, so the ones every request shares are bound by a closure around the
 * provider.
 *
 * The type still takes the name, for the hints and details in its messages.
 */
export type OpenAIRequest<Name extends string = "openai"> = Omit<
  Request<OpenAIMessage<Name>, TextPart, OpenAITool<Name>>,
  "shape"
> & {
  shape?: ShapeSpec & OpenAIShapeHints<Name>;
  settings: OpenAISettings;
};

/**
 * What `read` needs of a stream: its events, and nothing else. What
 * `client.responses.create` gives for a reply that streams is one. So is what
 * `client.responses.stream` returns, and what `client.responses.retrieve`
 * gives for a response that is run in the background.
 */
export type OpenAIStream = AsyncIterable<OpenAIEvent>;

/**
 * What the provider needs of a client: the one call it makes. OpenAI's own
 * client is one, and so is the SDK's client for Azure. So is anything else
 * with this call, such as a client of yours that wraps the SDK's.
 */
export type OpenAIClient = {
  readonly responses: {
    create(
      body: OpenAIBody,
      options?: { signal?: AbortSignal },
    ): PromiseLike<OpenAIStream>;
  };
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const images = ["image/jpeg", "image/png", "image/gif", "image/webp"];
const isImage = (mediaType: string) => images.includes(mediaType);

// The format OpenAI names for a picture it drew, as a media type.
const drawnAs: Record<NonNullable<Drawn["output_format"]>, string> = {
  png: "image/png",
  webp: "image/webp",
  jpeg: "image/jpeg",
  gif: "image/gif",
  svg: "image/svg+xml",
};

// The kinds of call that are the caller's to run. The name is the only
// evidence a stored call offers about its kind.
const kinds = [
  "function_call",
  "custom_tool_call",
  "shell_call",
  "apply_patch_call",
  "computer_call",
] as const satisfies readonly OpenAICall["type"][];
const isKind = (type: unknown): type is OpenAICall["type"] =>
  (kinds as readonly unknown[]).includes(type);

// ── What `cleaned` is made of ───────────────────────────────────────────────
//
// The provider sends the history it is given. What follows is for a caller
// who wants a history changed so that OpenAI will take it: `cleaned` does all
// of it, and each piece is exported for one who wants a part.

/**
 * OpenAI's rule for a call's id: from 1 to 64 characters, and any characters.
 * The rule is from the API's own validation errors. It is what `fitToolIds`
 * is given as `fits`.
 */
export const fitsId = (id: string): boolean => id.length > 0 && id.length <= 64;
/** An id OpenAI takes, for the nth id that does not fit. It is what `fitToolIds` is given as `fresh`. */
export const freshId = (n: number): string => `call_fitted_${n}`;

// Where the `points`th character of a text begins, counted as a string's
// `length` counts. OpenAI counts whole characters, and a string counts some
// of them, such as most emoji, as two.
const offset = (text: string, points: number): number => {
  let at = 0;
  for (const point of text) {
    if (points-- <= 0) break;
    at += point.length;
  }
  return at;
};

/**
 * The result for a call that was never given one: it says the call was not
 * run, and is marked as a failure. OpenAI rejects a history in which a call is
 * never answered. It is what `answerToolCalls` is given as `missing`.
 */
export const notRun = (call: ToolCall): ToolResult =>
  toolResult(
    call,
    [textPart("Not run: this call was never given a result.")],
    { error: true },
  );

// Text parts mean the same as their texts joined, with nothing between them.
const joined = (content: readonly (TextPart | FilePart)[]) =>
  content.map((part) => (part.type === "text" ? part.text : "")).join("");

// Every reason OpenAI gives for leaving a response incomplete, by name. When
// the SDK gains one, this stops compiling until it is given a meaning. One the
// SDK does not know yet arrives as "unknown", never as "stop".
type Incomplete = NonNullable<
  OpenAI.Responses.Response.IncompleteDetails["reason"]
>;
const reasons: Record<Incomplete, Reason> = {
  max_output_tokens: "length",
  max_messages: "length",
  content_filter: "refusal",
  // The response was stopped to take new input, over a WebSocket. It is not
  // finished, and sending the history back is not what continues it.
  steered: "unknown",
};
const reason = (incomplete: string | undefined): Reason =>
  incomplete !== undefined && Object.hasOwn(reasons, incomplete)
    ? reasons[incomplete as Incomplete]
    : "unknown";

// The same value as plain JSON, with nothing undefined in it: a history has
// to come back equal from JSON.stringify and JSON.parse.
const plain = <T extends object>(value: T): T =>
  JSON.parse(JSON.stringify(value));

// OpenAI counts cached tokens within input_tokens, and reasoning within
// output_tokens.
const spent = (usage: OpenAI.Responses.ResponseUsage): Usage => ({
  input: usage.input_tokens,
  output: usage.output_tokens,
  cacheRead: usage.input_tokens_details?.cached_tokens ?? 0,
  cacheWrite: usage.input_tokens_details?.cache_write_tokens ?? 0,
  ...(usage.output_tokens_details && {
    reasoning: usage.output_tokens_details.reasoning_tokens,
  }),
});

// A call's input as it was written. A function's is JSON. One that is not,
// because the model wrote it wrong or was cut off, is kept as the text it is,
// so the call is still there to be answered.
const written = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
};

/**
 * The provider for an API that takes and gives what OpenAI's Responses API
 * does, under the name of whoever serves it: `params`, `read` and what makes
 * a provider from a client. `named("openai")` gives this package's own three.
 *
 * The name is all that differs. It is on every native part the provider
 * yields, and it is the one entry the provider reads in a `settings` and
 * writes in a `details`. So one history can pass between this vendor's
 * provider and OpenAI's: each sends back its own native parts, and leaves out
 * the other's.
 *
 * Nothing here knows the vendor. Where its API is, is the client's to say, as
 * its `baseURL`. The types are the SDK's under every name: what another
 * vendor's API sends in an item, and takes back, is that vendor's to say.
 */
export const named = <Name extends string>(
  name: Name,
): {
  /** What the SDK is asked, made from a request: the first half of the provider. */
  params: (request: OpenAIRequest<Name>) => OpenAIBody;
  /** The library's parts, read from the SDK's stream: the second half. One turn, closed by one End. */
  read: (
    stream: OpenAIStream,
  ) => AsyncIterable<OpenAIOut<Name> | OpenAIEnd<Name>>;
  /** The two halves put together, around a client's call. It is made with a client and nothing else. */
  provider: (
    client: OpenAIClient,
  ) => Takes<OpenAIRequest<Name>, OpenAIOut<Name>, OpenAIEnd<Name>>;
  /**
   * A history changed so that the vendor will take it, for a caller who asks:
   * another provider's native parts left out, every call with no result given
   * one, and an id the vendor would refuse replaced. The provider does none
   * of it.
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
  // send a file with nothing in it. OpenAI takes bytes as a data URL.
  const linked = (part: FilePart): string => {
    if ("url" in part && typeof part.url === "string") return part.url;
    if ("data" in part && typeof part.data === "string")
      return `data:${part.mediaType};base64,${part.data}`;
    throw new Error(
      `${name}: a file part needs base64 "data" or a "url", as a string`,
    );
  };

  // A file that is no image, by link or as its bytes. OpenAI refuses bytes
  // that have no name, and a file part has none. The name is the caller's to
  // say, in the file's settings, so a file without one is refused here, where
  // the error can say what is missing.
  const fileFrom = (part: FilePart) => {
    const filename = entry(part.settings)?.filename;
    if ("url" in part)
      return {
        file_url: linked(part),
        ...(typeof filename === "string" && { filename }),
      };
    if (typeof filename !== "string")
      throw new Error(
        `${name}: a ${part.mediaType} file sent as bytes needs a name, in the file's settings.${name}.filename`,
      );
    return { file_data: linked(part), filename };
  };

  /**
   * A file as OpenAI takes it: an image, or a file of any other kind.
   * `settings` is what the file's hint says, if it is read where the file
   * sits. Which kinds of file OpenAI reads is its API's to say.
   */
  const fileInput = (
    part: FilePart,
    settings: Record<string, unknown> = {},
  ):
    | OpenAI.Responses.ResponseInputImage
    | OpenAI.Responses.ResponseInputFile => {
    const { detail, prompt_cache_breakpoint } = settings as {
      detail?: OpenAI.Responses.ImageDetail;
      prompt_cache_breakpoint?: Breakpoint;
    };
    if (isImage(part.mediaType))
      return {
        type: "input_image",
        image_url: linked(part),
        // The SDK's type asks for one. OpenAI's API does not, so one that was
        // not said is not sent.
        detail: detail as OpenAI.Responses.ImageDetail,
        prompt_cache_breakpoint,
      };
    return {
      type: "input_file",
      ...fileFrom(part),
      // What a file takes is narrower than what an image does, and is OpenAI's to say.
      detail: detail as OpenAI.Responses.ResponseInputFile["detail"],
      prompt_cache_breakpoint,
    };
  };

  // One translator per origin, because each origin allows different parts.
  // A part none of them recognises is an error here, never forwarded to the API.

  /** A part of a user message, with what its hint says. */
  const given = (
    part: (TextPart & OpenAIHints<Name>) | (FilePart & OpenAIFileHints<Name>),
  ): OpenAI.Responses.ResponseInputContent => {
    switch (part.type) {
      case "text":
        return {
          type: "input_text",
          text: part.text,
          prompt_cache_breakpoint: entry(part.settings)
            ?.prompt_cache_breakpoint as Breakpoint | undefined,
        };
      case "file":
        return fileInput(part, entry(part.settings));
      default:
        throw unsendable(part);
    }
  };

  /**
   * What a tool gave, as OpenAI takes it for a function or a custom tool: the
   * text alone where there is only text, and a list where there is a file. No
   * hint is read here. A file's name is no hint, and is.
   */
  const gave = (
    content: readonly (TextPart | FilePart)[],
  ): OpenAI.Responses.ResponseInputItem.FunctionCallOutput["output"] => {
    if (content.every((part) => part.type === "text")) return joined(content);
    return content.map((part) => {
      switch (part.type) {
        case "text":
          return { type: "input_text", text: part.text } as const;
        case "file": {
          if (isImage(part.mediaType))
            return { type: "input_image", image_url: linked(part) } as const;
          return { type: "input_file", ...fileFrom(part) } as const;
        }
        default:
          throw unsendable(part);
      }
    });
  };

  // What OpenAI said of a call when it made it, if the call is one of its own.
  const saidOf = (call: ToolCall): OpenAICallDetails | undefined => {
    const said = entry(call.details);
    return said && isKind(said.type)
      ? (said as unknown as OpenAICallDetails)
      : undefined;
  };

  /**
   * A call as OpenAI takes it back: as the kind it was made as, with what
   * OpenAI said of it then. A call from anywhere else is a call to a function.
   * What the call is, its id, name and input, comes from the call itself.
   */
  const called = (call: ToolCall): InputItem => {
    const said = saidOf(call);
    const { id, input } = call;
    switch (said?.type) {
      case "custom_tool_call":
        return {
          ...said,
          call_id: id,
          name: call.name,
          input: typeof input === "string" ? input : JSON.stringify(input),
        };
      case "shell_call":
        return {
          ...said,
          call_id: id,
          action: input as OpenAI.Responses.ResponseInputItem.ShellCall.Action,
        };
      case "apply_patch_call":
        return {
          ...said,
          call_id: id,
          operation:
            input as OpenAI.Responses.ResponseApplyPatchToolCall["operation"],
        };
      case "computer_call":
        return {
          ...said,
          call_id: id,
          // A computer call holds one action, or a list of them.
          ...(Array.isArray(input)
            ? { actions: input }
            : {
                action:
                  input as OpenAI.Responses.ResponseComputerToolCall["action"],
              }),
        };
      default:
        return {
          ...said,
          type: "function_call",
          call_id: id,
          name: call.name,
          // Input that never became JSON is the text the model wrote, and goes back as it is.
          arguments:
            typeof input === "string" ? input : JSON.stringify(input ?? {}),
        };
    }
  };

  /**
   * Every call in a history, by its id. A result holds the id of its call and
   * no more, and OpenAI takes a result as the kind its call was. So a
   * result's kind is read from its call, here, and the caller writes it
   * nowhere.
   */
  const calls = (
    messages: readonly OpenAIMessage<Name>[],
  ): ReadonlyMap<string, ToolCall> =>
    new Map(
      messages.flatMap((m) =>
        isRecord(m) && m.from === "model" && Array.isArray(m.content)
          ? m.content.flatMap((part) =>
              isRecord(part) && part.type === "tool_call"
                ? [[(part as ToolCall).id, part as ToolCall] as const]
                : [],
            )
          : [],
      ),
    );

  /**
   * A tool result as OpenAI takes it: as what answers the kind of call it is
   * for. `call` is the call it answers, if the history holds it. A result
   * whose call is not there answers a function.
   */
  const answered = (
    result: ToolResult & OpenAIResultHints<Name>,
    call: ToolCall | undefined,
  ): InputItem => {
    const said = call && saidOf(call);
    const settings = entry(result.settings) ?? {};
    // A call that a program of OpenAI's made is answered to that program.
    const caller =
      said && "caller" in said && said.caller ? { caller: said.caller } : {};
    switch (said?.type) {
      case "custom_tool_call":
        return {
          type: "custom_tool_call_output",
          call_id: result.id,
          output: gave(result.content) as string,
          ...caller,
        };
      case "shell_call": {
        const limit = isRecord(call?.input)
          ? call.input.max_output_length
          : undefined;
        // What a command wrote and how it ended is more than text and files
        // can say, and nothing here makes it up.
        if (!Array.isArray(settings.output))
          throw new Error(
            `${name}: the result of a shell call says what each command gave, in the result's settings.${name}.output`,
          );
        return {
          type: "shell_call_output",
          call_id: result.id,
          output: settings.output,
          ...(typeof limit === "number" && { max_output_length: limit }),
          ...caller,
        };
      }
      case "apply_patch_call":
        return {
          type: "apply_patch_call_output",
          call_id: result.id,
          status: result.error ? "failed" : "completed",
          output: joined(result.content),
          ...caller,
        };
      case "computer_call": {
        const screen = result.content.find((part) => part.type === "file");
        if (!screen)
          throw new Error(
            `${name}: the result of a computer call needs a screenshot, as a file`,
          );
        return {
          type: "computer_call_output",
          call_id: result.id,
          output: { type: "computer_screenshot", image_url: linked(screen) },
          ...(Array.isArray(settings.acknowledged_safety_checks) && {
            acknowledged_safety_checks: settings.acknowledged_safety_checks,
          }),
        };
      }
      default:
        return {
          type: "function_call_output",
          call_id: result.id,
          output: gave(result.content),
          ...caller,
        };
    }
  };

  /**
   * A model turn as OpenAI takes it back: a list of items. Text in a row is
   * one message, and text from another of OpenAI's messages begins a new one.
   * Reasoning, tool input and sources send nothing and end nothing. Any other
   * part ends the message before it.
   *
   * A native part under another name is left out. A file is sent only where
   * it is a picture OpenAI's own model drew: OpenAI's API takes no other file
   * in a model turn.
   */
  const turn = (content: readonly ModelPart<Name>[]): InputItem[] => {
    const sent: InputItem[] = [];
    // The message being put together: its text so far, and what OpenAI said of it.
    let saying: { text: string; id?: unknown; phase?: unknown } | undefined;
    const close = () => {
      if (saying && saying.text !== "")
        sent.push({
          type: "message",
          role: "assistant",
          content: saying.text,
          ...((saying.phase === "commentary" ||
            saying.phase === "final_answer") && { phase: saying.phase }),
        });
      saying = undefined;
    };
    for (const part of content) {
      switch (part.type) {
        case "text": {
          const said = entry(part.details);
          const another =
            saying?.id !== undefined &&
            said?.id !== undefined &&
            said.id !== saying.id;
          if (another) close();
          saying = {
            text: (saying?.text ?? "") + part.text,
            id: saying?.id ?? said?.id,
            phase: saying?.phase ?? said?.phase,
          };
          break;
        }
        // Shown, never sent. The reasoning item itself goes back as a native part.
        case "reasoning":
        // Shown, never sent. It is the input of a call that never arrived.
        case "tool_input":
        // OpenAI's API takes no source back on text sent this way.
        case "source":
          break;
        case "tool_call":
          close();
          sent.push(called(part));
          break;
        // Sent as it is, under any name: the provider takes nothing out of a
        // history. What OpenAI makes of another vendor's item is OpenAI's to
        // say. `cleaned` leaves such a part out, for a caller who asks.
        case "native":
          close();
          sent.push(part.value as InputItem);
          break;
        case "file": {
          close();
          const said = entry(part.details);
          if (said?.type !== "image_generation_call" || !("data" in part))
            throw new Error(`${name}: cannot send a file in a model turn`);
          sent.push({ ...said, result: part.data } as InputItem);
          break;
        }
        default:
          throw unsendable(part);
      }
    }
    close();
    return sent;
  };

  const toolResultOf = (
    part: unknown,
  ): ToolResult & OpenAIResultHints<Name> => {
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
    return part as ToolResult & OpenAIResultHints<Name>;
  };

  const message = (
    m: OpenAIMessage<Name>,
    callOf: ReadonlyMap<string, ToolCall>,
  ): InputItem[] => {
    if (!isRecord(m))
      throw new Error(`${name}: each message has to be an object`);
    if (m.from !== "user" && m.from !== "model" && m.from !== "tool")
      throw new Error(
        `${name}: cannot send a message from "${(m as { from: string }).from}"`,
      );
    if (!Array.isArray(m.content))
      throw new Error(`${name}: a "${m.from}" message needs a content list`);
    if (m.from === "tool")
      return m.content.map((part) => {
        const result = toolResultOf(part);
        return answered(result, callOf.get(result.id));
      });
    for (const part of m.content)
      if (!isRecord(part))
        throw new Error(`${name}: each part has to be an object`);
    if (m.from === "user")
      return [{ type: "message", role: "user", content: m.content.map(given) }];
    return turn(m.content);
  };

  /**
   * The system prompt as OpenAI takes it: its `instructions`, which is one
   * string. Parts concatenate exactly, so they are joined here. No hint is
   * read on one: `instructions` has nowhere to put it.
   */
  const instructions = (system: OpenAIRequest<Name>["system"]) => {
    if (system === undefined) return undefined;
    let text = "";
    for (const part of system) {
      if (part.type !== "text") throw unsendable(part);
      text += part.text;
    }
    return text === "" ? undefined : text;
  };

  /**
   * This provider's settings for a request: the request's `settings`, as they
   * are. A request may come from code that knows nothing of OpenAI, so one
   * with no settings is refused here: there is no model to send it to.
   */
  const settingsOf = (settings: unknown): OpenAISettings => {
    if (!isRecord(settings))
      throw new Error(
        `${name}: a request needs this provider's settings, in settings: a model at least`,
      );
    return settings as OpenAISettings;
  };

  /**
   * The tools OpenAI defines, as a request's settings give them. They are
   * this provider's own, so each goes as it is. The settings
   * may come from storage, so what is there is checked for the one thing that
   * would change what the request is: a function of the caller's own is
   * refused, and so is anything that is no tool at all.
   */
  const ownTools = (given: unknown): OpenAIOwnTool[] => {
    if (given === undefined) return [];
    if (!Array.isArray(given))
      throw new Error(`${name}: settings.tools has to be a list`);
    return given.map((tool: unknown) => {
      if (
        isRecord(tool) &&
        typeof tool.type === "string" &&
        tool.type !== "function"
      )
        return tool as unknown as OpenAIOwnTool;
      const called =
        isRecord(tool) && typeof tool.name === "string" ? ` "${tool.name}"` : "";
      throw new Error(
        `${name}: settings.tools holds only tools OpenAI defines; a function of your own${called} goes in the request's tools`,
      );
    });
  };

  /**
   * The tools a request is sent with: OpenAI's own from the settings, then
   * the request's, each in the order given, so the list is the same every
   * time. Every one is sent. Where one of each has the same name, both go:
   * the provider takes nothing out of a request. OpenAI took both when tried.
   *
   * A request tool's settings for OpenAI are addressed to it by name, so they
   * go as they are. What the tool is comes after, for the same reason. Whether
   * the model is held to the tool's schema is one of those settings, `strict`.
   * With none, the field is left out and OpenAI decides.
   *
   * No tools at all is said by leaving the field out, as an empty list is.
   */
  const toolsSent = (
    theirs: readonly OpenAIOwnTool[],
    yours: readonly OpenAITool<Name>[] = [],
  ): OpenAI.Responses.Tool[] | undefined => {
    const sent: OpenAI.Responses.Tool[] = [
      ...theirs,
      ...yours.map(
        (tool) =>
          ({
            ...entry(tool.settings),
            type: "function",
            name: tool.name,
            description: tool.description,
            parameters: tool.schema,
          }) as OpenAI.Responses.FunctionTool,
      ),
    ];
    return sent.length > 0 ? sent : undefined;
  };

  /**
   * The `text` a request is sent with, with the shape it asks for put in as
   * its format. The two share one object: the settings may hold `verbosity`
   * there. A shape on the request is used in place of a format in the
   * settings.
   *
   * The shape's settings for OpenAI are addressed to it by name, so they go as
   * they are: its `name`, and `strict` if it is said. The schema is sent as it
   * was written. OpenAI takes no shape without a name, and a shape has none,
   * so one whose settings say none is refused here, where the error can say
   * what is missing.
   */
  const textConfig = (
    config: OpenAISettings["text"],
    shape: ShapeSpec | undefined,
  ): OpenAISettings["text"] => {
    if (!shape) return config;
    const settings = entry(shape.settings);
    if (typeof settings?.name !== "string")
      throw new Error(
        `${name}: a shape needs a name, in the shape's settings.${name}.name`,
      );
    return {
      ...config,
      format: {
        ...(settings as ShapeSettings),
        // Built from the schema alone: the shape itself is never forwarded.
        type: "json_schema",
        schema: shape.schema as Record<string, unknown>,
      },
    };
  };

  // An annotation as a source: what every provider can say of one, and
  // OpenAI's own annotation in its `details`, under this provider's name.
  //
  // `before` is the text of the annotation's message as far as it has been
  // yielded. OpenAI says where in that text a passage begins and ends, in
  // Unicode code points. `span` is the passage's UTF-16 length and `inset`
  // excludes any trailing text already yielded after the passage ends (for
  // example, a line break in the same piece, or later text when annotations
  // arrive at `output_item.done`). An annotation that names a place and no
  // passage has neither `span` nor `inset`.
  const cited = (annotation: Annotation, before: string): OpenAISource<Name> => {
    const start =
      "start_index" in annotation
        ? offset(before, annotation.start_index)
        : undefined;
    const end =
      start !== undefined
        ? "end_index" in annotation && typeof annotation.end_index === "number"
          ? Math.min(
              before.length,
              Math.max(start, offset(before, annotation.end_index)),
            )
          : before.length
        : undefined;
    const span = start !== undefined && end !== undefined ? end - start : 0;
    const inset = end !== undefined ? before.length - end : 0;
    return {
      type: "source",
      ...(span > 0 && { span }),
      ...(span > 0 && inset > 0 && { inset }),
      ...("title" in annotation && { title: annotation.title }),
      ...("filename" in annotation && { title: annotation.filename }),
      ...("url" in annotation && { url: annotation.url }),
      details: under(annotation),
    };
  };

  // An item that is a call for the caller to run, as a call: what the call is,
  // and in its `details` the rest of what OpenAI said of it.
  const callFrom = (item: OpenAICall): OpenAIToolCall<Name> => {
    switch (item.type) {
      case "function_call": {
        const { call_id, name: called, arguments: input, ...said } = item;
        return {
          type: "tool_call",
          id: call_id,
          name: called,
          input: written(input),
          details: under(said),
        };
      }
      case "custom_tool_call": {
        const { call_id, name: called, input, ...said } = item;
        return {
          type: "tool_call",
          id: call_id,
          name: called,
          input,
          details: under(said),
        };
      }
      case "shell_call": {
        const { call_id, action, ...said } = item;
        return {
          type: "tool_call",
          id: call_id,
          name: "shell",
          input: action,
          details: under(said),
        };
      }
      case "apply_patch_call": {
        const { call_id, operation, ...said } = item;
        return {
          type: "tool_call",
          id: call_id,
          name: "apply_patch",
          input: operation,
          details: under(said),
        };
      }
      case "computer_call": {
        const { call_id, action, actions, ...said } = item;
        return {
          type: "tool_call",
          id: call_id,
          name: "computer",
          input: actions ?? action,
          details: under(said),
        };
      }
    }
  };

  // Whether an item is a call for the caller to run. A shell call is, unless
  // the shell is in a container of OpenAI's, where OpenAI runs it.
  const isCall = (item: Item): item is OpenAICall =>
    isKind(item.type) &&
    !(
      item.type === "shell_call" &&
      item.environment?.type === "container_reference"
    );

  // What closes a turn: why it ended, what it cost, and the response itself
  // without its output, as OpenAI's account of it.
  const ending = (
    response: OpenAI.Responses.Response,
    why: Reason,
  ): OpenAIEnd<Name> => {
    const { output, output_text, ...ended } = response;
    return {
      type: "end",
      reason: why,
      ...(ended.usage && { usage: spent(ended.usage) }),
      id: ended.id,
      model: ended.model,
      details: under(plain(ended)),
    };
  };

  // The first half: what the SDK is asked, made from a request.
  const params = ({
    system,
    messages,
    tools,
    shape,
    settings,
  }: OpenAIRequest<Name>): OpenAIBody => {
    const { tools: theirs, ...own } = settingsOf(settings);
    const callOf = calls(messages);
    return {
      ...own,
      text: textConfig(own.text, shape),
      instructions: instructions(system),
      // The history as it was given: nothing is added to it, nothing is taken
      // from it, and no id in it is replaced. See `cleaned`.
      input: messages.flatMap((m) => message(m, callOf)),
      tools: toolsSent(ownTools(theirs), tools),
      stream: true,
    };
  };

  /**
   * A history changed so that OpenAI will take it. The provider does none of
   * this itself: it sends what it is given. Put this before the provider
   * where you want it:
   *
   *     gpt({ ...request, messages: cleaned(request.messages) })
   *
   * - Another provider's `native` parts are left out.
   * - Every call with no result is given one that says it was not run.
   * - An id OpenAI would refuse is replaced, in the call and in its result.
   *
   * A turn left with nothing in it is kept: it sends no items, which OpenAI
   * takes. It gives back a copy and leaves the history as it was. A history
   * that needs none of it is given back as it is, and cleaned twice is cleaned
   * once.
   */
  const cleaned = <M extends AnyMessage>(
    messages: readonly M[],
  ): readonly (M | ToolMessage)[] => {
    const kept = messages.map((m): M => {
      const said: AnyMessage = m;
      if (said.from !== "model") return m;
      const content = said.content.filter(
        (part) =>
          part.type !== "native" || (part as NativePart).provider === name,
      );
      return content.length === said.content.length
        ? m
        : ({ ...m, content } as M);
    });
    const fitted = fitToolIds(answerToolCalls(kept, notRun), fitsId, freshId);
    return fitted.length === messages.length &&
      fitted.every((m, i) => m === messages[i])
      ? messages
      : fitted;
  };

  // The second half: the library's parts, read from the SDK's stream.
  const read = async function* (
    stream: OpenAIStream,
  ): AsyncIterable<OpenAIOut<Name> | OpenAIEnd<Name>> {
    // What is known of the items still being written, each by its place in
    // the output. An event about an item names that place and little else.
    // None of it outlives the stream.
    const calling = new Map<number, { id: string; name: string }>();
    const saying = new Map<number, Pick<Message, "id" | "phase">>();
    // Items that have begun (`output_item.added`) and not yet finished
    // (`output_item.done`). Used to keep each function call's `tool_input`
    // chunks contiguous and immediately followed by its `tool_call`, even if a
    // vendor (such as Mistral's `/v1/responses`) starts a later `function_call`
    // before closing an earlier `reasoning` item, or interleaves parallel calls.
    const open = new Set<number>();
    const held = new Map<number, OpenAIOut<Name>[]>();
    let activeCall: number | undefined;
    const afterCall: OpenAIOut<Name>[] = [];
    // By a piece of content's place: its text as far as it has been yielded,
    // and how many of its annotations have been told.
    const texts = new Map<string, string>();
    const told = new Map<string, number>();
    let refused = false;

    const hasEarlierOpen = (at: number): boolean => {
      for (const index of open) if (index < at) return true;
      return false;
    };

    // Emit any non-call part immediately unless a `tool_input` run is open, in
    // which case hold it until the active `tool_call` closes so `append()` can
    // still replace the `tool_input` chunks.
    const emit = function* (part: OpenAIOut<Name>): Generator<OpenAIOut<Name>> {
      if (activeCall !== undefined) afterCall.push(part);
      else yield part;
    };

    const flushAfterCall = function* (): Generator<OpenAIOut<Name>> {
      while (afterCall.length > 0 && activeCall === undefined) {
        yield afterCall.shift()!;
      }
    };

    // Release held function calls once no earlier item is still open and no
    // other call is actively streaming `tool_input`. On stream end (`force`),
    // flush any remaining held parts before `End`.
    const flushHeld = function* (force = false): Generator<OpenAIOut<Name>> {
      const indices = [...held.keys()].sort((a, b) => a - b);
      for (const index of indices) {
        if (!force && (activeCall !== undefined || hasEarlierOpen(index))) break;
        const parts = held.get(index)!;
        held.delete(index);
        for (const part of parts) yield part;
        if (open.has(index)) {
          activeCall = index;
          if (!force) break;
        }
      }
    };

    // A piece of a message's words. The first piece of each message carries
    // what OpenAI said of the message.
    const words = (
      output: number,
      content: number,
      text: string,
    ): OpenAIText<Name> => {
      const at = `${output}.${content}`;
      texts.set(at, (texts.get(at) ?? "") + text);
      const said = saying.get(output);
      saying.delete(output);
      return { type: "text", text, ...(said && { details: under(said) }) };
    };

    for await (const event of stream) {
      switch (event.type) {
        case "response.output_item.added": {
          const { item } = event;
          open.add(event.output_index);
          // Reasoning is told the moment it begins, before anything of it can
          // be shown. The item itself still arrives whole, below, as a native part.
          if (item.type === "reasoning")
            yield* emit({ type: "reasoning", text: "" });
          // A call to a function is told as it is written: that it has begun,
          // then each piece of its input. The call itself still arrives whole,
          // below, directly after its pieces, and takes their place.
          if (item.type === "function_call") {
            const call = { id: item.call_id, name: item.name };
            calling.set(event.output_index, call);
            const start: OpenAIOut<Name> = {
              type: "tool_input",
              ...call,
              text: "",
            };
            if (activeCall === undefined && !hasEarlierOpen(event.output_index)) {
              activeCall = event.output_index;
              yield start;
            } else {
              held.set(event.output_index, [start]);
            }
          }
          if (item.type === "message")
            saying.set(event.output_index, {
              id: item.id,
              ...(item.phase && { phase: item.phase }),
            });
          break;
        }
        case "response.output_text.delta":
          if (event.delta !== "")
            yield* emit(
              words(event.output_index, event.content_index, event.delta),
            );
          break;
        // A refusal is the model's own words for why it declined. They are
        // what it said, so they are text, and the turn ends as a refusal.
        case "response.refusal.delta":
          refused = true;
          if (event.delta !== "")
            yield* emit(
              words(event.output_index, event.content_index, event.delta),
            );
          break;
        // A summary may come in several parts, each a paragraph of its own.
        case "response.reasoning_summary_part.added":
          if (event.summary_index > 0)
            yield* emit({ type: "reasoning", text: "\n\n" });
          break;
        case "response.reasoning_summary_text.delta":
        case "response.reasoning_text.delta":
          if (event.delta !== "")
            yield* emit({ type: "reasoning", text: event.delta });
          break;
        case "response.function_call_arguments.delta": {
          const call = calling.get(event.output_index);
          if (call && event.delta !== "") {
            const piece: OpenAIOut<Name> = {
              type: "tool_input",
              ...call,
              text: event.delta,
            };
            const queued = held.get(event.output_index);
            if (queued) queued.push(piece);
            else yield piece;
          }
          break;
        }
        // A source is told when OpenAI tells of it, after the text yielded so far.
        case "response.output_text.annotation.added": {
          if (!event.annotation) break;
          const at = `${event.output_index}.${event.content_index}`;
          told.set(at, (told.get(at) ?? 0) + 1);
          yield* emit(cited(event.annotation, texts.get(at) ?? ""));
          break;
        }
        case "response.output_item.done": {
          const { item } = event;
          open.delete(event.output_index);
          if (item.type === "message") {
            // Whatever of a message was not told as it was written is told
            // now that the message is whole: words, and then sources.
            for (const [index, content] of item.content.entries()) {
              const at = `${event.output_index}.${index}`;
              const whole =
                content.type === "refusal" ? content.refusal : content.text;
              if (content.type === "refusal") refused = true;
              if (!texts.has(at) && whole !== "")
                yield* emit(words(event.output_index, index, whole));
              if (content.type === "output_text")
                for (const annotation of content.annotations.slice(
                  told.get(at) ?? 0,
                ))
                  yield* emit(cited(annotation, whole));
            }
          } else if (isCall(item)) {
            calling.delete(event.output_index);
            const doneCall = callFrom(item);
            const queued = held.get(event.output_index);
            if (queued) {
              queued.push(doneCall);
            } else if (activeCall === event.output_index) {
              activeCall = undefined;
              yield doneCall;
              yield* flushAfterCall();
            } else {
              yield* emit(doneCall);
            }
          }
          // A picture the model drew is a file, with the rest of what OpenAI
          // said of the drawing in its details.
          else if (
            item.type === "image_generation_call" &&
            typeof item.result === "string"
          ) {
            const { result, ...said } = item;
            yield* emit({
              type: "file",
              mediaType: drawnAs[said.output_format ?? "png"] ?? "image/png",
              data: result,
              details: under(said),
            });
          } else {
            yield* emit({ type: "native", provider: name, value: item });
          }
          yield* flushHeld();
          break;
        }
        // One End per turn, once the whole response is in.
        case "response.completed":
          activeCall = undefined;
          yield* flushAfterCall();
          yield* flushHeld(true);
          yield ending(event.response, refused ? "refusal" : "stop");
          return;
        case "response.incomplete":
          activeCall = undefined;
          yield* flushAfterCall();
          yield* flushHeld(true);
          yield ending(
            event.response,
            reason(event.response.incomplete_details?.reason),
          );
          return;
        // A response that failed is no turn that ended: the stream throws.
        case "response.failed":
          throw new Error(
            `${name}: ${event.response.error?.message ?? "the response failed"}`,
            { cause: event.response.error ?? event.response },
          );
        // The SDK throws for this event itself. Events from anywhere else are held to the same.
        // The SDK's type has the message on the event. OpenAI sends it inside
        // the event's `error`, so a client that reads the stream itself hands
        // over that form, and both are read.
        case "error": {
          const sent = (event as { error?: { message?: unknown } }).error;
          const message =
            typeof event.message === "string"
              ? event.message
              : typeof sent?.message === "string"
                ? sent.message
                : "the stream gave an error";
          throw new Error(`${name}: ${message}`, { cause: event });
        }
      }
    }
    // The events ran out before OpenAI said how the response ended. Nothing
    // is made up to tidy that.
    throw new Error(`${name}: the stream ended before the response did`);
  };

  // The two halves put together, around the client's call. Nothing is sent
  // until this stream is first read: a generator's body does not start until then.
  const provider = (
    client: OpenAIClient,
  ): Takes<OpenAIRequest<Name>, OpenAIOut<Name>, OpenAIEnd<Name>> =>
    async function* (request) {
      yield* read(
        await client.responses.create(params(request), {
          signal: request.signal,
        }),
      );
    };

  return { params, read, provider, cleaned };
};

// ── Under OpenAI's own name ─────────────────────────────────────────────────
// For OpenAI's API, on OpenAI or on Azure.

const own = named("openai");

/**
 * What OpenAI's SDK is asked, made from a request: the first half of the
 * provider. It is what `client.responses.create` takes as its body, for a
 * reply that streams.
 *
 * The request's settings are this provider's own, so they go as they are.
 * What the request is comes after, so nothing there can replace it. A
 * request's `signal` is no part of this: it is one of the SDK's request
 * options, beside the body.
 */
export const params = own.params;

/**
 * The library's parts, read from the SDK's stream: the second half of the
 * provider. One turn, closed by one End.
 *
 * It takes the stream's events and nothing else. So a caller who makes the
 * call, and reads the events on the way, reaches what is not passed on here.
 */
export const read = own.read;

/**
 * OpenAI's Responses API behind the library's one port. It is made with a
 * client and nothing else: which model answers, and how, is said by each
 * request.
 *
 * It is `params` and `read` put together, around the SDK's call. It sends
 * nothing until its stream is first read.
 *
 * It goes by the name "openai", on OpenAI and on Azure. For another vendor's
 * API that takes and gives what OpenAI's Responses API does, `named` makes
 * the same under that vendor's name.
 */
export const openai = own.provider;

/**
 * A history changed so that OpenAI will take it. The provider sends the
 * history it is given, and changes nothing in it. This is the change, for a
 * caller who wants it, put before the provider with a closure:
 *
 *     const tidy = (request: OpenAIRequest) =>
 *       gpt({ ...request, messages: cleaned(request.messages) });
 *
 * - Another provider's `native` parts are left out.
 * - Every call with no result is given one that says it was not run (`notRun`).
 * - An id OpenAI would refuse is replaced, in the call and in its result
 *   (`fitsId`, `freshId`).
 *
 * It gives back a copy and leaves the history as it was. A history that needs
 * none of it is given back as it is, and cleaned twice is cleaned once.
 */
export const cleaned = own.cleaned;
