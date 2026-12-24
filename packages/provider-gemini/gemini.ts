// The only file that imports Google's SDK.
import type { AutomaticContinuationOption, Interactions } from "@google/genai";
import type {
  AnyMessage,
  ByProvider,
  End,
  FilePart,
  ModelMessage,
  NativePart,
  Part,
  Reason,
  ReasoningPart,
  Request,
  ShapeSpec,
  SourcePart,
  Takes,
  TextPart,
  ToolCall,
  ToolInputPart,
  ToolResult,
  ToolSpec,
  Usage,
  UserMessage,
} from "@ai-patterns/conversation";

// The provider speaks Google's Interactions API, and every SDK type here is
// that API's own. It is the one Google advises for new work, and the one
// where a conversation is a list of steps, each of one kind: what the user
// said, what the model said, a thought, a call, a result. The older API,
// `generateContent`, has a request and a stream of another shape, and is not
// read here.

/**
 * What Google's SDK is asked: the params `ai.interactions.create` takes for a
 * reply that streams, from a model or from one of Google's agents. It is the
 * SDK's own type, so a field Google adds later arrives with a newer SDK.
 *
 * The two are one call. An agent's has `agent` where a model's has `model`,
 * and `agent_config` where a model's has `generation_config`.
 *
 * The call takes one option that the SDK keeps in a type of its own, beside
 * the request's: `automatic_continuation`. The SDK reads it and sends Google
 * nothing of it, so it is among the params here as it is in the SDK's call.
 */
export type GeminiBody = (
  | Interactions.InteractionCreateParams.CreateModelInteractionParamsStreaming
  | Interactions.InteractionCreateParams.CreateAgentInteractionParamsStreaming
) &
  AutomaticContinuationOption;

/** One event of the SDK's stream, as Google sent it. */
export type GeminiEvent = Interactions.InteractionSSEEvent;

// ── The name ────────────────────────────────────────────────────────────────
//
// A provider goes by one name. It is the name on the native parts it yields,
// the one entry it reads in the `settings` of a part or a tool, and the one it
// writes in a `details`. A request's own `settings` are not under it: they are
// this provider's, as they are. For Google's API, with a key or on Vertex AI,
// the name is "gemini".
//
// Another vendor may come to serve an API that takes and gives what Google's
// does. A provider for it is made by `named`, under that vendor's name, so
// that neither vendor's parts and settings are taken for the other's. One
// name stands for one form of API.
//
// Each type below that holds the name takes it as `Name`, which is "gemini"
// unless another is given. Where a comment says "under the provider's name",
// that is the name meant.

/**
 * One entry under a provider's name, as a `settings` or a `details` holds it.
 *
 * Where the name is one the compiler can see, a literal such as "gemini",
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
/** Each member of a union with every field one that may be left out. */
type Some<T> = T extends unknown ? Partial<T> : never;

type Step = Interactions.Step;
type Content = Interactions.Content;
type Annotation = Interactions.Annotation;
/** A file as Google's API holds one: an image, a document, audio or video. */
type Media = Exclude<Content, Interactions.TextContent>;

/**
 * What Google said of a file besides its bytes and its media type: the content
 * as its API gave it, without them. Its `type` is the kind of file it is to
 * Google: an image, a document, audio or video.
 */
export type GeminiFileDetails = Without<Media, "data" | "uri" | "mime_type">;

// Google's own steps (a thought, what its tools did, ...) travel as native
// parts under this provider's name, so no other provider mistakes them for
// its own. What the model said is not one: its words are text. Neither is a
// call to a function, which is the caller's to run, nor what only a caller
// sends: what the user said, and a function's result.
export type GeminiStep = Exclude<
  Step,
  | Interactions.ModelOutputStep
  | Interactions.FunctionCallStep
  | Interactions.UserInputStep
  | Interactions.FunctionResultStep
>;
export type GeminiNative<Name extends string = "gemini"> = NativePart<
  Name,
  GeminiStep
>;

/**
 * A source as Google cites one: the shared fields, and in its `details`, under
 * the provider's name, the annotation as its API gave it, with the link, file
 * or place it points at and where in the text its passage sits. Google counts
 * that place in bytes of UTF-8, from the start of its step's text, and its
 * `end_index` is the byte after the passage.
 *
 * A citation Google tells of before its text is yielded where its passage
 * ends: the text is cut there, so that the source follows what it supports
 * and nothing more.
 */
export type GeminiSource<Name extends string = "gemini"> = SourcePart & {
  details: Under<Name, Annotation>;
};
/**
 * A file Google's model made, such as a picture it drew: a file, and in its
 * `details`, under the provider's name, the rest of what Google said of it.
 * Sent back to Google, the two are put together again.
 */
export type GeminiFile<Name extends string = "gemini"> = FilePart & {
  details: Under<Name, GeminiFileDetails>;
};
export type GeminiOut<Name extends string = "gemini"> =
  | TextPart
  | GeminiSource<Name>
  | ReasoningPart
  | ToolInputPart
  | ToolCall
  | GeminiFile<Name>
  | GeminiNative<Name>;

/**
 * Google's own settings for a file, carried in the file's `settings`, under
 * the provider's name: every one its API has for that kind of file, such as
 * the `resolution` an image is read at. They are sent as they are. What the
 * file is, its bytes or its link and its media type, is not among them.
 *
 * They are read on a file in a user message, not on one inside a tool result.
 * Every other provider ignores the entry and is given the same file.
 */
export type GeminiFileHints<Name extends string = "gemini"> = {
  settings?: MaybeUnder<
    Name,
    Some<Without<Media, "type" | "data" | "uri" | "mime_type">>
  >;
};

/**
 * Google's own settings for a tool result, carried in the result's `settings`,
 * under the provider's name.
 *
 * `name` is the name of the function the result is from. Google takes a result
 * only with its function's name, and a result holds its call's id and no name.
 * Where the call is in the history, the provider reads the name from it. Where
 * the call is not, such as going on from a kept interaction with
 * `previous_interaction_id`, the name is said here.
 *
 * Every other provider ignores the entry and is given the result as it is.
 */
export type GeminiResultHints<Name extends string = "gemini"> = {
  settings?: MaybeUnder<Name, { name?: string }>;
};

/**
 * What Google said of an interaction besides its steps: the interaction as its
 * API closed it. So it holds its status and usage as Google counts it, and
 * its id where Google kept the interaction.
 *
 * It is the API's own object, kept as it came, so whatever Google adds to an
 * interaction arrives here with a newer SDK and nothing else.
 */
export type GeminiInteraction = Omit<
  Interactions.InteractionCompletedEvent["interaction"],
  "steps"
>;
/** The End of a turn from this provider: the shared End, and in its `details`, under the provider's name, Google's own account of the interaction. */
export type GeminiEnd<Name extends string = "gemini"> = End<
  Under<Name, GeminiInteraction>
>;

/**
 * Any portable history, optionally with hints. Any provider's native parts are
 * accepted in a model turn, and each is sent as it is.
 *
 * A turn this provider made holds Google's account of the interaction in its
 * `details`, under the provider's name, where `append` put it. It is read here
 * and never sent.
 *
 * Any provider's sources are accepted in a model turn, and none is sent.
 */
export type GeminiMessage<Name extends string = "gemini"> =
  | UserMessage<TextPart | (FilePart & GeminiFileHints<Name>)>
  | (ModelMessage<ModelPart<Name>> & {
      details?: MaybeUnder<Name, GeminiInteraction>;
    })
  | {
      from: "tool";
      content: readonly (ToolResult & GeminiResultHints<Name>)[];
    };
type ModelPart<Name extends string> =
  | TextPart
  | ToolCall
  | (FilePart & { details?: MaybeUnder<Name, GeminiFileDetails> })
  | (SourcePart & { details?: MaybeUnder<Name, Annotation> })
  | ReasoningPart
  | ToolInputPart
  | NativePart;

/** Google's own settings for a function you define: every one but what the function is. */
type ToolSettings = Partial<
  Omit<Interactions.Function, "name" | "description" | "parameters" | "type">
>;

/**
 * Google's own settings for a tool, carried in the tool's `settings`, under
 * the provider's name: every one its API has for a function you define, such
 * as `defer_loading`. They are sent as they are. What the tool is, its name,
 * description and schema, is not among them and cannot be set here.
 *
 * Every other provider ignores the entry and is told the same tool.
 */
export type GeminiToolHints<Name extends string = "gemini"> = {
  settings?: MaybeUnder<Name, ToolSettings>;
};
/** A tool, optionally with Google's settings for it. */
export type GeminiTool<Name extends string = "gemini"> = ToolSpec &
  GeminiToolHints<Name>;

/**
 * A tool Google defines: Google Search, code execution, URL context, file
 * search, Maps, retrieval, the computer, and an MCP server. It is every tool
 * the SDK knows but a function you define, so a tool Google adds later
 * arrives with a newer SDK.
 */
export type GeminiOwnTool = Exclude<Interactions.Tool, Interactions.Function>;

/**
 * Google's own settings for a request: everything its API takes besides what
 * the request itself is. `model` is among them, and so are `store`,
 * `previous_interaction_id`, `response_format`, and `generation_config`,
 * which holds `max_output_tokens`, `thinking_level` and `tool_choice`. It is
 * the SDK's own type, so a setting Google adds later arrives with a newer SDK.
 *
 * They are a model's settings or an agent's. One of Google's agents, such as
 * Deep Research, is asked with `agent` in place of `model`, and with
 * `agent_config` in place of `generation_config`. Google runs an agent only
 * with `background: true`.
 *
 * `tools` there holds the tools Google defines, and only those. They are sent
 * as they are, before the request's own tools. A function you define is the
 * request's own: it goes in the request's `tools`.
 */
export type GeminiSettings = Without<
  GeminiBody,
  "input" | "system_instruction" | "tools" | "stream"
> & { tools?: readonly GeminiOwnTool[] };

/**
 * A request as this provider takes one. Its messages and its tools may carry
 * hints.
 *
 * It holds Google's settings, in `settings`, as they are, and they are sent
 * as they are. There is no name around them: a request is given to one
 * provider. The provider is made with none of its own: settings are plain
 * data, so the ones every request shares are bound by a closure around the
 * provider.
 *
 * The type still takes the name, for the hints and details in its messages.
 */
export type GeminiRequest<Name extends string = "gemini"> = Request<
  GeminiMessage<Name>,
  TextPart,
  GeminiTool<Name>
> & { settings: GeminiSettings };

/**
 * What `read` needs of a stream: its events, and nothing else. What
 * `ai.interactions.create` gives for a reply that streams is one.
 */
export type GeminiStream = AsyncIterable<GeminiEvent>;

/**
 * What the provider needs of a client: the one call it makes. Google's own
 * client is one, made for the Gemini API with a key or for Vertex AI. So is
 * anything else with this call, such as a client of yours that wraps the
 * SDK's.
 */
export type GeminiClient = {
  readonly interactions: {
    create(
      body: GeminiBody,
      options?: { signal?: AbortSignal },
    ): PromiseLike<GeminiStream>;
  };
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

// The kinds of file Google's API has. The name is the only evidence a stored
// file offers about its kind.
const kinds = [
  "image",
  "document",
  "audio",
  "video",
] as const satisfies readonly Media["type"][];
const isKind = (type: unknown): type is Media["type"] =>
  (kinds as readonly unknown[]).includes(type);
// The kind of file a media type is, to Google. Whatever is no picture, sound
// or film is a document. Which of them Google reads is its API's to say.
const kindOf = (mediaType: string): Media["type"] =>
  mediaType.startsWith("image/")
    ? "image"
    : mediaType.startsWith("audio/")
      ? "audio"
      : mediaType.startsWith("video/")
        ? "video"
        : "document";

// ── What `cleaned` is made of ───────────────────────────────────────────────
//
// The provider sends the history it is given. What follows is for a caller
// who wants a history changed so that Google will take it: `cleaned` does all
// of it, and this piece is exported for one who wants it alone.

/**
 * The thought that stands in for one Google's model never had. Google refuses
 * a call, in the exchange still under way, that has no thought with a
 * signature before it, and every call another vendor's model made is one.
 * Google gives this signature for such a call, and takes the call behind it.
 *
 * It is a step, as Google's API takes one. `cleaned` puts it in a history as
 * a `native` part under the provider's name.
 */
export const standIn = {
  type: "thought",
  signature: "context_engineering_is_the_way_to_go",
} as const satisfies Interactions.ThoughtStep;

// How many bytes of UTF-8 a character takes.
const bytes = (point: string): number => {
  const code = point.codePointAt(0) ?? 0;
  return code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
};
// Where the byte at `index` begins in a text, counted as a string's `length`
// counts. Google counts bytes of UTF-8, and a string counts most characters
// as one and some, such as most emoji, as two.
const offset = (text: string, index: number): number => {
  let at = 0;
  for (const point of text) {
    if (index <= 0) break;
    index -= bytes(point);
    at += point.length;
  }
  return at;
};

// How many bytes of UTF-8 a text takes.
const size = (text: string): number => {
  let count = 0;
  for (const point of text) count += bytes(point);
  return count;
};

// Where a citation's passage begins in its step's text, and the byte after
// its end, in bytes of UTF-8. One that names no place has neither, and one
// that names a start alone ends where it begins.
const begins = (annotation: Annotation): number | undefined =>
  "start_index" in annotation && typeof annotation.start_index === "number"
    ? annotation.start_index
    : undefined;
const ends = (annotation: Annotation): number | undefined =>
  "end_index" in annotation && typeof annotation.end_index === "number"
    ? annotation.end_index
    : begins(annotation);

// Text parts mean the same as their texts joined, with nothing between them.
const words = (content: readonly (TextPart | FilePart)[]) =>
  content.map((part) => (part.type === "text" ? part.text : "")).join("");

// What each status an interaction closes with means for the turn. A status
// with no entry here, one Google adds later among them, is "unknown", never
// "stop". `failed` is not here: a failed interaction is no turn that ended.
//
// `completed`, `requires_action`, `incomplete`, `requires_continuation` and
// `cancelled` were met against the live API (with a key; on Vertex AI a
// cancelled run arrives as an `error` event). The others are read from their
// names.
const reasons: Record<string, Reason> = {
  completed: "stop",
  // The turn holds calls, and waits for their results.
  requires_action: "stop",
  // The reply is carried on in another request, whose events follow on the
  // same stream where the SDK makes it.
  requires_continuation: "pause",
  incomplete: "length",
  budget_exceeded: "length",
};
const reason = (status: string | undefined): Reason =>
  status !== undefined && Object.hasOwn(reasons, status)
    ? reasons[status]!
    : "unknown";

// The same value as plain JSON, with nothing undefined in it: a history has
// to come back equal from JSON.stringify and JSON.parse.
const plain = <T extends object>(value: T): T =>
  JSON.parse(JSON.stringify(value));

// Google counts four things apart, and its total is the four added up: what
// the request held, what a tool of Google's gave the model to read, what the
// model wrote, and its thinking. Cached tokens are within the first.
//
// The library counts all the model read as input, and all it wrote as output.
// So what the tools gave is added to the input, and the thinking to the
// output: `input` and `output` added are Google's `total_tokens`. Google's
// own counts stay in the End's `details`.
//
// It is a count and no bill. Google's pages say it charges what URL context
// and a run of code gave as input, and what a search found by the search.
const spent = (usage: Interactions.Usage): Usage => ({
  input: (usage.total_input_tokens ?? 0) + (usage.total_tool_use_tokens ?? 0),
  output: (usage.total_output_tokens ?? 0) + (usage.total_thought_tokens ?? 0),
  ...(usage.total_cached_tokens !== undefined && {
    cacheRead: usage.total_cached_tokens,
  }),
  ...(usage.total_thought_tokens !== undefined && {
    reasoning: usage.total_thought_tokens,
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

// A step put together from its pieces. Google's stream gives a step as it
// begins, then pieces of it, and never the step whole, so a step that goes
// back to Google as it came has to be joined here. A piece's fields are the
// step's own: a signature comes in pieces of text and is joined, a list is
// added to, and anything else takes the place of what was there.
const join = (
  step: Record<string, unknown>,
  piece: Record<string, unknown>,
): void => {
  for (const [field, value] of Object.entries(piece)) {
    if (field === "type") continue;
    const had = step[field];
    if (field === "signature" && typeof value === "string")
      step[field] = (typeof had === "string" ? had : "") + value;
    else if (Array.isArray(had) && Array.isArray(value))
      step[field] = [...had, ...value];
    else step[field] = value;
  }
};

/**
 * The provider for an API that takes and gives what Google's Interactions API
 * does, under the name of whoever serves it: `params`, `read`, what makes a
 * provider from a client, `cleaned` and `resumed`. `named("gemini")` gives
 * this package's own.
 *
 * The name is all that differs. It is on every native part the provider
 * yields, and it is the one entry the provider reads in a `settings` and
 * writes in a `details`.
 *
 * Nothing here knows the vendor. Where its API is, is the client's to say.
 * The types are the SDK's under every name: what another vendor's API sends
 * in a step, and takes back, is that vendor's to say.
 */
export const named = <Name extends string>(
  name: Name,
): {
  /** What the SDK is asked, made from a request: the first half of the provider. */
  params: (request: GeminiRequest<Name>) => GeminiBody;
  /** The library's parts, read from the SDK's stream: the second half. One turn, closed by one End. */
  read: (
    stream: GeminiStream,
  ) => AsyncIterable<GeminiOut<Name> | GeminiEnd<Name>>;
  /** The two halves put together, around a client's call. It is made with a client and nothing else. */
  provider: (
    client: GeminiClient,
  ) => Takes<GeminiRequest<Name>, GeminiOut<Name>, GeminiEnd<Name>>;
  /**
   * A history changed so that the vendor will take it, for a caller who asks:
   * another provider's native parts left out, and a stand-in thought put
   * before a call that has none. The provider does none of it.
   */
  cleaned: <M extends AnyMessage>(messages: readonly M[]) => readonly M[];
  /**
   * A request changed so that the vendor carries on a turn it paused, for a
   * caller who asks: the paused turn's token put in the settings, and the
   * messages it carries on from left out. The provider does none of it.
   */
  resumed: <R extends GeminiRequest<Name>>(request: R) => R;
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

  /**
   * A file as Google takes it: its bytes or its link, its media type, and the
   * kind of file that media type is. `said` is what else is said of the file
   * under this provider's name: its settings where it is given, or what
   * Google said of it where Google's model made it. It goes as it is, and
   * what the file is comes after, so nothing there can replace it. A kind
   * Google named for the file is kept.
   *
   * A file's content is sent as is, so it is the one thing checked: never
   * send a file with nothing in it.
   */
  const media = (part: FilePart, said: Record<string, unknown> = {}): Media => {
    const at =
      "url" in part && typeof part.url === "string"
        ? { uri: part.url }
        : "data" in part && typeof part.data === "string"
          ? { data: part.data }
          : undefined;
    if (!at)
      throw new Error(
        `${name}: a file part needs base64 "data" or a "url", as a string`,
      );
    return {
      ...said,
      type: isKind(said.type) ? said.type : kindOf(part.mediaType),
      mime_type: part.mediaType,
      ...at,
    } as Media;
  };

  // One translator per origin, because each origin allows different parts.
  // A part none of them recognises is an error here, never forwarded to the API.

  /** A part of a user message, with what its hint says. */
  const given = (
    part: TextPart | (FilePart & GeminiFileHints<Name>),
  ): Content => {
    switch (part.type) {
      case "text":
        return { type: "text", text: part.text };
      case "file":
        return media(part, entry(part.settings));
      default:
        throw unsendable(part);
    }
  };

  /**
   * What a tool gave, as Google takes it: the text alone where there is only
   * text, and a list where there is a file. No hint is read here.
   */
  const gave = (
    content: readonly (TextPart | FilePart)[],
  ): Interactions.FunctionResultStep["result"] => {
    if (content.every((part) => part.type === "text")) return words(content);
    return content.map((part) => {
      switch (part.type) {
        case "text":
          return { type: "text", text: part.text } as const;
        case "file":
          return media(part);
        default:
          throw unsendable(part);
      }
    });
  };

  /**
   * Every call in a history, by its id. Google takes a result only with the
   * name of the function it is from, and a result holds the id of its call
   * and no more. So a result's name is read from its call, here, and the
   * caller writes it nowhere.
   */
  const calls = (
    messages: readonly GeminiMessage<Name>[],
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
   * A tool result as Google takes it. `call` is the call it answers, if the
   * history holds it. Google takes a result only with its function's name: it
   * is read from the call where the history holds one, or from the result's
   * `settings` under this provider's name where it does not. A result with
   * neither is sent with no name, and Google refuses it: nothing here makes a
   * name up.
   */
  const answered = (
    result: ToolResult & GeminiResultHints<Name>,
    call: ToolCall | undefined,
  ): Step => {
    const given = entry(result.settings);
    const called =
      call?.name ??
      (typeof given?.name === "string" && given.name !== ""
        ? given.name
        : undefined);
    return {
      type: "function_result",
      call_id: result.id,
      ...(called !== undefined && { name: called }),
      result: gave(result.content),
      ...(result.error && { is_error: true }),
    };
  };

  /**
   * A model turn as Google takes it back: a list of steps. What the model
   * said, its text and its files in a row, is one step. Text in a row is one
   * text. Reasoning, tool input and sources send nothing and end nothing. A
   * call or a native part ends the step before it, and is a step of its own.
   *
   * A native part is sent as it is, under any name. A file goes in the turn
   * it was in, with what Google said of it where Google's model made it.
   */
  const turn = (content: readonly ModelPart<Name>[]): Step[] => {
    const sent: Step[] = [];
    // The step being put together: what the model said so far.
    let saying: Content[] = [];
    const close = () => {
      if (saying.length > 0) sent.push({ type: "model_output", content: saying });
      saying = [];
    };
    for (const part of content) {
      switch (part.type) {
        case "text": {
          if (part.text === "") break;
          const last = saying.at(-1);
          if (last?.type === "text")
            saying[saying.length - 1] = {
              type: "text",
              text: last.text + part.text,
            };
          else saying.push({ type: "text", text: part.text });
          break;
        }
        // Shown, never sent. The thought itself goes back as a native part.
        case "reasoning":
        // Shown, never sent. It is the input of a call that never arrived.
        case "tool_input":
        // A source's place is counted within a text as Google wrote it, and
        // text here is joined from pieces, so none is sent back.
        case "source":
          break;
        case "tool_call":
          close();
          sent.push({
            type: "function_call",
            id: part.id,
            name: part.name,
            // Google takes an object. Input that never became one is the text
            // the model wrote, and goes as it is, for Google to refuse.
            arguments: (part.input ?? {}) as Interactions.FunctionCallStep["arguments"],
          });
          break;
        // Sent as it is, under any name: the provider takes nothing out of a
        // history. What Google makes of another vendor's step is Google's to
        // say. `cleaned` leaves such a part out, for a caller who asks.
        case "native":
          close();
          sent.push(part.value as Step);
          break;
        case "file":
          saying.push(media(part, entry(part.details)));
          break;
        default:
          throw unsendable(part);
      }
    }
    close();
    return sent;
  };

  const toolResultOf = (
    part: unknown,
  ): ToolResult & GeminiResultHints<Name> => {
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
    return part as ToolResult & GeminiResultHints<Name>;
  };

  const message = (
    m: GeminiMessage<Name>,
    callOf: ReadonlyMap<string, ToolCall>,
  ): Step[] => {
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
      return [{ type: "user_input", content: m.content.map(given) }];
    return turn(m.content);
  };

  /**
   * The system prompt as Google takes it: its `system_instruction`, which is
   * one string. Parts concatenate exactly, so they are joined here. No hint
   * is read on one: `system_instruction` has nowhere to put it.
   */
  const instructions = (system: GeminiRequest<Name>["system"]) => {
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
   * are. A request may come from code that knows nothing of Google, so one
   * with no settings is refused here: there is no model or agent to send it
   * to.
   */
  const settingsOf = (settings: unknown): GeminiSettings => {
    if (!isRecord(settings))
      throw new Error(
        `${name}: a request needs this provider's settings, in settings: a model or an agent at least`,
      );
    return settings as GeminiSettings;
  };

  /**
   * The tools Google defines, as a request's settings give them. They are
   * this provider's own, so each goes as it is. The settings may come from
   * storage, so what is there is checked for the one thing that would change
   * what the request is: a function of the caller's own is refused, and so is
   * anything that is no tool at all.
   */
  const ownTools = (given: unknown): GeminiOwnTool[] => {
    if (given === undefined) return [];
    if (!Array.isArray(given))
      throw new Error(`${name}: settings.tools has to be a list`);
    return given.map((tool: unknown) => {
      if (
        isRecord(tool) &&
        typeof tool.type === "string" &&
        tool.type !== "function"
      )
        return tool as unknown as GeminiOwnTool;
      const called =
        isRecord(tool) && typeof tool.name === "string" ? ` "${tool.name}"` : "";
      throw new Error(
        `${name}: settings.tools holds only tools Google defines; a function of your own${called} goes in the request's tools`,
      );
    });
  };

  /**
   * The tools a request is sent with: Google's own from the settings, then
   * the request's, each in the order given, so the list is the same every
   * time. Every one is sent: the provider takes nothing out of a request.
   *
   * A request tool's settings for Google are addressed to it by name, so they
   * go as they are. What the tool is comes after, for the same reason.
   *
   * No tools at all is said by leaving the field out, as an empty list is.
   */
  const toolsSent = (
    theirs: readonly GeminiOwnTool[],
    yours: readonly GeminiTool<Name>[] = [],
  ): Interactions.Tool[] | undefined => {
    const sent: Interactions.Tool[] = [
      ...theirs,
      ...yours.map(
        (tool) =>
          ({
            ...entry(tool.settings),
            type: "function",
            name: tool.name,
            description: tool.description,
            parameters: tool.schema,
          }) as Interactions.Function,
      ),
    ];
    return sent.length > 0 ? sent : undefined;
  };

  /**
   * The `response_format` a request is sent with. A shape on the request is
   * used in place of a format in the settings: it asks for text that is JSON
   * and fits the schema, which is how Google's API says a shape. The schema
   * is sent as it was written.
   */
  const format = (
    given: GeminiSettings["response_format"],
    shape: ShapeSpec | undefined,
  ): GeminiSettings["response_format"] =>
    shape
      ? {
          // Built from the schema alone: the shape itself is never forwarded.
          type: "text",
          mime_type: "application/json",
          schema: shape.schema as Record<string, unknown>,
        }
      : given;

  // An annotation as a source: what every provider can say of one, and
  // Google's own annotation in its `details`, under this provider's name.
  //
  // `before` is the text directly before the source, as far as it has been
  // yielded, and `skipped` is how many bytes of its step's text came before
  // that text: a file the model made stands between them, and Google counts
  // on across it. Google says where in the step's text a passage begins and
  // ends, in UTF-8 bytes. `span` is the passage's UTF-16 length and `inset`
  // excludes any trailing text already yielded after the passage ends (such as
  // post-announced citations or a held overlapping citation emitted when the
  // enclosing passage ends). For a citation told before its text, the text is
  // cut where the passage ends, so `inset` is 0 and omitted. An annotation
  // that names no place in the text has neither `span` nor `inset`, and
  // neither has one whose passage begins behind a file.
  const cited = (
    annotation: Annotation,
    before: string,
    skipped: number,
  ): GeminiSource<Name> => {
    const from = begins(annotation);
    const to = ends(annotation);
    const start =
      from !== undefined && from >= skipped
        ? offset(before, from - skipped)
        : undefined;
    const end =
      start !== undefined
        ? to !== undefined && to >= from!
          ? Math.min(
              before.length,
              Math.max(start, offset(before, to - skipped)),
            )
          : before.length
        : undefined;
    const span = start !== undefined && end !== undefined ? end - start : 0;
    const inset = end !== undefined ? before.length - end : 0;
    const titled =
      "title" in annotation
        ? annotation.title
        : "file_name" in annotation
          ? annotation.file_name
          : "name" in annotation
            ? annotation.name
            : undefined;
    const link =
      "url" in annotation
        ? annotation.url
        : "document_uri" in annotation
          ? annotation.document_uri
          : undefined;
    return {
      type: "source",
      ...(span > 0 && { span }),
      ...(span > 0 && inset > 0 && { inset }),
      ...(typeof titled === "string" && { title: titled }),
      ...(typeof link === "string" && { url: link }),
      details: under(annotation),
    };
  };

  // What closes a turn: why it ended, what it cost, and the interaction
  // itself without its steps, as Google's account of it.
  const ending = (
    interaction: Interactions.InteractionCompletedEvent["interaction"],
  ): GeminiEnd<Name> => {
    const { steps, ...ended } = interaction;
    return {
      type: "end",
      reason: reason(ended.status),
      ...(ended.usage && { usage: spent(ended.usage) }),
      // Google gives an id only where it kept the interaction. Where it did
      // not, it gives none, or on Vertex AI an empty one, which is no id.
      ...(typeof ended.id === "string" && ended.id !== "" && { id: ended.id }),
      ...(typeof ended.model === "string" && { model: ended.model }),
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
  }: GeminiRequest<Name>): GeminiBody => {
    const { tools: theirs, ...own } = settingsOf(settings);
    const callOf = calls(messages);
    return {
      ...own,
      response_format: format(own.response_format, shape),
      system_instruction: instructions(system),
      // The history as it was given: nothing is added to it, and nothing is
      // taken from it. See `cleaned`.
      input: messages.flatMap((m) => message(m, callOf)),
      tools: toolsSent(ownTools(theirs), tools),
      stream: true,
    };
  };

  // Whether a part is a thought of this provider's that holds a signature.
  const isSigned = (part: Part): boolean => {
    if (part.type !== "native" || (part as NativePart).provider !== name)
      return false;
    const { value } = part as NativePart;
    return (
      isRecord(value) &&
      value.type === "thought" &&
      typeof value.signature === "string" &&
      value.signature !== ""
    );
  };

  /**
   * A history changed so that Google will take it. The provider does none of
   * this itself: it sends what it is given. Put this before the provider
   * where you want it:
   *
   *     flash({ ...request, messages: cleaned(request.messages) })
   *
   * - Another provider's `native` parts are left out.
   * - A stand-in thought (`standIn`) is put before the first call of a model
   *   turn that has no thought of Google's before it, in the exchange still
   *   under way: every model turn after the last user message. Google holds
   *   no earlier turn to this.
   *
   * It does no more than gets a history taken. A call with no result is left
   * with none, and an id is left as it is: Google takes both. It gives back a
   * copy and leaves the history as it was. A history that needs none of it is
   * given back as it is, and cleaned twice is cleaned once.
   */
  const cleaned = <M extends AnyMessage>(messages: readonly M[]): readonly M[] => {
    // Where the last user message is: the exchange under way is what follows it.
    const last = messages.reduce(
      (found, m, at) => ((m as AnyMessage).from === "user" ? at : found),
      -1,
    );
    const kept = messages.map((m, at): M => {
      const said: AnyMessage = m;
      if (said.from !== "model") return m;
      const own = said.content.filter(
        (part) =>
          part.type !== "native" || (part as NativePart).provider === name,
      );
      const first = own.findIndex((part) => part.type === "tool_call");
      const unsigned =
        at > last && first !== -1 && !own.slice(0, first).some(isSigned);
      if (!unsigned)
        return own.length === said.content.length
          ? m
          : ({ ...m, content: own } as M);
      const thought: NativePart<Name, typeof standIn> = {
        type: "native",
        provider: name,
        value: standIn,
      };
      return {
        ...m,
        content: [...own.slice(0, first), thought, ...own.slice(first)],
      } as M;
    });
    return kept.every((m, i) => m === messages[i]) ? messages : kept;
  };

  /**
   * A request changed so that Google carries on a turn it paused. The
   * provider does none of this itself: it sends what it is given. Put this
   * before the provider where you want it:
   *
   *     flash(resumed(request))
   *
   * Google writes a long reply across several requests, and closes each but
   * the last as a turn that ends `pause`. It carries on from a token, which
   * is in that turn's `details`, and not from the turn sent back. So where
   * the request's messages end on a paused turn of this provider's that
   * holds a token:
   *
   * - The token is put in the settings, as `continuation_token`.
   * - Where Google kept the interaction, the turn's id is put there too, as
   *   `previous_interaction_id`, and no message is sent: Google holds what
   *   the reply was written to.
   * - Where it did not, `store: false`, the messages before the paused turns
   *   are sent: what the first request was given.
   *
   * What comes back follows the paused turn in the history, which this does
   * not change. Any other request is given back as it is, and so is one
   * resumed already.
   */
  const resumed = <R extends GeminiRequest<Name>>(request: R): R => {
    const messages: readonly AnyMessage[] = request.messages;
    const paused = (message: AnyMessage | undefined) =>
      message?.from === "model" && message.end === "pause";
    const last = messages.at(-1);
    if (!paused(last)) return request;
    const said = entry(last?.details);
    const token = said?.continuation_token;
    if (typeof token !== "string" || token === "") return request;
    // Google gives an id only where it kept the interaction, and a request
    // that says `store: false` is not kept.
    const id = said?.id;
    const settings: Record<string, unknown> = settingsOf(request.settings);
    const kept = typeof id === "string" && id !== "" && settings.store !== false;
    // The reply under way is every paused turn at the end. What it was
    // written to is what stands before them.
    let first = messages.length - 1;
    while (paused(messages[first - 1])) first--;
    return {
      ...request,
      messages: kept ? [] : request.messages.slice(0, first),
      settings: {
        ...settings,
        continuation_token: token,
        ...(kept && { previous_interaction_id: id }),
      },
    };
  };

  // The second half: the library's parts, read from the SDK's stream.
  const read = async function* (
    stream: GeminiStream,
  ): AsyncIterable<GeminiOut<Name> | GeminiEnd<Name>> {
    // What is known of the text yielded so far. See `latest`, below.
    const told: { latest: number | undefined } = { latest: undefined };
    for await (const part of parts(stream, told)) {
      // Any part but text and a source ends the text before it.
      if (part.type !== "text" && part.type !== "source") told.latest = undefined;
      yield part;
    }
  };

  const parts = async function* (
    stream: GeminiStream,
    told: { latest: number | undefined },
  ): AsyncIterable<GeminiOut<Name> | GeminiEnd<Name>> {
    // What is known of the steps still being written, each by its place in
    // the interaction. An event about a step names that place and little
    // else. None of it outlives the stream.
    //
    // A call to a function: what it is, and its input as far as it is written.
    const calling = new Map<
      number,
      { id: string; name: string; text: string; input: unknown }
    >();
    // A step of Google's own, being joined from its pieces.
    const joining = new Map<number, Record<string, unknown>>();
    // The steps whose beginning this stream has told. What a step is, and
    // for a call its id and name, is said where it begins and nowhere after.
    const began = new Set<number>();
    // A piece of a step, or its end, is read against that beginning. Google
    // lets a stream be picked up after a piece, in the middle of a step, and
    // such a stream tells no beginning for the step it is in. Nothing true
    // can be made of the rest of that step: a call would have no id, and a
    // thought would be short of what came before. So it is refused, and what
    // puts it right is said: the caller joins it to the events before it, or
    // asks for the stream from its start.
    const known = (index: number, what: string) => {
      if (!began.has(index))
        throw new Error(
          `${name}: ${what} of step ${index} came, and the step's beginning did not. A stream picked up part way has to be joined to the events before it, or asked for from its start`,
        );
    };
    // The text a step is saying, as far as it has been yielded. A file ends
    // it, and the text after is a text of its own.
    const texts = new Map<number, string>();
    // How many bytes of a step's text were yielded before that text: what
    // stands behind a file. Google counts a citation's place in all of the
    // step's text, on across a file.
    const behind = new Map<number, number>();
    // The citations Google has told of that are not yielded yet. An agent of
    // Google's tells of every citation in its answer at once, part of the way
    // through it. A source supports the text before it, so such a citation
    // waits here until its passage has been yielded.
    const held = new Map<number, Annotation[]>();
    // `told.latest` is the step whose text is the last thing yielded, sources
    // aside: `read` forgets it when any other part is yielded. A source
    // supports the text directly before it, so a passage can be pointed at
    // only while its text is still that text. On Vertex AI, Google tells of
    // a search's citations after the search's own steps, which come after
    // the text: by then the text is behind other parts.
    // The text a source told of now would follow, for a step: its own, while
    // that is still the last thing yielded, and otherwise none.
    const before = (index: number): string =>
      told.latest === index ? (texts.get(index) ?? "") : "";
    // How many bytes of a step's text have been yielded.
    const yielded = (index: number): number =>
      (behind.get(index) ?? 0) + size(texts.get(index) ?? "");
    // Whether a citation's passage is not all yielded yet. Google's end is
    // the byte after the passage.
    const ahead = (index: number, annotation: Annotation): boolean => {
      const end = ends(annotation);
      return end !== undefined && end > yielded(index);
    };
    // Whether a place in a step's text is inside the passage of a citation
    // that waits. A source supports the text directly before it, back to the
    // first part that is not text. One put inside a passage would stand
    // between the passage's beginning and its own source, which would then
    // support less than Google said.
    const inside = (index: number, at: number): boolean =>
      (held.get(index) ?? []).some((one) => {
        const from = begins(one);
        const to = ends(one);
        return from !== undefined && to !== undefined && from < at && at < to;
      });
    // The citations of a step that can be told now, as sources, in the order
    // Google told of them: each whose passage has been yielded, unless the
    // text so far stops inside another's passage, and then they wait for that
    // passage's end. A file ends the text, so before one nothing waits for
    // another's passage. At the step's end every one is told, and a citation
    // whose text never came has no span.
    function* due(
      index: number,
      at: "text" | "file" | "end" = "text",
    ): Iterable<GeminiOut<Name>> {
      const waiting = held.get(index);
      if (!waiting) return;
      if (at === "text" && inside(index, yielded(index))) return;
      const still =
        at === "end" ? [] : waiting.filter((one) => ahead(index, one));
      if (still.length > 0) held.set(index, still);
      else held.delete(index);
      for (const annotation of waiting)
        if (!still.includes(annotation))
          yield cited(annotation, before(index), behind.get(index) ?? 0);
    }
    // Citations as Google tells of them: each is a source now, after the text
    // yielded so far, or waits until its passage has been.
    function* citing(
      index: number,
      annotations: readonly Annotation[],
    ): Iterable<GeminiOut<Name>> {
      if (annotations.length === 0) return;
      held.set(index, [...(held.get(index) ?? []), ...annotations]);
      yield* due(index);
    }
    // How much of a text to yield as one part: up to where the passage of a
    // citation that waits ends in it, so that the source can follow its
    // passage and nothing more. All of it, where no passage ends in it, or
    // where each that does ends inside another's. An end that falls inside a
    // character is taken as the end of that character.
    const upTo = (index: number, text: string): number => {
      const here = yielded(index);
      const marks = [
        ...new Set(
          (held.get(index) ?? [])
            .map(ends)
            .filter((end): end is number => end !== undefined && end > here),
        ),
      ].sort((a, b) => a - b);
      for (const end of marks) {
        const at = offset(text, end - here);
        if (at >= text.length) break;
        if (!inside(index, here + size(text.slice(0, at)))) return at;
      }
      return text.length;
    };

    // One piece of what the model said, as the part it is.
    function* said(
      index: number,
      piece: Record<string, unknown>,
    ): Iterable<GeminiOut<Name>> {
      if (piece.type === "text") {
        // A text is yielded as Google sent it, unless the passage of a
        // citation that waits ends in it: then it is cut there, and the
        // source follows its passage. The texts joined are what Google sent.
        let rest = typeof piece.text === "string" ? piece.text : "";
        while (rest !== "") {
          const at = upTo(index, rest);
          texts.set(index, (texts.get(index) ?? "") + rest.slice(0, at));
          told.latest = index;
          yield { type: "text", text: rest.slice(0, at) };
          rest = rest.slice(at);
          yield* due(index);
        }
        if (Array.isArray(piece.annotations))
          yield* citing(index, piece.annotations as Annotation[]);
        return;
      }
      // A file the model made is a file, with the rest of what Google said of
      // it in its details.
      if (isKind(piece.type)) {
        const { data, uri, mime_type, ...rest } = piece;
        yield* due(index, "file");
        behind.set(index, yielded(index));
        texts.delete(index);
        const at =
          typeof data === "string"
            ? { data }
            : typeof uri === "string"
              ? { url: uri }
              : undefined;
        if (at && typeof mime_type === "string")
          yield {
            type: "file",
            mediaType: mime_type,
            ...at,
            details: under(rest as GeminiFileDetails),
          };
      }
    }

    // Whether the last event read closed a request that Google will carry
    // on in another. A stream may end there, and nowhere else short of its
    // closing event.
    let paused = false;
    for await (const event of stream) {
      paused = false;
      switch (event.event_type) {
        case "step.start": {
          const { step } = event;
          began.add(event.index);
          if (step.type === "function_call") {
            // A call to a function is told as it is written: that it has
            // begun, then each piece of its input. The call itself is told
            // whole, below, directly after its pieces, and takes their place.
            calling.set(event.index, {
              id: step.id,
              name: step.name,
              text: "",
              input: step.arguments,
            });
            yield { type: "tool_input", id: step.id, name: step.name, text: "" };
          } else if (step.type === "model_output") {
            // A step that failed is no turn that ended: the stream throws.
            if (step.error)
              throw new Error(
                `${name}: ${step.error.message ?? "a step failed"}`,
                { cause: step.error },
              );
            for (const content of step.content ?? [])
              yield* said(event.index, content);
          } else {
            // A thought is told the moment it begins, before anything of it
            // can be shown. The step itself is told whole, below, as a
            // native part.
            if (step.type === "thought") yield { type: "reasoning", text: "" };
            joining.set(event.index, { ...step });
          }
          break;
        }
        case "step.delta": {
          known(event.index, "a piece");
          // Google sends a piece with nothing in it while one of its agents
          // works. Nothing is made of one.
          const delta = event.delta as { type?: string } & Record<string, unknown>;
          const call = calling.get(event.index);
          const step = joining.get(event.index);
          if (call) {
            if (delta.type === "arguments_delta" && typeof delta.arguments === "string") {
              call.text += delta.arguments;
              if (delta.arguments !== "")
                yield {
                  type: "tool_input",
                  id: call.id,
                  name: call.name,
                  text: delta.arguments,
                };
            }
          } else if (step) {
            // A piece of a thought's summary is shown as reasoning, and is
            // kept in the step as well, which goes back as it came.
            if (delta.type === "thought_summary") {
              const { content } = delta as Interactions.StepDelta.ThoughtSummary;
              if (content) {
                step.summary = [...((step.summary as unknown[]) ?? []), content];
                if (content.type === "text" && content.text !== "")
                  yield { type: "reasoning", text: content.text };
              }
            } else join(step, delta);
          } else if (delta.type === "text_annotation_delta") {
            // A source is told when Google tells of it, after the text
            // yielded so far, or where its passage ends, if that is later.
            const { annotations } = delta as Interactions.StepDelta.TextAnnotationDelta;
            yield* citing(event.index, annotations ?? []);
          } else yield* said(event.index, delta);
          break;
        }
        case "step.stop": {
          known(event.index, "the end");
          yield* due(event.index, "end");
          const call = calling.get(event.index);
          const step = joining.get(event.index);
          calling.delete(event.index);
          joining.delete(event.index);
          if (call)
            yield {
              type: "tool_call",
              id: call.id,
              name: call.name,
              // The input is what its pieces wrote. A call that came with
              // none has the input it began with.
              input: call.text !== "" ? written(call.text) : call.input,
            };
          else if (step)
            yield {
              type: "native",
              provider: name,
              value: step as unknown as GeminiStep,
            };
          break;
        }
        // One End per turn, once the whole interaction is in. An interaction
        // that failed is no turn that ended: the stream throws.
        case "interaction.completed":
          if (event.interaction.status === "failed")
            throw new Error(`${name}: the interaction failed`, {
              cause: event.interaction,
            });
          // A citation still kept belongs to a step that never ended.
          for (const index of [...held.keys()]) yield* due(index, "end");
          yield ending(event.interaction);
          if (event.interaction.status !== "requires_continuation") return;
          // A reply too long for one request is written across several, and
          // the SDK gives the events of all of them on the one stream. Each
          // request is an interaction of its own, with its own id, usage and
          // steps, so each is a turn of its own: this one has ended, as
          // `pause`, and the next one's events follow. Its steps are counted
          // from the start again, so nothing of this one's is kept.
          calling.clear();
          joining.clear();
          began.clear();
          texts.clear();
          behind.clear();
          held.clear();
          paused = true;
          break;
        // Google sends a request it refuses this way where the stream has
        // already begun, as it does on Vertex AI.
        case "error":
          throw new Error(
            `${name}: ${event.error?.message ?? "the stream gave an error"}`,
            { cause: event },
          );
      }
    }
    // The stream ended after a request that is to be carried on, and was
    // not: the SDK was told not to, or the stream is of that request alone.
    // The turn it gave ended as `pause`, and that is all there is.
    if (paused) return;
    // The events ran out before Google said how the interaction ended.
    // Nothing is made up to tidy that.
    throw new Error(`${name}: the stream ended before the interaction did`);
  };

  // The events of a stream, until a signal says to stop: then it throws what
  // the signal gives as its reason, at once, and reads no further.
  //
  // Google's SDK takes the signal too, and is not relied on or waited on.
  // Through Vertex AI it read on to the end of the reply when that was tried
  // on 2026-12-05, and stopped at once on 2026-12-06. So the stream is left
  // here, whatever the SDK does: a reader that waited for the SDK's next
  // event would wait as long as the SDK kept it waiting.
  const until = async function* (
    stream: GeminiStream,
    signal: AbortSignal | undefined,
  ): GeminiStream {
    if (!signal) {
      yield* stream;
      return;
    }
    const events = stream[Symbol.asyncIterator]();
    let stop = () => {};
    const stopped = new Promise<never>((_, reject) => {
      stop = () => reject(signal.reason);
    });
    // Nothing may be waiting on it when the signal is given.
    stopped.catch(() => {});
    signal.addEventListener("abort", stop, { once: true });
    try {
      for (;;) {
        signal.throwIfAborted();
        const next = await Promise.race([events.next(), stopped]);
        if (next.done) return;
        yield next.value;
      }
    } finally {
      signal.removeEventListener("abort", stop);
      // The SDK's stream is left, and not waited on: it may never answer.
      void Promise.resolve(events.return?.()).catch(() => {});
    }
  };

  // The two halves put together, around the client's call. Nothing is sent
  // until this stream is first read: a generator's body does not start until then.
  const provider = (
    client: GeminiClient,
  ): Takes<GeminiRequest<Name>, GeminiOut<Name>, GeminiEnd<Name>> =>
    async function* (request) {
      const { signal } = request;
      signal?.throwIfAborted();
      yield* read(
        until(await client.interactions.create(params(request), { signal }), signal),
      );
    };

  return { params, read, provider, cleaned, resumed };
};

// ── Under Google's own name ─────────────────────────────────────────────────
// For Google's API, with a key or on Vertex AI.

const own = named("gemini");

/**
 * What Google's SDK is asked, made from a request: the first half of the
 * provider. It is what `ai.interactions.create` takes, for a reply that
 * streams.
 *
 * The request's settings are this provider's own, so they go as they are.
 * What the request is comes after, so nothing there can replace it. A
 * request's `signal` is no part of this: it is one of the SDK's request
 * options, beside the params.
 */
export const params = own.params;

/**
 * The library's parts, read from the SDK's stream: the second half of the
 * provider. One turn, closed by one End.
 *
 * It takes the stream's events and nothing else. So a caller who makes the
 * call, and reads the events on the way, reaches what is not passed on here.
 *
 * It reads a stream from its start. Google lets the stream of a run in the
 * background be picked up after an event, which is always in the middle of a
 * step, and such a stream is refused: join it to the events before it, and
 * give `read` the two as one.
 */
export const read = own.read;

/**
 * Google's Gemini, through its Interactions API, behind the library's one
 * port. It is made with a client and nothing else: which model answers, and
 * how, is said by each request.
 *
 * It is `params` and `read` put together, around the SDK's call. It sends
 * nothing until its stream is first read.
 *
 * It goes by the name "gemini", with a key and on Vertex AI.
 */
export const gemini = own.provider;

/**
 * A history changed so that Google will take it. The provider sends the
 * history it is given, and changes nothing in it. This is the change, for a
 * caller who wants it, put before the provider with a closure:
 *
 *     const tidy = (request: GeminiRequest) =>
 *       flash({ ...request, messages: cleaned(request.messages) });
 *
 * - Another provider's `native` parts are left out.
 * - A stand-in thought (`standIn`) is put before a call that has no thought
 *   of Google's before it, in the exchange still under way.
 *
 * It gives back a copy and leaves the history as it was. A history that needs
 * none of it is given back as it is, and cleaned twice is cleaned once.
 */
export const cleaned = own.cleaned;

/**
 * A request changed so that Google carries on a turn it paused. The provider
 * sends the request it is given, and a paused turn sent back as it is does
 * not carry on at Google. This is the change, for a caller who wants it, put
 * before the provider with a closure:
 *
 *     const whole = (request: GeminiRequest) => flash(resumed(request));
 *
 * Where the request's messages end on a paused turn of Google's that holds a
 * token:
 *
 * - The token is put in the settings, as `continuation_token`.
 * - Where Google kept the interaction, the turn's id is put there too, as
 *   `previous_interaction_id`, and no message is sent.
 * - Where it did not, `store: false`, the messages before the paused turns
 *   are sent: what the first request was given.
 *
 * What comes back follows the paused turn in the history. It gives back a
 * copy and leaves the request as it was. Any other request is given back as
 * it is, and so is one resumed already.
 */
export const resumed = own.resumed;

/**
 * Where a stream broke, as `joined` hands it to the function that picks the
 * stream up: the interaction's id, the id of the last event that had one, and
 * what the stream threw. A stream that ended without a word has no `error`,
 * and one that broke before any event had an id has no `after`.
 */
export type GeminiBreak = {
  readonly id: string;
  readonly after?: string;
  readonly error?: unknown;
};

// Whether two values are the same plain data, in whatever order their keys
// came, and in whatever order the things in a list came. Google does not
// write a stream the same to the letter when it sends it again: it gave a
// list of the usage's counts in another order.
const alike = (a: unknown, b: unknown): boolean => {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length)
      return false;
    // Each thing in the one list is matched to a thing in the other that no
    // thing before it was matched to.
    const left = [...b];
    return a.every((one) => {
      const at = left.findIndex((other) => alike(one, other));
      if (at >= 0) left.splice(at, 1);
      return at >= 0;
    });
  }
  if (!isRecord(a) || !isRecord(b)) return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => key in b && alike(a[key], b[key]))
  );
};

// An event without its id. Google puts an id on other events when it sends a
// stream again than it did the first time.
const bare = (event: GeminiEvent): Record<string, unknown> => {
  const { event_id, ...rest } = event as GeminiEvent & { event_id?: string };
  void event_id;
  return rest;
};

/**
 * A stream of Google's events and the streams it is picked up with, as one
 * stream with no break in it. `read` refuses a stream picked up part way,
 * since it begins in the middle of a step. This is what puts that right, for
 * a caller who wants it, in a client of their own:
 *
 *     const kept: GeminiClient = {
 *       interactions: {
 *         create: async (body, options) =>
 *           joined(await ai.interactions.create(body, options), ({ id, after }) =>
 *             ai.interactions.get(id, { stream: true, last_event_id: after }, options),
 *           ),
 *       },
 *     };
 *
 * A stream breaks when it throws, or ends before `interaction.completed`.
 * `pickUp` is then asked for the rest, and told where the stream broke. What
 * it will not pick up from, it throws: that ends the joined stream with what
 * it threw. It is asked for as long as the stream breaks, so a limit on that
 * is its own to keep.
 *
 * - Read with `read`, the joined stream gives what the stream would have
 *   given had it never broken. Nothing is given twice.
 * - Google sends again every event after the one named. Each is held against
 *   the event given before, and left out. If one differs, the stream throws,
 *   and gives nothing it cannot vouch for. An event with its keys, or the
 *   things in one of its lists, in another order is the same event, and the
 *   one given first is the one that stands.
 * - Google's status updates are left out. It does not send them again in the
 *   same places, and `read` makes nothing of them.
 * - A stream with no interaction id is given as it is: Google has kept
 *   nothing to pick up, so what it throws is thrown.
 * - An `error` event is given on, and the joined stream ends with it. It is
 *   no break, so `pickUp` is not asked, and `read` throws for the event.
 * - A reply written across several requests is given on whole. A request
 *   that closes as `requires_continuation` does not end the joined stream:
 *   the next one's events follow, and a stream that ends there has not
 *   broken.
 *
 * It keeps the events given since the last one that had an id, for as long
 * as the one stream is read, and nothing after.
 */
export const joined = async function* (
  first: GeminiStream,
  pickUp: (broke: GeminiBreak) => PromiseLike<GeminiStream>,
): GeminiStream {
  let stream = first;
  let id: string | undefined;
  let last: string | undefined;
  // The events given since the last one that had an id. Picked up after that
  // id, Google sends them again.
  let given: GeminiEvent[] = [];
  // How many of them Google is still to send again.
  let owed = 0;
  for (;;) {
    let broke: { error?: unknown } = {};
    let other = false;
    try {
      for await (const event of stream) {
        if (event.event_type === "interaction.status_update") continue;
        // Google's word that the stream failed. It is no break, and Google
        // does not send it again, so nothing is picked up after it.
        if (event.event_type === "error") {
          yield event;
          return;
        }
        if (owed > 0) {
          const before = given[given.length - owed];
          if (!before || !alike(bare(event), bare(before))) {
            other = true;
            break;
          }
          owed -= 1;
          // Sent again, an event may have an id it did not have before.
          if (event.event_id) {
            last = event.event_id;
            given = given.slice(given.length - owed);
          }
          continue;
        }
        if (event.event_type === "interaction.created" && event.interaction.id)
          id = event.interaction.id;
        if (event.event_id) {
          last = event.event_id;
          given = [];
        } else given.push(event);
        yield event;
        if (event.event_type === "interaction.completed") {
          if (event.interaction.status !== "requires_continuation") return;
          // The reply is carried on in another request, whose events follow
          // on this stream where the SDK makes it. That is another
          // interaction, with an id of its own, so nothing of this one is
          // kept. A stream that ends here has not broken.
          id = undefined;
          last = undefined;
          given = [];
        }
      }
    } catch (error) {
      broke = { error };
    }
    if (other)
      throw new Error(
        "joined: what Google sent again is not what it sent before, so the stream picked up cannot be joined to the events before it. Ask for the stream from its start, and read that",
      );
    if (!id) {
      if ("error" in broke) throw broke.error;
      return;
    }
    owed = given.length;
    stream = await pickUp({ id, ...(last !== undefined && { after: last }), ...broke });
  }
};
