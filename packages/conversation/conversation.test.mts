import { test } from "node:test";
import assert from "node:assert/strict";
import {
  answerToolCalls,
  append,
  appendWith,
  collect,
  collectWith,
  toolFailure,
  file,
  fitSchema,
  fitToolIds,
  isNative,
  isReasoning,
  isSchemaError,
  isSource,
  isText,
  isToolCall,
  isToolInput,
  join,
  parse,
  parseMessages,
  partial,
  pendingToolCalls,
  restoreNative,
  stripForStorage,
  stripped,
  supported,
  toolResult,
  text,
  textPart,
  totalUsage,
  user,
  type AnyMessage,
  type End,
  type FilePart,
  type Join,
  type Message,
  type ModelMessage,
  type NativePart,
  type Output,
  type Part,
  type PortableMessage,
  type Provider,
  type ReasoningPart,
  type Reply,
  type Request,
  type Runs,
  type ShapeSpec,
  type SourcePart,
  type Takes,
  type TextPart,
  type ToolCall,
  type ToolInputPart,
  type ToolMessage,
  type ToolResult,
  type ToolSpec,
  type UserMessage,
} from "./conversation.ts";

// A provider that plays back one scripted turn per call. It accepts any
// message, so it can stand in wherever a narrower provider is expected.
// It records each request as it was when it arrived, whatever the caller does to its history later.
const scripted = <Out extends Part>(...turns: (Out | End)[][]) => {
  const seen: Request<AnyMessage>[] = [];
  const provider: Provider<AnyMessage, Out> = async function* (request) {
    seen.push({ ...request, messages: [...request.messages] });
    yield* turns[seen.length - 1]!;
  };
  return Object.assign(provider, { seen });
};

// A stream of several turns with tool results between them, as a loop that streams would produce.
const played = async function* (...chunks: (Part | End)[]) {
  yield* chunks;
};

// The loop from conversation.ts: the same call again with a longer history, until the model asks for nothing.
const loop = async (
  provider: Provider<AnyMessage, Part>,
  messages: AnyMessage[],
  tools: readonly ToolSpec[],
) => {
  for (;;) {
    messages.push(...(await collect(provider({ messages, tools }))));
    const last = messages.at(-1);
    if (last?.from === "model" && last.end === "pause") continue;
    const calls = pendingToolCalls(messages);
    if (calls.length === 0) break;
    messages.push({
      from: "tool",
      content: await Promise.all(calls.map(respond)),
    });
  }
};

const call = (id: string, name: string, input: unknown = {}): ToolCall => ({
  type: "tool_call",
  id,
  name,
  input,
});
const stop: End = { type: "end", reason: "stop" };
const cut: End = { type: "end", reason: "length" };
// What the model is told of a tool. Held in a variable, a schema needs `as const` to type the input.
const weather = {
  name: "get_weather",
  description: "Current weather for a city.",
  schema: {
    type: "object",
    properties: { city: { type: "string" } },
    required: ["city"],
  },
} as const;
// What a caller writes for itself: what a call does, and the result it comes to.
const run = (c: ToolCall): string => {
  if (c.name !== weather.name) throw new Error(`unknown tool: ${c.name}`);
  return `18C in ${parse(weather.schema, c.input).city}`;
};
const respond = async (c: ToolCall): Promise<ToolResult> => {
  try {
    return toolResult(c, [textPart(run(c))]);
  } catch (error) {
    return toolFailure(c, error);
  }
};
// What the model is told when an input does not fit a schema; undefined when it fits.
const refused = (schema: object, input: unknown) => {
  try {
    parse(schema, input);
    return undefined;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
};
const toronto = call("1", "get_weather", { city: "Toronto" });
const answer: ToolResult = {
  type: "tool_result",
  id: "1",
  content: [textPart("18C in Toronto")],
};

test("user() makes a message of the parts it is given; text() reads the answer", async () => {
  const provider = scripted<TextPart>([textPart("hel"), textPart("lo"), stop]);
  assert.equal(
    await text(provider({ messages: [user(textPart("hi"))] })),
    "hello",
  );
  assert.deepEqual(provider.seen[0], {
    messages: [{ from: "user", content: [{ type: "text", text: "hi" }] }],
  });
});

test("textPart() is the part written out, and user() holds its parts in the order given", () => {
  assert.deepEqual(textPart("hi"), { type: "text", text: "hi" });
  const page = file("text/plain", new URL("https://example.com/a.txt"));
  assert.deepEqual(user(page, textPart("What does it say?")), {
    from: "user",
    content: [page, { type: "text", text: "What does it say?" }],
  });
  assert.deepEqual(user(), { from: "user", content: [] });
});

test("file() keeps bytes as base64 and a link as a string, so the part is plain JSON", () => {
  const inline = file("image/png", new Uint8Array([1, 2, 3]));
  const linked = file("application/pdf", new URL("https://example.com/a.pdf"));
  assert.deepEqual(inline, {
    type: "file",
    mediaType: "image/png",
    data: "AQID",
  });
  assert.deepEqual(linked, {
    type: "file",
    mediaType: "application/pdf",
    url: "https://example.com/a.pdf",
  });
  assert.deepEqual(file("text/plain", new Uint8Array()), {
    type: "file",
    mediaType: "text/plain",
    data: "",
  });
  assert.deepEqual(JSON.parse(JSON.stringify([inline, linked])), [
    inline,
    linked,
  ]);
});

test("a model may make a file: it arrives whole, stays where it was said, and is part of a portable history", async () => {
  const drawn = file("image/png", new Uint8Array([1, 2, 3]));
  const reply = await collect(
    played(textPart("Here "), textPart("it is."), drawn, textPart("Like it?"), stop),
  );
  // Text joins on either side of it, never across it.
  assert.deepEqual(reply, [
    {
      from: "model",
      content: [textPart("Here it is."), drawn, textPart("Like it?")],
      end: "stop",
    },
  ]);
  // It is no part of the answer's text, and asks for nothing.
  assert.equal(
    await text(played(textPart("Here it is."), drawn, textPart("Like it?"), stop)),
    "Here it is.Like it?",
  );
  assert.deepEqual(pendingToolCalls(reply), []);
  // Any provider can be handed the history, and it is plain JSON.
  const history: PortableMessage[] = [user(textPart("draw a cat")), ...reply];
  assert.deepEqual(JSON.parse(JSON.stringify(history)), history);
});

// The recipe from the README: fetching is the caller's, and the library only makes the part.
const fetched = async (
  part: FilePart & { url: string },
  get: typeof fetch,
): Promise<FilePart> => {
  const response = await get(part.url);
  if (!response.ok)
    throw new Error(`could not fetch ${part.url}: ${response.status}`);
  const { url, ...rest } = part;
  return {
    ...rest,
    ...file(part.mediaType, new Uint8Array(await response.arrayBuffer())),
  };
};
const inlined = async (
  message: UserMessage<TextPart | FilePart>,
  get: typeof fetch = fetch,
): Promise<UserMessage<TextPart | FilePart>> => ({
  ...message,
  content: await Promise.all(
    message.content.map((part) =>
      part.type === "file" && "url" in part ? fetched(part, get) : part,
    ),
  ),
});

test("a file given by link can be fetched by the caller and given as its bytes, with nothing from the library but file()", async () => {
  const asked: string[] = [];
  const get: typeof fetch = async (input) => {
    asked.push(String(input));
    return String(input).endsWith("/missing.pdf")
      ? new Response(null, { status: 404 })
      : new Response(new Uint8Array([1, 2, 3]));
  };
  const linked = {
    ...file("application/pdf", new URL("http://localhost:8080/report.pdf")),
    settings: { acme: { title: "Q3 report" } },
  };
  const already = file("image/png", new Uint8Array([9]));
  const message = await inlined(user(linked, already, textPart("Summarise.")), get);
  // The link is gone and the bytes are there; the rest of the part, a hint included, is as it was.
  assert.deepEqual(message, {
    from: "user",
    content: [
      {
        type: "file",
        mediaType: "application/pdf",
        data: "AQID",
        settings: { acme: { title: "Q3 report" } },
      },
      already,
      textPart("Summarise."),
    ],
  });
  // Only the linked file was fetched, and the message is still plain JSON.
  assert.deepEqual(asked, ["http://localhost:8080/report.pdf"]);
  assert.deepEqual(JSON.parse(JSON.stringify(message)), message);
  // A link that cannot be fetched is an error where it is fetched, before anything is sent.
  const missing = file("application/pdf", new URL("http://localhost/missing.pdf"));
  await assert.rejects(inlined(user(missing), get), /could not fetch .*: 404/);
});

test("a source follows the text it supports, and its span keeps it to its own passage when text has joined", async () => {
  const freight: SourcePart = {
    type: "source",
    span: 18,
    quote: "Freight expense rose 31%.",
    title: "Q3 report",
  };
  const rates: SourcePart = {
    type: "source",
    span: 18,
    quote: "Container rates doubled.",
    url: "https://example.com/rates",
  };
  const chunks = [
    textPart("Margins fell, "),
    textPart("mainly on "),
    textPart("freight."),
    freight,
    rates,
    textPart(" Pricing "),
    textPart("was flat."),
    stop,
  ];
  const reply = await collect(played(...chunks));
  // Text joins up to a source and after it, never across it. Sources in a row stay as they came.
  assert.deepEqual(reply, [
    {
      from: "model",
      content: [
        textPart("Margins fell, mainly on freight."),
        freight,
        rates,
        textPart(" Pricing was flat."),
      ],
      end: "stop",
    },
  ]);
  // The text a source supports is the end of the text before it, and sources in a row share it.
  const [turn] = reply;
  assert.ok(turn?.from === "model");
  assert.deepEqual(supportedBy(turn.content), [
    "mainly on freight.",
    "mainly on freight.",
  ]);
  // A source is no part of the answer's text, and asks for nothing.
  assert.equal(
    await text(played(...chunks)),
    "Margins fell, mainly on freight. Pricing was flat.",
  );
  assert.deepEqual(pendingToolCalls(reply), []);
  assert.ok(isSource(freight) && !isSource(textPart("x")) && !isText(freight));
  // Any provider can be handed the history, and it is plain JSON.
  const history: PortableMessage[] = [user(textPart("margins?")), ...reply];
  assert.deepEqual(JSON.parse(JSON.stringify(history)), history);
});

// What each source in a turn supports, in order.
const supportedBy = (content: readonly Part[]) =>
  content.flatMap((part, at) =>
    isSource(part) ? [supported(content, at)] : [],
  );
const from = (span?: number, inset?: number): SourcePart => ({
  type: "source",
  ...(span !== undefined && { span }),
  ...(inset !== undefined && { inset }),
});
const thought: ReasoningPart = { type: "reasoning", text: "hm" };
// Every way to cut a text into parts, none of them empty.
const cuts = (whole: string): string[][] =>
  whole.length < 2
    ? [[whole]]
    : cuts(whole.slice(1)).flatMap(([first = "", ...rest]) => [
        [whole[0] + first, ...rest],
        [whole.slice(0, 1), first, ...rest],
      ]);

test("supported() reads the text a source supports: the end of the text directly before it", () => {
  const [a, b] = ["Margins fell, ", "mainly on freight."];
  const whole = a + b;
  // In one text part or two, a source supports the same text.
  for (const [span, text] of [
    [undefined, whole],
    [18, b],
    [25, " fell, mainly on freight."],
    // No span of any use: all of it.
    [0, whole],
    [99, whole],
  ] as const) {
    assert.equal(supported([textPart(whole), from(span)], 1), text);
    assert.equal(supported([textPart(a), textPart(b), from(span)], 2), text);
  }
  // Sources in a row share the text, each by its own span.
  assert.deepEqual(supportedBy([textPart(whole), from(18), from(8), from()]), [
    b,
    "freight.",
    whole,
  ]);
  // Text after a source begins anew: a later source does not reach back past an earlier one.
  assert.deepEqual(supportedBy([textPart(a), from(), textPart(b), from(25)]), [a, b]);
  // A part that is not text ends it, whether or not a provider would send that part.
  assert.deepEqual(supportedBy([textPart(a), thought, textPart(b), from(25)]), [b]);
  // With no text directly before it, a source supports nothing. Neither does what is not a source.
  assert.equal(supported([from()], 0), "");
  assert.equal(supported([textPart(a), thought, from()], 2), "");
  assert.equal(supported([textPart(a), textPart(b)], 1), "");
  assert.equal(supported([textPart(a)], 5), "");
});

test("supported() respects inset to exclude trailing text after a cited passage", () => {
  const [a, b] = ["Margins fell, ", "mainly on freight.\n"];
  const whole = a + b;
  // Exact slice before trailing characters, whether the text is one part or two.
  for (const [span, inset, expected] of [
    [17, 2, "mainly on freight"],
    [12, 21, "Margins fell"],
    // Omitted, zero, or oversized span supports all text up to the inset.
    [undefined, 2, "Margins fell, mainly on freight"],
    [0, 2, "Margins fell, mainly on freight"],
    [99, 2, "Margins fell, mainly on freight"],
    // Zero or negative inset excludes nothing.
    [19, 0, b],
    [19, -3, b],
    // Inset at or beyond text length supports nothing.
    [5, whole.length, ""],
    [undefined, whole.length, ""],
    [5, whole.length + 10, ""],
  ] as const) {
    assert.equal(supported([textPart(whole), from(span, inset)], 1), expected);
    assert.equal(supported([textPart(a), textPart(b), from(span, inset)], 2), expected);
  }
  // Consecutive sources share the same preceding text run with independent insets.
  assert.deepEqual(
    supportedBy([textPart(whole), from(12, 21), from(7, 2), from(undefined, 2)]),
    ["Margins fell", "freight", "Margins fell, mainly on freight"],
  );
  // Chunking law holds with inset as well.
  const short = "abcdefg";
  for (const inset of [0, 1, 2, 7, 9]) {
    for (const span of [undefined, 0, 2, 5, 9]) {
      const [expected] = supportedBy([textPart(short), from(span, inset)]);
      for (const pieces of cuts(short)) {
        assert.deepEqual(supportedBy([...pieces.map(textPart), from(span, inset)]), [expected]);
      }
    }
  }
});

test("supported() keeps a law: however the text before a source is cut into parts, it supports the same text", () => {
  const whole = "abcdefg";
  for (const span of [undefined, 0, 1, 3, 6, 7, 8]) {
    const [text] = supportedBy([textPart(whole), from(span)]);
    for (const pieces of cuts(whole))
      assert.deepEqual(
        supportedBy([...pieces.map(textPart), from(span), from(2)]),
        [text, "fg"],
      );
  }
  assert.equal(cuts(whole).length, 64);
});

test("leaving a part out of a turn before the fold, or after it, comes to the same text for every source", () => {
  // Every stream of up to five chunks drawn from these, with the reasoning left out one way and the other.
  const kinds: Part[] = [textPart("ab"), textPart("c"), thought, from(), from(2)];
  const streams = (length: number): Part[][] =>
    length === 0
      ? [[]]
      : streams(length - 1).flatMap((stream) => [
          stream,
          ...(stream.length === length - 1
            ? kinds.map((chunk) => [...stream, chunk])
            : []),
        ]);
  const fold = (chunks: readonly Part[]) =>
    chunks.reduce<Reply<Part>>(append, [])[0]?.content ?? [];
  const kept = (part: Part) => !isReasoning(part);
  const all = streams(5);
  assert.equal(all.length, 1 + 5 + 25 + 125 + 625 + 3125);
  for (const chunks of all)
    assert.deepEqual(
      supportedBy(fold(chunks).filter(kept)),
      supportedBy(fold(chunks.filter(kept))),
    );
  // The two are not the same turn: only what a source supports in them is.
  const chunks = [textPart("ab"), thought, textPart("c"), from()];
  assert.deepEqual(fold(chunks).filter(kept), [textPart("ab"), textPart("c"), from()]);
  assert.deepEqual(fold(chunks.filter(kept)), [textPart("abc"), from()]);
});

test("append() is pure and builds turns: parts join, End finishes, results group", () => {
  const empty: Reply<TextPart | ToolCall> = [];
  const chunks = [
    textPart("Chec"),
    textPart("king."),
    toronto,
    stop,
    answer,
    textPart("It is 18C."),
    stop,
  ];
  const reply = chunks.reduce(append<TextPart | ToolCall>, empty);
  assert.deepEqual(reply, [
    { from: "model", content: [textPart("Checking."), toronto], end: "stop" },
    { from: "tool", content: [answer] },
    { from: "model", content: [textPart("It is 18C.")], end: "stop" },
  ]);
  assert.deepEqual(empty, []);
  // While a turn is still arriving it has no `end`.
  assert.deepEqual(append(empty, textPart("so far")), [
    { from: "model", content: [textPart("so far")] },
  ]);
  // A turn with no content is still a turn.
  assert.deepEqual(append(empty, cut), [
    { from: "model", content: [], end: "length" },
  ]);
});

test("append() adds to a whole history as it does to a reply: only the last message is read", () => {
  type Out = TextPart | ToolCall;
  type Kept = Message<TextPart, Out>;
  const paris = call("2", "get_weather", { city: "Paris" });
  const before: readonly Kept[] = [
    user(textPart("Weather?")),
    { from: "model", content: [textPart("Earlier.")], end: "stop" },
    user(textPart("And now?")),
  ];
  const chunks = [
    textPart("Chec"),
    textPart("king."),
    toronto,
    paris,
    stop,
    answer,
    toolResult(paris, [textPart("21C")]),
    textPart("It is 18C."),
    stop,
  ];
  // A law: whatever comes before the messages a chunk is added to changes nothing.
  // Every reply the chunks make on the way, with every chunk added to it.
  const empty: Reply<Out> = [];
  for (const [i] of chunks.entries()) {
    const reply = chunks.slice(0, i + 1).reduce(append<Out>, empty);
    for (const chunk of chunks) {
      const whole: readonly Kept[] = append([...before, ...reply], chunk);
      assert.deepEqual(whole, [...before, ...append(reply, chunk)]);
    }
  }
  // After a user message a part begins a turn, and a result a tool message.
  assert.deepEqual(append(before, textPart("Hi")), [
    ...before,
    { from: "model", content: [textPart("Hi")] },
  ]);
  assert.deepEqual(append(before, answer), [
    ...before,
    { from: "tool", content: [answer] },
  ]);
  // The results of the calls still waiting go beside the ones already there,
  // and the tool message keeps what it carried.
  const asked: Kept = { from: "model", content: [toronto, paris], end: "stop" };
  const given: ToolMessage = {
    from: "tool",
    content: [answer],
    details: { mine: { allowed: true } },
  };
  const history: readonly Kept[] = [...before, asked, given];
  const results = pendingToolCalls(history).map((c) => toolResult(c, [textPart("21C")]));
  const answered: readonly Kept[] = results.reduce(append, history);
  assert.deepEqual(answered, [
    ...before,
    asked,
    { ...given, content: [answer, toolResult(paris, [textPart("21C")])] },
  ]);
  assert.deepEqual(pendingToolCalls(answered), []);
  // Pure: the history and its tool message are as they were, and no results is no change.
  assert.equal(history.at(-1), given);
  assert.deepEqual(given.content, [answer]);
  assert.equal(pendingToolCalls(answered).reduce(append, answered), answered);
  // With no tool message there yet, the results begin one.
  assert.deepEqual(
    [answer, toolResult(paris, [textPart("21C")])].reduce(append, [...before, asked]),
    [
      ...before,
      asked,
      { from: "tool", content: [answer, toolResult(paris, [textPart("21C")])] },
    ],
  );
  // What answerToolCalls() makes up goes to the same place, the same way.
  assert.deepEqual(
    answerToolCalls(history, (c) => toolResult(c, [textPart("21C")])),
    answered,
  );
  // The types follow: a reply that holds only text does not take back a turn with a call in it.
  const narrow: Reply<TextPart> = [];
  // @ts-expect-error a call is no text
  const wrong: Reply<TextPart> = append(narrow, toronto);
  const wide: Reply<Out> = append(narrow, toronto);
  assert.deepEqual(wrong, wide);
});

test("append() keeps all an End carries on the turn: the reason as `end`, and the rest as it is", () => {
  // What a provider says of its response: the shared id and model, and its own
  // account in `details`, under its name. A provider types its End as the
  // shared one, with what its own entry holds.
  type AcmeEnd = End & {
    details: { acme: { request: string; stopped_on: string } };
  };
  const told: AcmeEnd = {
    type: "end",
    reason: "stop",
    usage: { input: 3, output: 5 },
    id: "resp_1",
    model: "model-2026-01-01",
    details: { acme: { request: "req_9", stopped_on: "END" } },
  };
  const empty: Reply<TextPart> = [];
  const said = {
    usage: { input: 3, output: 5 },
    id: "resp_1",
    model: "model-2026-01-01",
    details: { acme: { request: "req_9", stopped_on: "END" } },
  };
  const reply = [textPart("Blue."), told].reduce(append<TextPart>, empty);
  assert.deepEqual(reply, [
    { from: "model", content: [textPart("Blue.")], end: "stop", ...said },
  ]);
  // The shared two are there to read by name.
  const [turn] = reply;
  assert.ok(turn?.from === "model");
  assert.deepEqual([turn.id, turn.model], ["resp_1", "model-2026-01-01"]);
  // A turn with nothing in it keeps them just the same.
  assert.deepEqual(append(empty, told), [
    { from: "model", content: [], end: "stop", ...said },
  ]);
  // An End that says nothing more adds nothing more.
  assert.deepEqual(append(empty, stop), [
    { from: "model", content: [], end: "stop" },
  ]);
  // It is all plain data, so a stored history holds it too.
  assert.deepEqual(JSON.parse(JSON.stringify(reply)), reply);
});

test("what an End carries is for reading: collect() keeps it, and text() and totalUsage() go on as before", async () => {
  const told: End = {
    type: "end",
    reason: "stop",
    usage: { input: 3, output: 5 },
    id: "resp_1",
    model: "model-2026-01-01",
  };
  const reply = await collect(played(textPart("Blue."), told));
  assert.deepEqual(reply, [
    {
      from: "model",
      content: [textPart("Blue.")],
      end: "stop",
      usage: { input: 3, output: 5 },
      id: "resp_1",
      model: "model-2026-01-01",
    },
  ]);
  assert.equal(await text(played(textPart("Blue."), told)), "Blue.");
  assert.deepEqual(totalUsage(reply), {
    input: 3,
    output: 5,
    cacheRead: 0,
    cacheWrite: 0,
    reasoning: 0,
  });
});

test("what pieces carry for providers joins with them: the entries of both, and for one provider the later piece's", () => {
  const empty: Reply<TextPart | ToolInputPart | ToolCall> = [];
  const fold = (...chunks: (TextPart | ToolInputPart | ToolCall | End)[]) =>
    chunks.reduce(append<TextPart | ToolInputPart | ToolCall>, empty);
  const signed = { acme: { signature: "s1" } };

  // A provider may put its entry on any piece, the last included: however the
  // part is cut, the turn comes out as if it had arrived whole.
  const whole = fold({ type: "text", text: "Blue.", details: signed }, stop);
  assert.deepEqual(
    fold({ type: "text", text: "Bl", details: signed }, textPart("ue."), stop),
    whole,
  );
  assert.deepEqual(
    fold(textPart("Bl"), { type: "text", text: "ue.", details: signed }, stop),
    whole,
  );

  // Entries for different providers are both kept. For one provider, the
  // later piece's takes the place of the earlier one's.
  const [mixed] = fold(
    {
      type: "text",
      text: "a",
      settings: { acme: { n: 1 } },
      details: { acme: { v: 1 }, other: { kept: true } },
    },
    { type: "text", text: "b", details: { acme: { v: 2 } } },
    stop,
  );
  assert.deepEqual(mixed?.content, [
    {
      type: "text",
      text: "ab",
      settings: { acme: { n: 1 } },
      details: { acme: { v: 2 }, other: { kept: true } },
    },
  ]);

  // Pieces that carry nothing gain nothing.
  assert.deepEqual(fold(textPart("a"), textPart("b"), stop)[0]?.content, [textPart("ab")]);

  // A call carries its own, and nothing of what the pieces of its input did.
  const [called] = fold(
    { type: "tool_input", id: "1", name: "t", text: "{", details: signed },
    { type: "tool_input", id: "1", name: "t", text: "}" },
    { type: "tool_call", id: "1", name: "t", input: {}, details: { acme: { v: 3 } } },
    stop,
  );
  assert.deepEqual(called?.content, [
    { type: "tool_call", id: "1", name: "t", input: {}, details: { acme: { v: 3 } } },
  ]);
});

test("reasoning arrives in pieces and joins as text does, and the two never join each other", () => {
  const thinks = (t: string): ReasoningPart => ({ type: "reasoning", text: t });
  const sealed: NativePart = { type: "native", provider: "x", value: 1 };
  const empty: Reply<TextPart | ReasoningPart | NativePart> = [];
  const reply = [
    thinks(""),
    thinks("Let me "),
    thinks("see."),
    sealed,
    textPart("Bl"),
    textPart("ue."),
    thinks("More."),
    textPart("Or red."),
    stop,
  ].reduce(append<TextPart | ReasoningPart | NativePart>, empty);
  assert.deepEqual(reply, [
    {
      from: "model",
      content: [
        thinks("Let me see."),
        sealed,
        textPart("Blue."),
        thinks("More."),
        textPart("Or red."),
      ],
      end: "stop",
    },
  ]);
  // One with nothing in it yet is a part all the same: the model has started working.
  assert.deepEqual(append(empty, thinks("")), [
    { from: "model", content: [thinks("")] },
  ]);
  assert.ok(
    isReasoning(thinks("x")) && !isReasoning(textPart("x")) && !isText(thinks("x")),
  );
});

const writes = (id: string, name: string, t: string): ToolInputPart => ({
  type: "tool_input",
  id,
  name,
  text: t,
});

test("tool input arrives in pieces and joins by call, and the whole call takes its place", () => {
  const empty: Reply<TextPart | ToolInputPart | ToolCall> = [];
  const add = append<TextPart | ToolInputPart | ToolCall>;
  const pieces = [
    textPart("Checking."),
    writes("1", "get_weather", ""),
    writes("1", "get_weather", '{"city":'),
    writes("1", "get_weather", '"Toronto"}'),
  ];
  // While the call is being written there is one part, growing.
  const writing = pieces.reduce(add, empty);
  assert.deepEqual(writing, [
    {
      from: "model",
      content: [
        textPart("Checking."),
        writes("1", "get_weather", '{"city":"Toronto"}'),
      ],
    },
  ]);
  // One with nothing in it yet is a part all the same: the model has started writing the call.
  assert.deepEqual(add(empty, writes("1", "get_weather", "")), [
    { from: "model", content: [writes("1", "get_weather", "")] },
  ]);
  // Told of or not, a call's input leaves the same reply.
  assert.deepEqual(
    [toronto, stop].reduce(add, writing),
    [textPart("Checking."), toronto, stop].reduce(add, empty),
  );
  assert.deepEqual(empty, []);
  assert.ok(
    isToolInput(writes("1", "x", "")) &&
      !isToolInput(toronto) &&
      !isToolCall(writes("1", "x", "")),
  );
});

test("tool input joins only its own call's, and gives way only to its own call, directly after", () => {
  const empty: Reply<TextPart | ToolInputPart | ToolCall> = [];
  const add = append<TextPart | ToolInputPart | ToolCall>;
  const content = (...chunks: (TextPart | ToolInputPart | ToolCall)[]) =>
    chunks.reduce(add, empty)[0]?.content;
  // Two calls, one after the other: each call's input stays its own.
  assert.deepEqual(content(writes("1", "a", "{"), writes("2", "b", "{")), [
    writes("1", "a", "{"),
    writes("2", "b", "{"),
  ]);
  // Another call takes no one's place.
  assert.deepEqual(content(writes("2", "b", "{}"), toronto), [
    writes("2", "b", "{}"),
    toronto,
  ]);
  // Nor does a call with something between it and its input.
  assert.deepEqual(content(writes("1", "a", "{}"), textPart("So."), toronto), [
    writes("1", "a", "{}"),
    textPart("So."),
    toronto,
  ]);
  // Text never joins tool input, nor tool input text.
  assert.deepEqual(content(textPart("{"), writes("1", "a", "}"), textPart("!")), [
    textPart("{"),
    writes("1", "a", "}"),
    textPart("!"),
  ]);
});

test("tool input whose call never arrived is kept for showing: it is no answer and asks for nothing", async () => {
  const half = writes("1", "get_weather", '{"city":"Tor');
  const reply = await collect(played(textPart("Checking."), half, stop));
  assert.deepEqual(reply, [
    { from: "model", content: [textPart("Checking."), half], end: "stop" },
  ]);
  assert.deepEqual(pendingToolCalls(reply), []);
  assert.equal(await text(played(textPart("Checking."), half, stop)), "Checking.");
  // It is part of a history any provider can be handed.
  const kept: PortableMessage = { from: "model", content: [half] };
  assert.deepEqual(JSON.parse(JSON.stringify(kept)), kept);
});

// A kind of part this library does not name: audio, a piece at a time. Each
// piece is the base64 of its own bytes, so pieces are kept side by side and
// never joined as strings.
type Audio = { type: "audio"; pieces: readonly string[] };
const isAudio = (part: Part): part is Audio => part.type === "audio";
const sound = (...pieces: string[]): Audio => ({ type: "audio", pieces });
// A stream that keeps the type of its chunks, as a provider's does.
const streamed = async function* <C>(...chunks: C[]) {
  yield* chunks;
};
// The rule for it: audio joins the audio directly before it, and every other part goes by `join`.
const audioToo: Join<TextPart | Audio> = (parts, part) => {
  const last = parts.at(-1);
  return last && isAudio(last) && isAudio(part)
    ? [
        ...parts.slice(0, -1),
        { ...last, pieces: [...last.pieces, ...part.pieces] },
      ]
    : join(parts, part);
};

test("append() is appendWith(join) and collect() is collectWith(join): the rule is the only difference", async () => {
  const chunks = [
    textPart("Check"),
    textPart("ing."),
    writes("1", "get_weather", '{"city":'),
    writes("1", "get_weather", '"Toronto"}'),
    toronto,
    stop,
    answer,
    textPart("Sunny."),
    stop,
  ];
  type Out = TextPart | ToolInputPart | ToolCall;
  const empty: Reply<Out> = [];
  const reply = chunks.reduce(append<Out>, empty);
  assert.deepEqual(reply, [
    { from: "model", content: [textPart("Checking."), toronto], end: "stop" },
    { from: "tool", content: [answer] },
    { from: "model", content: [textPart("Sunny.")], end: "stop" },
  ]);
  assert.deepEqual(chunks.reduce(appendWith<Out>(join), empty), reply);
  assert.deepEqual(await collectWith(join)(played(...chunks)), reply);
  assert.deepEqual(await collect(played(...chunks)), reply);
});

test("a kind of part of your own arrives in pieces by a rule of your own", async () => {
  const empty: Reply<TextPart | Audio> = [];
  const chunks = [
    textPart("Listen"),
    textPart("."),
    sound("AAAA"),
    sound("BBBB"),
    sound("CC=="),
    textPart("Done."),
    stop,
  ];
  const heard = [
    {
      from: "model",
      content: [textPart("Listen."), sound("AAAA", "BBBB", "CC=="), textPart("Done.")],
      end: "stop",
    },
  ];
  // The rule joins its own kind, and text still joins as `join` says.
  assert.deepEqual(chunks.reduce(appendWith(audioToo), empty), heard);
  assert.deepEqual(await collectWith(audioToo)(streamed(...chunks)), heard);
  // Without the rule each piece is a part by itself: nothing is lost, and nothing is joined.
  assert.deepEqual(chunks.reduce(append<TextPart | Audio>, empty), [
    {
      from: "model",
      content: [
        textPart("Listen."),
        sound("AAAA"),
        sound("BBBB"),
        sound("CC=="),
        textPart("Done."),
      ],
      end: "stop",
    },
  ]);
  // The answer is the text alone, whatever else the turn holds.
  assert.equal(await text(played(...chunks)), "Listen.Done.");
  assert.deepEqual(empty, []);
});

test("a rule keeps one law: however a part is cut into pieces, the turn comes out the same", () => {
  const empty: Reply<TextPart | Audio> = [];
  const add = appendWith(audioToo);
  const whole = [sound("AAAA", "BBBB", "CC==")].reduce(add, empty);
  for (const cut of [
    [sound("AAAA"), sound("BBBB"), sound("CC==")],
    [sound("AAAA", "BBBB"), sound("CC==")],
    [sound("AAAA"), sound("BBBB", "CC==")],
    [sound(), sound("AAAA", "BBBB", "CC=="), sound()],
  ])
    assert.deepEqual(cut.reduce(add, empty), whole);
  // `join` keeps it for the parts this library names.
  const told = append<TextPart | ReasoningPart | ToolInputPart>;
  const none: Reply<TextPart | ReasoningPart | ToolInputPart> = [];
  const thinks = (t: string): ReasoningPart => ({ type: "reasoning", text: t });
  for (const piece of [textPart, thinks, (t: string) => writes("1", "a", t)])
    assert.deepEqual(
      [piece("ab"), piece("cd")].reduce(told, none),
      [piece("abcd")].reduce(told, none),
    );
});

test("a rule is given the whole turn, so a piece may join a part that is not the last", () => {
  // Two calls written at once: each piece joins the input of its own call, wherever that is.
  type Out = TextPart | ToolInputPart | ToolCall;
  const byCall: Join<Out> = (parts, part) => {
    if (!isToolInput(part)) return join(parts, part);
    const at = parts.findIndex((had) => isToolInput(had) && had.id === part.id);
    return at < 0
      ? [...parts, part]
      : parts.map((had, i) =>
          i === at && isToolInput(had)
            ? { ...had, text: had.text + part.text }
            : had,
        );
  };
  const empty: Reply<Out> = [];
  const pieces = [
    writes("1", "a", '{"x":'),
    writes("2", "b", '{"y":'),
    writes("1", "a", "1}"),
    writes("2", "b", "2}"),
  ];
  assert.deepEqual(pieces.reduce(appendWith(byCall), empty), [
    {
      from: "model",
      content: [writes("1", "a", '{"x":1}'), writes("2", "b", '{"y":2}')],
    },
  ]);
  // By `join` a piece joins only the part directly before it.
  assert.deepEqual(pieces.reduce(append<Out>, empty), [
    { from: "model", content: pieces },
  ]);
});

test("appendWith() takes every part of a turn through the rule, the first one too, and nothing else", () => {
  const seen: [readonly Part[], Part][] = [];
  const watched: Join<TextPart> = (parts, part) => {
    seen.push([parts, part]);
    return join(parts, part);
  };
  const empty: Reply<TextPart> = [];
  const reply = [textPart("a"), textPart("b"), stop, answer, textPart("c"), stop].reduce(
    appendWith(watched),
    empty,
  );
  // Neither an End nor a tool result is the rule's to join, and each turn starts from no parts.
  assert.deepEqual(seen, [
    [[], textPart("a")],
    [[textPart("a")], textPart("b")],
    [[], textPart("c")],
  ]);
  assert.deepEqual(reply, [
    { from: "model", content: [textPart("ab")], end: "stop" },
    { from: "tool", content: [answer] },
    { from: "model", content: [textPart("c")], end: "stop" },
  ]);
});

test("collectWith() throws, as collect() does, if the stream stops in the middle of a turn", async () => {
  await assert.rejects(
    collectWith(audioToo)(streamed(sound("AAAA"))),
    /without an end chunk/,
  );
  await assert.rejects(
    collectWith(audioToo)(streamed<Audio>()),
    /without an end chunk/,
  );
});

test("text() is the answer alone: reasoning is no part of it", async () => {
  const thinks: ReasoningPart = {
    type: "reasoning",
    text: "The sky, perhaps. ",
  };
  assert.equal(await text(played(thinks, textPart("Blue."), stop)), "Blue.");
});

test("collect() keeps a provider's native parts typed and records why each turn ended", async () => {
  type Chart = NativePart<"charts", { points: number[] }>;
  const chart: Chart = {
    type: "native",
    provider: "charts",
    value: { points: [1, 2] },
  };
  const [turn] = await collect(
    scripted<TextPart | Chart>([textPart("a"), textPart("b"), chart, cut])({
      messages: [],
    }),
  );
  assert.deepEqual(turn, {
    from: "model",
    content: [textPart("ab"), chart],
    end: "length",
  });
  const points = turn!.content.flatMap((part) =>
    part.type === "native" ? part.value.points : [],
  );
  assert.deepEqual(points, [1, 2]);
});

test("a stream that stops mid-turn, or says nothing at all, is a provider bug", async () => {
  await assert.rejects(
    collect(scripted([textPart("oops")])({ messages: [] })),
    /without an end/,
  );
  await assert.rejects(
    collect(scripted([])({ messages: [] })),
    /without an end/,
  );
});

test("text() throws on a truncated answer", async () => {
  await assert.rejects(
    text(scripted([textPart("half"), cut])({ messages: [] })),
    /length/,
  );
});

test("pendingToolCalls() is the calls in a final, finished model turn, and nothing else", () => {
  const asked: ModelMessage<TextPart | ToolCall> = {
    from: "model",
    content: [textPart("hm"), toronto],
    end: "stop",
  };
  assert.deepEqual(pendingToolCalls([asked]), [toronto]);
  assert.deepEqual(pendingToolCalls([{ ...asked, end: "length" }]), []);
  assert.deepEqual(
    pendingToolCalls([{ from: "model", content: [toronto] }]),
    [],
  );
  assert.deepEqual(
    pendingToolCalls([asked, { from: "tool", content: [answer] }]),
    [],
  );
  assert.deepEqual(pendingToolCalls([]), []);
});

test("pendingToolCalls() leaves out a call that has its result in the tool message directly after the turn", () => {
  const paris = call("2", "get_weather", { city: "Paris" });
  const lima = call("3", "get_weather", { city: "Lima" });
  const asked: ModelMessage<TextPart | ToolCall> = {
    from: "model",
    content: [toronto, textPart("and"), paris, lima],
    end: "stop",
  };
  const given = (...calls: ToolCall[]): ToolMessage => ({
    from: "tool",
    content: calls.map((c) => toolResult(c, [textPart("18C")])),
  });
  // Some answered: the rest, in the order they were called.
  assert.deepEqual(pendingToolCalls([asked, given(paris)]), [toronto, lima]);
  assert.deepEqual(pendingToolCalls([asked, given(lima, toronto)]), [paris]);
  // None answered, and all answered.
  assert.deepEqual(pendingToolCalls([asked, given()]), [toronto, paris, lima]);
  assert.deepEqual(pendingToolCalls([asked, given(toronto, paris, lima)]), []);
  // An error result is a result, and one for some other call answers nothing.
  assert.deepEqual(
    pendingToolCalls([
      asked,
      { from: "tool", content: [toolFailure(toronto, new Error("down"))] },
    ]),
    [paris, lima],
  );
  assert.deepEqual(pendingToolCalls([asked, given(call("9", "other"))]), [
    toronto,
    paris,
    lima,
  ]);
  // Only a finished turn is waiting on anything, with results after it or without.
  for (const end of ["length", "pause", "refusal", "unknown"] as const)
    assert.deepEqual(pendingToolCalls([{ ...asked, end }, given(paris)]), []);
  assert.deepEqual(
    pendingToolCalls([{ from: "model", content: [toronto] }, given()]),
    [],
  );
  // A result counts only directly after the turn, where a provider looks for it.
  assert.deepEqual(pendingToolCalls([asked, given(paris), given(lima)]), []);
  assert.deepEqual(pendingToolCalls([user(textPart("hi")), given(toronto)]), []);
  assert.deepEqual(pendingToolCalls([given(toronto)]), []);
});

test("pendingToolCalls(): answer what is waiting and nothing is; it is what answerToolCalls() would fill in", () => {
  const calls = [toronto, call("2", "get_weather"), call("3", "get_weather")];
  const asked: ModelMessage<ToolCall> = {
    from: "model",
    content: calls,
    end: "stop",
  };
  const missing = (c: ToolCall) => toolResult(c, [textPart("never answered")]);
  // Every way of having answered some of the three calls already.
  for (let some = 0; some < 2 ** calls.length; some++) {
    const done = calls
      .filter((_, i) => some & (1 << i))
      .map((c) => toolResult(c, [textPart("18C")]));
    const histories: Message<TextPart, ToolCall>[][] = [
      [user(textPart("go")), asked, { from: "tool", content: done }],
      ...(done.length === 0 ? [[user(textPart("go")), asked]] : []),
    ];
    for (const history of histories) {
      const waiting = pendingToolCalls(history);
      assert.deepEqual(
        waiting.map((c) => c.id),
        calls.map((c) => c.id).filter((id) => !done.some((r) => r.id === id)),
      );
      // The results go beside those already there, and then nothing is waiting.
      const results = [...done, ...waiting.map((c) => toolResult(c, [textPart("20C")]))];
      const answered = [
        user(textPart("go")),
        asked,
        { from: "tool" as const, content: results },
      ];
      assert.deepEqual(pendingToolCalls(answered), []);
      // Adding each result with append() is that history, when there is a result to add.
      if (waiting.length > 0)
        assert.deepEqual(
          waiting.map((c) => toolResult(c, [textPart("20C")])).reduce(append, history),
          answered,
        );
      assert.equal(answerToolCalls(answered, missing), answered);
      // What a provider would make up on the way out is a result for each of the same calls.
      const filled = answerToolCalls(history, missing).at(-1);
      assert.deepEqual(
        filled?.from === "tool" ? filled.content : [],
        waiting.length > 0 || done.length > 0
          ? [...done, ...waiting.map(missing)]
          : [],
      );
    }
  }
});

test("a hand-written loop decides what happens to each call", async () => {
  const provider = scripted<TextPart | ToolCall>(
    [
      call("1", "delete_files"),
      call("2", "get_weather", { city: "Toronto" }),
      stop,
    ],
    [textPart("Done."), stop],
  );
  const messages: Message<TextPart, TextPart | ToolCall>[] = [user(textPart("go"))];
  for (;;) {
    messages.push(...(await collect(provider({ messages, tools: [weather] }))));
    const last = messages.at(-1);
    if (last?.from === "model" && last.end === "pause") continue;
    const calls = pendingToolCalls(messages);
    if (calls.length === 0) break;
    const results: ToolResult[] = [];
    for (const c of calls)
      results.push(
        c.name === "delete_files"
          ? toolResult(c, [textPart("Denied.")], { error: true })
          : await respond(c),
      );
    messages.push({ from: "tool", content: results });
  }
  assert.deepEqual(
    messages.map((m) => m.from),
    ["user", "model", "tool", "model"],
  );
  assert.deepEqual(messages[2]!.content, [
    { type: "tool_result", id: "1", content: [textPart("Denied.")], error: true },
    { type: "tool_result", id: "2", content: [textPart("18C in Toronto")] },
  ]);
});

// A second tool, so that there is a table to keep.
const forecast = {
  name: "get_forecast",
  description: "The forecast for a city, so many days ahead.",
  schema: {
    type: "object",
    properties: { city: { type: "string" }, days: { type: "integer" } },
    required: ["city", "days"],
  },
} as const;

test("Runs: what each tool does is a table kept apart from the tools, and a call finds its function by name", async () => {
  const tools = [weather, forecast];
  const runs: Runs<typeof tools> = {
    get_weather: async ({ city }) => [textPart(`18C in ${city}`)],
    get_forecast: async ({ city, days }) => [
      textPart(`Rain in ${city} in ${days} days`),
    ],
  };
  // The caller's own: the function for a call, given the call's input once it is checked.
  const run = (c: ToolCall) => {
    const tool = tools.find((known) => known.name === c.name);
    if (!tool) throw new Error(`unknown tool: ${c.name}`);
    // The one line taken on trust: the tool and the function found by one name belong together.
    const does = runs[tool.name] as (input: unknown) => Promise<Output>;
    return does(parse(tool.schema, c.input));
  };
  const respond = async (c: ToolCall): Promise<ToolResult> => {
    try {
      return toolResult(c, await run(c));
    } catch (error) {
      return toolFailure(c, error);
    }
  };
  const provider = scripted<TextPart | ToolCall>(
    [
      toronto,
      call("2", "get_forecast", { city: "Toronto", days: 2 }),
      call("3", "get_forecast", { city: "Toronto" }),
      call("4", "delete_files"),
      stop,
    ],
    [textPart("Done."), stop],
  );
  const messages: AnyMessage[] = [user(textPart("go"))];
  for (;;) {
    messages.push(...(await collect(provider({ messages, tools }))));
    const calls = pendingToolCalls(messages);
    if (calls.length === 0) break;
    messages.push({
      from: "tool",
      content: await Promise.all(calls.map(respond)),
    });
  }
  assert.deepEqual(messages[2]!.content, [
    { type: "tool_result", id: "1", content: [textPart("18C in Toronto")] },
    {
      type: "tool_result",
      id: "2",
      content: [textPart("Rain in Toronto in 2 days")],
    },
    // Bad input and a tool that is not there are errors the model reads, as with a switch.
    { type: "tool_result", id: "3", content: [textPart("days is missing")], error: true },
    {
      type: "tool_result",
      id: "4",
      content: [textPart("unknown tool: delete_files")],
      error: true,
    },
  ]);
  // The model is told the tools and nothing of the table: a tool is still plain data.
  assert.deepEqual(provider.seen[0]!.tools, [weather, forecast]);
  assert.equal(JSON.stringify(tools).includes("18C"), false);
});

test("a loop is the same call again with a longer history", async () => {
  const provider = scripted<TextPart | ToolCall>(
    [textPart("Checking."), toronto, stop],
    [textPart("It is 18C."), stop],
    [textPart("Colder."), stop],
  );
  const messages: AnyMessage[] = [user(textPart("weather?"))];
  await loop(provider, messages, [weather]);
  assert.deepEqual(messages.slice(1), [
    { from: "model", content: [textPart("Checking."), toronto], end: "stop" },
    { from: "tool", content: [answer] },
    { from: "model", content: [textPart("It is 18C.")], end: "stop" },
  ]);
  // Each request is the one before it with more messages, and nothing else differs.
  assert.deepEqual(provider.seen, [
    { messages: messages.slice(0, 1), tools: [weather] },
    { messages: messages.slice(0, 3), tools: [weather] },
  ]);
  // The history is the conversation: add to it and call again.
  messages.push(user(textPart("and tomorrow?")));
  assert.equal(await text(provider({ messages })), "Colder.");
  const sent = provider.seen[2]!.messages;
  assert.deepEqual(
    sent.map((m) => m.from),
    ["user", "model", "tool", "model", "user"],
  );
  for (const m of sent)
    assert.equal(
      m.content.some((part) => part.type === "tool_result"),
      m.from === "tool",
    );
});

test("text() of several turns is the final answer only, and tool results are not an answer", async () => {
  assert.equal(
    await text(
      played(textPart("Checking."), toronto, stop, answer, textPart("It is 18C."), stop),
    ),
    "It is 18C.",
  );
  await assert.rejects(text(played(toronto, stop, answer)), /no final answer/);
});

test("text() throws when the final turn leaves pending tool calls", async () => {
  const ask = call("2", "ask_a_person", {});
  // A turn with only a tool call is not an empty answer.
  await assert.rejects(
    text(played(toronto, stop)),
    /no final answer: pending tool calls \(get_weather\)/,
  );
  // Preamble text before a tool call is not a final answer either.
  await assert.rejects(
    text(played(textPart("Let me check."), toronto, stop)),
    /no final answer: pending tool calls \(get_weather\)/,
  );
  // Multiple pending tool calls in one turn are listed in order.
  await assert.rejects(
    text(played(toronto, ask, stop)),
    /no final answer: pending tool calls \(get_weather, ask_a_person\)/,
  );
  // A multi-turn stream whose earlier call was answered still rejects if the final turn leaves a new call pending.
  await assert.rejects(
    text(played(toronto, stop, answer, textPart("One more thing."), ask, stop)),
    /no final answer: pending tool calls \(ask_a_person\)/,
  );
  // Direct model call returning a tool call rejects through text().
  const provider = scripted<TextPart | ToolCall>([
    textPart("Checking."),
    toronto,
    stop,
  ]);
  await assert.rejects(
    text(provider({ messages: [user(textPart("Weather?"))], tools: [weather] })),
    /no final answer: pending tool calls \(get_weather\)/,
  );
});

test("toolFailure() is what the model reads: the thrower's own words, with nothing put before them", () => {
  const said = (error: unknown) => toolFailure(toronto, error);
  const reads = (words: string): ToolResult => ({
    type: "tool_result",
    id: "1",
    content: [textPart(words)],
    error: true,
  });
  assert.deepEqual(said(new Error("no such city")), reads("no such city"));
  assert.deepEqual(
    said(new TypeError("x is undefined")),
    reads("x is undefined"),
  );
  assert.deepEqual(said("thrown as a string"), reads("thrown as a string"));
  // Anything with a message will do; it need not be an Error from here.
  assert.deepEqual(
    said({ message: "from elsewhere" }),
    reads("from elsewhere"),
  );
  // With no words of its own, an error goes by its name: a result is never empty.
  assert.deepEqual(said(new RangeError()), reads("RangeError"));
});

test("a call's result is the caller's to make: a failure can be seen before the model reads it, and a mistake in the code can stop the loop", async () => {
  const does: Record<string, (c: ToolCall) => string> = {
    get_weather: run,
    flaky: () => {
      throw new Error("no such city");
    },
    broken: (c) =>
      (c.input as { city: { name: string } }).city.name.toUpperCase(),
  };
  const seen: unknown[] = [];
  const watched = async (c: ToolCall) => {
    try {
      return toolResult(c, [textPart(does[c.name]!(c))]);
    } catch (error) {
      seen.push(error);
      if (error instanceof TypeError) throw error;
      return toolFailure(c, error);
    }
  };
  assert.deepEqual(await watched(toronto), answer);
  assert.deepEqual(await watched(call("2", "flaky")), {
    type: "tool_result",
    id: "2",
    content: [textPart("no such city")],
    error: true,
  });
  await assert.rejects(
    watched(call("3", "broken", { city: "Toronto" })),
    TypeError,
  );
  assert.equal(seen.length, 2);
});

test("parse() reads a call's input: what fits comes back as it was, and what does not is named", async () => {
  assert.equal(parse(weather.schema, toronto.input), toronto.input);
  const wrong = call("2", "get_weather", { city: 42 });
  assert.throws(
    () => parse(weather.schema, wrong.input),
    /^Error: city must be a string$/,
  );
  // Thrown where a result is made, that is what the model reads, and it can correct the call.
  assert.deepEqual(await respond(wrong), {
    type: "tool_result",
    id: "2",
    content: [textPart("city must be a string")],
    error: true,
  });
});

test("parse(): the model is told everything wrong with a value at once, and where", () => {
  const schema = {
    type: "object",
    properties: {
      query: {
        type: "string",
        minLength: 2,
        maxLength: 5,
        description: "What to look for.",
      },
      limit: { type: "integer", minimum: 1, maximum: 10, default: 5 },
      sort: { enum: ["recent", "relevant"] },
      exact: { const: true },
      sites: {
        type: "array",
        items: { type: "string" },
        minItems: 1,
        maxItems: 2,
      },
      region: { anyOf: [{ type: "string" }, { type: "null" }] },
      where: {
        type: "object",
        properties: { lat: { type: "number" } },
        required: ["lat"],
      },
    },
    required: ["query", "region"],
    additionalProperties: false,
  };
  const fine = {
    query: "cats",
    region: null,
    limit: 3,
    sort: "recent",
    exact: true,
    sites: ["a.com"],
    where: { lat: 43.7 },
  };
  assert.equal(refused(schema, fine), undefined);
  assert.equal(
    refused(schema, { query: "cats", region: "ca" }),
    undefined,
  );

  assert.equal(refused(schema, "cats"), "value must be an object");
  assert.equal(
    refused(schema, {}),
    "query is missing; region is missing",
  );
  const wrong = {
    query: "c",
    limit: 2.5,
    sort: "old",
    exact: false,
    sites: [],
    region: 7,
    where: { lat: "north" },
    colour: "red",
  };
  assert.equal(
    refused(schema, wrong),
    [
      "query must be 2 or more characters long",
      "limit must be an integer",
      'sort must be "recent" or "relevant"',
      "exact must be true",
      "sites must have 1 or more items",
      "region must be a string, or region must be null",
      "where.lat must be a number",
      "colour is not expected",
    ].join("; "),
  );
  const over = {
    ...fine,
    query: "kittens",
    limit: 11,
    sites: ["a.com", 7, "c.com"],
    where: {},
  };
  assert.equal(
    refused(schema, over),
    [
      "query must be 5 or fewer characters long",
      "limit must be 10 or less",
      "sites[1] must be a string",
      "sites must have 2 or fewer items",
      "where.lat is missing",
    ].join("; "),
  );
  assert.equal(
    refused(schema, { ...fine, limit: 0 }),
    "limit must be 1 or more",
  );
});

test("parse(): a keyword constrains only the kind of value it is about, and length is counted in characters", () => {
  assert.equal(
    refused({ minLength: 2, required: ["a"], minItems: 1 }, 5),
    undefined,
  );
  assert.equal(
    refused({ type: "array" }, { length: 0 }),
    "value must be an array",
  );
  assert.equal(
    refused({ type: "number" }, NaN),
    "value must be a number",
  );
  assert.equal(
    refused({ type: "array", items: { type: "integer" } }, [1, "2"]),
    "value[1] must be an integer",
  );
  // One emoji is one character, though it is two UTF-16 units.
  assert.equal(
    refused({ type: "string", maxLength: 1 }, "😀"),
    undefined,
  );
  // With nothing said about other properties, they are let through.
  assert.equal(
    refused({ type: "object", properties: {} }, { anything: 1 }),
    undefined,
  );
});

test("parse(): a schema that says something unenforced is refused, whatever the value", () => {
  const make = (schema: object) => () => parse(schema, toronto.input);
  assert.throws(
    make({ type: "string", pattern: "^a" }),
    /"pattern" is not one this enforces/,
  );
  assert.throws(
    make({
      type: "object",
      properties: { when: { type: "string", format: "date" } },
    }),
    /"format"/,
  );
  assert.throws(
    make({ type: "array", items: { anyOf: [{ not: {} }] } }),
    /"not"/,
  );
  assert.throws(
    make({ type: ["string", "null"] }),
    /"type" must be one of string, number/,
  );
  assert.throws(
    make({ type: "object", additionalProperties: { type: "string" } }),
    /"additionalProperties" must be true or false/,
  );
  assert.throws(make({ enum: [{ a: 1 }] }), /"enum" must be a list of strings/);
  assert.throws(
    make({ type: "string", maxLength: "5" }),
    /"maxLength" must be a number/,
  );
  assert.throws(
    make({ type: "array", items: true }),
    /a schema must be an object/,
  );
  // What is only for the reader asserts nothing, so it is let through.
  assert.doesNotThrow(
    make({
      $schema: "https://json-schema.org/draft/2020-12/schema",
      title: "T",
      description: "d",
      default: 1,
      examples: [1],
      $comment: "c",
    }),
  );
});

test("usage: each turn records what it cost, and totalUsage() adds a history up", async () => {
  const cost = (input: number, output: number, cacheRead?: number): End => ({
    type: "end",
    reason: "stop",
    usage: { input, output, ...(cacheRead && { cacheRead }) },
  });
  const reply = await collect(
    played(toronto, cost(100, 10, 80), answer, textPart("It is 18C."), cost(130, 6)),
  );
  assert.deepEqual(reply[0], {
    from: "model",
    content: [toronto],
    end: "stop",
    usage: { input: 100, output: 10, cacheRead: 80 },
  });
  assert.deepEqual(reply[2], {
    from: "model",
    content: [textPart("It is 18C.")],
    end: "stop",
    usage: { input: 130, output: 6 },
  });
  assert.deepEqual(totalUsage(reply), {
    input: 230,
    output: 16,
    cacheRead: 80,
    cacheWrite: 0,
    reasoning: 0,
  });
  // Turns that report nothing, and messages that are not turns, count as nothing.
  assert.deepEqual(
    totalUsage([user(textPart("hi")), { from: "model", content: [], end: "stop" }]),
    { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 },
  );
});

test("usage: reasoning is the part of the output spent reasoning, counted where a turn reports it", async () => {
  const thought = (output: number, reasoning?: number): End => ({
    type: "end",
    reason: "stop",
    usage: { input: 10, output, ...(reasoning !== undefined && { reasoning }) },
  });
  // Three turns: one that reasoned, one that says it did not, one that does not say.
  const reply = await collect(
    played(textPart("a"), thought(50, 40), textPart("b"), thought(7, 0), textPart("c"), thought(9)),
  );
  assert.deepEqual(
    reply.map((turn) => turn.from === "model" && turn.usage),
    [
      { input: 10, output: 50, reasoning: 40 },
      { input: 10, output: 7, reasoning: 0 },
      { input: 10, output: 9 },
    ],
  );
  // It is within the output, never beside it: the total written is `output` alone.
  assert.deepEqual(totalUsage(reply), {
    input: 30,
    output: 66,
    cacheRead: 0,
    cacheWrite: 0,
    reasoning: 40,
  });
});

test("a paused turn is not an answer: text() throws, and no tools run", async () => {
  const paused: End = { type: "end", reason: "pause" };
  await assert.rejects(
    text(scripted([textPart("so far"), paused])({ messages: [] })),
    /pause/,
  );
  await assert.rejects(
    text(
      scripted([textPart("?"), { type: "end", reason: "unknown" }])({
        messages: [],
      }),
    ),
    /unknown/,
  );
  assert.deepEqual(
    pendingToolCalls([{ from: "model", content: [toronto], end: "pause" }]),
    [],
  );
});

test("a paused turn goes back as it is, so the model can finish it", async () => {
  const paused: End = { type: "end", reason: "pause" };
  const provider = scripted<TextPart | ToolCall>(
    [textPart("Searching. "), paused],
    [textPart("Found it."), stop],
  );
  const messages: AnyMessage[] = [user(textPart("find it"))];
  await loop(provider, messages, [weather]);
  // No tool message was invented: the paused turn itself is what went back.
  assert.deepEqual(provider.seen[1]!.messages, [
    user(textPart("find it")),
    { from: "model", content: [textPart("Searching. ")], end: "pause" },
  ]);
  assert.deepEqual(
    messages.map((m) => [m.from, m.from === "model" && m.end]),
    [
      ["user", false],
      ["model", "pause"],
      ["model", "stop"],
    ],
  );
  // The paused turn and its continuation read as one answer.
  assert.equal(
    await text(played(textPart("Searching. "), paused, textPart("Found it."), stop)),
    "Searching. Found it.",
  );
});

test("the README's ending reads an answer that was written across a pause", async () => {
  const paused: End = { type: "end", reason: "pause" };
  const provider = scripted<TextPart | ToolCall>(
    [call("1", "get_weather", { city: "Toronto" }), stop],
    [textPart("It is "), paused],
    [textPart("18C "), paused],
    [textPart("in Toronto."), stop],
  );
  const messages: AnyMessage[] = [user(textPart("Hello.")), { from: "model", content: [textPart("Hi.")], end: "stop" }, user(textPart("How warm is it?"))];
  await loop(provider, messages, [weather]);
  // The ending of the README's loop, as it is written there.
  const final = messages.at(-1);
  if (final?.from !== "model" || final.end !== "stop") throw new Error("the run did not end on an answer");
  const answered = messages.slice(messages.findLastIndex((message) => message.from !== "model") + 1);
  const said = answered.flatMap((turn) => (turn.from === "model" ? turn.content.filter(isText) : [])).map((part) => part.text).join("");
  // Neither the turn before the tools ran nor the earlier answer is part of it.
  assert.equal(said, "It is 18C in Toronto.");
  // It is what `text` makes of the same turns.
  assert.equal(await text(played(textPart("It is "), paused, textPart("18C "), paused, textPart("in Toronto."), stop)), said);
});

test("a step written against text alone accepts any richer provider", async () => {
  const summarise =
    (provider: Provider<UserMessage<TextPart>, Part>) => (doc: string) =>
      text(provider({ messages: [user(textPart(`Summarise: ${doc}`))] }));
  const rich: Provider<
    Message<TextPart, TextPart | ToolCall>,
    TextPart | ToolCall
  > = scripted([textPart("short"), stop]);
  assert.equal(await summarise(rich)("long text"), "short");
});

test("a request carries its provider's settings as they are: through a wrapper, and as plain JSON", async () => {
  const provider = scripted([textPart("ok"), stop]);
  // A wrapper for any provider: it changes one field and passes the rest on.
  const brief =
    <In extends AnyMessage, Out extends Part>(
      inner: Provider<In, Out>,
    ): Provider<In, Out> =>
    (request) =>
      inner({ ...request, system: [textPart("Be brief.")] });
  const request: Request<AnyMessage> = {
    messages: [user(textPart("hi"))],
    // Whatever the provider it is given to takes. The library says nothing of what is in it.
    settings: { effort: "low", seed: 7 },
  };
  await collect(brief(provider)(request));
  assert.deepEqual(provider.seen[0]!.system, [textPart("Be brief.")]);
  assert.deepEqual(provider.seen[0]!.settings, request.settings);
  assert.deepEqual(JSON.parse(JSON.stringify(request)), request);
});

// A provider that only takes ids of exactly nine letters and digits.
const nine = (id: string) => /^[a-zA-Z0-9]{9}$/.test(id);
const freshNine = (n: number) => `fitted${String(n).padStart(3, "0")}`;
const asked = (...ids: string[]): PortableMessage => ({
  from: "model",
  content: ids.map((id) => call(id, "t")),
  end: "stop",
});
const told = (...ids: string[]): PortableMessage => ({
  from: "tool",
  content: ids.map((id) => ({ type: "tool_result", id, content: [textPart("ok")] })),
});
const ids = (messages: readonly PortableMessage[]) =>
  messages.map((m) =>
    m.content.flatMap((part) =>
      part.type === "tool_call" || part.type === "tool_result" ? [part.id] : [],
    ),
  );

test("fitToolIds() renames an unacceptable id the same way in the call and its result", () => {
  const history = [
    user(textPart("go")),
    asked("toolu_01ABCDEFGH", "abcdefghi"),
    told("toolu_01ABCDEFGH", "abcdefghi"),
    user(textPart("more")),
  ];
  const before = structuredClone(history);
  const fitted = fitToolIds(history, nine, freshNine);
  assert.deepEqual(ids(fitted), [
    [],
    ["fitted000", "abcdefghi"],
    ["fitted000", "abcdefghi"],
    [],
  ]);
  // Everything that did not need changing is the same object, and the history is untouched.
  assert.equal(fitted[0], history[0]);
  assert.equal(fitted[3], history[3]);
  assert.equal(fitted[1]!.content[1], history[1]!.content[1]);
  assert.deepEqual(history, before);
});

test("fitToolIds() returns the very same history when every id already fits", () => {
  const history = [user(textPart("go")), asked("abcdefghi"), told("abcdefghi")];
  assert.equal(fitToolIds(history, nine, freshNine), history);
});

test("fitToolIds() never hands out an id that is already in use", () => {
  // "fitted000" is a real id here, so the first replacement must skip it.
  const early = [asked("fitted000", "bad id 1"), told("fitted000", "bad id 1")];
  assert.deepEqual(ids(fitToolIds(early, nine, freshNine))[0], [
    "fitted000",
    "fitted001",
  ]);
  // Here the replacement comes first; the real "fitted000" arrives later and is the one that moves.
  const late = [
    asked("bad id 1"),
    told("bad id 1"),
    asked("fitted000"),
    told("fitted000"),
  ];
  assert.deepEqual(ids(fitToolIds(late, nine, freshNine)), [
    ["fitted000"],
    ["fitted000"],
    ["fitted001"],
    ["fitted001"],
  ]);
});

test("fitToolIds() gives a history the same ids however much is added after it", () => {
  const start = [
    asked("bad id 1", "abcdefghi"),
    told("bad id 1", "abcdefghi"),
    asked("bad id 2"),
    told("bad id 2"),
  ];
  const longer = [
    ...start,
    asked("fitted001", "bad id 3"),
    told("fitted001", "bad id 3"),
  ];
  assert.deepEqual(
    fitToolIds(longer, nine, freshNine).slice(0, start.length),
    fitToolIds(start, nine, freshNine),
  );
});

test("fitToolIds() fails instead of hanging when fresh() cannot produce a usable id", () => {
  const history = [asked("bad id 1", "bad id 2")];
  assert.throws(
    () => fitToolIds(history, nine, () => "still bad"),
    /distinct ids that fit/,
  );
  assert.throws(
    () => fitToolIds(history, nine, () => "sameagain"),
    /distinct ids that fit/,
  );
});

const unrun = (c: ToolCall) =>
  toolResult(c, [textPart("Not run.")], { error: true });
const refusal = (id: string): ToolResult => ({
  type: "tool_result",
  id,
  content: [textPart("Not run.")],
  error: true,
});

test("answerToolCalls() gives a call with no result one, directly after its turn", () => {
  const history = [
    user(textPart("go")),
    asked("a", "b"),
    user(textPart("never mind")),
    asked("c"),
    told("c"),
  ];
  const before = structuredClone(history);
  const put = answerToolCalls(history, unrun);
  assert.deepEqual(put, [
    history[0],
    history[1],
    { from: "tool", content: [refusal("a"), refusal("b")] },
    history[2],
    history[3],
    history[4],
  ]);
  // Everything that was there is the same object, and the history is untouched.
  for (const m of history) assert.ok(put.includes(m));
  assert.deepEqual(history, before);
});

test("answerToolCalls() adds what is missing to the results already there, and answers a final turn too", () => {
  const cutOff: PortableMessage = {
    from: "model",
    content: [textPart("Checking."), call("d", "t"), call("e", "t")],
    end: "length",
  };
  const put = answerToolCalls([asked("a", "b", "c"), told("b"), cutOff], unrun);
  assert.deepEqual(put[1], {
    from: "tool",
    content: [told("b").content[0], refusal("a"), refusal("c")],
  });
  assert.deepEqual(put[3], {
    from: "tool",
    content: [refusal("d"), refusal("e")],
  });
  assert.equal(put.length, 4);
});

test("answerToolCalls() returns the very same history when every call is answered, so doing it twice changes nothing", () => {
  const whole = [
    user(textPart("go")),
    asked("a"),
    told("a"),
    { from: "model", content: [textPart("Done.")], end: "stop" } as PortableMessage,
  ];
  assert.equal(answerToolCalls(whole, unrun), whole);
  assert.equal(answerToolCalls([], unrun).length, 0);
  const put = answerToolCalls(
    [user(textPart("go")), asked("a", "b"), told("a"), asked("c")],
    unrun,
  );
  assert.equal(answerToolCalls(put, unrun), put);
  // Results that answer no call of the turn before them are left as they are.
  const stray = [user(textPart("go")), told("x")];
  assert.equal(answerToolCalls(stray, unrun), stray);
});

// The shape of an answer: a field that may be missing is required and either itself or null.
const triage = {
  schema: {
    type: "object",
    properties: {
      category: { enum: ["billing", "bug", "other"] },
      urgent: { type: "boolean" },
      orderId: { anyOf: [{ type: "string" }, { type: "null" }] },
    },
    required: ["category", "urgent", "orderId"],
    additionalProperties: false,
  },
} as const;
// An answer arrives as text: JSON.parse reads it, and parse() checks what was read.
const ticketOf = (answer: string) => parse(triage.schema, JSON.parse(answer));
const threw = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  return undefined;
};

test("a shape is plain data on the request, and the answer is text for JSON.parse and parse() to read", async () => {
  const written = '{"category":"bug","urgent":true,"orderId":null}';
  const provider = scripted<TextPart>([
    textPart(written.slice(0, 9)),
    textPart(written.slice(9)),
    stop,
  ]);
  const ticket = ticketOf(
    await text(provider({ messages: [user(textPart("It crashes."))], shape: triage })),
  );
  assert.deepEqual(ticket, { category: "bug", urgent: true, orderId: null });
  // A provider that knows nothing of shapes was simply handed one more field.
  assert.equal(provider.seen[0]!.shape, triage);
  // A request needs nothing but the schema.
  const schema = { type: "string" };
  assert.equal(
    await text(
      scripted([textPart('"hi"'), stop])({ messages: [], shape: { schema } }),
    ),
    '"hi"',
  );
  // The answer is ordinary text in the history, so a stored one reads the same way.
  const [turn] = JSON.parse(
    JSON.stringify(
      await collect(scripted([textPart(written), stop])({ messages: [] })),
    ),
  );
  assert.deepEqual(ticketOf(turn.content[0].text), ticket);
});

test("parse() throws unless an answer fits, naming everything wrong; text that is not JSON never gets that far", () => {
  // That is JSON.parse's to say, in its own words.
  assert.throws(() => ticketOf("Sure! Here is the ticket."), SyntaxError);
  assert.throws(() => ticketOf('{"category":"bug","urg'), SyntaxError);
  assert.equal(
    threw(() => ticketOf('"bug"')),
    "value must be an object",
  );
  assert.equal(
    threw(() =>
      ticketOf('{"category":"Bug","urgent":"yes","note":"x","orderId":7}'),
    ),
    [
      'category must be "billing" or "bug" or "other"',
      "urgent must be a boolean",
      "orderId must be a string, or orderId must be null",
      "note is not expected",
    ].join("; "),
  );
  assert.equal(
    threw(() => ticketOf('{"category":"bug","urgent":true}')),
    "orderId is missing",
  );
  const counts = { type: "array", items: { type: "integer" } };
  assert.equal(
    threw(() => parse(counts, [1, 2.5])),
    "value[1] must be an integer",
  );
});

test("parse() is exact about null: where the schema does not accept one, it is wrong", () => {
  const loose = (answer: string) =>
    parse(
      { type: "object", properties: { note: { type: "string" } } },
      JSON.parse(answer),
    );
  assert.deepEqual(loose("{}"), {});
  assert.deepEqual(loose('{"note":"x"}'), { note: "x" });
  // Left out is not the same as null: an optional property is either absent or what its schema says.
  assert.equal(
    threw(() => loose('{"note":null}')),
    "note must be a string",
  );
});

test("a schema that says something unenforced is a schema error, whatever was to be read against it", () => {
  const thrown = (run: () => unknown): unknown => {
    try {
      run();
    } catch (error) {
      return error;
    }
    return undefined;
  };
  const pattern = { type: "string", pattern: "^a" };
  // Whether or not the value fits what the schema does enforce: the schema is what is wrong.
  const fits = thrown(() => parse(pattern, "abc"));
  const fitsNot = thrown(() => parse(pattern, toronto.input));
  for (const error of [fits, fitsNot]) {
    assert.equal(isSchemaError(error), true);
    assert.match(String(error), /"pattern" is not one this enforces/);
  }
  assert.equal(
    isSchemaError(
      thrown(() => parse({ type: ["string", "null"] }, "a")),
    ),
    true,
  );
  // What a model got wrong is not one, and neither is anything else that is thrown.
  assert.equal(isSchemaError(thrown(() => ticketOf("{}"))), false);
  assert.equal(isSchemaError(thrown(() => ticketOf("not JSON"))), false);
  assert.equal(
    isSchemaError(
      thrown(() => parse(weather.schema, { city: 42 })),
    ),
    false,
  );
  assert.equal(isSchemaError(new TypeError("x is undefined")), false);
  assert.equal(isSchemaError("SchemaError"), false);
  // It goes by its name: anything by that name will do, whoever threw it.
  assert.equal(isSchemaError({ name: "SchemaError", message: "x" }), true);
  // Where a result is made, it is let through and not told to the model.
  const strict = (c: ToolCall) => {
    try {
      return toolResult(c, [textPart(String(parse(pattern, c.input)))]);
    } catch (error) {
      if (isSchemaError(error)) throw error;
      return toolFailure(c, error);
    }
  };
  assert.throws(() => strict(toronto), /^SchemaError: schema: /);
});

// ── JSON that is still being written ────────────────────────────────────────

// Documents of every kind of value, written tight and written spaced out.
const documents = [
  {
    path: "notes/rain.txt",
    text: 'Soft rain.\n\t"Quoted" \\ and / and é and 😀.',
    lines: [1, -2.5, 3e21, 0, -0.0001],
    flags: { done: true, draft: false, owner: null },
    nested: [[], {}, [[1, "a"], { b: [null] }], ""],
  },
  ["a", ["b", ["c"]], { d: "e" }],
  "just a string",
  true,
  null,
  {},
  [],
].flatMap((value) => [JSON.stringify(value), JSON.stringify(value, null, 2)]);
// Whether `more` is `less` grown: strings longer, objects and arrays with more in them, all else the same.
const grown = (less: unknown, more: unknown): boolean => {
  if (less === undefined) return true;
  if (typeof less === "string")
    return typeof more === "string" && more.startsWith(less);
  if (Array.isArray(less))
    return (
      Array.isArray(more) &&
      less.length <= more.length &&
      less.every((item, i) => grown(item, more[i]))
    );
  if (typeof less === "object" && less !== null)
    return (
      typeof more === "object" &&
      more !== null &&
      !Array.isArray(more) &&
      Object.entries(less).every(
        ([key, held]) =>
          Object.hasOwn(more, key) &&
          grown(held, (more as Record<string, unknown>)[key]),
      )
    );
  return less === more;
};
const beginnings = (text: string) =>
  Array.from({ length: text.length + 1 }, (_, n) => text.slice(0, n));

test("partial() reads a whole document exactly as JSON.parse does", () => {
  for (const text of documents)
    assert.deepEqual(partial(text), JSON.parse(text));
  for (const text of [
    "0",
    "-0",
    "12",
    "-1.5e-3",
    "1E+2",
    " \n 7 \t",
    '"\\u00e9\\ud83d\\ude00\\/"',
    '{"a":1,"a":2,"b":3}',
    '{"__proto__":{"x":1}}',
  ])
    assert.deepEqual(partial(text), JSON.parse(text));
  // A property named __proto__ is a property, as JSON.parse makes it, and nothing more.
  const named = partial('{"__proto__":{"x":1}}') as Record<string, unknown>;
  assert.ok(Object.hasOwn(named, "__proto__"));
  assert.equal(Object.getPrototypeOf(named), Object.prototype);
  assert.ok(Object.is(partial("-0"), -0));
});

test("partial() reads every beginning of a document, and what it reads only grows", () => {
  for (const text of documents) {
    const read = beginnings(text).map(partial);
    read.forEach((value, n) => {
      if (n === 0) return;
      assert.ok(
        grown(read[n - 1], value),
        `${JSON.stringify(text.slice(0, n))} lost something the text before it held`,
      );
    });
    assert.deepEqual(read.at(-1), JSON.parse(text));
  }
});

test("partial(): a string is there as far as it is written, and anything else unfinished is left out", () => {
  // Nothing to read yet.
  assert.equal(partial(""), undefined);
  assert.equal(partial("  \n"), undefined);
  assert.deepEqual(partial("{"), {});
  assert.deepEqual(partial("["), []);
  // A string grows; an escape cut short says nothing until it is whole.
  assert.equal(partial('"'), "");
  assert.equal(partial('"Soft ra'), "Soft ra");
  assert.equal(partial('"a\\'), "a");
  assert.equal(partial('"a\\u00e'), "a");
  assert.equal(partial('"a\\u00e9'), "aé");
  assert.deepEqual(partial('{"text":"Soft ra'), { text: "Soft ra" });
  assert.deepEqual(partial('["a","b'), ["a", "b"]);
  // A property's name is not a property, and neither is a name with no value yet.
  assert.deepEqual(partial('{"pa'), {});
  assert.deepEqual(partial('{"path"'), {});
  assert.deepEqual(partial('{"path":'), {});
  assert.deepEqual(partial('{"a":1,"pa'), { a: 1 });
  // A number is whole once something follows it: until then it may gain digits.
  assert.deepEqual(partial('{"n":1'), {});
  assert.deepEqual(partial('{"n":10'), {});
  assert.deepEqual(partial('{"n":104,'), { n: 104 });
  assert.deepEqual(partial('{"n":104}'), { n: 104 });
  assert.deepEqual(partial("[1,2"), [1]);
  assert.deepEqual(partial("[1,2 "), [1, 2]);
  assert.deepEqual(partial("[-"), []);
  assert.deepEqual(partial("[1.5e"), []);
  // Half a word is no value.
  assert.deepEqual(partial('{"ok":tr'), {});
  assert.deepEqual(partial('{"ok":true'), { ok: true });
  assert.deepEqual(partial("[nul"), []);
  assert.deepEqual(partial("[null"), [null]);
  // A document that is a bare number is read as it stands, the one thing that does not only grow.
  assert.equal(partial("1"), 1);
  assert.equal(partial("12"), 12);
  assert.equal(partial("12."), undefined);
  assert.equal(partial("-"), undefined);
  assert.equal(partial("tru"), undefined);
});

test("partial() throws on text that no JSON document begins with, as JSON.parse does", () => {
  for (const text of [
    "x",
    "tx",
    "nul1",
    "01",
    "+1",
    "1.e5",
    "1.5.2",
    "[1,]",
    "[1 2",
    "[,",
    '{"a" 1',
    '{"a":1,}',
    "{,",
    "{a",
    '{"a":1}}',
    '{"a":1} x',
    '"a\\x"',
    '"a\\u00zz"',
    '"line\nbreak"',
    "[1]]",
    "undefined",
  ]) {
    assert.throws(() => partial(text), SyntaxError, text);
    assert.throws(() => JSON.parse(text), SyntaxError, text);
  }
  assert.throws(
    () => partial('{"a" 1'),
    /^SyntaxError: not the beginning of JSON: unexpected "1" at 5$/,
  );
});

test("partial() reads a tool call's input and a shaped answer while they are being written", async () => {
  // A call's input: the one growing part of a reply still arriving.
  const add = append<ToolInputPart | ToolCall>;
  const empty: Reply<ToolInputPart | ToolCall> = [];
  const seen = [
    writes("1", "get_weather", ""),
    writes("1", "get_weather", '{"city":"Tor'),
    writes("1", "get_weather", 'onto","days":'),
    writes("1", "get_weather", "3}"),
  ].map(
    (
      (reply) => (piece) =>
        (reply = add(reply, piece))
    )(empty),
  );
  assert.deepEqual(
    seen.map((reply) => {
      const part = reply[0]?.content.at(-1);
      return part && isToolInput(part) ? partial(part.text) : part;
    }),
    [undefined, { city: "Tor" }, { city: "Toronto" }, { city: "Toronto", days: 3 }],
  );

  // An answer asked for in a shape: text like any other, read as it grows.
  const pieces = ['{"category":"bil', 'ling","urgent":tr', 'ue,"orderId":null}'];
  let written = "";
  const read: unknown[] = [];
  for await (const chunk of played(...pieces.map(textPart), stop)) {
    if (!isText(chunk)) continue;
    written += chunk.text;
    read.push(partial(written));
  }
  assert.deepEqual(read, [
    { category: "bil" },
    { category: "billing" },
    { category: "billing", urgent: true, orderId: null },
  ]);
  // Unfinished, it does not fit the schema, and nothing says it does. Finished, it is read as ever.
  assert.throws(() => parse(triage.schema, read[0]));
  assert.deepEqual(ticketOf(written), read.at(-1));
});

// Every schema a walk visited, in order, as the place it sits and the keywords it holds.
const visits = (schema: object) => {
  const seen: string[] = [];
  fitSchema(schema, (node, at) => {
    seen.push(`${at || "(whole)"}: ${Object.keys(node).join(",")}`);
    return node;
  });
  return seen;
};

test("fitSchema() takes every schema inside a schema through fit, innermost first, and says where each sits", () => {
  const schema = {
    type: "object",
    properties: {
      name: { type: "string" },
      tags: { type: "array", items: { type: "string" } },
      where: {
        anyOf: [
          { type: "null" },
          { type: "object", properties: { lat: { type: "number" } } },
        ],
      },
      rows: { type: "array", items: { type: "array", items: { enum: [1] } } },
    },
    required: ["name"],
  };
  assert.deepEqual(visits(schema), [
    "name: type",
    "tags[]: type",
    "tags: type,items",
    "where: type",
    "where.lat: type",
    "where: type,properties",
    "where: anyOf",
    "rows[][]: enum",
    "rows[]: type,items",
    "rows: type,items",
    "(whole): type,properties,required",
  ]);
});

test("fitSchema() copies only what changed, and returns the very same schema when nothing did", () => {
  const schema = {
    type: "object",
    properties: {
      name: { type: "string", maxLength: 5 },
      tags: { type: "array", items: { type: "string" } },
    },
    required: ["name"],
  };
  const before = structuredClone(schema);
  assert.equal(
    fitSchema(schema, (node) => node),
    schema,
  );
  // Fit sees its children already fitted, and what it gives back takes the schema's place.
  const fitted = fitSchema(schema, (node) => {
    if (!("maxLength" in node)) return node;
    const { maxLength, ...kept } = node;
    return { ...kept, description: `At most ${maxLength}.` };
  });
  assert.deepEqual(fitted, {
    type: "object",
    properties: {
      name: { type: "string", description: "At most 5." },
      tags: { type: "array", items: { type: "string" } },
    },
    required: ["name"],
  });
  // The untouched branch is the same object, keywords keep their order, and the schema given is as it was.
  assert.equal(fitted.properties.tags, schema.properties.tags);
  assert.deepEqual(Object.keys(fitted), ["type", "properties", "required"]);
  assert.deepEqual(schema, before);
});

test("fitSchema() refuses by letting fit throw, and leaves alone what is not a schema", () => {
  const map = { type: "object", properties: { extra: { type: "object" } } };
  assert.throws(
    () =>
      fitSchema(map, (node, at) => {
        if (node.type === "object" && !("properties" in node))
          throw new Error(`cannot ask for a free-form object (${at})`);
        return node;
      }),
    /free-form object \(extra\)/,
  );
  // As a schema written by hand might be: fit is only ever handed an object.
  const odd = { items: true, properties: [1], anyOf: ["x", { type: "null" }] };
  assert.deepEqual(visits(odd), [
    "(whole): type",
    "(whole): items,properties,anyOf",
  ]);
  const list: object = [1, 2];
  assert.equal(
    fitSchema(list, () => ({})),
    list,
  );
});

test("isNative() narrows NativePart and rejects every other part type", () => {
  const nativePart: NativePart = {
    type: "native",
    provider: "custom-vendor",
    value: { opaque: true },
  };
  const native: Part = nativePart;
  assert.equal(isNative(native), true);
  if (isNative(native)) {
    assert.equal(native.provider, "custom-vendor");
    assert.deepEqual(native.value, { opaque: true });
  }

  const reasoningPart: ReasoningPart = { type: "reasoning", text: "hmm" };
  const toolInputPart: ToolInputPart = {
    type: "tool_input",
    id: "1",
    name: "weather",
    text: "{",
  };
  const sourcePart: SourcePart = { type: "source", url: "https://example.com" };
  const endPart: End = { type: "end", reason: "stop" };
  const others: Part[] = [
    textPart("hi"),
    reasoningPart,
    file("image/png", new Uint8Array([1, 2])),
    toronto,
    toolInputPart,
    sourcePart,
    answer,
    endPart,
  ];
  for (const part of others) assert.equal(isNative(part), false);
});

test("stripped() drops native, reasoning, tool_input, details, settings, and model-turn metadata", () => {
  const vendorMeta = {
    details: { vendorA: { raw: 1 } },
    settings: { vendorB: { cache: true } },
  };
  const img = file("image/png", new Uint8Array([1, 2, 3]));
  const userNative: NativePart = {
    type: "native",
    provider: "vendorA",
    value: { x: 1 },
  };
  const modelReasoning: ReasoningPart = {
    type: "reasoning",
    text: "thinking...",
    ...vendorMeta,
  };
  const modelNative: NativePart = {
    type: "native",
    provider: "vendorA",
    value: { sig: "abc" },
  };
  const modelToolInput: ToolInputPart = {
    type: "tool_input",
    id: "1",
    name: "weather",
    text: "{\"city\":",
  };
  const cited: SourcePart = {
    type: "source",
    span: 10,
    url: "https://example.com",
    ...vendorMeta,
  };
  const history: AnyMessage[] = [
    {
      from: "user",
      content: [
        { ...textPart("Check weather"), ...vendorMeta },
        { ...img, details: { vendorA: { id: "f1" } } },
        userNative,
      ],
      ...vendorMeta,
    },
    {
      from: "model",
      content: [
        modelReasoning,
        modelNative,
        modelToolInput,
        { ...toronto, ...vendorMeta },
      ],
      end: "stop",
      usage: { input: 100, output: 20, cacheRead: 50 },
      id: "resp_1",
      model: "some-model-v1",
      ...vendorMeta,
    },
    {
      from: "tool",
      content: [
        {
          type: "tool_result",
          id: "1",
          content: [{ ...textPart("18C"), ...vendorMeta }],
          ...vendorMeta,
        },
        {
          type: "tool_result",
          id: "2",
          content: [],
          details: { vendorA: { ok: true } },
        },
      ],
      ...vendorMeta,
    },
    {
      from: "model",
      content: [{ ...textPart("It is 18C."), ...vendorMeta }, cited],
      end: "stop",
      usage: { input: 140, output: 12 },
      id: "resp_2",
      model: "some-model-v1",
    },
  ];

  const snapshot = structuredClone(history);
  const out = stripped(history);
  const plainCited: SourcePart = {
    type: "source",
    span: 10,
    url: "https://example.com",
  };

  assert.deepEqual(out, [
    {
      from: "user",
      content: [textPart("Check weather"), img],
    },
    {
      from: "model",
      content: [toronto],
    },
    {
      from: "tool",
      content: [
        { type: "tool_result", id: "1", content: [textPart("18C")] },
        { type: "tool_result", id: "2", content: [] },
      ],
    },
    {
      from: "model",
      content: [textPart("It is 18C."), plainCited],
    },
  ]);

  // Original input was not mutated.
  assert.deepEqual(history, snapshot);

  // Idempotent and returns the same reference on a second pass.
  assert.equal(stripped(out), out);
});

test("stripped() drops messages whose content is empty after stripping", () => {
  const onlyReasoning: ReasoningPart = { type: "reasoning", text: "only thought" };
  const onlyNative: NativePart = { type: "native", provider: "any", value: { sig: "1" } };
  const onlyInput: ToolInputPart = { type: "tool_input", id: "1", name: "t", text: "{" };
  const history: AnyMessage[] = [
    user(textPart("hi")),
    {
      from: "model",
      content: [onlyReasoning, onlyNative, onlyInput],
      end: "length",
    },
    { from: "user", content: [] },
    { from: "model", content: [textPart("done")], end: "stop" },
  ];

  assert.deepEqual(stripped(history), [
    { from: "user", content: [textPart("hi")] },
    { from: "model", content: [textPart("done")] },
  ]);
});

test("stripped() preserves references when nothing changes and shares unchanged turns", () => {
  const empty: readonly AnyMessage[] = [];
  assert.equal(stripped(empty), empty);

  const cleanUser = user(textPart("hello"));
  const cleanModel: ModelMessage<TextPart> = {
    from: "model",
    content: [textPart("world")],
  };
  const cleanTool: ToolMessage = {
    from: "tool",
    content: [answer],
  };
  const clean: readonly AnyMessage[] = [cleanUser, cleanModel, cleanTool];
  assert.equal(stripped(clean), clean);

  // Mixed history: clean turns keep their exact object references, dirty turns are copied.
  const dirty: ModelMessage<Part> = {
    from: "model",
    content: [textPart("reply")],
    end: "stop",
    usage: undefined,
    details: undefined,
  };
  const mixed: readonly AnyMessage[] = [cleanUser, dirty];
  const out = stripped(mixed);
  assert.notEqual(out, mixed);
  assert.equal(out[0], cleanUser);
  assert.notEqual(out[1], dirty);
  assert.deepEqual(Object.keys(out[1]!), ["from", "content"]);
});

// What a schema gives `parse`, as the compiler sees it. `npm run typecheck` fails if one of these types is off.
type Same<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2
    ? true
    : false;
export const typed = () => {
  const input = parse(
    {
      type: "object",
      properties: {
        query: { type: "string", minLength: 1 },
        limit: { type: "integer" },
        ratio: { type: "number" },
        exact: { type: "boolean" },
        sort: { type: "string", enum: ["recent", "relevant"] },
        kind: { const: "web" },
        sites: { type: "array", items: { type: "string" } },
        tags: { type: "array" },
        region: { anyOf: [{ type: "string" }, { type: "null" }] },
        where: {
          type: "object",
          properties: { lat: { type: "number" } },
          required: ["lat"],
        },
        extra: { type: "object" },
        anything: {},
      },
      required: ["query", "region"],
    },
    toronto.input,
  );
  type Expected = {
    query: string;
    region: string | null;
    limit?: number;
    ratio?: number;
    exact?: boolean;
    sort?: "recent" | "relevant";
    kind?: "web";
    sites?: string[];
    tags?: unknown[];
    where?: { lat: number };
    extra?: { [key: string]: unknown };
    anything?: unknown;
  };
  const same: Same<typeof input, Expected> = true;
  // @ts-expect-error a string is not a number
  const wrong: number = input.query;
  String(same) + String(wrong);
  // An answer's schema types what parse() returns, the way a tool's schema types its input.
  const ticket = ticketOf("");
  type Ticket = {
    category: "billing" | "bug" | "other";
    urgent: boolean;
    orderId: string | null;
  };
  const sameTicket: Same<typeof ticket, Ticket> = true;
  // @ts-expect-error a boolean is not a string
  const wrongTicket: string = ticket.urgent;
  String(sameTicket) + wrongTicket;
  // A schema whose literal types were lost types nothing: the input is unknown, never a wrong guess.
  const widened = {
    type: "object",
    properties: { city: { type: "string" } },
    required: ["city"],
  };
  const loose = parse(widened, toronto.input);
  const sameLoose: Same<typeof loose, unknown> = true;
  String(sameLoose);
};

// One value, one spelling, as the compiler sees it: text goes as a part
// wherever it goes, and a bare string is refused in its place. `npm run
// typecheck` fails if one of the lines that must not compile starts to.
export const spelled = () => {
  const hello = user(textPart("hi"));
  const sameUser: Same<typeof hello, UserMessage<TextPart>> = true;
  // @ts-expect-error a message holds parts, and a string is not one
  const bare = user("hi");
  const request: Request<AnyMessage> = {
    // @ts-expect-error instructions are text parts in order, never one string
    system: "Be brief.",
    messages: [hello],
  };
  // @ts-expect-error a result holds text and files, and a string is neither
  const result = toolResult(toronto, "18C");
  const output: Same<Output, ToolResult["content"]> = true;
  return [sameUser, bare, request, result, output];
};

// A table of what each tool does, as the compiler sees it. `npm run typecheck`
// fails if a table that must not compile starts to, or if an input is typed wrongly.
export const tabled = () => {
  const tools = [weather, forecast];
  const runs: Runs<typeof tools> = {
    // Each function is given the input of its own tool.
    get_weather: async (input) => {
      const same: Same<typeof input, { city: string }> = true;
      return [textPart(String(same))];
    },
    get_forecast: async (input) => {
      const same: Same<typeof input, { city: string; days: number }> = true;
      return [textPart(String(same))];
    },
  };
  // The list may be written out as a tuple too.
  const tuple: Runs<readonly [typeof weather, typeof forecast]> = runs;
  // @ts-expect-error a tool with no function
  const missing: Runs<typeof tools> = {
    get_weather: async ({ city }) => [textPart(city)],
  };
  const extra: Runs<typeof tools> = {
    ...runs,
    // @ts-expect-error a function for a tool that is not in the list
    delete_files: async () => [textPart("gone")],
  };
  const wrong: Runs<typeof tools> = {
    ...runs,
    // @ts-expect-error a function is held to the input of its own tool
    get_weather: async ({ days }) => [textPart(String(days))],
  };
  const noOutput: Runs<typeof tools> = {
    ...runs,
    // @ts-expect-error a function gives back what toolResult() takes
    get_weather: async () => 18,
  };
  const bareText: Runs<typeof tools> = {
    ...runs,
    // @ts-expect-error text is given back as a part, never as a bare string
    get_weather: async ({ city }) => city,
  };
  const noPromise: Runs<typeof tools> = {
    ...runs,
    // @ts-expect-error a function gives back a promise, never the output itself
    get_weather: ({ city }) => [textPart(city)],
  };
  // What else each function is given comes after the input, and is the caller's to say.
  const stoppable: Runs<typeof tools, [signal: AbortSignal]> = {
    get_weather: async ({ city }, signal) => [
      textPart(`${city}: ${signal.aborted}`),
    ],
    get_forecast: async ({ city }) => [textPart(city)],
  };
  const given: Same<
    Parameters<(typeof stoppable)["get_weather"]>,
    [input: { city: string }, signal: AbortSignal]
  > = true;
  // A tool whose name was lost has no entry to check, so no table is accepted: not a whole one, and not an empty one.
  const unnamed: ToolSpec = { name: "t", description: "A tool.", schema: {} };
  const some = [weather, unnamed];
  const none: Same<Runs<typeof some>, never> = true;
  const noList: Same<Runs<ToolSpec[]>, never> = true;
  // Two tools with one name share an entry, and its function must take the input of either.
  const twice = [weather, { ...forecast, name: "get_weather" } as const];
  const either: Runs<typeof twice> = {
    get_weather: async (input) => {
      const same: Same<
        typeof input,
        { city: string } | { city: string; days: number }
      > = true;
      return [textPart(String(same))];
    },
  };
  return [
    tuple,
    missing,
    extra,
    wrong,
    noOutput,
    bareText,
    noPromise,
    given,
    none,
    noList,
    either,
  ];
};

// Histories that must not compile. `npm run typecheck` fails if one starts to.
export const illegal = async (
  rich: Provider<Message<TextPart, TextPart | ToolCall>, TextPart | ToolCall>,
  textOnly: Provider<UserMessage<TextPart> | ModelMessage<TextPart>, TextPart>,
) => {
  // @ts-expect-error a user message cannot carry a tool call
  rich({ messages: [{ from: "user", content: [toronto] }] });
  // @ts-expect-error a tool message carries results, not text
  rich({ messages: [{ from: "tool", content: [textPart("not a result")] }] });
  // @ts-expect-error a model turn cannot contain a tool result
  rich({ messages: [{ from: "model", content: [toronto, answer] }] });
  rich({
    messages: [
      // @ts-expect-error a reply is a list of messages, not the content of one
      { from: "model", content: await collect(rich({ messages: [] })) },
    ],
  });
  // @ts-expect-error a provider that cannot take tool messages cannot be sent tool results
  textOnly({ messages: [{ from: "tool", content: [answer] }] });
};

// Where a vendor's own may go, and where it may not: in `settings` or in
// `details`, under the vendor's name, never beside the fields the library
// names. Every part, every message, what closes a turn, a tool and a shape
// takes both: the library does not guess which of them a vendor has something for.
export const vendorsOwn = () => {
  const own = {
    settings: { anyone: { any: "thing" } },
    details: { anyone: { any: "thing" } },
  };
  const said: TextPart = { type: "text", text: "hi", ...own };
  const thought: ReasoningPart = { type: "reasoning", text: "hm", ...own };
  const given: FilePart = { type: "file", mediaType: "image/png", data: "", ...own };
  const called: ToolCall = { type: "tool_call", id: "1", name: "t", input: {}, ...own };
  const writing: ToolInputPart = { type: "tool_input", id: "1", name: "t", text: "", ...own };
  const cited: SourcePart = { type: "source", ...own };
  const result: ToolResult = { type: "tool_result", id: "1", content: [], ...own };
  const theirs: NativePart = { type: "native", provider: "anyone", value: 1, ...own };
  const ended: End = { type: "end", reason: "stop", ...own };
  const asked: UserMessage<TextPart> = { from: "user", content: [said], ...own };
  const turn: ModelMessage<TextPart> = { from: "model", content: [said], ...own };
  const answered: ToolMessage = { from: "tool", content: [result], ...own };
  const tool: ToolSpec = { name: "t", description: "A tool.", schema: {}, ...own };
  const shape: ShapeSpec = { schema: {}, ...own };
  // Any of them is still a part, or a message, to code that knows no more.
  const parts: Part[] = [said, thought, given, called, writing, cited, result, theirs];
  const messages: AnyMessage[] = [asked, turn, answered];

  const bare: TextPart = {
    type: "text",
    text: "hi",
    // @ts-expect-error a vendor's settings go in `settings`, never beside the part's own fields
    anyone: { any: "thing" },
  };
  const loose: End = {
    type: "end",
    reason: "stop",
    // @ts-expect-error what a vendor said goes in `details`, never beside the End's own fields
    anyone: { any: "thing" },
  };
  const named: ToolSpec = {
    name: "t",
    description: "A tool.",
    schema: { type: "object" },
    // @ts-expect-error a vendor's settings for a tool go in `settings`, never beside the tool's own fields
    anyone: { any: "thing" },
  };
  // @ts-expect-error both fields hold entries by provider, never a bare value
  const flat: TextPart = { type: "text", text: "hi", details: "from anyone" };
  return [parts, messages, ended, tool, shape, bare, loose, named, flat];
};

// ── parseMessages: boundary parsing and tool-pair validation ────────────────

test("parseMessages accepts valid histories, preserves references, and allows open extensions", () => {
  const call1: ToolCall = { type: "tool_call", id: "c1", name: "lookup", input: { q: "Peru" } };
  const call2: ToolCall = { type: "tool_call", id: "c2", name: "ask", input: {} };
  const reasoning: ReasoningPart = { type: "reasoning", text: "thinking..." };
  const native: NativePart = { type: "native", provider: "anthropic", value: { type: "thinking", signature: "sig" } };
  const toolInput: ToolInputPart = { type: "tool_input", id: "c1", name: "lookup", text: '{"q":"Peru"}' };
  const source: SourcePart = { type: "source", span: 5, quote: "Lima", title: "Atlas", url: "https://example.com" };
  const full: AnyMessage[] = [
    {
      ...user(
        textPart("Hi"),
        { type: "file", mediaType: "image/png", data: "iVBORw0KGgo=" },
        { type: "file", mediaType: "application/pdf", url: "https://example.com/a.pdf" },
        { type: "custom_ui_hint", tag: "pinned" } as Part,
      ),
      settings: { anthropic: { cache_control: { type: "ephemeral" } } },
    },
    {
      from: "model",
      content: [reasoning, native, toolInput, call1, call2],
      end: "stop",
      usage: { input: 100, output: 25, cacheRead: 10, cacheWrite: 5, reasoning: 8 },
      id: "msg_1",
      model: "claude-opus-5-5",
      details: { anthropic: { stop_reason: "tool_use" } },
    },
    {
      from: "tool",
      content: [
        toolResult(call1, [textPart("Lima"), { type: "file", mediaType: "image/png", data: "abc" }]),
        toolResult(call2, [], { error: true }),
      ],
    },
    {
      from: "model",
      content: [textPart("It is Lima."), source],
      end: "stop",
    },
  ];
  assert.equal(parseMessages(full), full);
  assert.deepEqual(parseMessages([]), []);

  // Trailing pending tool calls on a final model turn are valid.
  const trailingPending: AnyMessage[] = [
    user(textPart("Go")),
    { from: "model", content: [call1], end: "stop" },
  ];
  assert.equal(parseMessages(trailingPending), trailingPending);

  // Partially answered final tool message stays valid for `pendingToolCalls()` resume.
  const partialTrailing: AnyMessage[] = [
    user(textPart("Go")),
    { from: "model", content: [call1, call2], end: "stop" },
    { from: "tool", content: [toolResult(call1, [textPart("Lima")])] },
  ];
  assert.equal(parseMessages(partialTrailing), partialTrailing);
  assert.deepEqual(
    pendingToolCalls(partialTrailing).map((c) => c.id),
    ["c2"],
  );
});

test("parseMessages rejects non-arrays, bad message envelopes, and invalid fields", () => {
  assert.throws(() => parseMessages(null), /messages must be an array/);
  assert.throws(() => parseMessages({ from: "user", content: [] }), /messages must be an array/);
  assert.throws(() => parseMessages([null]), /messages\[0\]: message must be an object/);
  assert.throws(
    () => parseMessages([{ from: "assistant", content: [textPart("hi")] }]),
    /messages\[0\]: message\.from must be "user", "model", or "tool"/,
  );
  assert.throws(
    () => parseMessages([{ from: "user", content: "hello" }]),
    /messages\[0\]: message\.content must be an array/,
  );
  assert.throws(
    () => parseMessages([{ from: "user", content: [], settings: "bad" }]),
    /settings must be an object/,
  );
  assert.throws(
    () => parseMessages([{ from: "model", content: [], end: "done" }]),
    /invalid model end reason/,
  );
  assert.throws(
    () => parseMessages([{ from: "model", content: [], usage: { input: "10", output: 5 } }]),
    /usage\.input must be a finite number/,
  );
  assert.throws(
    () => parseMessages([{ from: "model", content: [], id: 123 }]),
    /model id must be a string/,
  );
});

test("parseMessages validates built-in part shapes and role restrictions", () => {
  assert.throws(
    () => parseMessages([{ from: "user", content: [{ type: "text", text: 42 }] }]),
    /text part requires a string text field/,
  );
  assert.throws(
    () => parseMessages([{ from: "user", content: [{ type: "file", mediaType: "image/png" }] }]),
    /file part requires a string data or url field/,
  );
  assert.throws(
    () => parseMessages([{ from: "user", content: [{ type: "tool_call", id: "c1", name: "x", input: {} }] }]),
    /user message cannot contain a "tool_call" part/,
  );
  assert.throws(
    () => parseMessages([{ from: "model", content: [{ type: "tool_result", id: "c1", content: [] }] }]),
    /model message cannot contain a "tool_result" part/,
  );
  assert.throws(
    () => parseMessages([{ from: "model", content: [{ type: "end", reason: "stop" }] }]),
    /model message cannot contain a "end" part/,
  );
  assert.throws(
    () => parseMessages([{ from: "model", content: [{ type: "tool_call", id: "", name: "x", input: {} }] }]),
    /tool_call requires a non-empty string id/,
  );
  assert.throws(
    () => parseMessages([{ from: "model", content: [{ type: "tool_call", id: "c1", name: "x" }] }]),
    /tool_call requires an input field/,
  );
  assert.throws(
    () =>
      parseMessages([
        {
          from: "model",
          content: [
            { type: "tool_call", id: "c1", name: "x", input: {} },
            { type: "tool_call", id: "c1", name: "y", input: {} },
          ],
        },
      ]),
    /duplicate tool_call id "c1"/,
  );
  assert.throws(
    () => parseMessages([{ from: "model", content: [{ type: "source", inset: "1" }] }]),
    /source\.inset must be a finite number/,
  );
  assert.throws(
    () => parseMessages([{ from: "model", content: [{ type: "source", inset: Number.NaN }] }]),
    /source\.inset must be a finite number/,
  );
  assert.deepEqual(
    parseMessages([
      {
        from: "model",
        content: [textPart("Hello,"), { type: "source", span: 5, inset: 1 }],
      },
    ])[0]?.content[1],
    { type: "source", span: 5, inset: 1 },
  );
  assert.throws(
    () => parseMessages([{ from: "model", content: [{ type: "native", provider: "anthropic" }] }]),
    /native part requires a value field/,
  );
  assert.throws(
    () => parseMessages([{ from: "tool", content: [] }]),
    /tool message must contain at least one tool_result/,
  );
  assert.throws(
    () => parseMessages([{ from: "tool", content: [textPart("hi")] }]),
    /tool message cannot contain a "text" part/,
  );
  assert.throws(
    () =>
      parseMessages([
        { from: "model", content: [{ type: "tool_call", id: "c1", name: "x", input: {} }] },
        {
          from: "tool",
          content: [{ type: "tool_result", id: "c1", content: [{ type: "reasoning", text: "nope" }] }],
        },
      ]),
    /tool_result content cannot contain a "reasoning" part/,
  );
});

test("parseMessages enforces bidirectional tool_call / tool_result pairing", () => {
  const c1: ToolCall = { type: "tool_call", id: "c1", name: "bash", input: { command: "ls" } };
  const c2: ToolCall = { type: "tool_call", id: "c2", name: "bash", input: { command: "pwd" } };

  // Tool message not preceded by model message
  assert.throws(
    () =>
      parseMessages([
        { from: "tool", content: [{ type: "tool_result", id: "c1", content: [] }] },
      ]),
    /tool message must follow a model message/,
  );

  // Orphaned tool_result
  assert.throws(
    () =>
      parseMessages([
        { from: "model", content: [c1], end: "stop" },
        { from: "tool", content: [{ type: "tool_result", id: "missing", content: [] }] },
      ]),
    /orphaned tool_result for unknown tool_call id "missing"/,
  );

  // Duplicate tool_result IDs in the same tool message
  assert.throws(
    () =>
      parseMessages([
        { from: "model", content: [c1], end: "stop" },
        {
          from: "tool",
          content: [
            toolResult(c1, [textPart("a")]),
            toolResult(c1, [textPart("b")]),
          ],
        },
      ]),
    /duplicate tool_result for tool_call id "c1"/,
  );

  // Unanswered mid-history tool_call followed by a non-tool message
  assert.throws(
    () =>
      parseMessages([
        { from: "model", content: [c1], end: "stop" },
        user(textPart("next turn without tool result")),
      ]),
    /unanswered tool_call "c1" must be followed by a tool message/,
  );

  // Partially answered mid-history tool message followed by another turn
  assert.throws(
    () =>
      parseMessages([
        { from: "model", content: [c1, c2], end: "stop" },
        { from: "tool", content: [toolResult(c1, [textPart("ok")])] },
        { from: "model", content: [textPart("Done.")], end: "stop" },
      ]),
    /unanswered tool_call "c2"/,
  );
});

test("stripForStorage and restoreNative strip ephemeral parts for disk and restore post-user native/details", () => {
  const nativePart: NativePart = {
    type: "native",
    provider: "anthropic",
    value: { type: "thinking", signature: "sig-1" },
  };
  const callWithDetails: ToolCall = {
    type: "tool_call",
    id: "c1",
    name: "bash",
    input: { command: "pwd" },
    details: { gemini: { thoughtSignature: "gem-sig" } },
  };
  const oldReasoning: ReasoningPart = { type: "reasoning", text: "old thought" };
  const oldNative: NativePart = { type: "native", provider: "anthropic", value: { sig: "old" } };
  const stepReasoning: ReasoningPart = { type: "reasoning", text: "step 1" };
  const live: AnyMessage[] = [
    user(textPart("old")),
    {
      from: "model",
      content: [oldReasoning, oldNative],
      end: "stop",
    },
    user(textPart("current")),
    {
      from: "model",
      content: [
        stepReasoning,
        nativePart,
        textPart("checking"),
        callWithDetails,
      ],
      end: "stop",
    },
    { from: "tool", content: [toolResult(callWithDetails, [textPart("/repo")])] },
  ];

  const stored = stripForStorage(live);
  // Empty reasoning/native-only model turn is dropped; reasoning/native/details stripped
  assert.equal(stored.length, 4);
  assert.equal(stored[2]!.from, "model");
  assert.ok(!stored[2]!.content.some((p) => isReasoning(p) || isNative(p)));
  const storedCall = stored[2]!.content.find(isToolCall)!;
  assert.equal(storedCall.details, undefined);

  // Editing earlier history preserves post-last-user orig model message verbatim
  const pruned = stored.slice(1); // drop "old" user message
  const restored = restoreNative(pruned, live);
  assert.equal(restored[1], live[3]);

  // Editing text on the post-user model message still restores native + details
  const tweaked: AnyMessage[] = [
    pruned[0]!,
    {
      from: "model",
      content: [textPart("trimmed"), storedCall],
      end: "stop",
    },
    pruned[2]!,
  ];
  const restoredTweaked = restoreNative(tweaked, live);
  assert.ok(restoredTweaked[1]!.from === "model");
  assert.ok(restoredTweaked[1]!.content.some(isNative));
  assert.deepEqual(
    restoredTweaked[1]!.content.find(isToolCall)!.details,
    callWithDetails.details,
  );
});

// Where a vendor's settings may go on a request, and where they may not.
export const settings = (
  // A provider written before `settings` existed: its request has no such field.
  before: (
    request: Omit<Request<AnyMessage>, "settings">,
  ) => AsyncIterable<TextPart | End>,
  any: Provider<AnyMessage, Part>,
) => {
  // It still fits the port, and is handed the field unseen.
  const fits: Provider<AnyMessage, TextPart> = before;
  // A request's settings are whatever the provider it is given to takes: the library says nothing
  // of what is in them, and there is no name around them.
  fits({ messages: [], settings: { any: "thing" } });
  any({
    messages: [],
    // @ts-expect-error a vendor's settings go in `settings`, never beside the request's own fields
    anyone: { any: "thing" },
  });
};

// A turn made by `collect`, `collectWith`, `append`, or `appendWith` keeps the
// type of what its End carried in `details` (#143).
export const typedTurnDetails = async () => {
  type GeminiEnd = End<{ gemini: { status?: string; continuation_token?: string } }>;
  type ClaudeEnd = End<{ anthropic: { stop_sequence?: string | null } }>;
  type Audio = Part & { type: "audio"; data: string };
  const joinAudio: Join<TextPart | Audio> = (parts, part) => join(parts, part);

  const flash: Takes<object, TextPart, GeminiEnd> = async function* () {
    yield textPart("ok");
    yield { type: "end", reason: "stop", details: { gemini: { status: "completed" } } };
  };
  const claude: Takes<object, TextPart, ClaudeEnd> = async function* () {
    yield textPart("ok");
    yield { type: "end", reason: "stop", details: { anthropic: { stop_sequence: null } } };
  };
  const plain: Takes<object, TextPart> = async function* () {
    yield textPart("ok");
    yield { type: "end", reason: "stop" };
  };

  // collect(): keeps the End's details type directly on the turn.
  const [turn] = await collect(flash({}));
  if (turn?.from === "model") {
    const status: string | undefined = turn.details?.gemini?.status;
    const text: string | undefined = turn.content[0]?.text;
    // @ts-expect-error wrong vendor key is still unknown
    turn.details?.anthropic?.stop_sequence;
    void [status, text];
  }

  // Plain provider with no typed End: stays unknown under every name.
  const [bare] = await collect(plain({}));
  if (bare?.from === "model") {
    // @ts-expect-error unknown, as before
    bare.details?.gemini?.status;
  }

  // Union of two providers' typed Ends: narrowing on provider name works.
  const either = (r: object) => (Math.random() < 0.5 ? flash(r) : claude(r));
  const [one] = await collect(either({}));
  if (one?.from === "model" && one.details) {
    if ("gemini" in one.details) {
      const status: string | undefined = one.details.gemini.status;
      void status;
    }
    if ("anthropic" in one.details) {
      const stopSeq: string | null | undefined = one.details.anthropic.stop_sequence;
      void stopSeq;
    }
  }

  // collectWith(): keeps typed End details alongside a custom Join rule.
  const audioStream: () => AsyncIterable<TextPart | Audio | GeminiEnd> = async function* () {
    yield textPart("hi");
    yield { type: "end", reason: "stop", details: { gemini: { status: "completed" } } };
  };
  const [customTurn] = await collectWith(joinAudio)(audioStream());
  if (customTurn?.from === "model") {
    const status: string | undefined = customTurn.details?.gemini?.status;
    void status;
  }

  // append() and appendWith(): keep typed End details when folding chunks onto a history.
  const seed = [user(textPart("hi"))];
  for await (const chunk of claude({})) {
    const folded = append(seed, chunk);
    const foldedLast = folded.at(-1);
    if (foldedLast?.from === "model") {
      const stopSeq: string | null | undefined = foldedLast.details?.anthropic?.stop_sequence;
      void stopSeq;
    }
  }
  const addAudio = appendWith(joinAudio);
  for await (const chunk of audioStream()) {
    const customFolded = addAudio(seed, chunk);
    const customLast = customFolded.at(-1);
    if (customLast?.from === "model") {
      const status: string | undefined = customLast.details?.gemini?.status;
      void status;
    }
  }

  // A turn out of storage stays unknown under every name.
  const stored: ModelMessage<Part> = JSON.parse("{}");
  // @ts-expect-error unknown, as before
  stored.details?.gemini?.status;

  // A typed turn still fits wherever a plain history is expected.
  const history: readonly (ModelMessage<Part> | ToolMessage)[] = await collect(flash({}));
  const anyHistory: readonly AnyMessage[] = history;
  return anyHistory;
};
