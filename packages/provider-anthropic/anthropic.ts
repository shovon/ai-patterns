// The only file that imports the Anthropic SDK.
import type Anthropic from "@anthropic-ai/sdk";
import {
  answerToolCalls,
  fitSchema,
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

// The provider calls the SDK's beta namespace, and every SDK type here is that
// namespace's own. A request that names no beta is answered as it is on the
// stable one. One that names a beta, in its settings as `betas`, reaches what
// only that beta has.
//
// It is this namespace's stream that keeps a reply whole. The stable one joins
// only the pieces it knows: read from it, a call an MCP server ran arrives
// with its input missing, and nothing is thrown.

/**
 * What Anthropic's SDK is asked: the body `client.beta.messages.stream` takes.
 * It is the SDK's own type, so a field Anthropic adds later arrives with a
 * newer SDK.
 */
export type AnthropicBody = Parameters<
  Anthropic["beta"]["messages"]["stream"]
>[0];

// ── The name ────────────────────────────────────────────────────────────────
//
// A provider goes by one name. It is the name on the native parts it yields,
// the one entry it reads in the `settings` of a part, a tool or a result, and
// the one it writes in a `details`. A request's own `settings` are not under
// it: they are this provider's, as they are. For Anthropic's API, on Anthropic
// or one of its clouds, the name is "anthropic".
//
// Another vendor may serve an API that takes and gives what Anthropic's does.
// A provider for it is made by `named`, under that vendor's name, so that
// neither vendor's parts and settings are taken for the other's.
//
// Each type below that holds the name takes it as `Name`, which is "anthropic"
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

// Anthropic's own blocks (thinking, server-tool results, ...) travel as native
// parts under this provider's name, so no other provider mistakes them for its own.
export type AnthropicBlock = Exclude<
  Anthropic.Beta.BetaContentBlock,
  Anthropic.Beta.BetaTextBlock | Anthropic.Beta.BetaToolUseBlock
>;
// Third-party Anthropic-compatible endpoints (such as Ollama) may emit thinking
// blocks without a `signature` field. Under Anthropic's own name `signature`
// stays required; under any other name it is optional.
type VendorBlock =
  | Exclude<AnthropicBlock, Anthropic.Beta.BetaThinkingBlock>
  | (Omit<Anthropic.Beta.BetaThinkingBlock, "signature"> & {
      signature?: string;
    });
export type AnthropicNative<Name extends string = "anthropic"> = NativePart<
  Name,
  [Name] extends ["anthropic"] ? AnthropicBlock : VendorBlock
>;
/**
 * A source as Anthropic cites one: the shared fields, and in its `details`,
 * under the provider's name, the citation as its API gave it, with the
 * document, pages or characters it points at.
 */
export type AnthropicSource<Name extends string = "anthropic"> = SourcePart & {
  details: Under<Name, Anthropic.Beta.BetaTextCitation>;
};
/**
 * A call as Anthropic makes one: the shared fields, and in its `details`,
 * under the provider's name, what Anthropic said of the call besides.
 *
 * A call to a member of a toolset, such as the computer's `screenshot`, names
 * the toolset there. A toolset is one entry among the tools and has no name of
 * its own, so this is all that ties the call to it. It goes back to Anthropic
 * on the call and on the call's result. A call to any other tool has no entry.
 */
export type AnthropicToolCall<Name extends string = "anthropic"> = ToolCall & {
  details?: MaybeUnder<Name, { toolset_name?: string }>;
};
export type AnthropicOut<Name extends string = "anthropic"> =
  | TextPart
  | AnthropicSource<Name>
  | ReasoningPart
  | ToolInputPart
  | AnthropicToolCall<Name>
  | AnthropicNative<Name>;

/**
 * Instructions for this provider alone, carried in a shared part's `settings`,
 * under the provider's name. They change cost, never meaning, so every other
 * provider ignores them. Read on the parts of a message itself and on the
 * parts of the system prompt, not on parts inside a tool result.
 */
export type AnthropicHints<Name extends string = "anthropic"> = {
  settings?: MaybeUnder<
    Name,
    {
      /** Cache the request up to and including this part. */
      cache_control?: Anthropic.Beta.BetaCacheControlEphemeral;
    }
  >;
};

/**
 * Anthropic's own settings for a tool result, carried in the result's
 * `settings`, under the provider's name.
 *
 * `browser_state` is the browser as a call to a member of the browser toolset
 * left it: the open tabs, which one is active, and what the call changed. It
 * is the SDK's own block without its `type`, and is sent after the result's
 * other parts. Anthropic writes what the model reads from it. The result of
 * `list_tabs`, `new_tab`, `switch_tab` or `close_tab` is the state and nothing
 * else, so its `content` is empty.
 *
 * Every other provider ignores the entry and is given the result's content.
 */
export type AnthropicResultHints<Name extends string = "anthropic"> = {
  settings?: MaybeUnder<
    Name,
    {
      /** Cache the request up to and including this result. */
      cache_control?: Anthropic.Beta.BetaCacheControlEphemeral;
      browser_state?: Omit<Anthropic.Beta.BetaBrowserStateBlockParam, "type">;
    }
  >;
};

/** Anthropic's own settings for a document: every one but what the document is. */
type DocumentSettings = Omit<
  Anthropic.Beta.BetaRequestDocumentBlock,
  "source" | "type"
>;

/**
 * Anthropic's own settings for a file, carried in the file's `settings`, under
 * the provider's name: every one its API has for a document, such as `citations`,
 * `title`, `context` and `cache_control`. On a PDF or a text file they are
 * sent as they are. An image takes only `cache_control`, and the rest is not
 * read on one.
 *
 * Like any hint, they are read on a file in a message itself, not on one
 * inside a tool result. Every other provider ignores the entry and is given
 * the same file.
 */
export type AnthropicFileHints<Name extends string = "anthropic"> = {
  settings?: MaybeUnder<Name, DocumentSettings>;
};

/**
 * What Anthropic said of a response besides its content: the message as its
 * API ended it, with everything but the content, and the id of the request
 * that made it. So it holds, among the rest, which stop sequence matched, why
 * a refusal was made, and usage as Anthropic counts it.
 *
 * It is the API's own object, kept as it came, so whatever Anthropic adds to
 * a message arrives here with a newer SDK and nothing else.
 */
export type AnthropicResponse = Omit<Anthropic.Beta.BetaMessage, "content"> & {
  /** The request's id, for Anthropic's support; null if the response did not carry one. */
  request_id: string | null;
};
/** The End of a turn from this provider: the shared End, and in its `details`, under the provider's name, Anthropic's own account of the response. */
export type AnthropicEnd<Name extends string = "anthropic"> = End<
  Under<Name, AnthropicResponse>
>;

/**
 * Any portable history, optionally with hints. Any provider's native parts are
 * accepted in a model turn; only this provider's own are sent.
 *
 * A turn this provider made holds Anthropic's account of the response in its
 * `details`, under the provider's name, where `append` put it. It is read here
 * and never sent.
 *
 * Any provider's sources are accepted in a model turn. This provider's own go
 * back as citations on the text they support; the rest are left out.
 *
 * A call may say, in its `details` under the provider's name, the toolset it
 * belongs to. That goes back on the call and on its result. A result may
 * carry, in its `settings`, the browser's state.
 */
export type AnthropicMessage<Name extends string = "anthropic"> =
  | UserMessage<
      (TextPart & AnthropicHints<Name>) | (FilePart & AnthropicFileHints<Name>)
    >
  | (ModelMessage<ModelPart<Name>> & {
      details?: MaybeUnder<Name, AnthropicResponse>;
    })
  | {
      from: "tool";
      content: readonly (ToolResult & AnthropicResultHints<Name>)[];
    };
type ModelPart<Name extends string> =
  | ((TextPart | AnthropicToolCall<Name>) & AnthropicHints<Name>)
  | (FilePart & AnthropicFileHints<Name>)
  | (SourcePart & {
      details?: MaybeUnder<Name, Anthropic.Beta.BetaTextCitation>;
    })
  | ReasoningPart
  | ToolInputPart
  | NativePart;

/** Anthropic's own settings for a tool you define: every one but what the tool is. */
type ToolSettings = Omit<
  Anthropic.Beta.BetaTool,
  "name" | "description" | "input_schema" | "type"
>;

/**
 * Anthropic's own settings for a tool, carried in the tool's `settings`,
 * under the provider's name: every
 * one its API has for a tool you define, such as `cache_control`, `strict` and
 * `eager_input_streaming`. They are sent as they are. What the tool is, its
 * name, description and schema, is not among them and cannot be set here.
 *
 * Every other provider ignores the entry and is told the same tool.
 */
export type AnthropicToolHints<Name extends string = "anthropic"> = {
  settings?: MaybeUnder<Name, ToolSettings>;
};
/** A tool, optionally with Anthropic's settings for it. */
export type AnthropicTool<Name extends string = "anthropic"> = ToolSpec &
  AnthropicToolHints<Name>;

/**
 * A tool Anthropic defines: web search, web fetch, code execution and tool
 * search, which Anthropic runs, and those you run, such as bash, the text
 * editor and memory. It is every tool the SDK knows but one you define, so a
 * tool Anthropic adds later arrives with a newer SDK.
 */
export type AnthropicOwnTool = Exclude<
  Anthropic.Beta.BetaToolUnion,
  Anthropic.Beta.BetaTool
>;

/**
 * Anthropic's own settings for a request: everything its API takes besides
 * what the request itself is. `model` and `max_tokens` have to be there, and
 * the rest, such as `output_config`, `stop_sequences`, `tool_choice` and
 * `thinking`, may be. It is the SDK's own type, so a setting Anthropic adds
 * later arrives with a newer SDK.
 *
 * What only a beta takes goes here too, such as `mcp_servers`, with the beta
 * named in `betas`. The SDK sends `betas` as a header, never in the body.
 *
 * `tools` there holds the tools Anthropic defines, and only those. They are
 * sent as they are, before the request's own tools. A tool you define is the
 * request's own: it goes in the request's `tools`, and where it has the name
 * of one here, it is the one sent.
 */
export type AnthropicSettings = Omit<
  AnthropicBody,
  "messages" | "system" | "tools" | "stream"
> & { tools?: readonly AnthropicOwnTool[] };

/**
 * A request as this provider takes one. Its system prompt, given as parts,
 * and its tools may carry hints too.
 *
 * It holds Anthropic's settings, in `settings`, as they are, and they are
 * sent as they are. There is no name around them: a request is given to one
 * provider. The provider is made with none of its own: settings are plain
 * data, so the ones every request shares are bound by a closure around the
 * provider.
 *
 * The type still takes the name, for the hints and details in its messages.
 */
export type AnthropicRequest<
  Name extends string = "anthropic",
  Settings extends object = AnthropicSettings,
> = Request<
  AnthropicMessage<Name>,
  TextPart & AnthropicHints<Name>,
  AnthropicTool<Name>
> & { settings: Settings };

/**
 * What `read` needs of the SDK's stream: its events, the message as far as it
 * has come, the message once it is whole, and the id of the request. What
 * `client.beta.messages.stream` returns is one, and so is anything else with
 * these.
 *
 * The stable namespace's stream is not one: its events are another type. It
 * joins only the pieces it knows, so a reply that holds a beta's block would
 * come out of it incomplete.
 */
export type AnthropicStream =
  AsyncIterable<Anthropic.Beta.BetaRawMessageStreamEvent> & {
    readonly currentMessage: Anthropic.Beta.BetaMessage | undefined;
    finalMessage(): Promise<
      Anthropic.Beta.BetaMessage & { parsed_output?: unknown }
    >;
    readonly request_id: string | null | undefined;
  };

/**
 * What the provider needs of a client: the one call it makes, as the SDK types
 * it. Anthropic's own client is one, and so are the SDK's clients for Bedrock,
 * Vertex AI and Foundry, which lack other things an `Anthropic` has.
 */
export type AnthropicClient = {
  readonly beta: {
    readonly messages: Pick<Anthropic["beta"]["messages"], "stream">;
  };
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const images = ["image/jpeg", "image/png", "image/gif", "image/webp"] as const;
const isImage = (mediaType: string): mediaType is (typeof images)[number] =>
  (images as readonly string[]).includes(mediaType);

type TextBlock = Anthropic.Beta.BetaTextBlockParam;

/**
 * Text blocks in a row with one more citation: on their last `span`
 * characters, or on all of them with no `span`, a `span` of 0 or one longer
 * than the text. The citation goes on every block the passage covers, and the
 * block the passage begins inside is cut there. Blocks are never joined, so
 * what a block carries stays where it was put.
 */
const cite = (
  text: readonly TextBlock[],
  span: number | undefined,
  inset: number | undefined,
  citation: Anthropic.Beta.BetaTextCitationParam,
): TextBlock[] => {
  const all = text.reduce((sum, block) => sum + block.text.length, 0);
  const tail = inset !== undefined && inset > 0 ? inset : 0;
  const end = Math.max(0, all - tail);
  if (end === 0) return [...text];
  const start = span !== undefined && span > 0 && span < end ? end - span : 0;
  const blocks: TextBlock[] = [];
  let pos = 0;
  for (const one of text) {
    const blockEnd = pos + one.text.length;
    const ovStart = Math.max(pos, start);
    const ovEnd = Math.min(blockEnd, end);
    if (ovStart >= ovEnd) {
      blocks.push(one);
    } else {
      const relStart = ovStart - pos;
      const relEnd = ovEnd - pos;
      const citations = [...(one.citations ?? []), citation];
      // A cache breakpoint is up to and including its part, so it stays on the end.
      const { cache_control, ...uncited } = one;
      if (relStart > 0) {
        blocks.push({ ...uncited, text: one.text.slice(0, relStart) });
      }
      blocks.push({
        ...(relEnd === one.text.length ? one : uncited),
        citations,
        text: one.text.slice(relStart, relEnd),
      });
      if (relEnd < one.text.length) {
        blocks.push({ ...one, text: one.text.slice(relEnd) });
      }
    }
    pos = blockEnd;
  }
  return blocks;
};

// ── What `cleaned` is made of ───────────────────────────────────────────────
//
// The provider sends the history it is given. What follows is for a caller
// who wants a history changed so that Anthropic will take it: `cleaned` does
// all of it, and each piece is exported for one who wants a part.

/**
 * Anthropic's rule for a tool call's id: letters, digits, "_" and "-", and at
 * least one of them. The rule is taken from the API's own validation error; it
 * is not in the reference. It is what `fitToolIds` is given as `fits`.
 */
export const fitsId = (id: string): boolean => /^[a-zA-Z0-9_-]+$/.test(id);
/** An id Anthropic takes, for the nth id that does not fit. It is what `fitToolIds` is given as `fresh`. */
export const freshId = (n: number): string => `toolu_fitted_${n}`;

/**
 * The result for a call that was never given one: it says the call was not
 * run, and is marked as a failure. Anthropic rejects a history in which a
 * call is not answered in the very next message. It is what `answerToolCalls`
 * is given as `missing`.
 */
export const notRun = (call: ToolCall): ToolResult =>
  toolResult(
    call,
    [textPart("Not run: this call was never given a result.")],
    { error: true },
  );

// ── A shape, as Anthropic takes it ──────────────────────────────────────────
//
// A shape's schema is sent as it was written. Anthropic compiles the schema
// and holds the model to it, but takes a narrower schema than the library
// does, and refuses the rest. What follows is the change that gets a schema
// taken, as a helper the caller applies. The rules are from Anthropic's
// structured outputs guide. Two limits there are left to the API to report: 24
// optional properties and 16 properties with alternatives in one request.

// The bounds Anthropic refuses, each with what the model is told in its place.
// The list is of what was refused when each was sent alone (claude-haiku-5-5,
// 2026-12-06), and of nothing else: `minLength` and `maxLength` are taken, so
// they are left as they were written.
const bounds: Record<string, (limit: unknown) => string> = {
  minimum: (limit) => `Must be ${limit} or more.`,
  maximum: (limit) => `Must be ${limit} or less.`,
  minItems: (limit) => `Must have ${limit} or more items.`,
  maxItems: (limit) => `Must have ${limit} or fewer items.`,
};
// The one exception: Anthropic takes a `minItems` of 0 or 1.
const taken = (keyword: string, limit: unknown) =>
  keyword === "minItems" && (limit === 0 || limit === 1);

/**
 * One schema with the bounds Anthropic refuses taken out, and each said in
 * the schema's `description` instead, after whatever was there: "Must be 150
 * or less." The model is then told of the bound and not held to it, so check
 * the answer against the schema as it was written, which `parse` does.
 *
 * The bounds are `minimum`, `maximum`, `maxItems`, and a `minItems` above 1.
 * Every other keyword is left as it was written, `minLength` and `maxLength`
 * among them, which Anthropic takes. It is one of the two rules `fitted` gives
 * `fitSchema`, which takes it through every schema inside a schema. A schema
 * with none of those bounds is returned as it is.
 */
export const boundsInWords = (schema: Record<string, unknown>): object => {
  const dropped = Object.keys(bounds).filter(
    (keyword) =>
      Object.hasOwn(schema, keyword) && !taken(keyword, schema[keyword]),
  );
  if (dropped.length === 0) return schema;
  const kept = Object.fromEntries(
    Object.entries(schema).filter(([keyword]) => !dropped.includes(keyword)),
  );
  const told = [
    ...(typeof schema.description === "string" ? [schema.description] : []),
    ...dropped.map((keyword) => bounds[keyword]!(schema[keyword])),
  ];
  return { ...kept, description: told.join(" ") };
};

/**
 * One schema with its object closed, by `additionalProperties: false`, which
 * Anthropic requires of every object. The model then writes only the listed
 * properties, all of which the schema as written accepts. It is the other
 * rule `fitted` gives `fitSchema`. A schema that is not of an object, or is
 * of one already closed, is returned as it is.
 *
 * It throws for an open object with no listed properties, saying where, which
 * `fitSchema` gives it as `at`. Closed, such an object could only be answered
 * with `{}`, which is not what a schema for any object asks for.
 */
export const closed = (schema: Record<string, unknown>, at = ""): object => {
  const { properties } = schema;
  const isObject = schema.type === "object" || isRecord(properties);
  if (!isObject || schema.additionalProperties === false) return schema;
  if (!isRecord(properties) || Object.keys(properties).length === 0)
    throw new Error(
      `cannot close an object with no listed properties (${at || "the whole answer"})`,
    );
  return { ...schema, additionalProperties: false };
};

/**
 * A schema changed so that Anthropic takes it as a `shape`'s, and no more than
 * that: every bound Anthropic refuses is said in words (`boundsInWords`), and
 * every object is closed (`closed`), at every depth. The provider sends a schema as it was
 * written, so this goes before it, on the schema a request is given:
 *
 *     claude({ messages, shape: { schema: fitted(person) }, settings });
 *
 * - It returns a copy, and the schema it was given is as it was. One that
 *   needs nothing is returned as it is.
 * - Fitted twice is fitted once.
 * - It throws where `closed` does.
 * - The answer is checked against the schema as it was written, not this one:
 *   that is what still holds the answer to its bounds.
 *
 * For one of the two changes alone, give its rule to `fitSchema`.
 */
export const fitted = (schema: object): object =>
  fitSchema(schema, (inside, at) =>
    closed(boundsInWords(inside) as Record<string, unknown>, at),
  );

// Every stop reason the SDK knows, by name. When the SDK gains one, this stops
// compiling until it is given a meaning. One the SDK does not know yet arrives
// as "unknown", never as "stop".
const reasons: Record<Anthropic.Beta.BetaStopReason, Reason> = {
  end_turn: "stop",
  stop_sequence: "stop",
  tool_use: "stop",
  max_tokens: "length",
  model_context_window_exceeded: "length",
  refusal: "refusal",
  pause_turn: "pause",
  // The reply to a request to summarise a conversation. It holds the summary
  // and no answer, and the library has no name for that.
  compaction: "unknown",
};
const reason = (stop: string | null): Reason =>
  stop !== null && Object.hasOwn(reasons, stop)
    ? reasons[stop as Anthropic.Beta.BetaStopReason]
    : "unknown";

// The same value as plain JSON. The SDK leaves fields it was not sent as
// undefined, and a history has to come back equal from JSON.stringify and JSON.parse.
const plain = <T extends object>(value: T): T =>
  JSON.parse(JSON.stringify(value));

// Anthropic counts cached tokens apart from input_tokens; `input` here is all three.
// Thinking is counted within output_tokens, and told apart only when Anthropic says how much it was.
const spent = (usage: Anthropic.Beta.BetaUsage): Usage => {
  const cacheRead = usage.cache_read_input_tokens ?? 0;
  const cacheWrite = usage.cache_creation_input_tokens ?? 0;
  const details = usage.output_tokens_details;
  return {
    input: usage.input_tokens + cacheRead + cacheWrite,
    output: usage.output_tokens,
    cacheRead,
    cacheWrite,
    ...(details && { reasoning: details.thinking_tokens }),
  };
};

/**
 * The provider for an API that takes and gives what Anthropic's does, under
 * the name of whoever serves it: `params`, `read` and what makes a provider
 * from a client. `named("anthropic")` gives this package's own three.
 *
 * The name is all that differs. It is on every native part the provider
 * yields, and it is the one entry the provider reads in a `settings` and
 * writes in a `details`. It is also what `cleaned` goes by, to leave out
 * another provider's native parts for a caller who asks. The provider itself
 * leaves none out: it sends the history it is given.
 *
 * Nothing here knows the vendor. Where its API is, is the client's to say, as
 * its `baseURL`. Request settings default to `AnthropicSettings` and may be
 * customized via the optional `Settings` type parameter (for vendor-specific
 * `tools` or routing fields). Under any name other than `"anthropic"`,
 * `thinking` blocks allow an optional `signature`.
 */
export const named = <
  Name extends string,
  Settings extends object = AnthropicSettings,
>(
  name: Name,
): {
  /** What the SDK is asked, made from a request: the first half of the provider. */
  params: (request: AnthropicRequest<Name, Settings>) => AnthropicBody;
  /** The library's parts, read from the SDK's stream: the second half. One turn, closed by one End. */
  read: (
    stream: AnthropicStream,
  ) => AsyncIterable<AnthropicOut<Name> | AnthropicEnd<Name>>;
  /** The two halves put together, around a client's call. It is made with a client and nothing else. */
  provider: (
    client: AnthropicClient,
  ) => Takes<AnthropicRequest<Name, Settings>, AnthropicOut<Name>, AnthropicEnd<Name>>;
  /**
   * A history changed so that the vendor will take it, for a caller who asks:
   * another provider's native parts and what would then be an empty message
   * left out, every call with no result given one, and an id the vendor would
   * refuse replaced. The provider does none of it.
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

  // A history may come from storage, written by anything. The file's content is
  // sent as is, so it is the one thing checked: never send a file with nothing in it.
  const source = (part: FilePart) => {
    if ("url" in part && typeof part.url === "string")
      return { type: "url", url: part.url } as const;
    if ("data" in part && typeof part.data === "string")
      return { type: "base64", data: part.data } as const;
    throw new Error(
      `${name}: a file part needs base64 "data" or a "url", as a string`,
    );
  };

  // Anthropic takes a text document as the text itself, never as base64 or by link.
  const plainText = (part: FilePart): Anthropic.Beta.BetaPlainTextSource => {
    const from = source(part);
    if (from.type === "url")
      throw new Error(`${name}: cannot send a text/plain file by link`);
    const bytes = Uint8Array.from(atob(from.data), (c) => c.charCodeAt(0));
    return {
      type: "text",
      media_type: "text/plain",
      data: new TextDecoder().decode(bytes),
    };
  };

  /**
   * A file as Anthropic takes it: an image, or a document. `settings` is what
   * the file's hint says, if it is read where the file sits. A document's
   * settings are addressed to this provider by name, so they go as they are; what
   * the document is comes after, so nothing there can replace it.
   */
  const fileBlock = (
    part: FilePart,
    settings?: DocumentSettings,
  ):
    | Anthropic.Beta.BetaImageBlockParam
    | Anthropic.Beta.BetaRequestDocumentBlock => {
    const { mediaType } = part;
    if (isImage(mediaType)) {
      const from = source(part);
      return {
        type: "image",
        source: from.type === "url" ? from : { ...from, media_type: mediaType },
        cache_control: settings?.cache_control,
      };
    }
    if (mediaType === "application/pdf") {
      const from = source(part);
      return {
        ...settings,
        type: "document",
        source: from.type === "url" ? from : { ...from, media_type: mediaType },
      };
    }
    if (mediaType === "text/plain")
      return { ...settings, type: "document", source: plainText(part) };
    throw new Error(`${name}: cannot send a ${mediaType} file`);
  };

  // One translator per origin, because each origin allows different parts.
  // A part none of them recognises is an error here, never forwarded to the API.

  // What a value carries under this provider's name, in its `settings` or its
  // `details`. The name is the only evidence there is of whose an entry is, so
  // what is under it is taken to be this provider's. Only an entry that is the
  // object's own is read: every object inherits something under a name such
  // as `__proto__`, and that is no entry.
  const entry = <Entry>(by: ByProvider | undefined): Entry | undefined =>
    by !== undefined && Object.hasOwn(by, name)
      ? (by[name] as Entry | undefined)
      : undefined;

  /** The one hint read on a part that is not a file. Nothing else in the entry is forwarded. */
  const cache = (part: AnthropicHints<Name>) =>
    entry<{ cache_control?: Anthropic.Beta.BetaCacheControlEphemeral }>(
      part.settings,
    )?.cache_control;

  /** A part of a tool result. No hint is read here. */
  const block = (part: TextPart | FilePart) => {
    switch (part.type) {
      case "text":
        return { type: "text", text: part.text } as const;
      case "file":
        return fileBlock(part);
      default:
        throw unsendable(part);
    }
  };

  /** A part of a user message, with what its hint says. */
  const given = (
    part: (TextPart & AnthropicHints<Name>) | (FilePart & AnthropicFileHints<Name>),
  ) => {
    switch (part.type) {
      case "text":
        return {
          type: "text",
          text: part.text,
          cache_control: cache(part),
        } as const;
      case "file":
        return fileBlock(part, entry<DocumentSettings>(part.settings));
      default:
        throw unsendable(part);
    }
  };

  // The toolset a call belongs to, as Anthropic said when it made the call. A
  // history may come from storage, written by anything, so it is read with care:
  // a name that is no string is no name.
  const toolsetOf = (call: ToolCall): string | undefined => {
    const said = entry<unknown>(call.details);
    return isRecord(said) && typeof said.toolset_name === "string"
      ? said.toolset_name
      : undefined;
  };

  /**
   * The toolset of each call in a history that has one, by the call's id. A
   * result holds the id of its call and no more, and Anthropic takes a toolset's
   * name on a call and its result together or on neither. So a result's is read
   * from its call, here, and the caller writes it nowhere.
   */
  const toolsets = (
    messages: readonly AnthropicMessage<Name>[],
  ): ReadonlyMap<string, string> =>
    new Map(
      messages.flatMap((m) =>
        isRecord(m) && m.from === "model" && Array.isArray(m.content)
          ? m.content.flatMap((part) => {
              if (!isRecord(part) || part.type !== "tool_call") return [];
              const toolset = toolsetOf(part as ToolCall);
              return toolset === undefined
                ? []
                : [[(part as ToolCall).id, toolset] as const];
            })
          : [],
      ),
    );

  /** A model's text as Anthropic takes it back, with what its hint says. */
  const said = (part: TextPart & AnthropicHints<Name>): TextBlock => ({
    type: "text",
    text: part.text,
    cache_control: cache(part),
  });

  /**
   * A model-turn part as Anthropic takes it back, where that depends on the part
   * alone. A native part under another name is left out. A source depends on the
   * text before it, and `turn` puts both back.
   */
  const echoed = (
    part: Exclude<ModelPart<Name>, SourcePart | TextPart>,
  ): Anthropic.Beta.BetaContentBlockParam[] => {
    switch (part.type) {
      // A file a model made, in another provider's turn: Claude writes none
      // into its own. Anthropic's API takes no file in a model turn, so it is
      // refused here, where the error can say so. It is not moved elsewhere.
      case "file":
        throw new Error(`${name}: cannot send a file in a model turn`);
      // Shown, never sent. The thinking block itself goes back as a native part.
      case "reasoning":
        return [];
      // Shown, never sent. It is the input of a call that never arrived.
      case "tool_input":
        return [];
      case "tool_call":
        return [
          {
            type: "tool_use",
            id: part.id,
            name: part.name,
            input: part.input,
            toolset_name: toolsetOf(part),
            cache_control: cache(part),
          },
        ];
      // Sent as it is, under any name: the provider takes nothing out of a
      // history. What Anthropic makes of another vendor's block is Anthropic's
      // to say. `cleaned` leaves such a part out, for a caller who asks.
      case "native":
        return [part.value as Anthropic.Beta.BetaContentBlockParam];
      default:
        throw unsendable(part);
    }
  };

  /**
   * A model turn as Anthropic takes it back. A source of this provider's own goes
   * back as a citation on the text it supports, as `supported` reads it: the
   * text directly before it, all of it or only its last `span` characters.
   * Another provider's source is left out, and so is one with no text before
   * it.
   *
   * The text is read from the turn, not from what is sent: a part between two
   * texts ends it even when that part is left out here, and text after a source
   * of anyone's begins anew.
   */
  const turn = (
    content: readonly ModelPart<Name>[],
  ): Anthropic.Beta.BetaContentBlockParam[] => {
    // `text` is the text directly before whatever comes next, not yet sent on,
    // and `sourced` is whether a source has come since it.
    const { sent, text } = content.reduce<{
      sent: Anthropic.Beta.BetaContentBlockParam[];
      text: TextBlock[];
      sourced: boolean;
    }>(
      ({ sent, text, sourced }, part) => {
        if (part.type === "source") {
          // The name is the only evidence a stored source offers about whose it is.
          const citation = entry<Anthropic.Beta.BetaTextCitation>(part.details);
          return {
            sent,
            text: citation ? cite(text, part.span, part.inset, citation) : text,
            sourced: true,
          };
        }
        if (part.type !== "text")
          return {
            sent: [...sent, ...text, ...echoed(part)],
            text: [],
            sourced: false,
          };
        return sourced
          ? { sent: [...sent, ...text], text: [said(part)], sourced: false }
          : { sent, text: [...text, said(part)], sourced: false };
      },
      { sent: [], text: [], sourced: false },
    );
    return [...sent, ...text];
  };

  /**
   * A tool result as Anthropic takes it. `toolset` is the toolset of the call it
   * answers, if that call has one. The browser's state is addressed to this provider
   * by name, so it goes as it is, after the result's other parts; what the block
   * is comes after, so nothing there can replace it.
   */
  const answered = (
    part: ToolResult & AnthropicResultHints<Name>,
    toolset: string | undefined,
  ): Anthropic.Beta.BetaToolResultBlockParam => {
    const state = entry<{
      browser_state?: Omit<Anthropic.Beta.BetaBrowserStateBlockParam, "type">;
    }>(part.settings)?.browser_state;
    return {
      type: "tool_result",
      tool_use_id: part.id,
      toolset_name: toolset,
      is_error: part.error,
      content: [
        ...part.content.map(block),
        ...(state ? [{ ...state, type: "browser_state" } as const] : []),
      ],
      cache_control: cache(part),
    };
  };

  const toolResultOf = (
    part: unknown,
  ): ToolResult & AnthropicResultHints<Name> => {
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
    return part as ToolResult & AnthropicResultHints<Name>;
  };

  const message = (
    m: AnthropicMessage<Name>,
    toolsetOfCall: ReadonlyMap<string, string>,
  ):
    | Anthropic.Beta.BetaUserMessageParam
    | Anthropic.Beta.BetaAssistantMessageParam => {
    if (!isRecord(m))
      throw new Error(`${name}: each message has to be an object`);
    if (m.from !== "user" && m.from !== "model" && m.from !== "tool")
      throw new Error(
        `${name}: cannot send a message from "${(m as { from: string }).from}"`,
      );
    if (!Array.isArray(m.content))
      throw new Error(`${name}: a "${m.from}" message needs a content list`);
    if (m.from === "tool")
      return {
        role: "user",
        content: m.content.map((part) => {
          const result = toolResultOf(part);
          return answered(result, toolsetOfCall.get(result.id));
        }),
      };
    for (const part of m.content)
      if (!isRecord(part))
        throw new Error(`${name}: each part has to be an object`);
    if (m.from === "user") return { role: "user", content: m.content.map(given) };
    return { role: "assistant", content: turn(m.content) };
  };

  /**
   * The system prompt as Anthropic takes it. Parts concatenate exactly, so they
   * are joined here and a block ends only where a hint needs one; with no hints
   * the prompt goes out as a single string.
   *
   * Between blocks the joining is Anthropic's. Whether it puts anything there is
   * not documented and has not been checked against the live API.
   */
  const instructions = (system: AnthropicRequest<Name>["system"]) => {
    if (system === undefined) return undefined;
    const blocks: Anthropic.Beta.BetaTextBlockParam[] = [];
    let text = "";
    for (const part of system) {
      if (part.type !== "text") throw unsendable(part);
      text += part.text;
      const cache_control = cache(part);
      if (cache_control) {
        blocks.push({ type: "text", text, cache_control });
        text = "";
      }
    }
    if (text !== "") blocks.push({ type: "text", text });
    if (blocks.length === 0) return undefined;
    return blocks.some((block) => block.cache_control) ? blocks : text;
  };

  /**
   * This provider's settings for a request: the request's `settings`, as they
   * are. A request may come from code that knows nothing of Anthropic, so one
   * with no settings is refused here: there is no model to send it to.
   */
  const settingsOf = (settings: unknown): AnthropicSettings => {
    if (!isRecord(settings))
      throw new Error(
        `${name}: a request needs this provider's settings, in settings: a model and max_tokens at least`,
      );
    return settings as AnthropicSettings;
  };

  /**
   * The tools Anthropic defines, as a request's settings give them. They are
   * this provider's own, so each goes as it is. The settings may come
   * from storage, so what is there is checked for the one thing that would
   * change what the request is: a tool of the caller's own, which has no `type`
   * or the type "custom", is refused, and so is anything that is no tool at all.
   */
  const ownTools = (given: unknown): AnthropicOwnTool[] => {
    if (given === undefined) return [];
    if (!Array.isArray(given))
      throw new Error(`${name}: settings.tools has to be a list`);
    return given.map((tool: unknown) => {
      if (isRecord(tool) && typeof tool.type === "string" && tool.type !== "custom")
        return tool as unknown as AnthropicOwnTool;
      const called =
        isRecord(tool) && typeof tool.name === "string" ? ` "${tool.name}"` : "";
      throw new Error(
        `${name}: settings.tools holds only tools Anthropic defines; a tool of your own${called} goes in the request's tools`,
      );
    });
  };

  /**
   * The tools a request is sent with: Anthropic's own from the settings, then
   * the request's, each in the order given, so the list is the same every time.
   * Every one is sent. Where one of each has the same name, both go, and
   * Anthropic refuses the request: the provider takes nothing out of it.
   *
   * A request tool's settings for Anthropic are addressed to it by name, so they
   * go as they are. What the tool is comes after, for the same reason.
   *
   * No tools at all is said by leaving the field out, as an empty list is.
   */
  const toolsSent = (
    theirs: readonly AnthropicOwnTool[],
    yours: readonly AnthropicTool<Name>[] = [],
  ): Anthropic.Beta.BetaToolUnion[] | undefined => {
    const sent: Anthropic.Beta.BetaToolUnion[] = [
      ...theirs,
      ...yours.map((tool) => {
        const settings = entry<ToolSettings>(tool.settings);
        return {
          ...settings,
          name: tool.name,
          description: tool.description,
          input_schema: tool.schema as Anthropic.Beta.BetaTool.InputSchema,
        };
      }),
    ];
    return sent.length > 0 ? sent : undefined;
  };

  /**
   * The `output_config` a request is sent with, with the shape it asks for put
   * in as its format. The two share one object: the settings may hold `effort`
   * there. A shape on the request is used in place of a format in the settings.
   */
  const outputConfig = (
    config: AnthropicSettings["output_config"],
    shape: ShapeSpec | undefined,
  ): AnthropicSettings["output_config"] =>
    shape
      ? {
          ...config,
          // Built from the schema alone: the shape itself is never forwarded.
          // The schema goes as it was written. What Anthropic will not take of
          // it, Anthropic refuses, and `fitted` is the caller's to apply.
          format: {
            type: "json_schema",
            schema: shape.schema as Anthropic.Beta.BetaJSONOutputFormat["schema"],
          },
        }
      : config;

  // A citation as a source: what every provider can say of one, and Anthropic's
  // own citation in its `details`, under this provider's name. `span` is the length
  // of the text block it was on.
  const cited = (
    citation: Anthropic.Beta.BetaTextCitation,
    span: number,
  ): AnthropicSource<Name> => {
    const title =
      "document_title" in citation ? citation.document_title : citation.title;
    return {
      type: "source",
      span,
      quote: citation.cited_text,
      ...(title != null && { title }),
      ...("url" in citation && { url: citation.url }),
      details: under(citation),
    };
  };

  // The first half: what the SDK is asked, made from a request.
  const params = ({
    system,
    messages,
    tools,
    shape,
    settings,
  }: AnthropicRequest<Name, Settings>): AnthropicBody => {
    const { tools: theirs, ...own } = settingsOf(settings);
    const toolsetOfCall = toolsets(messages);
    return {
      ...own,
      output_config: outputConfig(own.output_config, shape),
      system: instructions(system),
      // The history as it was given: nothing is added to it, nothing is taken
      // from it, and no id in it is replaced. See `cleaned`.
      messages: messages.map((m) => message(m, toolsetOfCall)),
      tools: toolsSent(ownTools(theirs), tools),
    };
  };

  /** Whether a message, sent as it is, would hold nothing: Anthropic has no empty turn. */
  const sendsNothing = (m: AnthropicMessage<Name>): boolean => {
    try {
      return message(m, new Map()).content.length === 0;
    } catch {
      // What cannot be sent at all is not nothing: the provider says why when it is sent.
      return false;
    }
  };

  /**
   * A history changed so that Anthropic will take it. The provider does none
   * of this itself: it sends what it is given. Put this before the provider
   * where you want it:
   *
   *     claude({ ...request, messages: cleaned(request.messages) })
   *
   * - Another provider's `native` parts are left out.
   * - A message that would then send nothing is left out.
   * - Every call with no result is given one that says it was not run.
   * - An id Anthropic would refuse is replaced, in the call and in its result.
   *
   * It gives back a copy and leaves the history as it was. A history that
   * needs none of it is given back as it is, and cleaned twice is cleaned once.
   */
  const cleaned = <M extends AnyMessage>(
    messages: readonly M[],
  ): readonly (M | ToolMessage)[] => {
    const kept = messages.flatMap((m): M[] => {
      const said: AnyMessage = m;
      const content =
        said.from === "model"
          ? said.content.filter(
              (part) =>
                part.type !== "native" ||
                (part as NativePart).provider === name,
            )
          : said.content;
      const own =
        content.length === said.content.length
          ? m
          : ({ ...m, content } as M);
      return sendsNothing(own as unknown as AnthropicMessage<Name>) ? [] : [own];
    });
    const fitted = fitToolIds(answerToolCalls(kept, notRun), fitsId, freshId);
    return fitted.length === messages.length &&
      fitted.every((m, i) => m === messages[i])
      ? messages
      : fitted;
  };

  // The second half: the library's parts, read from the SDK's stream.
  const read = async function* (
    stream: AnthropicStream,
  ): AsyncIterable<AnthropicOut<Name> | AnthropicEnd<Name>> {
    for await (const event of stream) {
      if (
        event.type === "content_block_delta" &&
        event.delta.type === "text_delta"
      )
        yield { type: "text", text: event.delta.text };
      // Thinking is told as it happens: that it has begun, then whatever of it
      // Anthropic shows, which is nothing unless a summary was asked for. The
      // block itself still arrives whole, below, as a native part.
      if (
        event.type === "content_block_start" &&
        (event.content_block.type === "thinking" ||
          event.content_block.type === "redacted_thinking")
      )
        yield { type: "reasoning", text: "" };
      if (
        event.type === "content_block_delta" &&
        event.delta.type === "thinking_delta" &&
        event.delta.thinking !== ""
      )
        yield { type: "reasoning", text: event.delta.thinking };
      // A call is told as it is written: that it has begun, then each piece
      // of its input as Anthropic sends it. The call itself still arrives
      // whole, below, directly after its pieces, and takes their place.
      if (
        event.type === "content_block_start" &&
        event.content_block.type === "tool_use"
      )
        yield {
          type: "tool_input",
          id: event.content_block.id,
          name: event.content_block.name,
          text: "",
        };
      if (
        event.type === "content_block_delta" &&
        event.delta.type === "input_json_delta" &&
        event.delta.partial_json !== ""
      ) {
        const writing = stream.currentMessage?.content[event.index];
        if (writing?.type === "tool_use")
          yield {
            type: "tool_input",
            id: writing.id,
            name: writing.name,
            text: event.delta.partial_json,
          };
      }
      if (event.type === "content_block_stop") {
        const done = stream.currentMessage?.content[event.index];
        // A call to a member of a toolset says which toolset, and it is kept:
        // Anthropic takes it back on the call and on the call's result.
        if (done?.type === "tool_use")
          yield {
            type: "tool_call",
            id: done.id,
            name: done.name,
            input: done.input,
            ...(done.toolset_name && {
              details: under({ toolset_name: done.toolset_name }),
            }),
          };
        // The passages a text block rests on are told once it is whole,
        // directly after its text, each saying how much text is its own.
        else if (done?.type === "text")
          for (const citation of done.citations ?? [])
            yield cited(citation, done.text.length);
        else if (done)
          yield {
            type: "native",
            provider: name,
            value: done as AnthropicNative<Name>["value"],
          };
      }
    }
    // One End per turn, once the whole message is in: why it ended, what it
    // cost, and the message itself without its content, as Anthropic's account
    // of it. `parsed_output` is the SDK's own reading of that content, so it goes too.
    const { content, parsed_output, ...ended } = await stream.finalMessage();
    const end: AnthropicEnd<Name> = {
      type: "end",
      reason: reason(ended.stop_reason),
      usage: spent(ended.usage),
      id: ended.id,
      model: ended.model,
      details: under(
        plain({ ...ended, request_id: stream.request_id ?? null }),
      ),
    };
    yield end;
  };

  // The two halves put together, around the client's call. The SDK sends a
  // request when its stream is made. This sends nothing until its own stream
  // is first read, which is why it is a generator and not the two put end to end.
  const provider = (
    client: AnthropicClient,
  ): Takes<AnthropicRequest<Name, Settings>, AnthropicOut<Name>, AnthropicEnd<Name>> =>
    async function* (request) {
      yield* read(
        client.beta.messages.stream(params(request), {
          signal: request.signal,
        }),
      );
    };

  return { params, read, provider, cleaned };
};

// ── Under Anthropic's own name ──────────────────────────────────────────────
// For Anthropic's API, on Anthropic or on one of its clouds.

const own = named("anthropic");

/**
 * What Anthropic's SDK is asked, made from a request: the first half of the
 * provider. It is what `client.beta.messages.stream` takes as its body.
 *
 * The request's settings are this provider's own, so they go as they are.
 * What the request is comes after, so nothing there can replace it. A request's
 * `signal` is no part of this: it is one of the SDK's request options, beside
 * the body.
 */
export const params = own.params;

/**
 * The library's parts, read from the SDK's stream: the second half of the
 * provider. One turn, closed by one End.
 *
 * It takes nothing from the stream that a listener on it would miss. So a
 * caller who makes the call, and keeps hold of the stream, reaches what is not
 * passed on here: every event as Anthropic sent it, and the response.
 */
export const read = own.read;

/**
 * Anthropic's API behind the library's one port. It is made with a client and
 * nothing else: which model answers, and how, is said by each request.
 *
 * It is `params` and `read` put together, around the SDK's call. The SDK sends
 * a request when its stream is made. This sends nothing until its own stream is
 * first read, which is why it is a generator and not the two put end to end.
 *
 * It goes by the name "anthropic", on Anthropic and on each of its clouds. For
 * another vendor's API that takes and gives what Anthropic's does, `named`
 * makes the same under that vendor's name.
 */
export const anthropic = own.provider;

/**
 * A history changed so that Anthropic will take it. The provider sends the
 * history it is given, and changes nothing in it. This is the change, for a
 * caller who wants it, put before the provider with a closure:
 *
 *     const tidy = (request: AnthropicRequest) =>
 *       claude({ ...request, messages: cleaned(request.messages) });
 *
 * - Another provider's `native` parts are left out.
 * - A message that would then send nothing is left out.
 * - Every call with no result is given one that says it was not run (`notRun`).
 * - An id Anthropic would refuse is replaced, in the call and in its result
 *   (`fitsId`, `freshId`).
 *
 * It gives back a copy and leaves the history as it was. A history that needs
 * none of it is given back as it is, and cleaned twice is cleaned once.
 */
export const cleaned = own.cleaned;
