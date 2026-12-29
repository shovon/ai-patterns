// No dependencies. Everything here is plain values and functions.

import type { Infer } from "./schema.ts";

// ── Parts: the least a workflow and a UI have to agree on ───────────────────

/**
 * What only one provider understands, each under that provider's name. A value
 * that more than one provider may read holds it in one of two fields, and
 * nowhere else:
 * - `settings` is addressed to a provider: that vendor's own settings for the
 *   value, such as a caching hint on a part or a tool's strictness.
 * - `details` is what a provider said of the value: whatever else it knows of
 *   a response, a source or a call.
 *
 * A provider reads the entry under its own name and ignores every other. So
 * no type here takes a vendor's field beside its own fields.
 *
 * A request is not such a value: it is given to one provider, so its
 * `settings` are that provider's own, with no name around them.
 */
export type ByProvider = { readonly [provider: string]: unknown };
// Every part, every message, what closes a turn, a tool and a shape may carry
// both fields. The library does not say which of them a vendor will ever have
// something for: which entries a provider reads, and where, is its own to say.
type Open = { settings?: ByProvider; details?: ByProvider };

export type Part = Open & { readonly type: string }; // every part is a subtype of this
export type TextPart = Open & { type: "text"; text: string };
/**
 * What the model says of its own working, as it works. It is for showing,
 * never for sending: what a provider needs back to continue a turn travels as
 * that provider's own NativePart. Taking every reasoning part out of a
 * history changes nothing that any provider sends.
 *
 * One with no text yet says only that the model has started working.
 */
export type ReasoningPart = Open & { type: "reasoning"; text: string };
/**
 * A file, inline or by link. `data` is the bytes in standard base64 (RFC 4648,
 * with padding); `url` is where to fetch them. Both are strings, so a file
 * part is plain JSON like every other part.
 *
 * It may be given to a model, come back from a tool, or be made by a model. A
 * provider whose model makes one emits it whole.
 */
export type FilePart = Open &
  (
    | { type: "file"; mediaType: string; data: string }
    | { type: "file"; mediaType: string; url: string }
  );
export type ToolCall = Open & {
  type: "tool_call";
  id: string;
  name: string;
  input: unknown;
};
/**
 * The input of a tool call as the model writes it: its JSON text, in pieces.
 * It is for showing, never for running or sending. The call itself still
 * arrives whole, as a ToolCall with the same id, and takes the place of its
 * pieces in a reply. Taking every tool-input part out of a history changes
 * nothing that any provider sends.
 *
 * Every piece carries the id and name of its call. One with no text yet says
 * only that the model has started writing the call. The text so far is a
 * beginning of JSON, and need not be JSON itself.
 */
export type ToolInputPart = Open & {
  type: "tool_input";
  id: string;
  name: string;
  text: string;
};
/**
 * Where something the model said came from. It follows the text it supports,
 * which is the text directly before it: every text part in a row there, back
 * to the first part that is not text. Several sources in a row all support
 * that same text, and text after a source belongs to the sources after it.
 *
 * `inset` says how many trailing characters of that text (counted as a string's
 * `length` counts them) lie after the supported passage—for example, trailing
 * punctuation or a line break streamed before the citation arrived. With no
 * `inset` or one of 0 or less, the passage ends at the end of that text; with
 * an `inset` at least as long as the text, it supports nothing.
 *
 * `span` says how much of the remaining text up to that end: its last `span`
 * characters, counted as a string's `length` counts them, across those parts.
 * With no `span` it is all of that text up to the inset, and so it is with a
 * `span` of 0 or one longer than that text. Text arrives in pieces and joins
 * whatever text came before, so `span` and `inset` are what keep a source to
 * its own passage. `supported` reads the text out.
 *
 * `quote` is the passage relied on, `title` what it is from, and `url` where
 * that is. Whatever else a provider knows of a source is in `details`, under
 * the provider's name. A provider sends its own sources back with the text, if
 * its API takes them, and leaves out everyone else's.
 */
export type SourcePart = Open & {
  type: "source";
  span?: number;
  inset?: number;
  quote?: string;
  title?: string;
  url?: string;
};
export type ToolResult = Open & {
  type: "tool_result";
  id: string;
  content: readonly (TextPart | FilePart)[];
  error?: boolean;
};
/**
 * Something only one provider understands, such as its reasoning state. It
 * carries that provider's name, so every other provider can tell it apart.
 */
export type NativePart<Name extends string = string, Value = unknown> = Open & {
  type: "native";
  provider: Name;
  value: Value;
};
/**
 * Why a model turn ended.
 * - stop: the model finished its turn, which may hold tool calls.
 * - length: it was cut off by a limit.
 * - refusal: it declined.
 * - pause: it is not finished and nothing is wrong; send the history back to continue.
 * - unknown: the provider gave a reason this library has no name for.
 * Only `stop` means the turn is complete.
 */
export type Reason = "stop" | "length" | "refusal" | "pause" | "unknown";

/** The tokens one model turn consumed, as the provider counted them. */
export type Usage = {
  /** Every token the model read, including those read from or written to a cache. */
  input: number;
  /** Every token the model wrote, including any reasoning. */
  output: number;
  /** Of `input`, the tokens read from a cache. */
  cacheRead?: number;
  /** Of `input`, the tokens written to a cache. */
  cacheWrite?: number;
  /** Of `output`, the tokens spent reasoning. Absent when the provider did not say. */
  reasoning?: number;
};

/**
 * What closes a turn: why it ended, what it cost, and what the provider said
 * of its own response.
 * - `id` is the provider's name for this response, the one to quote to it.
 * - `model` is the model that answered, as the provider names it, which may
 *   be more exact than the one asked for.
 *
 * It may also carry `details`: under its provider's name, whatever else that
 * provider says of the response. `append` keeps all of this on the turn, so a
 * stored history holds it too. None of it is ever sent.
 */
export type End<D extends ByProvider = ByProvider> = {
  settings?: ByProvider;
  details?: D;
  type: "end";
  reason: Reason;
  usage?: Usage;
  id?: string;
  model?: string;
};

// ── History: who a message is from decides what it may contain ──────────────
//
// A history is plain data: strings, numbers, booleans, arrays and objects, as
// long as tool inputs and native values are, which is how providers produce
// them. JSON.stringify followed by JSON.parse gives back an equal history, and
// that is the way to store one. Nothing in it needs this library to be read.
//
// The shape grows only by adding fields and part types. A reader skips fields
// it does not know and rejects part types it does not know.
//
// How text is cut into parts never changes what a history means. Text parts
// one after another mean the same as one part with their texts joined, with
// nothing between them, so any separator belongs in the text. What a part
// carries for a provider, such as a hint, stays on the part it was put on.

export type UserMessage<P extends Part> = Open & {
  from: "user";
  content: readonly P[];
};
/**
 * `end` is why the turn finished; it is absent while the turn is still arriving.
 * `usage` is what the turn cost, when the provider reported it.
 * `id` and `model` are the provider's name for the response and the model that
 * gave it, when the provider said.
 *
 * A finished turn holds whatever else its End carried: its `details`, which
 * is what the provider said of the response, under the provider's name. A
 * provider reads only `content` when it sends a turn.
 */
export type ModelMessage<
  P extends Part,
  D extends ByProvider = ByProvider,
> = {
  settings?: ByProvider;
  details?: D;
  from: "model";
  content: readonly P[];
  end?: Reason;
  usage?: Usage;
  id?: string;
  model?: string;
};
export type ToolMessage = Open & {
  from: "tool";
  content: readonly ToolResult[];
};

export type Message<User extends Part, Model extends Part> =
  | UserMessage<User>
  | ModelMessage<Model>
  | ToolMessage;
export type AnyMessage = Message<Part, Part>;

/**
 * A history that can be handed to any provider: the shared parts, plus any
 * provider's native parts inside model turns.
 *
 * A model turn may hold tool input whose call never arrived, because its
 * stream stopped first. Like reasoning, it is kept for showing and never sent.
 *
 * A model turn may hold a file, when a model made one: an image it drew, say.
 * It is what the model said, as its text is, so a provider sends it back if
 * its API takes one there, and says so if it does not.
 *
 * A model turn may hold sources, each after the text it supports.
 */
export type PortableMessage = Message<
  TextPart | FilePart,
  | TextPart
  | FilePart
  | SourcePart
  | ReasoningPart
  | ToolCall
  | ToolInputPart
  | NativePart
>;

/** What one call produced: the messages to add to the history, in order. */
// The chunk type yielded by one or a union of async iterables.
type Yielded<S> = S extends AsyncIterable<infer C> ? C : never;

// What a stream's End chunks say of a turn's `details`, or `ByProvider` when
// no typed End is present.
type Ended<C> = [Extract<C, End>] extends [never]
  ? ByProvider
  : Extract<C, End> extends { details?: infer D }
    ? Exclude<D, undefined> extends ByProvider
      ? Exclude<D, undefined>
      : ByProvider
    : ByProvider;

// The details of any End carried either inside `Out` or as the separate `E`.
type EndDetails<Out, E extends End> = [Extract<Out, End>] extends [never]
  ? Ended<E>
  : Ended<Out>;

// The details of the model turns among some messages.
type DetailsOf<M> = M extends { from: "model"; details?: infer D }
  ? Exclude<D, undefined> extends ByProvider
    ? Exclude<D, undefined>
    : ByProvider
  : never;

export type Reply<
  Out extends Part,
  D extends ByProvider = ByProvider,
> = readonly (ModelMessage<Out, D> | ToolMessage)[];

/**
 * What the model is told of a tool. It may carry `settings`: under one
 * provider's name, that provider's own settings for the tool. Every other
 * provider ignores the entry and is told the same tool.
 */
export type ToolSpec = Open & {
  name: string;
  description: string;
  schema: object;
};
/** What an answer must be: JSON that fits this schema. `parse` checks one, once it is read as JSON. */
export type ShapeSpec = Open & { schema: object };
export type Request<
  M extends AnyMessage,
  S extends TextPart = TextPart,
  T extends ToolSpec = ToolSpec,
> = {
  /**
   * Standing instructions for this call: text parts in order. `textPart`
   * makes one from a string. Parts concatenate exactly: a list means the same
   * as its texts joined with nothing between them, so any separator belongs in
   * the text. Splitting a prompt into parts, for instance to put a hint on
   * one, never changes it.
   */
  system?: readonly S[];
  messages: readonly M[];
  /** What the model may call. An empty list means the same as leaving it out: the model can call nothing. */
  tools?: readonly T[];
  /**
   * Structured output: asks for the final answer as JSON that fits a schema.
   * The answer still arrives as text, for `JSON.parse` and then `parse` to read. A provider that cannot ask
   * for this schema throws; one that does not know the field ignores it.
   */
  shape?: ShapeSpec;
  /**
   * The settings of the provider this request is given to, as they are: that
   * vendor's own settings for this call, such as which model answers. The
   * library says nothing of what is in them. Each provider's own request type
   * does. Nothing else on a request is a vendor's: this is the one field that
   * holds what the library does not name.
   */
  settings?: unknown;
  /** Cancels the call. The stream then throws. Tools are yours to run, so give them the same signal to cancel them too. */
  signal?: AbortSignal;
};

// ── The one port ────────────────────────────────────────────────────────────
// Accepts messages of type In. Emits one or more turns: a turn is the model's
// parts followed by one End. Of the parts named here, text, reasoning and tool
// input arrive in pieces, and every other one is emitted whole.
//
// A provider may emit a kind of part of its own in pieces too. How its pieces
// join is then a rule (Join) the provider gives beside itself, for `appendWith`
// and `collectWith`. Folded without the rule, each piece is a part by itself:
// nothing is lost, and nothing is joined.
//
// A provider whose model says where its words came from emits a source
// (SourcePart) directly after the text it supports, whole, with how much of
// that text it speaks for.
//
// A provider may tell of a tool call while the model is still writing it: the
// pieces of its input (ToolInputPart), one after another with nothing between
// them, and then the call itself, whole, directly after. The call is what is
// run and what is sent back; the pieces are only for showing. A provider that
// tells nothing of the kind emits the call alone, and nothing else changes.
//
// Anything provider-specific travels as a NativePart carrying the provider's
// name. A provider sends a native part's value back as it is, under any name:
// it takes nothing out of a history. The name is there for whoever cleans a
// history before it is sent, so that one history can pass between providers
// without losing what each of them needs.
//
// What only one provider understands sits in one of two fields, under that
// provider's name, and nowhere else: `settings` for what is addressed to a
// provider, `details` for what a provider said. No value here takes a vendor's
// field beside its own, so a field the library adds later cannot meet one.
//
// A shared part may carry settings meant for one provider, such as a caching
// hint, in its `settings`. A provider builds what it sends from the fields it
// knows and ignores the rest; it never forwards a part whole.
//
// A tool may carry them too: in its `settings`, under one provider's name,
// that provider's own settings for the tool. What sits under a provider's
// name is addressed to it alone, so it may send that on as it is, and every
// setting its API has for a tool stays in reach. What the tool is, its name,
// description and schema, always comes from the tool itself.
//
// What a provider says of a response, beyond what the library names, is in
// the `details` of the End that closes the turn. What it knows of a source is
// in the source's `details`.
//
// A request holds the settings of the provider it is given to, in `settings`,
// as they are: which model answers, and whatever else its API takes. There is
// no name around them, since a request is given to one provider. A provider
// is made with none of its own. It sends what it is given, and never forwards
// the field. What the library gives a meaning, such as a shape, comes from the
// request itself, so nothing in the settings can replace it. A provider that
// cannot be called without settings refuses a request that has none.
//
// Settings that every request shares are bound with a closure: a function
// that takes a request without them and gives the provider one with them. Two
// providers behind one function, as in a fallback, are each bound first.
//
// A provider sends the history it is given. It adds nothing to it, takes
// nothing from it, and replaces no value in it. Where a vendor refuses what a
// history may hold, the caller meets the vendor's error, and the change that
// would get it taken is a helper the caller applies. Two such changes are
// here, for a helper to be made of, or for a caller to use alone:
//
// A tool call's id is whatever the provider that made the call chose, and it
// must be unique within a history. Providers disagree about what an id may
// look like. `fitToolIds` rewrites the ids one cannot accept, in a copy.
//
// A history may hold a tool call that was never answered: its turn was cut
// off, or stopped, or the call was simply not run. `answerToolCalls` gives
// such a call a result, in a copy, for a vendor that needs every call
// answered.
//
// A request may ask for the answer in a shape. A provider sends the shape's
// schema as it was written, as it sends a history. Each API takes a schema in
// its own dialect, so a vendor may refuse one, and the caller meets its error.
// The change that would get it taken is a helper the caller applies, made
// with `fitSchema`. Such a helper may give a looser schema, taking out a bound
// the API refuses and saying it in the description instead, or a tighter one,
// closing an object the API needs closed. It never gives one whose answers
// would have to be rewritten on the way back: what is read is what the model
// wrote, checked against the schema as it was written. A schema it cannot fit
// that way, it refuses by throwing.

/** Anything with a provider's shape, whatever request it takes. */
export type Takes<R, Out extends Part, E extends End = End> = (
  request: R,
) => AsyncIterable<Out | E>;

/**
 * Universal stateless model/agent boundary: accepts a `Request<In>` and
 * streams canonical `Out | E` (`Part | End`) chunks.
 *
 * Model adapters, `agentLoop()`, `agentWith()`, `fallback()`, `traced()`, and
 * test stand-ins all share this signature. Emit only canonical `Part | End`
 * chunks from a `Provider`—route live tool stdout or UI progress out-of-band
 * via `context.call?.id` handles or callbacks instead of yielding synthetic
 * chunks onto the stream.
 *
 * @example
 * ```ts
 * const echo: Provider<AnyMessage, TextPart> = async function* ({ messages }) {
 *   yield textPart(`Received ${messages.length} message(s).`);
 *   yield { type: "end", reason: "stop" };
 * };
 * ```
 */
export type Provider<
  In extends AnyMessage,
  Out extends Part,
  E extends End = End,
> = Takes<Request<In>, Out, E>;

// ── Narrowing and building ──────────────────────────────────────────────────

export const isText = (part: Part): part is TextPart => part.type === "text";
export const isReasoning = (part: Part): part is ReasoningPart =>
  part.type === "reasoning";
export const isToolCall = (part: Part): part is ToolCall =>
  part.type === "tool_call";
export const isToolInput = (part: Part): part is ToolInputPart =>
  part.type === "tool_input";
export const isSource = (part: Part): part is SourcePart =>
  part.type === "source";
export const isToolResult = (part: Part): part is ToolResult =>
  part.type === "tool_result";
export const isNative = (part: Part): part is NativePart =>
  part.type === "native";
export const isEnd = (part: Part): part is End => part.type === "end";

/** A text part that says `text`. Wherever text goes it goes as a part, and this is the short way to write one. */
export const textPart = (text: string): TextPart => ({ type: "text", text });

/** A message from the user, holding these parts in order. */
export const user = <const C extends readonly Part[]>(
  ...content: C
): UserMessage<C[number]> => ({ from: "user", content });

/** Standard base64 with padding, built without Node's Buffer so it runs anywhere. */
const base64 = (bytes: Uint8Array): string => {
  let binary = "";
  // In slices, because one call cannot take a large file's bytes as arguments.
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
};

/** A file part from bytes or from a link. Bytes are kept as base64, so the part stays plain JSON. */
export const file = (mediaType: string, from: Uint8Array | URL): FilePart =>
  from instanceof URL
    ? { type: "file", mediaType, url: from.href }
    : { type: "file", mediaType, data: base64(from) };

/** What a tool gives back: text and files, in order. */
export type Output = readonly (TextPart | FilePart)[];

/** The result of a call. `error` marks it as a failure, for the model to read and act on. */
export const toolResult = (
  call: ToolCall,
  output: Output,
  { error = false }: { error?: boolean } = {},
): ToolResult => ({
  type: "tool_result",
  id: call.id,
  content: output,
  ...(error && { error }),
});

// ── Folding a stream into messages ──────────────────────────────────────────

// The parts that arrive in pieces. A piece joins the part before it when that
// is of the same kind; text never joins reasoning, nor reasoning text. Tool
// input joins only the input of the same call.
const inPieces = (
  part: Part,
): part is TextPart | ReasoningPart | ToolInputPart =>
  isText(part) || isReasoning(part) || isToolInput(part);
// The call a piece belongs to; text and reasoning belong to none.
const callOf = (part: Part) => (isToolInput(part) ? part.id : undefined);

// What two pieces carry for providers, as one: the entries of both, and where
// both have one for the same provider, the later piece's.
const both = (first?: ByProvider, second?: ByProvider) =>
  first && second ? { ...first, ...second } : (second ?? first);

// Two pieces of one part, as one: the text of both, and what both carry for
// providers. So a provider may put its entry on any piece, the last included,
// and the part comes out the same as if it had arrived whole.
const joined = <P extends TextPart | ReasoningPart | ToolInputPart>(
  first: P,
  second: P,
): P => {
  const settings = both(first.settings, second.settings);
  const details = both(first.details, second.details);
  return {
    ...first,
    text: first.text + second.text,
    ...(settings && { settings }),
    ...(details && { details }),
  };
};

/**
 * How one more part is added to the parts of a turn still arriving: joined to
 * what is there, or put after it. That is all it means for a kind of part to
 * arrive in pieces, so a rule is what teaches the fold a new kind.
 *
 * A rule is pure: it returns the parts, and leaves those it was given as they
 * were. It keeps one law. However a part is cut into pieces, the turn comes
 * out the same: adding two pieces one after the other gives what adding them
 * as one piece gives.
 *
 * A rule of your own speaks for the kinds it knows and hands every other part
 * to `join`. It is given the whole turn, so it may join a piece to a part that
 * is not the last.
 */
export type Join<P extends Part> = (
  parts: readonly P[],
  part: P,
) => readonly P[];

/**
 * The rule for the parts this library names, and the one `append` and
 * `collect` go by. Text joins the text directly before it, and reasoning the
 * reasoning; tool input joins the input of the same call. A tool call takes
 * the place of the tool input directly before it, when that is its own. Every
 * other part is put after the rest, whole.
 *
 * What pieces carry for providers joins with them: the joined part has the
 * `settings` and `details` of both, and where both have an entry for one
 * provider, the later piece's. A call carries its own, and nothing of what
 * the pieces of its input did.
 */
export const join = <P extends Part>(
  parts: readonly P[],
  part: P,
): readonly P[] => {
  const last = parts.at(-1);
  const before = parts.slice(0, -1);
  // The whole call takes the place of the pieces of its input.
  if (last && isToolInput(last) && isToolCall(part) && last.id === part.id)
    return [...before, part];
  return last &&
    inPieces(last) &&
    inPieces(part) &&
    last.type === part.type &&
    callOf(last) === callOf(part)
    ? [...before, joined(last, part)]
    : [...parts, part];
};

// Messages a chunk can be added to, when a turn of theirs holds parts of kind
// `P`: a reply, or a history, which has user messages in it too.
type Holding<P extends Part> = UserMessage<Part> | ModelMessage<P> | ToolMessage;

// The parts of the model turns among some messages.
type Said<M> = M extends { from: "model"; content: readonly (infer P)[] }
  ? P
  : never;

// The one fold behind `append` and `appendWith`. Only the last message is ever
// read, so what comes before it may be anything a history holds.
const add = <P extends Part, M extends Holding<P>>(
  rule: Join<P>,
  messages: readonly M[],
  chunk: P | ToolResult | End,
): (M | ModelMessage<P> | ToolMessage)[] => {
  const last: Holding<P> | undefined = messages.at(-1);
  const rest = messages.slice(0, -1);
  if (isToolResult(chunk))
    return last?.from === "tool"
      ? [...rest, { ...last, content: [...last.content, chunk] }]
      : [...messages, { from: "tool", content: [chunk] }];
  const arriving = last?.from === "model" && !last.end ? last : undefined;
  if (isEnd(chunk)) {
    // Everything the End says goes on the turn: the reason as `end`, the rest as it is.
    const { type, reason, ...said } = chunk;
    return arriving
      ? [...rest, { ...arriving, end: reason, ...said }]
      : [...messages, { from: "model", content: [], end: reason, ...said }];
  }
  return arriving
    ? [...rest, { ...arriving, content: rule(arriving.content, chunk) }]
    : [...messages, { from: "model", content: rule([], chunk) }];
};

/**
 * `append` with a rule of your own for joining the parts of a turn. Turns,
 * Ends and tool results are folded as `append` folds them; only how a part
 * joins the parts before it is the rule's to say. Every part of a turn goes
 * through the rule, the first one too, onto no parts at all.
 *
 * Like `append`, it adds to a reply or to a whole history. A model turn among
 * the messages must hold only parts the rule takes.
 *
 * `append` is `appendWith(join)`.
 */
export const appendWith =
  <Out extends Part>(rule: Join<Out>) =>
  <
    M extends Holding<Out> = ModelMessage<Out> | ToolMessage,
    E extends End = End,
  >(
    messages: readonly M[],
    chunk: Out | ToolResult | E,
  ): (M | ModelMessage<Out, DetailsOf<M> | Ended<E>> | ToolMessage)[] =>
    add<Out, M>(rule, messages, chunk) as (
      | M
      | ModelMessage<Out, DetailsOf<M> | Ended<E>>
      | ToolMessage
    )[];

/**
 * Folds a single streamed `chunk` (`Part | ToolResult | End`) onto `messages`
 * and returns a new array without mutating the input.
 *
 * - Model parts join the trailing unfinished `ModelMessage` (via `join()`) or
 *   start a new `ModelMessage`.
 * - An `End` closes the trailing `ModelMessage` and attaches `end`, `usage`,
 *   `id`, `model`, and `details`.
 * - A `ToolResult` appends to an existing trailing `ToolMessage` or starts a
 *   new `ToolMessage`.
 *
 * Prefer `append()` (or `Session` + `attachTurn()`) over `collect()` + array
 * spread when folding multi-step or resumed agent streams onto an existing
 * history, so streamed `ToolResult`s merge into the right `ToolMessage`.
 *
 * @example
 * ```ts
 * let history: AnyMessage[] = [user(textPart("Hello"))];
 * for await (const chunk of agent({ messages: history })) {
 *   history = append(history, chunk);
 * }
 * ```
 */
export const append = <
  Out extends Part = never,
  M extends AnyMessage =
    | ModelMessage<Exclude<Out, ToolResult | End>, Ended<Out>>
    | ToolMessage,
  E extends End = End,
>(
  messages: readonly M[],
  chunk: Out | ToolResult | E,
): (
  | M
  | ModelMessage<
      Exclude<Out, ToolResult | End> | Said<M>,
      DetailsOf<M> | EndDetails<Out, E>
    >
  | ToolMessage
)[] => {
  const added: AnyMessage[] = add<Part, AnyMessage>(join, messages, chunk);
  // `join` makes no kind of part: a turn holds what it held and what was added.
  return added as (
    | M
    | ModelMessage<
        Exclude<Out, ToolResult | End> | Said<M>,
        DetailsOf<M> | EndDetails<Out, E>
      >
    | ToolMessage
  )[];
};

/**
 * `collect` with a rule of your own for joining the parts of a turn: every
 * message a stream produced, folded by `appendWith(rule)`.
 *
 * `collect` is `collectWith(join)`.
 */
export const collectWith =
  <Out extends Part>(rule: Join<Out>) =>
  async <E extends End = End>(
    stream: AsyncIterable<Out | ToolResult | E>,
  ): Promise<Reply<Out, Ended<E>>> => {
    const addChunk = appendWith(rule);
    let reply: Reply<Out> = [];
    for await (const chunk of stream) reply = addChunk(reply, chunk);
    const last = reply.at(-1);
    if (!last || (last.from === "model" && !last.end))
      throw new Error("stream finished without an end chunk");
    return reply as Reply<Out, Ended<E>>;
  };

/**
 * Consumes a stream into a standalone `Reply` array of `ModelMessage` and
 * `ToolMessage` values. Throws if the stream ends without an `End` chunk.
 *
 * Do not spread `collect()` onto an existing history that may end in a partial
 * `ToolMessage` (for example, when resuming pending tool calls)—fold chunks
 * with `append()` (or use `Session` + `attachTurn()`) instead so `ToolResult`s
 * merge into the existing `ToolMessage`.
 */
export const collect = async <S extends AsyncIterable<Part>>(
  stream: S,
): Promise<Reply<Exclude<Yielded<S>, ToolResult | End>, Ended<Yielded<S>>>> =>
  collectWith(join)(stream as AsyncIterable<Part>) as Promise<
    Reply<Exclude<Yielded<S>, ToolResult | End>, Ended<Yielded<S>>>
  >;

const isPaused = (message: AnyMessage | undefined) =>
  message?.from === "model" && message.end === "pause";

/**
 * Consumes a stream and returns the concatenated text of the final completed
 * model answer. Works with any `Provider` (bare model, `agentLoop()`,
 * `agentWith()`, `fallback()`, `traced()`).
 *
 * Throws if the reply ends on tool results, stops with a reason other than
 * `"stop"`, or still has unanswered `pendingToolCalls()`.
 *
 * @example
 * ```ts
 * const answer = await text(agent({ messages: [user(textPart("2 + 2?"))] }));
 * ```
 */
export const text = async (stream: AsyncIterable<Part>): Promise<string> => {
  const reply = await collect(stream);
  const last = reply.at(-1);
  if (last?.from !== "model")
    throw new Error("no final answer: the reply ended on tool results");
  if (last.end !== "stop") throw new Error(`model stopped early: ${last.end}`);
  const pending = pendingToolCalls(reply);
  if (pending.length > 0)
    throw new Error(
      `no final answer: pending tool calls (${pending.map((call) => call.name).join(", ")})`,
    );
  // A paused turn and the turns that continue it are one answer.
  let first = reply.length - 1;
  while (isPaused(reply[first - 1])) first--;
  const parts = reply
    .slice(first)
    .flatMap((message): readonly Part[] => message.content);
  return parts
    .filter(isText)
    .map((part) => part.text)
    .join("");
};

/**
 * The text a source supports. `content` is the content of a turn and `at` is
 * where the source sits in it.
 *
 * It is the text directly before the source: every text part in a row there,
 * joined, back to the first part that is not text. Sources in a row share it.
 * A source's `inset` excludes that many trailing characters from the end of
 * that text (0 or less excludes none; at least the text's length supports
 * nothing). Its `span` keeps it to the last `span` characters ending there.
 * With no `span`, a `span` of 0, or one longer than the remaining text, it is
 * all of that text up to the inset.
 *
 * - However that text is cut into parts, the answer is the same.
 * - Leaving a part out of a turn's chunks before they are folded, or out of
 *   the folded turn, comes to the same answer.
 * - A source with no text directly before it supports nothing, and neither
 *   does a part that is not a source: the answer is the empty string.
 */
export const supported = (content: readonly Part[], at: number): string => {
  const source = content[at];
  if (!source || !isSource(source)) return "";
  // Back past the sources it stands in a row with, then over the text.
  let end = at;
  while (end > 0 && isSource(content[end - 1])) end--;
  let start = end;
  while (start > 0 && isText(content[start - 1])) start--;
  const text = content
    .slice(start, end)
    .filter(isText)
    .map((part) => part.text)
    .join("");
  const { span, inset } = source;
  const tail = inset !== undefined && inset > 0 ? inset : 0;
  const finish = Math.max(0, text.length - tail);
  if (finish === 0) return "";
  const begin =
    span !== undefined && span > 0 && span < finish ? finish - span : 0;
  return text.slice(begin, finish);
};

/**
 * What the model turns in a history cost, added up. A turn with no usage
 * counts as nothing, and so does a count a turn does not report: `reasoning`
 * is then the least it can have been.
 */
export const totalUsage = (messages: readonly AnyMessage[]): Required<Usage> =>
  messages.reduce(
    (sum, message) => {
      const {
        input = 0,
        output = 0,
        cacheRead = 0,
        cacheWrite = 0,
        reasoning = 0,
      } = (message.from === "model" && message.usage) || {};
      return {
        input: sum.input + input,
        output: sum.output + output,
        cacheRead: sum.cacheRead + cacheRead,
        cacheWrite: sum.cacheWrite + cacheWrite,
        reasoning: sum.reasoning + reasoning,
      };
    },
    { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 },
  );

// ── Stripping vendor and display-only data ──────────────────────────────────

const hasOpenFields = (value: Open): boolean =>
  "details" in value || "settings" in value;

const stripOpen = <T extends Open>(value: T): T => {
  if (!hasOpenFields(value)) return value;
  const { details: _d, settings: _s, ...rest } = value;
  return rest as T;
};

const isSharedPart = (part: Part): boolean =>
  !isNative(part) && !isReasoning(part) && !isToolInput(part);

const stripToolResult = (result: ToolResult): ToolResult => {
  const base = stripOpen(result);
  const content = base.content.map(stripOpen);
  const changed = content.some((item, i) => item !== base.content[i]);
  return changed ? { ...base, content } : base;
};

/**
 * Returns a copy of `messages` stripped of vendor-specific, display-only, and
 * turn-metadata fields, using only `@ai-patterns/conversation`'s structural
 * fields (no vendor names):
 *
 * - Drops `native`, `reasoning`, and `tool_input` parts.
 * - Removes `details` and `settings` from every message, part, and nested
 *   `tool_result` content part.
 * - Removes `usage`, `id`, `model`, and `end` from model turns.
 * - Drops messages whose `content` is empty after stripping.
 *
 * Non-mutating and idempotent. Returns `messages` unchanged by reference when
 * nothing needed to be removed.
 */
export const stripped = <M extends AnyMessage>(
  messages: readonly M[],
): readonly M[] => {
  const out: M[] = [];
  let changed = false;

  for (const message of messages) {
    const said: AnyMessage = message;

    if (said.from === "tool") {
      if (said.content.length === 0) {
        changed = true;
        continue;
      }
      const content = said.content.map(stripToolResult);
      const contentChanged = content.some(
        (result, i) => result !== said.content[i],
      );
      if (!contentChanged && !hasOpenFields(said)) {
        out.push(message);
      } else {
        const next: ToolMessage = { ...stripOpen(said), content };
        out.push(next as M);
        changed = true;
      }
      continue;
    }

    const content = said.content.filter(isSharedPart).map(stripOpen);
    if (content.length === 0) {
      changed = true;
      continue;
    }

    const contentChanged =
      content.length !== said.content.length ||
      content.some((part, i) => part !== said.content[i]);

    if (said.from === "model") {
      const metaChanged =
        hasOpenFields(said) ||
        "usage" in said ||
        "id" in said ||
        "model" in said ||
        "end" in said;
      if (!contentChanged && !metaChanged) {
        out.push(message);
      } else {
        const {
          details: _d,
          settings: _s,
          usage: _u,
          id: _i,
          model: _m,
          end: _e,
          ...rest
        } = said;
        const next: ModelMessage<Part> = { ...rest, content };
        out.push(next as M);
        changed = true;
      }
    } else {
      if (!contentChanged && !hasOpenFields(said)) {
        out.push(message);
      } else {
        const next: UserMessage<Part> = { ...stripOpen(said), content };
        out.push(next as M);
        changed = true;
      }
    }
  }

  return changed ? out : messages;
};

// ── For provider authors: ids another provider issued ──────────────────────

/**
 * A copy of the history in which every tool-call id satisfies `fits`. An id
 * that does not is replaced by one from `fresh`, the same one in the call and
 * in its result. Ids that already fit are kept, and a history that needs no
 * change is returned as is.
 *
 * The replacement for an id depends only on the messages before it, so the
 * same history always produces the same output, however much is added later.
 *
 * `fresh(n)` must return a fitting id, and a different one for each n.
 */
export const fitToolIds = <M extends AnyMessage>(
  messages: readonly M[],
  fits: (id: string) => boolean,
  fresh: (n: number) => string,
): readonly M[] => {
  const sent = new Map<string, string>(); // id in the history -> id to send
  const taken = new Set<string>();
  let n = 0;
  const fit = (id: string): string => {
    let to = sent.get(id);
    if (to === undefined) {
      to = id;
      for (let tries = 0; !fits(to) || taken.has(to); tries++) {
        if (tries > taken.size + 1)
          throw new Error(
            "fitToolIds: fresh() must return distinct ids that fit",
          );
        to = fresh(n++);
      }
      sent.set(id, to);
      taken.add(to);
    }
    return to;
  };
  const refit = (part: Part): Part => {
    if (!isToolCall(part) && !isToolResult(part)) return part;
    const refitted: ToolCall | ToolResult = { ...part, id: fit(part.id) };
    return refitted.id === part.id ? part : refitted;
  };
  const fitted = messages.map((message) => {
    const content: readonly Part[] = message.content.map(refit);
    // Only id strings were replaced, so the message is still an M.
    return content.some((part, i) => part !== message.content[i])
      ? ({ ...message, content } as M)
      : message;
  });
  return fitted.some((message, i) => message !== messages[i])
    ? fitted
    : messages;
};

// ── For provider authors: calls that were never answered ───────────────────

// The calls of a turn that have no result among `results`, in the order they
// were called. A message that is no model turn has none. `answerToolCalls` and
// `pendingToolCalls` both ask it, so they cannot disagree about a call.
const unanswered = (
  turn: AnyMessage | undefined,
  results: readonly ToolResult[] = [],
): ToolCall[] => {
  if (turn?.from !== "model") return [];
  const answered = new Set(results.map((given) => given.id));
  return turn.content
    .filter(isToolCall)
    .filter((call) => !answered.has(call.id));
};

/**
 * A copy of the history in which every tool call has a result. A call with
 * none is given `missing(call)`, which must be a result for that call. It goes
 * directly after the call's turn, where `append` would put it: into the tool
 * message there, or into a new one. A history that needs no change is
 * returned as is.
 *
 * A result counts only in the tool message directly after the turn, which is
 * where a provider looks for it. Nothing is ever taken out or changed, and a
 * history already put right comes back unchanged.
 */
export const answerToolCalls = <M extends AnyMessage>(
  messages: readonly M[],
  missing: (call: ToolCall) => ToolResult,
): readonly (M | ToolMessage)[] => {
  const put = messages.flatMap((message, i): readonly (M | ToolMessage)[] => {
    const said: AnyMessage = message;
    // A turn's calls are looked for in the tool message after it, when there is one.
    const owed =
      said.from === "tool"
        ? unanswered(messages[i - 1], said.content)
        : messages[i + 1]?.from === "tool"
          ? []
          : unanswered(said);
    const one: readonly AnyMessage[] = [said];
    // Only tool results were added, so what was an M still is.
    return owed.map(missing).reduce(append, one) as readonly (
      | M
      | ToolMessage
    )[];
  });
  return put.length === messages.length &&
    put.every((message, i) => message === messages[i])
    ? messages
    : put;
};

// ── Tools: pieces for your own loop ─────────────────────────────────────────
//
// Nothing here runs a tool, and there is no loop. A request says what the
// model may call (ToolSpec), a reply holds what it called (ToolCall), and the
// next request carries what came of each call (ToolResult). Those three are
// what a provider has a say in. What a call does is your code.
//
// A loop is the same call made again with a longer history, so it is a few
// lines of your own:
//
//   for (;;) {
//     messages.push(...(await collect(provider({ messages, tools }))));
//     const last = messages.at(-1);
//     if (last?.from === "model" && last.end === "pause") continue;
//     const calls = pendingToolCalls(messages);
//     if (calls.length === 0) break;
//     messages.push({ from: "tool", content: await Promise.all(calls.map(answer)) });
//   }
//
// and so is `answer`, which makes the result of one call. `run` is whatever
// you have that does what a call names: a switch, or a table of functions
// that `Runs` checks against the tools.
//
//   const answer = async (call: ToolCall): Promise<ToolResult> => {
//     try {
//       return toolResult(call, await run(call));
//     } catch (error) {
//       if (isSchemaError(error)) throw error;
//       signal?.throwIfAborted();
//       return toolFailure(call, error);
//     }
//   };
//
// A paused turn is not an answer and asks for nothing: it goes back as it is.
// A turn that was cut off may hold calls, the last of them perhaps half
// written. They are not pending and are never run; the provider answers them
// itself when the history is next sent. A call you cancelled is not something
// for the model to read about, and neither is a mistake in a schema of yours,
// so `answer` throws for those instead of making a result. What becomes of a call to a tool that is not there, which failures
// the model reads and which stop the loop, running calls one at a time, asking
// before one runs, and stopping after so many turns are all changes to those
// lines.

/**
 * What each tool does, as a table: one function for every tool in a list,
 * under the tool's name. Each function is given the input of a call to its
 * own tool, typed by that tool's schema, and gives back a promise of what
 * `toolResult` takes.
 *
 * It is a type and nothing more. The tools stay plain data, the functions are
 * yours, and finding the one for a call and running it is your code. What the
 * type adds is that the two lists cannot come apart:
 *
 * - A tool with no function is refused. So is a function under a name no tool
 *   has, where the table is written out.
 * - Each function is held to the input of its own tool.
 * - A tool's name is read from its literal type, as `Infer` reads a schema's.
 *   Held in a variable, a tool needs `as const`. Where one tool in the list
 *   has lost its name, no table is accepted at all.
 *
 * `More` is whatever else each function is given after the input, such as a
 * single per-call context object:
 * `Runs<typeof tools, [context: { call: ToolCall; signal?: AbortSignal }]>`.
 *
 * Give every tool a name of its own. Two tools with one name share one entry,
 * and its function must take the input of either.
 */
export type Runs<
  T extends readonly ToolSpec[],
  More extends unknown[] = [],
> = string extends T[number]["name"]
  ? never
  : {
      [S in T[number] as S["name"]]: (
        input: Infer<S["schema"]>,
        ...more: More
      ) => Promise<Output>;
    };

/**
 * Returns the unanswered `ToolCall`s from a finished (`end === "stop"`)
 * trailing model turn, checking any immediately following `ToolMessage` for
 * already-supplied results. Returns `[]` for any other history ending.
 *
 * Use with `append()` (or `attachTurn()`) to implement stop-and-resume or
 * partial tool approval without duplicating messages.
 *
 * @example
 * ```ts
 * const calls = pendingToolCalls(history);
 * for (const call of calls) {
 *   history = append(history, toolResult(call, [textPart("ok")]));
 * }
 * ```
 */
export const pendingToolCalls = (
  messages: readonly AnyMessage[],
): ToolCall[] => {
  const last = messages.at(-1);
  const results = last?.from === "tool" ? last.content : [];
  const turn = last?.from === "tool" ? messages.at(-2) : last;
  return turn?.from === "model" && turn.end === "stop"
    ? unanswered(turn, results)
    : [];
};

// What went wrong, in the thrower's own words. Anything with a `message` will do, so an error from elsewhere reads the same.
const told = (error: unknown): string =>
  typeof error === "object" &&
  error !== null &&
  "message" in error &&
  typeof error.message === "string" &&
  error.message !== ""
    ? error.message
    : String(error);

/** The error result for a call that failed: what the model reads of the failure. */
export const toolFailure = (call: ToolCall, error: unknown): ToolResult =>
  toolResult(call, [textPart(told(error))], { error: true });

// ── History boundary parsing ────────────────────────────────────────────────

const REASONS: ReadonlySet<string> = new Set<Reason>([
  "stop",
  "length",
  "refusal",
  "pause",
  "unknown",
]);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

const checkOpen = (value: Record<string, unknown>, at: string): void => {
  if (value.settings !== undefined && !isRecord(value.settings)) {
    throw new Error(`${at}: settings must be an object`);
  }
  if (value.details !== undefined && !isRecord(value.details)) {
    throw new Error(`${at}: details must be an object`);
  }
};

const checkUsage = (value: unknown, at: string): void => {
  if (!isRecord(value)) throw new Error(`${at}: usage must be an object`);
  if (!isFiniteNumber(value.input)) {
    throw new Error(`${at}: usage.input must be a finite number`);
  }
  if (!isFiniteNumber(value.output)) {
    throw new Error(`${at}: usage.output must be a finite number`);
  }
  for (const field of ["cacheRead", "cacheWrite", "reasoning"] as const) {
    if (value[field] !== undefined && !isFiniteNumber(value[field])) {
      throw new Error(`${at}: usage.${field} must be a finite number`);
    }
  }
};

const checkPart = (
  part: unknown,
  at: string,
  context: "user" | "model" | "tool" | "tool_output",
): void => {
  if (!isRecord(part)) throw new Error(`${at}: part must be an object`);
  if (typeof part.type !== "string" || part.type === "") {
    throw new Error(`${at}: part.type must be a non-empty string`);
  }
  checkOpen(part, at);

  const { type } = part;
  if (context === "tool" && type !== "tool_result") {
    throw new Error(`${at}: tool message cannot contain a "${type}" part`);
  }
  if (context === "tool_output" && type !== "text" && type !== "file") {
    throw new Error(`${at}: tool_result content cannot contain a "${type}" part`);
  }
  if (
    context === "user" &&
    (type === "tool_result" ||
      type === "tool_call" ||
      type === "tool_input" ||
      type === "end")
  ) {
    throw new Error(`${at}: user message cannot contain a "${type}" part`);
  }
  if (context === "model" && (type === "tool_result" || type === "end")) {
    throw new Error(`${at}: model message cannot contain a "${type}" part`);
  }

  switch (type) {
    case "text":
    case "reasoning":
      if (typeof part.text !== "string") {
        throw new Error(`${at}: ${type} part requires a string text field`);
      }
      break;
    case "file": {
      if (typeof part.mediaType !== "string" || part.mediaType === "") {
        throw new Error(`${at}: file part requires a non-empty string mediaType`);
      }
      const hasData = part.data !== undefined;
      const hasUrl = part.url !== undefined;
      if (hasData && typeof part.data !== "string") {
        throw new Error(`${at}: file part data must be a string`);
      }
      if (hasUrl && typeof part.url !== "string") {
        throw new Error(`${at}: file part url must be a string`);
      }
      if (!hasData && !hasUrl) {
        throw new Error(`${at}: file part requires a string data or url field`);
      }
      break;
    }
    case "tool_call":
      if (typeof part.id !== "string" || part.id === "") {
        throw new Error(`${at}: tool_call requires a non-empty string id`);
      }
      if (typeof part.name !== "string" || part.name === "") {
        throw new Error(`${at}: tool_call requires a non-empty string name`);
      }
      if (!("input" in part)) {
        throw new Error(`${at}: tool_call requires an input field`);
      }
      break;
    case "tool_input":
      if (typeof part.id !== "string") {
        throw new Error(`${at}: tool_input requires a string id`);
      }
      if (typeof part.name !== "string") {
        throw new Error(`${at}: tool_input requires a string name`);
      }
      if (typeof part.text !== "string") {
        throw new Error(`${at}: tool_input requires a string text field`);
      }
      break;
    case "source":
      if (part.span !== undefined && !isFiniteNumber(part.span)) {
        throw new Error(`${at}: source.span must be a finite number`);
      }
      if (part.inset !== undefined && !isFiniteNumber(part.inset)) {
        throw new Error(`${at}: source.inset must be a finite number`);
      }
      for (const field of ["quote", "title", "url"] as const) {
        if (part[field] !== undefined && typeof part[field] !== "string") {
          throw new Error(`${at}: source.${field} must be a string`);
        }
      }
      break;
    case "tool_result":
      if (typeof part.id !== "string" || part.id === "") {
        throw new Error(`${at}: tool_result requires a non-empty string id`);
      }
      if (!Array.isArray(part.content)) {
        throw new Error(`${at}: tool_result.content must be an array`);
      }
      if (part.error !== undefined && typeof part.error !== "boolean") {
        throw new Error(`${at}: tool_result.error must be a boolean`);
      }
      for (let k = 0; k < part.content.length; k++) {
        checkPart(part.content[k], `${at}.content[${k}]`, "tool_output");
      }
      break;
    case "native":
      if (typeof part.provider !== "string" || part.provider === "") {
        throw new Error(`${at}: native part requires a non-empty string provider`);
      }
      if (!("value" in part)) {
        throw new Error(`${at}: native part requires a value field`);
      }
      break;
    default:
      // Unknown custom `Part` types are permitted to preserve open extensibility.
      break;
  }
};

/**
 * Validates an untrusted value (such as parsed JSON loaded from disk, a
 * database, or an HTTP body) as a structurally valid `AnyMessage[]` history.
 *
 * Checks message envelopes, built-in `Part` shapes (while preserving open
 * extensibility for custom part types and `settings`/`details`), non-empty
 * `ToolResult`-only `"tool"` messages, and bidirectional `tool_call` /
 * `tool_result` pairing:
 *
 * - Every `"tool"` message must immediately follow a `"model"` message and
 *   answer distinct `tool_call.id`s from that preceding turn.
 * - Every non-trailing `"model"` message containing `tool_call` parts must be
 *   immediately followed by a `"tool"` message, and every mid-history
 *   `tool_call` (before any subsequent turn) must be answered. Trailing
 *   pending calls—either on a final `"model"` turn or a partially answered
 *   final `"tool"` message—remain valid for stop-and-resume with
 *   `pendingToolCalls()`.
 *
 * Pure and non-mutating: returns `value` as `AnyMessage[]` on success, or
 * throws a descriptive `Error` on the first structural violation.
 */
export const parseMessages = (value: unknown): AnyMessage[] => {
  if (!Array.isArray(value)) {
    throw new Error("messages must be an array");
  }

  for (let i = 0; i < value.length; i++) {
    const at = `messages[${i}]`;
    const msg = value[i];
    if (!isRecord(msg)) {
      throw new Error(`${at}: message must be an object`);
    }
    checkOpen(msg, at);

    const { from, content } = msg;
    if (from !== "user" && from !== "model" && from !== "tool") {
      throw new Error(
        `${at}: message.from must be "user", "model", or "tool" (got ${JSON.stringify(from)})`,
      );
    }
    if (!Array.isArray(content)) {
      throw new Error(`${at}: message.content must be an array`);
    }

    if (from === "user") {
      for (let j = 0; j < content.length; j++) {
        checkPart(content[j], `${at}.content[${j}]`, "user");
      }
    } else if (from === "model") {
      if (msg.end !== undefined && (typeof msg.end !== "string" || !REASONS.has(msg.end))) {
        throw new Error(`${at}: invalid model end reason ${JSON.stringify(msg.end)}`);
      }
      if (msg.usage !== undefined) checkUsage(msg.usage, at);
      if (msg.id !== undefined && typeof msg.id !== "string") {
        throw new Error(`${at}: model id must be a string`);
      }
      if (msg.model !== undefined && typeof msg.model !== "string") {
        throw new Error(`${at}: model name must be a string`);
      }
      const seenCalls = new Set<string>();
      for (let j = 0; j < content.length; j++) {
        checkPart(content[j], `${at}.content[${j}]`, "model");
        const part = content[j] as Part;
        if (isToolCall(part)) {
          if (seenCalls.has(part.id)) {
            throw new Error(`${at}: duplicate tool_call id "${part.id}"`);
          }
          seenCalls.add(part.id);
        }
      }
    } else {
      if (content.length === 0) {
        throw new Error(`${at}: tool message must contain at least one tool_result`);
      }
      for (let j = 0; j < content.length; j++) {
        checkPart(content[j], `${at}.content[${j}]`, "tool");
      }
    }
  }

  const messages = value as AnyMessage[];
  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i]!;
    if (msg.from === "tool") {
      const prev = messages[i - 1];
      if (prev?.from !== "model") {
        throw new Error(`messages[${i}]: tool message must follow a model message`);
      }
      const callIds = new Set(
        prev.content.filter(isToolCall).map((call) => call.id),
      );
      const answered = new Set<string>();
      for (const result of msg.content) {
        if (!callIds.has(result.id)) {
          throw new Error(
            `messages[${i}]: orphaned tool_result for unknown tool_call id "${result.id}"`,
          );
        }
        if (answered.has(result.id)) {
          throw new Error(
            `messages[${i}]: duplicate tool_result for tool_call id "${result.id}"`,
          );
        }
        answered.add(result.id);
      }
    } else if (msg.from === "model" && i < messages.length - 1) {
      const callIds = msg.content.filter(isToolCall).map((call) => call.id);
      if (callIds.length === 0) continue;
      const next = messages[i + 1];
      if (next?.from !== "tool") {
        throw new Error(
          `messages[${i}]: unanswered tool_call "${callIds[0]}" must be followed by a tool message`,
        );
      }
      // A partially answered final tool message stays valid for `pendingToolCalls()` stop-and-resume;
      // once another turn follows `next`, every call in this turn must have been answered.
      if (i + 1 < messages.length - 1) {
        const answered = new Set(next.content.map((result) => result.id));
        for (const id of callIds) {
          if (!answered.has(id)) {
            throw new Error(`messages[${i}]: unanswered tool_call "${id}"`);
          }
        }
      }
    }
  }

  return messages;
};

/**
 * Strips ephemeral reasoning parts, provider-opaque `native` parts, and
 * `tool_call.details` from `"model"` messages (dropping model turns whose
 * content becomes empty) so histories written to disk or handed to compactors
 * stay compact and human-editable.
 */
export const stripForStorage = (
  messages: readonly AnyMessage[],
): AnyMessage[] =>
  messages.flatMap((m): AnyMessage[] => {
    if (m.from !== "model") return [m];
    const content = m.content
      .filter((p) => !isReasoning(p) && !isNative(p))
      .map((p): Part => {
        if (!isToolCall(p)) return p;
        const { details: _td, ...rest } = p;
        return rest;
      });
    if (content.length === 0) return [];
    return [{ from: "model", content, end: m.end }];
  });

const toolCallKey = (m: AnyMessage): string =>
  m.from === "model"
    ? m.content
        .filter(isToolCall)
        .map((c) => c.id)
        .join(",")
    : "";

const lastUserIndex = (messages: readonly AnyMessage[]): number => {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]!.from === "user") return i;
  }
  return -1;
};

/**
 * Re-attaches provider-opaque `native` blocks and `tool_call.details` from
 * `live` onto matching `"model"` turns after the last `"user"` message in
 * `edited` (keyed by `tool_call.id` sequence). Preserves provider thinking
 * signatures across storage round-trips and compaction rewrites.
 */
export const restoreNative = (
  edited: readonly AnyMessage[],
  live: readonly AnyMessage[],
): AnyMessage[] => {
  const afterUser = lastUserIndex(live);
  const liveByCalls = new Map<string, Extract<AnyMessage, { from: "model" }>>();
  for (const m of live.slice(afterUser + 1)) {
    const key = toolCallKey(m);
    if (
      m.from === "model" &&
      key &&
      m.content.some(
        (p) => isNative(p) || (isToolCall(p) && p.details !== undefined),
      )
    ) {
      liveByCalls.set(key, m);
    }
  }
  if (liveByCalls.size === 0) return [...edited];

  const editedAfterUser = lastUserIndex(edited);
  return edited.map((m, i): AnyMessage => {
    if (i <= editedAfterUser || m.from !== "model") return m;
    const orig = liveByCalls.get(toolCallKey(m));
    if (!orig) return m;
    const strippedOrig = stripForStorage([orig])[0];
    if (
      strippedOrig &&
      JSON.stringify(strippedOrig.content) === JSON.stringify(m.content)
    ) {
      return orig;
    }
    const native = orig.content.filter(isNative);
    const detailsByCallId = new Map(
      orig.content
        .filter(isToolCall)
        .filter((c) => c.details !== undefined)
        .map((c) => [c.id, c.details]),
    );
    const restoredContent = m.content
      .filter((p) => !isNative(p))
      .map((p): Part => {
        if (!isToolCall(p)) return p;
        const details = detailsByCallId.get(p.id);
        return details !== undefined ? { ...p, details } : p;
      });
    return { ...m, content: [...native, ...restoredContent] };
  });
};

// ── Schemas, and JSON that is still being written ───────────────────────────
//
// A tool's input and an answer asked for in a shape are both described by a
// schema: typed by it (Infer), checked against it (parse), and read while
// they are still being written (partial). None of that knows of a message or
// a model, so it is in `schema.ts`, and is exported from here as it is.

export * from "./schema.ts";
