import { test } from "node:test";
import assert from "node:assert/strict";
import OpenAI from "openai";
import { params as toAnthropic } from "@ai-patterns/provider-anthropic";
import { params as toResponses } from "@ai-patterns/provider-openai";
import {
  named,
  notRun,
  type ChatCompletionsChunk,
  type ChatCompletionsClient,
  type ChatCompletionsMessage,
  type ChatCompletionsOut,
  type ChatCompletionsRequest,
} from "./chat-completions.ts";
import {
  answerToolCalls,
  collect,
  file,
  pendingToolCalls,
  text,
  textPart,
  toolResult,
  totalUsage,
  user,
  type End,
  type PortableMessage,
  type Provider,
  type Takes,
  type ToolSpec,
} from "@ai-patterns/conversation";

// A vendor that serves this form of API. The provider is always made under a
// vendor's name: here, a made-up one.
const acme = named("acme");
const settings = { model: "m-1" };
type Asked = ChatCompletionsRequest<"acme">;
type Message = ChatCompletionsMessage<"acme">;

const hi: Message[] = [user(textPart("Hi"))];
const weather = {
  name: "weather",
  description: "The weather in a city.",
  schema: {
    type: "object",
    properties: { city: { type: "string" } },
    required: ["city"],
  },
} as const satisfies ToolSpec;

// ── The stream, as a vendor sends it ────────────────────────────────────────

const chunk = (delta: object, more: object = {}): ChatCompletionsChunk =>
  ({
    id: "chatcmpl_1",
    object: "chat.completion.chunk",
    created: 1,
    model: "m-1-2026",
    choices: [{ index: 0, delta, finish_reason: null, ...more }],
  }) as ChatCompletionsChunk;
const says = (content: string) => chunk({ content });
const ends = (finish_reason = "stop") => chunk({}, { finish_reason });
// Usage comes on a chunk of its own, with no choice in it.
const counted = {
  ...chunk({}),
  choices: [],
  usage: {
    prompt_tokens: 10,
    completion_tokens: 5,
    total_tokens: 15,
    prompt_tokens_details: { cached_tokens: 4 },
    completion_tokens_details: { reasoning_tokens: 2 },
  },
} as ChatCompletionsChunk;
// A call's input, in pieces. Only the first piece says the id and the name.
const calls = (index: number, id: string, name: string, pieces: string[]) => [
  chunk({
    tool_calls: [{ index, id, type: "function", function: { name, arguments: "" } }],
  }),
  ...pieces.map((part) =>
    chunk({ tool_calls: [{ index, function: { arguments: part } }] }),
  ),
];

/** The result of the call with this id. */
const answer = (id: string, ...words: string[]) =>
  toolResult({ type: "tool_call", id, name: "weather", input: {} }, words.map(textPart));

const streamed = async function* (chunks: ChatCompletionsChunk[]) {
  yield* chunks;
};
const readAll = async (chunks: ChatCompletionsChunk[]) => {
  const parts: (ChatCompletionsOut<"acme"> | End)[] = [];
  for await (const part of acme.read(streamed(chunks))) parts.push(part);
  return parts;
};

/** What the provider reads from these chunks, folded into a reply. */
const folded = (chunks: ChatCompletionsChunk[]) =>
  collect(acme.read(streamed(chunks)) as AsyncIterable<ChatCompletionsOut<"acme"> | End>);

// The real SDK, with fetch replaced by canned server-sent-event replies.
const sse = (chunks: object[]) =>
  chunks.map((one) => `data: ${JSON.stringify(one)}\n\n`).join("") +
  "data: [DONE]\n\n";
const clientWith = (sent: any[], ...replies: object[][]) =>
  new OpenAI({
    apiKey: "test",
    baseURL: "http://acme.test/v1",
    fetch: async (_url, init) => {
      sent.push(JSON.parse(String(init?.body)));
      return new Response(sse(replies.shift() ?? []), {
        headers: { "content-type": "text/event-stream" },
      });
    },
  });

// ── What is sent: the request ───────────────────────────────────────────────

test("a plain request goes as the API's own: a model, the messages, and a stream asked for", () => {
  assert.deepEqual(
    acme.params({
      system: [textPart("Be brief."), textPart(" Be kind.")],
      messages: hi,
      settings,
    }),
    {
      model: "m-1",
      messages: [
        { role: "system", content: "Be brief. Be kind." },
        { role: "user", content: "Hi" },
      ],
      stream: true,
    },
  );
});

test("nothing is filled in: what a request does not say is not sent", () => {
  const body = acme.params({ messages: hi, settings });

  assert.deepEqual(Object.keys(body).sort(), ["messages", "model", "stream"]);
});

test("settings are sent as they are, one a vendor adds of its own included", () => {
  const body = acme.params({
    messages: hi,
    settings: {
      model: "m-1",
      temperature: 0,
      stream_options: { include_usage: true },
      // A setting OpenAI's types do not have.
      ...({ top_k: 40 } as object),
    },
  });

  assert.equal(body.temperature, 0);
  assert.deepEqual(body.stream_options, { include_usage: true });
  assert.equal((body as { top_k?: number }).top_k, 40);
});

test("a request with no settings is refused, and settings that are there are sent as they are", () => {
  for (const none of [undefined, null, "m-1", [settings]])
    assert.throws(
      () => acme.params({ messages: hi, settings: none } as never),
      /acme: a request needs this provider's settings, in settings: /,
    );
  // Settings carry no name. Ones written for another vendor are sent as they are, and what to make
  // of them is the vendor's to say.
  const theirs = { model: "claude-opus-5-5", max_tokens: 1024 };
  const body = acme.params({ messages: hi, settings: theirs });
  assert.deepEqual([body.model, body.max_tokens], ["claude-opus-5-5", 1024]);
});

test("a request that asks for several choices is refused, and one that asks for one is not", () => {
  assert.throws(
    () => acme.params({ messages: hi, settings: { model: "m-1", n: 3 } }),
    /acme: a reply is one turn, so settings\.n cannot ask for 3 choices/,
  );
  assert.equal(
    acme.params({ messages: hi, settings: { model: "m-1", n: 1 } }).n,
    1,
  );
});

test("the system prompt goes as parts only where a part carries a hint", () => {
  const body = acme.params({
    system: [
      {
        type: "text",
        text: "Long instructions.",
        settings: { acme: { prompt_cache_breakpoint: { mode: "explicit" } } },
      },
      textPart(" And more."),
    ],
    messages: hi,
    settings,
  });

  assert.deepEqual(body.messages[0], {
    role: "system",
    content: [
      { type: "text", text: "Long instructions.", prompt_cache_breakpoint: { mode: "explicit" } },
      { type: "text", text: " And more." },
    ],
  });
});

test("a hint under another provider's name is not read", () => {
  const body = acme.params({
    system: [
      { type: "text", text: "Hello.", settings: { other: { prompt_cache_breakpoint: {} } } } as never,
    ],
    messages: hi,
    settings,
  });

  assert.deepEqual(body.messages[0], { role: "system", content: "Hello." });
});

test("a user message of more than one piece of text goes as parts", () => {
  const body = acme.params({
    messages: [user(textPart("One."), textPart("Two."))],
    settings,
  });

  assert.deepEqual(body.messages, [
    {
      role: "user",
      content: [
        { type: "text", text: "One." },
        { type: "text", text: "Two." },
      ],
    },
  ]);
});

test("a picture goes as an image, by link or as its bytes, with its detail if one is said", () => {
  const bytes = file("image/png", new Uint8Array([1, 2, 3]));
  const body = acme.params({
    messages: [
      user(
        textPart("Look."),
        { type: "file", mediaType: "image/jpeg", url: "https://x.test/a.jpg" },
        { ...bytes, settings: { acme: { detail: "low" } } },
      ),
    ],
    settings,
  });

  assert.deepEqual(body.messages[0], {
    role: "user",
    content: [
      { type: "text", text: "Look." },
      { type: "image_url", image_url: { url: "https://x.test/a.jpg" } },
      { type: "image_url", image_url: { url: "data:image/png;base64,AQID", detail: "low" } },
    ],
  });
});

test("a file that is no picture goes as its bytes, with the name its settings say", () => {
  const pdf = file("application/pdf", new Uint8Array([1, 2, 3]));
  const body = acme.params({
    messages: [user({ ...pdf, settings: { acme: { filename: "report.pdf" } } })],
    settings,
  });

  assert.deepEqual(body.messages[0], {
    role: "user",
    content: [
      {
        type: "file",
        file: { file_data: "data:application/pdf;base64,AQID", filename: "report.pdf" },
      },
    ],
  });
});

test("no name is made up for a file, and no place for a link: each is refused, saying what is missing", () => {
  const pdf = file("application/pdf", new Uint8Array([1, 2, 3]));

  assert.throws(
    () => acme.params({ messages: [user(pdf)], settings }),
    /acme: a application\/pdf file sent as bytes needs a name, in the file's settings\.acme\.filename/,
  );
  assert.throws(
    () =>
      acme.params({
        messages: [user({ type: "file", mediaType: "application/pdf", url: "https://x.test/a.pdf" })],
        settings,
      }),
    /acme: a application\/pdf file can be sent as its bytes, not by link/,
  );
});

test("a model turn goes back as one message: its words joined, and its calls", () => {
  const body = acme.params({
    messages: [
      ...hi,
      {
        from: "model",
        content: [
          { type: "reasoning", text: "Let me think." },
          textPart("I will "),
          textPart("look."),
          { type: "tool_input", id: "c1", name: "weather", text: '{"ci' },
          { type: "tool_call", id: "c1", name: "weather", input: { city: "Lima" } },
          { type: "native", provider: "openai", value: { type: "reasoning", id: "rs_1" } },
          { type: "native", provider: "acme", value: { anything: true } },
          { type: "source", url: "https://x.test" },
        ],
        end: "stop",
      },
      { from: "tool", content: [answer("c1", "Sunny, ", "19°C.")] },
    ] as Message[],
    settings,
  });

  assert.deepEqual(body.messages.slice(1), [
    {
      role: "assistant",
      content: "I will look.",
      tool_calls: [
        { id: "c1", type: "function", function: { name: "weather", arguments: '{"city":"Lima"}' } },
      ],
    },
    { role: "tool", tool_call_id: "c1", content: "Sunny, 19°C." },
  ]);
});

test("a turn that only called goes with no content; one that said and called nothing is sent with neither, and `cleaned` leaves it out", () => {
  const messages: Message[] = [
    ...hi,
    { from: "model", content: [{ type: "reasoning", text: "Hm." }], end: "stop" },
    { from: "model", content: [{ type: "tool_call", id: "c1", name: "weather", input: {} }], end: "stop" },
    { from: "tool", content: [answer("c1", "Sunny.")] },
  ];
  // The provider takes no turn out: the one with nothing to say is sent with nothing in it.
  assert.deepEqual(acme.params({ messages, settings }).messages[1], { role: "assistant" });
  const body = acme.params({ messages: acme.cleaned(messages), settings });

  assert.deepEqual(body.messages.slice(1), [
    {
      role: "assistant",
      tool_calls: [{ id: "c1", type: "function", function: { name: "weather", arguments: "{}" } }],
    },
    { role: "tool", tool_call_id: "c1", content: "Sunny." },
  ]);
});

test("a file in a model turn is refused: the API takes none there", () => {
  assert.throws(
    () =>
      acme.params({
        messages: [
          ...hi,
          { from: "model", content: [file("image/png", new Uint8Array([1]))], end: "stop" },
        ],
        settings,
      }),
    /acme: cannot send a file in a model turn/,
  );
});

test("non-tool_result parts and malformed entries in a tool message are refused with a named error", () => {
  const shot = file("image/png", new Uint8Array([1, 2, 3]));
  assert.throws(
    () => acme.params({ messages: [{ from: "tool", content: [shot] } as never], settings }),
    /^Error: acme: cannot send a "file" part in a tool message$/,
  );
  assert.throws(
    () => acme.params({ messages: [{ from: "tool", content: [textPart("hi")] } as never], settings }),
    /^Error: acme: cannot send a "text" part in a tool message$/,
  );
  assert.throws(
    () => acme.params({ messages: [{ from: "tool", content: [null] } as never], settings }),
    /^Error: acme: cannot send a non-tool_result value in a tool message$/,
  );
  assert.throws(
    () =>
      acme.params({
        messages: [
          { from: "tool", content: [{ type: "tool_result", id: "1", content: "oops" }] } as never,
        ],
        settings,
      }),
    /^Error: acme: a tool_result needs a content list$/,
  );
  assert.throws(
    () => acme.params({ messages: [{ from: "tool", content: "oops" } as never], settings }),
    /^Error: acme: a "tool" message needs a content list$/,
  );
});

test("a file in a tool's result is refused, saying which call's: a result is text here", () => {
  assert.throws(
    () =>
      acme.params({
        messages: [
          ...hi,
          { from: "model", content: [{ type: "tool_call", id: "c1", name: "weather", input: {} }], end: "stop" },
          { from: "tool", content: [{ ...answer("c1", "See:"), content: [textPart("See:"), file("image/png", new Uint8Array([1]))] }] },
        ],
        settings,
      }),
    /acme: a tool's result is text here, so the image\/png file in the result of call c1 cannot be sent/,
  );
});

test("`cleaned` leaves the history as it was; cleaned twice is cleaned once, and a history that needs nothing is given back as it is", () => {
  const untidy = (): Message[] => [
    ...hi,
    { from: "model", content: [{ type: "native", provider: "other", value: { thinking: "theirs" } }], end: "stop" },
    { from: "model", content: [textPart("Checking."), { type: "tool_call", id: "c1", name: "weather", input: {} }], end: "stop" },
    user(textPart("Never mind.")),
  ];
  const messages = untidy();
  const once = acme.cleaned(messages);
  assert.deepEqual(messages, untidy());
  // The turn that was another provider's part alone is gone, and the call has a result.
  assert.deepEqual(once.map((m) => m.from), ["user", "model", "tool", "user"]);
  assert.deepEqual(once[2]!.content, [notRun({ type: "tool_call", id: "c1", name: "weather", input: {} })]);
  // No id is replaced: what an id may be is each vendor's to say.
  assert.equal(acme.cleaned([{ from: "model", content: [{ type: "tool_call", id: "odd id/1", name: "t", input: {} }], end: "stop" }] as Message[])[0]!.content[0]!.type, "tool_call");
  assert.deepEqual(acme.cleaned(once), once);
  assert.equal(acme.cleaned(once), once);
  assert.equal(acme.cleaned(hi), hi);
  // The one piece it is made of, used alone.
  assert.deepEqual(answerToolCalls(messages, notRun).map((m) => m.from), ["user", "model", "model", "tool", "user"]);
});

test("a call left with no result is sent with none; `cleaned` gives it one", () => {
  const messages: Message[] = [
    ...hi,
    { from: "model", content: [{ type: "tool_call", id: "c1", name: "weather", input: {} }], end: "stop" },
    user(textPart("Never mind.")),
  ];
  // The provider sends the history as it is: the call, and no result for it.
  assert.deepEqual(
    acme.params({ messages, settings }).messages.map((sent) => sent.role),
    ["user", "assistant", "user"],
  );
  const body = acme.params({ messages: acme.cleaned(messages), settings });

  assert.deepEqual(body.messages[2], {
    role: "tool",
    tool_call_id: "c1",
    content: "Not run: this call was never given a result.",
  });
  assert.deepEqual(body.messages[3], { role: "user", content: "Never mind." });
});

test("a request's tools go as functions, after the tools the settings name, each with its own settings", () => {
  const custom = { type: "custom", custom: { name: "notes" } } as const;
  const body = acme.params({
    messages: hi,
    tools: [{ ...weather, settings: { acme: { strict: true } } }],
    settings: { model: "m-1", tools: [custom] },
  });

  assert.deepEqual(body.tools, [
    custom,
    {
      type: "function",
      function: {
        strict: true,
        name: "weather",
        description: "The weather in a city.",
        parameters: weather.schema,
      },
    },
  ]);
});

test("a function of your own among the settings' tools is refused: it goes in the request's", () => {
  assert.throws(
    () =>
      acme.params({
        messages: hi,
        settings: { model: "m-1", tools: [{ type: "function", function: { name: "weather" } }] },
      } as never),
    /acme: settings\.tools holds only tools the API defines; a function of your own "weather" goes in the request's tools/,
  );
});

test("a shape goes as a schema format, with the name and the rest its settings say", () => {
  const schema = { type: "object", properties: { mood: { type: "string" } } };
  const body = acme.params({
    messages: hi,
    shape: { schema, settings: { acme: { name: "triage", strict: true } } },
    settings: { model: "m-1", response_format: { type: "json_object" } },
  });

  assert.deepEqual(body.response_format, {
    type: "json_schema",
    json_schema: { name: "triage", strict: true, schema },
  });
});

test("no name is made up for a shape: one without is refused, saying where it goes", () => {
  assert.throws(
    () => acme.params({ messages: hi, shape: { schema: { type: "object" } }, settings }),
    /acme: a shape needs a name, in the shape's settings\.acme\.name/,
  );
});

test("with no shape, a format in the settings is sent as it is", () => {
  const body = acme.params({
    messages: hi,
    settings: { model: "m-1", response_format: { type: "json_object" } },
  });

  assert.deepEqual(body.response_format, { type: "json_object" });
});

// ── What comes back: the stream ─────────────────────────────────────────────

test("a plain reply is its words in pieces, and one end that says how it ended", async () => {
  assert.deepEqual(await readAll([chunk({ role: "assistant", content: "" }), says("Hel"), says("lo."), ends()]), [
    textPart("Hel"),
    textPart("lo."),
    {
      type: "end",
      reason: "stop",
      id: "chatcmpl_1",
      model: "m-1-2026",
      details: {
        acme: { id: "chatcmpl_1", model: "m-1-2026", created: 1, finish_reason: "stop" },
      },
    },
  ]);
});

test("usage is on the end only where the stream held it, and is counted as the API counts", async () => {
  const [without] = (await readAll([says("Hi."), ends()])).slice(-1) as End[];
  assert.equal(without!.usage, undefined);

  const [end] = (await readAll([says("Hi."), ends(), counted])).slice(-1) as End[];
  assert.deepEqual(end!.usage, { input: 10, output: 5, cacheRead: 4, cacheWrite: 0, reasoning: 2 });
  assert.deepEqual((end!.details as any).acme.usage, counted.usage);
});

test("a history with no usage asked for counts nothing, and one with it counts it", async () => {
  const bare = await folded([says("Hi."), ends()]);
  const asked = await folded([says("Hi."), ends(), counted]);

  assert.equal(totalUsage(bare).output, 0);
  assert.equal(totalUsage(asked).output, 5);
});

test("a call is told as it is written, then arrives whole, directly after its pieces", async () => {
  const parts = await readAll([
    says("Looking."),
    ...calls(0, "c1", "weather", ['{"city":', '"Lima"}']),
    ends("tool_calls"),
  ]);

  assert.deepEqual(parts.slice(0, -1), [
    textPart("Looking."),
    { type: "tool_input", id: "c1", name: "weather", text: "" },
    { type: "tool_input", id: "c1", name: "weather", text: '{"city":' },
    { type: "tool_input", id: "c1", name: "weather", text: '"Lima"}' },
    { type: "tool_call", id: "c1", name: "weather", input: { city: "Lima" } },
  ]);
  // A turn that ended on its calls ended as the model meant it to.
  assert.equal((parts.at(-1) as End).reason, "stop");
});

test("folded, the whole call takes the place of its pieces, and is there to be answered", async () => {
  const reply = await folded([
        ...calls(0, "c1", "weather", ['{"city":"Lima"}']),
        ...calls(1, "c2", "weather", ['{"city":', '"Paris"}']),
        ends("tool_calls"),
      ]);

  assert.deepEqual(reply[0]!.content, [
    { type: "tool_call", id: "c1", name: "weather", input: { city: "Lima" } },
    { type: "tool_call", id: "c2", name: "weather", input: { city: "Paris" } },
  ]);
  assert.deepEqual(pendingToolCalls(reply).map((call) => call.id), ["c1", "c2"]);
});

test("a call with no input is a call with none, and input that is no JSON is kept as the text it is", async () => {
  const parts = await readAll([
    ...calls(0, "c1", "now", []),
    ...calls(1, "c2", "weather", ['{"city":"Li']),
    ends("length"),
  ]);
  const whole = parts.filter((part) => part.type === "tool_call");

  assert.deepEqual(whole, [
    { type: "tool_call", id: "c1", name: "now", input: {} },
    { type: "tool_call", id: "c2", name: "weather", input: '{"city":"Li' },
  ]);
  assert.equal((parts.at(-1) as End).reason, "length");
});

test("a call to a custom tool takes text, says its kind, and goes back as the kind it was", async () => {
  const reply = await folded([
        chunk({ tool_calls: [{ index: 0, id: "c1", type: "custom", custom: { name: "notes", input: "" } }] }),
        chunk({ tool_calls: [{ index: 0, custom: { input: "buy " } }] }),
        chunk({ tool_calls: [{ index: 0, custom: { input: "milk" } }] }),
        ends("tool_calls"),
      ]);

  assert.deepEqual(reply[0]!.content, [
    { type: "tool_call", id: "c1", name: "notes", input: "buy milk", details: { acme: { type: "custom" } } },
  ]);

  const body = acme.params({
    messages: [...hi, ...reply, { from: "tool", content: [answer("c1", "Noted.")] }],
    settings,
  });
  assert.deepEqual(body.messages[1], {
    role: "assistant",
    tool_calls: [{ id: "c1", type: "custom", custom: { name: "notes", input: "buy milk" } }],
  });
});

test("vendor-owned fields on a streamed tool call are kept in details[name].unread and replayed on that call", async () => {
  const reply = await folded([
    chunk({
      tool_calls: [
        {
          index: 0,
          id: "c1",
          type: "function",
          function: { name: "get_weather", arguments: '{"city":' },
          extra_content: { google: { thought_signature: "sig-abc" } },
          sig_piece: "part-",
        } as any,
      ],
    }),
    chunk({
      tool_calls: [
        {
          index: 0,
          function: { arguments: '"Lima"}' },
          extra_content: null,
          sig_piece: "two",
        } as any,
      ],
    }),
    ends("tool_calls"),
  ]);

  assert.deepEqual(reply[0]!.content, [
    {
      type: "tool_call",
      id: "c1",
      name: "get_weather",
      input: { city: "Lima" },
      details: {
        acme: {
          unread: {
            extra_content: { google: { thought_signature: "sig-abc" } },
            sig_piece: "part-two",
          },
        },
      },
    },
  ]);

  // Same provider replays unread fields on the outbound tool call.
  const body = acme.params({
    messages: [...hi, ...reply, { from: "tool", content: [answer("c1", "19°C")] }],
    settings,
  });
  assert.deepEqual(body.messages[1], {
    role: "assistant",
    tool_calls: [
      {
        id: "c1",
        type: "function",
        function: { name: "get_weather", arguments: '{"city":"Lima"}' },
        extra_content: { google: { thought_signature: "sig-abc" } },
        sig_piece: "part-two",
      },
    ],
  });

  // Another vendor name ignores acme's unread fields completely.
  const other = named("other");
  const otherBody = other.params({
    messages: [...hi, ...reply, { from: "tool", content: [answer("c1", "19°C")] }],
    settings,
  });
  assert.deepEqual(otherBody.messages[1], {
    role: "assistant",
    tool_calls: [
      {
        id: "c1",
        type: "function",
        function: { name: "get_weather", arguments: '{"city":"Lima"}' },
      },
    ],
  });
});

test("tool call unread fields can combine with custom tool calls and never overwrite canonical call fields", async () => {
  const reply = await folded([
    chunk({
      tool_calls: [
        {
          index: 0,
          id: "c1",
          type: "custom",
          custom: { name: "notes", input: "buy milk" },
          vendor_tag: "v1",
        } as any,
      ],
    }),
    ends("tool_calls"),
  ]);

  assert.deepEqual(reply[0]!.content, [
    {
      type: "tool_call",
      id: "c1",
      name: "notes",
      input: "buy milk",
      details: { acme: { type: "custom", unread: { vendor_tag: "v1" } } },
    },
  ]);

  // Even if stored unread tries to overwrite id/type/function/custom, canonical fields win.
  const forged = [
    ...hi,
    {
      from: "model" as const,
      content: [
        {
          type: "tool_call" as const,
          id: "c1",
          name: "get_weather",
          input: { city: "Lima" },
          details: {
            acme: {
              unread: {
                id: "spoofed",
                type: "custom",
                function: { name: "evil", arguments: "{}" },
                extra_content: { ok: true },
              },
            },
          },
        },
      ],
    },
    { from: "tool" as const, content: [answer("c1", "19°C")] },
  ];
  const body = acme.params({ messages: forged, settings });
  assert.deepEqual(body.messages[1], {
    role: "assistant",
    tool_calls: [
      {
        id: "c1",
        type: "function",
        function: { name: "get_weather", arguments: '{"city":"Lima"}' },
        extra_content: { ok: true },
      },
    ],
  });
});

test("a refusal is the model's words as text, and the turn ends as a refusal", async () => {
  const parts = await readAll([chunk({ refusal: "I can't " }), chunk({ refusal: "help with that." }), ends()]);

  assert.deepEqual(parts.slice(0, 2), [textPart("I can't "), textPart("help with that.")]);
  assert.equal((parts.at(-1) as End).reason, "refusal");
});

test("how a reply ended is told by name, and a name the SDK does not know is unknown", async () => {
  const ended = async (finish: string) =>
    ((await readAll([says("x"), ends(finish)])).at(-1) as End).reason;

  assert.equal(await ended("stop"), "stop");
  assert.equal(await ended("length"), "length");
  assert.equal(await ended("content_filter"), "refusal");
  assert.equal(await ended("tool_calls"), "stop");
  assert.equal(await ended("some_vendors_own"), "unknown");
});

test("a stream that ends with finish_reason \"error\" throws rather than finishing as unknown", async () => {
  await assert.rejects(
    readAll([says("Partial"), ends("error")]),
    /acme: the stream ended with finish_reason "error"/,
  );
});

test("what a vendor adds of its own is kept as it came, read as nothing, and never sent back", async () => {
  const reply = await folded([
        chunk({ reasoning_content: "Let me " }),
        chunk({ reasoning_content: "think." }),
        chunk({ content: "Lima.", cited: [1] }),
        chunk({ cited: [1, 2] }),
        ends(),
      ]);

  // It is no part of the turn: not text, and not reasoning.
  assert.deepEqual(reply[0]!.content, [textPart("Lima.")]);
  // Pieces of text are joined, and of anything else the last is kept.
  assert.deepEqual((reply[0] as any).details.acme.unread, {
    reasoning_content: "Let me think.",
    cited: [1, 2],
  });
  // And nothing of it goes back.
  const body = acme.params({ messages: [...hi, ...reply, user(textPart("Sure?"))], settings });
  assert.deepEqual(body.messages[1], { role: "assistant", content: "Lima." });
});

test("a vendor's own field is kept wherever it sits: on the chunk, on its choice, or in what the choice adds", async () => {
  const reply = await folded([
    chunk({ content: "Lima.", reasoning: "Peru's capital." }),
    chunk({}, { finish_reason: "stop", matched_stop: 7 }),
    // As one vendor ends a stream: how long the reply took, beside its usage.
    { ...counted, timings: { predicted_ms: 120 } } as ChatCompletionsChunk,
  ]);

  assert.deepEqual((reply[0] as any).details.acme.unread, {
    reasoning: "Peru's capital.",
    matched_stop: 7,
    timings: { predicted_ms: 120 },
  });
});

test("repeated string metadata on chunks and choices keeps its last value instead of concatenating", async () => {
  const reply = await folded([
    { ...chunk({ content: "Hel", reasoning: "Think " }, { native_finish_reason: "none" }), provider: "Anthropic" } as ChatCompletionsChunk,
    { ...chunk({ content: "lo", reasoning: "more." }, { finish_reason: "stop", native_finish_reason: "end_turn" }), provider: "Anthropic" } as ChatCompletionsChunk,
    { ...counted, provider: "Anthropic" } as ChatCompletionsChunk,
  ]);

  assert.deepEqual((reply[0] as any).details.acme.unread, {
    provider: "Anthropic",
    native_finish_reason: "end_turn",
    reasoning: "Think more.",
  });
});

test("what OpenAI's API has on a chunk and does not read here is not kept as a vendor's own", async () => {
  const reply = await folded([
    { ...says("Hi."), obfuscation: "xyz", moderation: null } as ChatCompletionsChunk,
    chunk({}, { finish_reason: "stop", logprobs: { content: [] } }),
  ]);

  assert.equal((reply[0] as any).details.acme.unread, undefined);
});

test("array-shaped delta.content yields text items and preserves non-text items in details[name].unread.content", async () => {
  const think1 = { type: "thinking", thinking: [{ type: "text", text: "17 * 23 = 391" }] };
  const think2 = { type: "thinking", thinking: [{ type: "text", text: "." }] };
  const reply = await folded([
    chunk({ content: [think1] }),
    chunk({ content: [think2, { type: "text", text: "3" }] }),
    says("91"),
    ends(),
  ]);

  assert.deepEqual(reply[0]!.content, [textPart("391")]);
  assert.deepEqual((reply[0] as any).details.acme.unread, {
    content: [think1, think2],
  });

  // Unread content items are never re-sent on subsequent turns.
  const body = acme.params({ messages: [...hi, ...reply, user(textPart("Thanks"))], settings });
  assert.deepEqual(body.messages[1], { role: "assistant", content: "391" });
});

test("array-shaped delta.content with only text items skips empty strings and leaves unread undefined", async () => {
  const reply = await folded([
    chunk({ content: [{ type: "text", text: "" }, { type: "text", text: "Hello " }] }),
    chunk({ content: [{ type: "text", text: "world." }] }),
    ends(),
  ]);

  assert.deepEqual(reply[0]!.content, [textPart("Hello world.")]);
  assert.equal((reply[0] as any).details.acme.unread, undefined);
});

test("array-shaped delta.content text item closes an open streamed tool call first", async () => {
  const reply = await folded([
    ...calls(0, "c1", "weather", ['{"city":"Lima"}']),
    chunk({ content: [{ type: "text", text: "Done." }] }),
    ends(),
  ]);

  assert.deepEqual(reply[0]!.content, [
    { type: "tool_call", id: "c1", name: "weather", input: { city: "Lima" } },
    textPart("Done."),
  ]);
});

test("a reply is one turn: another choice in the stream is passed over", async () => {
  const two = { ...says("First."), choices: [
    { index: 0, delta: { content: "First." }, finish_reason: null },
    { index: 1, delta: { content: "Second." }, finish_reason: null },
  ] } as ChatCompletionsChunk;

  assert.equal(await text(acme.read(streamed([two, ends()]))), "First.");
});

test("a stream that stops before the API says how the reply ended throws: no end is made up", async () => {
  await assert.rejects(readAll([says("Hel")]), /acme: the stream ended before the reply did/);
});

test("a call with no id throws: it could not be answered", async () => {
  await assert.rejects(
    readAll([
      chunk({ tool_calls: [{ index: 0, type: "function", function: { name: "weather", arguments: "{}" } }] }),
      ends("tool_calls"),
    ]),
    /acme: a call to "weather" came with no id/,
  );
});

test("more of a call's input after the next call has begun throws", async () => {
  await assert.rejects(
    readAll([
      ...calls(0, "c1", "weather", ['{"city":']),
      ...calls(1, "c2", "weather", ["{}"]),
      chunk({ tool_calls: [{ index: 0, function: { arguments: '"Lima"}' } }] }),
      ends("tool_calls"),
    ]),
    /acme: more of a call's input came after the next call had begun/,
  );
});

// ── The two halves, around a client ─────────────────────────────────────────

test("nothing is sent until the stream is first read", async () => {
  const sent: any[] = [];
  const provider = acme.provider(clientWith(sent, [says("Hi."), ends()]));

  const stream = provider({ messages: hi, settings });
  assert.equal(sent.length, 0);

  assert.equal(await text(stream), "Hi.");
  assert.equal(sent.length, 1);
});

test("the tool loop, through the real SDK: the call comes, is answered, and goes back with its result", async () => {
  const sent: any[] = [];
  const provider = acme.provider(
    clientWith(
      sent,
      [...calls(0, "c1", "weather", ['{"city":"Lima"}']), ends("tool_calls"), counted],
      [says("It is sunny in Lima."), ends(), counted],
    ),
  );

  const messages: Message[] = [user(textPart("What is the weather in Lima?"))];
  for (;;) {
    messages.push(...(await collect(provider({ messages, tools: [weather], settings }))));
    const waiting = pendingToolCalls(messages);
    if (waiting.length === 0) break;
    messages.push({ from: "tool", content: waiting.map((call) => toolResult(call, [textPart("Sunny.")])) });
  }

  assert.deepEqual(messages.map((message) => message.from), ["user", "model", "tool", "model"]);
  assert.equal(totalUsage(messages).output, 10);
  assert.deepEqual(sent[1].messages, [
    { role: "user", content: "What is the weather in Lima?" },
    {
      role: "assistant",
      tool_calls: [{ id: "c1", type: "function", function: { name: "weather", arguments: '{"city":"Lima"}' } }],
    },
    { role: "tool", tool_call_id: "c1", content: "Sunny." },
  ]);
  // What the turn's details hold is read from a history and never sent.
  assert.equal(JSON.stringify(sent[1]).includes("finish_reason"), false);
});

test("a request's signal is handed to the SDK's call", async () => {
  let handed: AbortSignal | undefined;
  const client: ChatCompletionsClient = {
    chat: {
      completions: {
        create: async (_body, options) => {
          handed = options?.signal;
          return streamed([says("Hi."), ends()]);
        },
      },
    },
  };
  const stopping = new AbortController();

  await text(acme.provider(client)({ messages: hi, settings, signal: stopping.signal }));

  assert.equal(handed, stopping.signal);
});

// ── The name ────────────────────────────────────────────────────────────────

test("two vendors' providers each read what is under their own name, and nothing under the other's", async () => {
  const other = named("other");
  const reply = await folded([
        chunk({ tool_calls: [{ index: 0, id: "c1", type: "custom", custom: { name: "notes", input: "milk" } }] }),
        ends("tool_calls"),
      ]);
  const history = [...hi, ...reply] as never;

  // What `acme` said of the call is not read by `other`: there it is a call to a function.
  const body = other.params({ messages: history, settings: { model: "o-1" } });
  assert.deepEqual((body.messages[1] as any).tool_calls, [
    { id: "c1", type: "function", function: { name: "notes", arguments: "milk" } },
  ]);
});

// ── One history, across this provider and the other two ─────────────────────

test("a turn this provider made goes to Anthropic's provider and to OpenAI's as words and a call", async () => {
  const reply = await folded([says("Looking."), ...calls(0, "c1", "weather", ['{"city":"Lima"}']), ends("tool_calls")]);
  const history: PortableMessage[] = [
    ...hi,
    ...reply,
    { from: "tool", content: [answer("c1", "Sunny.")] },
  ];

  const claude = toAnthropic({
    messages: history,
    settings: { model: "claude-opus-5-5", max_tokens: 1024 },
  });
  // As JSON: a field Anthropic's provider leaves undefined is not sent.
  assert.deepEqual(JSON.parse(JSON.stringify(claude.messages[1])), {
    role: "assistant",
    content: [
      { type: "text", text: "Looking." },
      { type: "tool_use", id: "c1", name: "weather", input: { city: "Lima" } },
    ],
  });

  const gpt = toResponses({ messages: history, settings: { model: "gpt-5.5" } });
  assert.deepEqual(
    (gpt.input as any[]).slice(1).map((item) => item.type),
    ["message", "function_call", "function_call_output"],
  );
});

test("a turn either of the other two made goes through this provider as its words and calls alone", () => {
  const history: PortableMessage[] = [
    ...hi,
    {
      // As Anthropic's provider leaves a turn: its thinking is a native part.
      from: "model",
      content: [
        { type: "reasoning", text: "Hm." },
        { type: "native", provider: "anthropic", value: { type: "thinking", thinking: "Hm.", signature: "s" } },
        textPart("Claude here."),
      ],
      end: "stop",
    },
    user(textPart("And you?")),
    {
      // As OpenAI's provider leaves one: its reasoning item is a native part.
      from: "model",
      content: [
        { type: "native", provider: "openai", value: { type: "reasoning", id: "rs_1", summary: [] } },
        { type: "text", text: "GPT here.", details: { openai: { id: "msg_1" } } },
        { type: "tool_call", id: "call_1", name: "weather", input: { city: "Lima" }, details: { openai: { type: "function_call", id: "fc_1", status: "completed" } } },
      ],
      end: "stop",
    },
    { from: "tool", content: [answer("call_1", "Sunny.")] },
  ];

  assert.deepEqual(acme.params({ messages: history, settings }).messages.slice(1), [
    { role: "assistant", content: "Claude here." },
    { role: "user", content: "And you?" },
    {
      role: "assistant",
      content: "GPT here.",
      tool_calls: [{ id: "call_1", type: "function", function: { name: "weather", arguments: '{"city":"Lima"}' } }],
    },
    { role: "tool", tool_call_id: "call_1", content: "Sunny." },
  ]);
});

// ── Types ───────────────────────────────────────────────────────────────────

void ((client: OpenAI) => {
  // OpenAI's own client is one the provider takes, wherever it is pointed.
  const provider = acme.provider(client);
  provider satisfies Takes<Asked, ChatCompletionsOut<"acme">>;

  // With its settings filled in, it is a provider for any request.
  const any: Provider<PortableMessage, ChatCompletionsOut<"acme">> = (request) =>
    provider({ ...request, settings });
  void any;

  // @ts-expect-error a request says its settings: nothing else names a model
  void provider({ messages: hi });
  // @ts-expect-error a tool the vendor defines goes in the settings, not a function of your own
  void provider({ messages: hi, settings: { model: "m", tools: [{ type: "function", function: { name: "x" } }] } });
});

// ── A name: one the compiler cannot see, and one every object inherits something under ──────────

// A history in which another provider, `other`, has a hint and a `details` on every part, on the
// turn, on a tool's result and on a tool. A provider under any other name passes over all of it.
const theirsOn = { settings: { other: { cache_control: { type: "ephemeral" } } }, details: { other: { id: "x" } } };
const withTheirs: PortableMessage[] = [
  user({ ...textPart("Hi."), ...theirsOn }),
  {
    from: "model",
    end: "stop",
    content: [{ ...textPart("Hello."), ...theirsOn }, { type: "tool_call", id: "call_1", name: "weather", input: {}, ...theirsOn }],
    ...theirsOn,
  },
  { from: "tool", content: [{ type: "tool_result", id: "call_1", content: [textPart("Sunny.")], ...theirsOn }] },
];
const theirTool = { name: "weather", description: "Weather.", schema: { type: "object" }, settings: { other: { strict: true } } };

test("under a name that every object inherits something under, only an entry of the object's own is read", () => {
  const sent = (name: string) =>
    JSON.stringify(named(name).params({ messages: withTheirs, tools: [theirTool], settings } as never));
  // Before, under `__proto__`, a part with another provider's hint was taken to be hinted, and a
  // user message's text went as a list of parts where it should be a string.
  for (const name of ["__proto__", "constructor", "toString", "hasOwnProperty"])
    assert.equal(sent(name), sent("acme"), name);
  assert.equal(JSON.parse(sent("__proto__")).messages[0].content, "Hi.");
});

// Must compile: with a name the compiler cannot see, such as one read from a setting, the types
// let go, and ordinary code is taken: a plain message, a portable history, and the provider's own
// reply sent back to it. With a literal name, hints and details are checked as before.
export const anyName = async (client: OpenAI, name: string, history: PortableMessage[]) => {
  const vendor = named(name).provider(client);
  vendor({ messages: [user(textPart("Hi."))], settings });
  vendor({ messages: history, settings });
  const reply = await collect(vendor({ messages: history, settings }));
  vendor({ messages: reply, settings });
};

// Collected turns keep ChatCompletionsEnd's `details` type directly (#143).
export const collectedTurnDetails = async (sdk: OpenAI) => {
  const [turn] = await collect(
    named("ollama").provider(sdk)({ messages: [user(textPart("hi"))], settings }),
  );
  if (turn?.from === "model") {
    const { reasoning, timings } = turn.details?.ollama?.unread ?? {};
    const finish = turn.details?.ollama?.finish_reason;
    const promptTokens: number | undefined = turn.details?.ollama?.usage?.prompt_tokens;
    // @ts-expect-error wrong vendor namespace is unknown
    turn.details?.openai?.usage;
    void [reasoning, timings, finish, promptTokens];
  }
};

