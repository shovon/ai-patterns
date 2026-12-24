import { test } from "node:test";
import assert from "node:assert/strict";
import OpenAI, { AzureOpenAI } from "openai";
import Anthropic from "@anthropic-ai/sdk";
import { anthropic, cleaned as forClaude } from "@ai-patterns/provider-anthropic";
import {
  cleaned,
  fitsId,
  freshId,
  named,
  notRun,
  openai,
  params,
  read,
  type OpenAIClient,
  type OpenAIEvent,
  type OpenAIMessage,
  type OpenAIOut,
  type OpenAIRequest,
  type OpenAISettings,
  type OpenAITool,
} from "./openai.ts";
import {
  answerToolCalls,
  append,
  collect,
  file,
  fitToolIds,
  isSource,
  pendingToolCalls,
  supported,
  text,
  textPart,
  toolResult,
  totalUsage,
  user,
  type NativePart,
  type PortableMessage,
  type Provider,
  type Reply,
  type Request,
  type ToolCall,
  type ToolSpec,
} from "@ai-patterns/conversation";

// The real SDK, with fetch replaced by canned server-sent-event replies.
const sse = (events: object[]) =>
  events
    .map(
      (e) =>
        `event: ${(e as { type: string }).type}\ndata: ${JSON.stringify(e)}\n\n`,
    )
    .join("");

const usage = {
  input_tokens: 10,
  input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 },
  output_tokens: 5,
  output_tokens_details: { reasoning_tokens: 0 },
  total_tokens: 15,
};
// A response as OpenAI ends one. It holds its whole output, which is not
// kept on a turn; the rest is, as it came.
const response = (more: object = {}) => ({
  id: "resp_1",
  object: "response",
  created_at: 1,
  model: "m-2026",
  status: "completed",
  error: null,
  incomplete_details: null,
  instructions: "Repeated.",
  tools: [{ type: "function", name: "repeated" }],
  output: [
    { type: "message", id: "repeated", role: "assistant", status: "completed", content: [] },
  ],
  store: true,
  usage,
  ...more,
});
const finish = (more: object = {}, type = "response.completed") => ({
  type,
  response: response(more),
});
// How every reply of OpenAI's begins. `read` makes nothing of it.
const created = {
  type: "response.created",
  response: response({ status: "in_progress", output: [], usage: undefined }),
};
const item = (output_index: number, value: object, done: object = value) => [
  { type: "response.output_item.added", output_index, item: value },
  { type: "response.output_item.done", output_index, item: done },
];
// A message that is written a piece at a time.
const speaks = (
  output_index: number,
  id: string,
  pieces: string[],
  more: object = {},
) => {
  const message = { type: "message", id, role: "assistant", ...more };
  return [
    {
      type: "response.output_item.added",
      output_index,
      item: { ...message, status: "in_progress", content: [] },
    },
    {
      type: "response.content_part.added",
      item_id: id,
      output_index,
      content_index: 0,
      part: { type: "output_text", text: "", annotations: [] },
    },
    ...pieces.map((delta) => ({
      type: "response.output_text.delta",
      item_id: id,
      output_index,
      content_index: 0,
      delta,
    })),
    {
      type: "response.output_item.done",
      output_index,
      item: {
        ...message,
        status: "completed",
        content: [
          { type: "output_text", text: pieces.join(""), annotations: [] },
        ],
      },
    },
  ];
};
const reasoning = {
  type: "reasoning",
  id: "rs_1",
  summary: [{ type: "summary_text", text: "hmm" }],
  encrypted_content: "sealed",
};
const thinks = (output_index: number) => [
  {
    type: "response.output_item.added",
    output_index,
    item: { type: "reasoning", id: "rs_1", summary: [] },
  },
  {
    type: "response.reasoning_summary_part.added",
    item_id: "rs_1",
    output_index,
    summary_index: 0,
    part: { type: "summary_text", text: "" },
  },
  {
    type: "response.reasoning_summary_text.delta",
    item_id: "rs_1",
    output_index,
    summary_index: 0,
    delta: "hmm",
  },
  { type: "response.output_item.done", output_index, item: reasoning },
];
const weatherCall = {
  type: "function_call",
  id: "fc_1",
  call_id: "call_1",
  name: "get_weather",
  arguments: '{"city":"Toronto"}',
  status: "completed",
};
const callsWeather = (output_index: number) => [
  {
    type: "response.output_item.added",
    output_index,
    item: { ...weatherCall, arguments: "", status: "in_progress" },
  },
  ...['{"city":', '"Toronto"}'].map((delta) => ({
    type: "response.function_call_arguments.delta",
    item_id: "fc_1",
    output_index,
    delta,
  })),
  { type: "response.output_item.done", output_index, item: weatherCall },
];
const thinksThenCalls = sse([
  created,
  ...thinks(0),
  ...speaks(1, "msg_1", ["Chec", "king."], { phase: "commentary" }),
  ...callsWeather(2),
  finish(),
]);
const says = (words: string, more?: object) =>
  sse([...speaks(0, "msg_1", [words]), finish(more)]);

/** A client that answers each request with the next canned reply and records what was sent. */
const client = (sent: any[], ...replies: string[]) =>
  new OpenAI({
    apiKey: "test",
    maxRetries: 0,
    fetch: async (_url, init) => {
      sent.push(JSON.parse(String(init?.body)));
      return new Response(replies[sent.length - 1], {
        headers: { "content-type": "text/event-stream" },
      });
    },
  });
const options = { model: "gpt-5.4-mini" };
// The provider with the settings a test's requests share. It is made the way
// a program makes one: a function of its own around the provider, which puts
// the settings on each request.
const gptWith =
  (client: OpenAIClient, settings: OpenAISettings = options) =>
  (request: Omit<OpenAIRequest, "settings">) =>
    openai(client)({ ...request, settings });
// What `params` makes of some messages, as the JSON that is sent.
const asked = (
  request: Omit<OpenAIRequest, "settings">,
  settings: OpenAISettings = options,
) =>
  JSON.parse(
    JSON.stringify(params({ ...request, settings })),
  );
const weather: ToolSpec = {
  name: "get_weather",
  description: "Weather.",
  schema: { type: "object" },
};
const answered = (call: ToolCall) => toolResult(call, [textPart("18C")]);
const hi = [user(textPart("hi"))];
// Events as a stream, for `read` alone.
const events = async function* (...given: object[]) {
  for (const event of given) yield event as OpenAIEvent;
};

test("reply: text streams; a call is told as it is written and then whole; reasoning is told and arrives whole as a native part", async () => {
  const chunks: object[] = [];
  let reply: Reply<OpenAIOut> = [];
  for await (const chunk of gptWith(client([], thinksThenCalls))({
    messages: hi,
  })) {
    chunks.push(chunk);
    reply = append<OpenAIOut>(reply, chunk);
  }
  const writes = (text: string) => ({
    type: "tool_input",
    id: "call_1",
    name: "get_weather",
    text,
  });
  const called = {
    type: "tool_call",
    id: "call_1",
    name: "get_weather",
    input: { city: "Toronto" },
    details: {
      openai: { type: "function_call", id: "fc_1", status: "completed" },
    },
  };
  assert.deepEqual(chunks.slice(0, -1), [
    { type: "reasoning", text: "" },
    { type: "reasoning", text: "hmm" },
    { type: "native", provider: "openai", value: reasoning },
    // The first piece of a message says what OpenAI said of the message.
    {
      type: "text",
      text: "Chec",
      details: { openai: { id: "msg_1", phase: "commentary" } },
    },
    { type: "text", text: "king." },
    writes(""),
    writes('{"city":'),
    writes('"Toronto"}'),
    called,
  ]);
  // Folded, the pieces join, and the call takes the place of its input.
  const [turn] = reply;
  assert.deepEqual(turn?.content, [
    { type: "reasoning", text: "hmm" },
    { type: "native", provider: "openai", value: reasoning },
    {
      type: "text",
      text: "Checking.",
      details: { openai: { id: "msg_1", phase: "commentary" } },
    },
    called,
  ]);
  assert.deepEqual(pendingToolCalls(reply), [called]);
});

test("a turn ends with OpenAI's account of the response: its id and model, and the response itself without its output", async () => {
  const [turn] = await collect(
    gptWith(client([], says("Hi.", { service_tier: "default" })))({
      messages: hi,
    }),
  );
  assert.ok(turn?.from === "model");
  assert.equal(turn.end, "stop");
  assert.equal(turn.id, "resp_1");
  assert.equal(turn.model, "m-2026");
  assert.deepEqual(turn.usage, {
    input: 10,
    output: 5,
    cacheRead: 0,
    cacheWrite: 0,
    reasoning: 0,
  });
  // The response as it came, without its output.
  const { output, ...kept } = response({ service_tier: "default" });
  assert.deepEqual(turn.details, { openai: kept });
});

test("request: each origin is translated to its item; the model turn goes back as it came", async () => {
  const sent: any[] = [];
  const gpt = gptWith(client(sent, thinksThenCalls, says("18C in Toronto.")));
  const messages: OpenAIMessage[] = [user(textPart("weather?"))];
  messages.push(...(await collect(gpt({ messages, tools: [weather] }))));
  messages.push({
    from: "tool",
    content: pendingToolCalls(messages).map(answered),
  });
  await collect(
    gpt({
      system: [textPart("Be "), textPart("brief.")],
      messages,
      tools: [weather],
    }),
  );
  assert.deepEqual(sent[1], {
    model: "gpt-5.4-mini",
    // System parts concatenate exactly, into the one string OpenAI takes.
    instructions: "Be brief.",
    input: [
      {
        type: "message",
        role: "user",
        content: [{ type: "input_text", text: "weather?" }],
      },
      reasoning,
      { type: "message", role: "assistant", content: "Checking.", phase: "commentary" },
      weatherCall,
      { type: "function_call_output", call_id: "call_1", output: "18C" },
    ],
    tools: [
      {
        type: "function",
        name: "get_weather",
        description: "Weather.",
        parameters: { type: "object" },
      },
    ],
    stream: true,
  });
  // With no system prompt and no tools, neither is mentioned.
  assert.deepEqual(Object.keys(sent[0]).sort(), ["input", "model", "stream", "tools"]);
  assert.deepEqual(Object.keys(asked({ messages: hi, tools: [] })).sort(), [
    "input",
    "model",
    "stream",
  ]);
});

test("a call left without a result is sent with none; `cleaned` gives it one, and the history keeps what happened", () => {
  const messages: OpenAIMessage[] = [
    user(textPart("weather?")),
    {
      from: "model",
      content: [{ type: "tool_call", id: "call_1", name: "get_weather", input: {} }],
      end: "length",
    },
    user(textPart("never mind")),
  ];
  const before = structuredClone(messages);
  // The provider sends the history as it is: the call, and no result for it.
  assert.deepEqual(
    asked({ messages }).input.map((sent: any) => sent.type),
    ["message", "function_call", "message"],
  );
  assert.deepEqual(asked({ messages: cleaned(messages) }).input.slice(1, 3), [
    { type: "function_call", call_id: "call_1", name: "get_weather", arguments: "{}" },
    {
      type: "function_call_output",
      call_id: "call_1",
      output: "Not run: this call was never given a result.",
    },
  ]);
  assert.deepEqual(messages, before);
});

// ── `cleaned`, and what it is made of ───────────────────────────────────────

// A history that wants all three changes: another provider's private part
// beside OpenAI's own, an id OpenAI would refuse, and a call never answered.
const reasoned = { type: "reasoning", id: "rs_1", summary: [] };
const untidy = (): PortableMessage[] => [
  user(textPart("go")),
  {
    from: "model",
    end: "stop",
    content: [
      { type: "native", provider: "openai", value: reasoned },
      { type: "native", provider: "other", value: { type: "thinking", thinking: "theirs" } },
      textPart("Checking."),
      { type: "tool_call", id: "x".repeat(65), name: "get_weather", input: {} },
    ],
  },
  user(textPart("never mind")),
];

test("`cleaned` does the three things the provider no longer does, and leaves the history as it was", () => {
  const messages = untidy();
  const once = cleaned(messages);
  assert.deepEqual(messages, untidy());
  const call = { type: "tool_call", id: "call_fitted_0", name: "get_weather", input: {} } as const;
  assert.deepEqual(once, [
    user(textPart("go")),
    { from: "model", end: "stop", content: [{ type: "native", provider: "openai", value: reasoned }, textPart("Checking."), call] },
    { from: "tool", content: [notRun(call)] },
    user(textPart("never mind")),
  ]);
  // Not cleaned, the other provider's part is sent as it came, the id as it is, and no result.
  assert.deepEqual(
    asked({ messages: messages as OpenAIMessage[] }).input.map((sent: any) => sent.type),
    ["message", "reasoning", "thinking", "message", "function_call", "message"],
  );
  assert.deepEqual(
    asked({ messages: once as OpenAIMessage[] }).input.map((sent: any) => sent.type),
    ["message", "reasoning", "message", "function_call", "function_call_output", "message"],
  );
});

test("cleaned twice is cleaned once, and a history that needs nothing is given back as it is", () => {
  const once = cleaned(untidy());
  assert.deepEqual(cleaned(once), once);
  assert.equal(cleaned(once), once);
  const tidy: PortableMessage[] = [user(textPart("hi")), { from: "model", content: [textPart("Hello.")], end: "stop" }];
  assert.equal(cleaned(tidy), tidy);
});

test("each piece `cleaned` is made of does its one thing alone, and under another name it keeps that name's parts", () => {
  const messages = untidy();
  const answered = answerToolCalls(messages, notRun);
  assert.deepEqual(answered.map((m) => m.from), ["user", "model", "tool", "user"]);
  assert.equal(answered[1], messages[1]);
  assert.deepEqual([fitsId("x".repeat(65)), fitsId("weird id/with:chars"), fitsId("")], [false, true, false]);
  const fitted = fitToolIds(messages, fitsId, freshId);
  assert.equal((fitted[1]!.content.at(-1) as { id: string }).id, "call_fitted_0");
  assert.deepEqual(fitted.map((m) => m.from), ["user", "model", "user"]);
  // Under the other's name, it is OpenAI's part that is left out.
  assert.deepEqual(
    named("other").cleaned(messages)[1]!.content.flatMap((part) => (part.type === "native" ? [part.provider] : [])),
    ["other"],
  );
});

test("a call's id that OpenAI would refuse is sent as it is; `cleaned` makes it acceptable, and it still pairs with its result", () => {
  const long = "x".repeat(65);
  const messages: OpenAIMessage[] = [
    {
      from: "model",
      content: [
        { type: "tool_call", id: long, name: "a", input: {} },
        { type: "tool_call", id: "toolu_01A", name: "b", input: {} },
      ],
      end: "stop",
    },
    {
      from: "tool",
      content: [
        { type: "tool_result", id: long, content: [textPart("1")] },
        { type: "tool_result", id: "toolu_01A", content: [textPart("2")] },
      ],
    },
  ];
  // The provider replaces no id.
  assert.deepEqual(
    asked({ messages }).input.map((sent: any) => sent.call_id),
    [long, "toolu_01A", long, "toolu_01A"],
  );
  assert.deepEqual(
    asked({ messages: cleaned(messages) }).input.map((sent: any) => sent.call_id),
    ["call_fitted_0", "toolu_01A", "call_fitted_0", "toolu_01A"],
  );
});

// Anthropic's SDK, with fetch replaced the same way.
const claudeSays = (words: string) =>
  [
    {
      type: "message_start",
      message: {
        id: "msg_a",
        type: "message",
        role: "assistant",
        model: "c",
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 1 },
      },
    },
    {
      type: "content_block_start",
      index: 0,
      content_block: { type: "thinking", thinking: "", signature: "" },
    },
    {
      type: "content_block_delta",
      index: 0,
      delta: { type: "signature_delta", signature: "sig" },
    },
    { type: "content_block_stop", index: 0 },
    {
      type: "content_block_start",
      index: 1,
      content_block: { type: "text", text: "" },
    },
    {
      type: "content_block_delta",
      index: 1,
      delta: { type: "text_delta", text: words },
    },
    { type: "content_block_stop", index: 1 },
    {
      type: "message_delta",
      delta: { stop_reason: "end_turn", stop_sequence: null },
      usage: { output_tokens: 5 },
    },
    { type: "message_stop" },
  ];

test("one history across the two real providers, each with its own `cleaned` before it: each gets its own private parts back, and only its own", async () => {
  const toOpenAI: any[] = [];
  const toAnthropic: any[] = [];
  const thinksThenSays = (words: string) =>
    sse([...thinks(0), ...speaks(1, "msg_1", [words]), finish()]);
  const bare = gptWith(
    client(toOpenAI, thinksThenSays("O1"), thinksThenSays("O2")),
  );
  // Each vendor's cleaning goes before its own provider.
  const gpt: Provider<PortableMessage, any> = (request) =>
    bare({ ...request, messages: cleaned(request.messages) });
  const claude = anthropic(
    new Anthropic({
      apiKey: "test",
      fetch: async (_url, init) => {
        toAnthropic.push(JSON.parse(String(init?.body)));
        return new Response(sse(claudeSays(`A${toAnthropic.length}`)), {
          headers: { "content-type": "text/event-stream" },
        });
      },
    }),
  );
  const messages: PortableMessage[] = [];
  const hit = async (
    provider: Provider<PortableMessage, PortableMessage["content"][number]>,
    prompt: string,
  ) => {
    messages.push(user(textPart(prompt)));
    messages.push(...(await collect(provider({ messages }))));
  };
  const viaClaude: Provider<PortableMessage, any> = (request) =>
    claude({
      ...request,
      messages: forClaude(request.messages),
      settings: { model: "claude-opus-5-5", max_tokens: 1024 },
    });
  await hit(gpt, "one");
  await hit(viaClaude, "two");
  await hit(gpt, "three");
  await hit(viaClaude, "four");

  // To OpenAI: its own reasoning goes back; Anthropic's turn is its words alone.
  assert.deepEqual(
    toOpenAI[1].input.map((sent: any) => sent.type),
    ["message", "reasoning", "message", "message", "message", "message"],
  );
  assert.deepEqual(toOpenAI[1].input[4], {
    type: "message",
    role: "assistant",
    content: "A1",
  });
  // To Anthropic: its own thinking goes back; OpenAI's turns are their words alone.
  const last = toAnthropic[1].messages;
  assert.deepEqual(last[1].content, [{ type: "text", text: "O1" }]);
  assert.deepEqual(
    last[3].content.map((block: any) => block.type),
    ["thinking", "text"],
  );
  assert.deepEqual(last[5].content, [{ type: "text", text: "O2" }]);
  // The history itself lost nothing.
  const owners = messages.flatMap((m) =>
    m.from === "model"
      ? m.content.flatMap((p) => (p.type === "native" ? [p.provider] : []))
      : [],
  );
  assert.deepEqual(owners, ["openai", "anthropic", "openai", "anthropic"]);
});

test("hints: a cache breakpoint on a user's part reaches OpenAI, and nothing else in the field does", () => {
  const breakpoint = { mode: "explicit" as const };
  const { input } = asked({
    messages: [
      user(
        {
          type: "text",
          text: "long",
          settings: {
            openai: { prompt_cache_breakpoint: breakpoint, other: 1 } as object,
            anthropic: { cache_control: { type: "ephemeral" } },
          },
        },
        {
          ...file("image/png", new Uint8Array([1, 2, 3])),
          settings: { openai: { detail: "low" } },
        },
      ),
      {
        from: "model",
        content: [{ type: "tool_call", id: "call_1", name: "read", input: {} }],
        end: "stop",
      },
      {
        from: "tool",
        content: [
          {
            type: "tool_result",
            id: "call_1",
            // A hint inside a tool result is not read.
            content: [
              {
                ...file("image/png", new Uint8Array([1, 2, 3])),
                settings: { openai: { detail: "low" } },
              },
            ],
          },
        ],
      },
    ],
  });
  assert.deepEqual(input[0].content, [
    { type: "input_text", text: "long", prompt_cache_breakpoint: breakpoint },
    { type: "input_image", image_url: "data:image/png;base64,AQID", detail: "low" },
  ]);
  assert.deepEqual(input[2].output, [
    { type: "input_image", image_url: "data:image/png;base64,AQID" },
  ]);
});

test("files: an image goes as an image, anything else as a file, by its bytes or by link", () => {
  const pdf = file("application/pdf", new Uint8Array([1, 2, 3]));
  const named = { ...pdf, settings: { openai: { filename: "report.pdf" } } };
  const { input } = asked({
    messages: [
      user(
        file("image/png", new URL("https://example.com/cat.png")),
        named,
        file("application/pdf", new URL("https://example.com/report.pdf")),
      ),
    ],
  });
  assert.deepEqual(input[0].content, [
    // How closely an image is looked at is not said unless the file says it.
    { type: "input_image", image_url: "https://example.com/cat.png" },
    { type: "input_file", file_data: "data:application/pdf;base64,AQID", filename: "report.pdf" },
    { type: "input_file", file_url: "https://example.com/report.pdf" },
  ]);
  assert.throws(
    () => asked({ messages: [user({ type: "file", mediaType: "image/png" } as never)] }),
    /openai: a file part needs/,
  );
});

test("a file's bytes need a name, which OpenAI asks for and a file part lacks: without one the file is refused here, saying where it goes", async () => {
  const pdf = file("application/pdf", new Uint8Array([1, 2, 3]));
  const sent: any[] = [];
  await assert.rejects(
    collect(gptWith(client(sent))({ messages: [user(pdf)] })),
    /openai: a application\/pdf file sent as bytes needs a name, in the file's settings\.openai\.filename/,
  );
  assert.equal(sent.length, 0);

  // Inside a tool result too, where the name is read as it is in a message.
  const history = (given: typeof pdf): OpenAIMessage[] => [
    { from: "model", content: [{ type: "tool_call", id: "call_1", name: "read", input: {} }], end: "stop" },
    { from: "tool", content: [{ type: "tool_result", id: "call_1", content: [given] }] },
  ];
  assert.throws(() => asked({ messages: history(pdf) }), /settings\.openai\.filename/);
  const named = { ...pdf, settings: { openai: { filename: "report.pdf" } } };
  assert.deepEqual(asked({ messages: history(named) }).input[1].output, [
    { type: "input_file", file_data: "data:application/pdf;base64,AQID", filename: "report.pdf" },
  ]);
  // A name another provider was given is not this one's.
  const theirs = { ...pdf, settings: { anthropic: { title: "report.pdf" } } };
  assert.throws(() => asked({ messages: [user(theirs)] }), /settings\.openai\.filename/);
});

test("a system part that is not text, and a part of no known type, are refused here", () => {
  assert.throws(
    () => asked({ system: [{ type: "file" } as never], messages: hi }),
    /openai: cannot send a "file" part/,
  );
  assert.throws(
    () => asked({ messages: [{ from: "model", content: [{ type: "audio" } as never] }] }),
    /openai: cannot send a "audio" part/,
  );
});

test("a tool's settings for OpenAI are sent as they are, and cannot replace what the tool is", () => {
  const strict: OpenAITool = {
    ...weather,
    settings: {
      openai: { strict: true, defer_loading: true, name: "other" } as object,
      anthropic: { cache_control: { type: "ephemeral" } },
    },
  };
  assert.deepEqual(asked({ messages: hi, tools: [strict] }).tools, [
    {
      strict: true,
      defer_loading: true,
      type: "function",
      name: "get_weather",
      description: "Weather.",
      parameters: { type: "object" },
    },
  ]);
});

test("a tool written as a constant may say who calls it", () => {
  // `as const` makes the list one that cannot be changed, which the SDK's own type does not take.
  const callable = {
    name: "get_weather",
    description: "Weather.",
    schema: { type: "object" },
    settings: { openai: { allowed_callers: ["programmatic"] } },
  } as const satisfies ToolSpec;
  const tool: OpenAITool = callable;
  assert.deepEqual(asked({ messages: hi, tools: [tool] }).tools, [
    {
      allowed_callers: ["programmatic"],
      type: "function",
      name: "get_weather",
      description: "Weather.",
      parameters: { type: "object" },
    },
  ]);
});

test("usage: cached tokens are counted within the input, and reasoning within the output", async () => {
  const counted = {
    input_tokens: 4018,
    input_tokens_details: { cached_tokens: 3840, cache_write_tokens: 100 },
    output_tokens: 50,
    output_tokens_details: { reasoning_tokens: 32 },
    total_tokens: 4068,
  };
  const reply = await collect(
    gptWith(client([], says("Hi.", { usage: counted })))({ messages: hi }),
  );
  assert.deepEqual(totalUsage(reply), {
    input: 4018,
    output: 50,
    cacheRead: 3840,
    cacheWrite: 100,
    reasoning: 32,
  });
  // A response that reports no usage ends with none.
  const [bare] = await collect(
    gptWith(client([], says("Hi.", { usage: undefined })))({ messages: hi }),
  );
  assert.ok(bare?.from === "model" && bare.usage === undefined);
});

test("how a turn ends: cut off is 'length', filtered is 'refusal', a reason this version does not know is 'unknown'", async () => {
  const ends = async (reason: string | undefined) => {
    const reply = sse([
      ...speaks(0, "msg_1", ["So"]),
      finish(
        { status: "incomplete", incomplete_details: { reason } },
        "response.incomplete",
      ),
    ]);
    const [turn] = await collect(gptWith(client([], reply))({ messages: hi }));
    return turn?.from === "model" ? turn.end : undefined;
  };
  assert.equal(await ends("max_output_tokens"), "length");
  assert.equal(await ends("content_filter"), "refusal");
  assert.equal(await ends("something_new"), "unknown");
  assert.equal(await ends(undefined), "unknown");
});

test("a refusal is the model's own words: they are text, and the turn ends as a refusal", async () => {
  const declined = { type: "message", id: "msg_1", role: "assistant" };
  const reply = sse([
    {
      type: "response.output_item.added",
      output_index: 0,
      item: { ...declined, content: [] },
    },
    { type: "response.refusal.delta", output_index: 0, content_index: 0, delta: "I can" },
    { type: "response.refusal.delta", output_index: 0, content_index: 0, delta: "not." },
    {
      type: "response.output_item.done",
      output_index: 0,
      item: { ...declined, content: [{ type: "refusal", refusal: "I cannot." }] },
    },
    finish(),
  ]);
  const [turn] = await collect(gptWith(client([], reply))({ messages: hi }));
  assert.ok(turn?.from === "model");
  assert.equal(turn.end, "refusal");
  assert.deepEqual(turn.content, [
    { type: "text", text: "I cannot.", details: { openai: { id: "msg_1" } } },
  ]);
});

test("a response that failed, and a stream that stops short, throw: no end is made up", async () => {
  const failed = sse([
    ...speaks(0, "msg_1", ["So"]).slice(0, 3),
    finish(
      { status: "failed", error: { code: "server_error", message: "It broke." } },
      "response.failed",
    ),
  ]);
  const chunks: string[] = [];
  await assert.rejects(async () => {
    for await (const chunk of gptWith(client([], failed))({ messages: hi }))
      chunks.push(chunk.type);
  }, /openai: It broke\./);
  assert.deepEqual(chunks, ["text"]);

  const short = sse(speaks(0, "msg_1", ["So"]));
  await assert.rejects(
    collect(gptWith(client([], short))({ messages: hi })),
    /openai: the stream ended before the response did/,
  );
  // The SDK throws for an error event itself; `read` holds any other stream to the same.
  await assert.rejects(
    collect(read(events({ type: "error", message: "Too many.", code: null, param: null }))),
    /openai: Too many\./,
  );
  // As OpenAI sends the event, which is not as the SDK types it: the message is inside `error`.
  const sent = {
    type: "error",
    error: { type: "external_connector_error", code: "http_error", message: "No such server.", param: "tools" },
  };
  await assert.rejects(collect(read(events(sent))), (thrown: Error) => {
    assert.equal(thrown.message, "openai: No such server.");
    assert.deepEqual(thrown.cause, sent);
    return true;
  });
  // With no message in either place, the error still says something.
  await assert.rejects(collect(read(events({ type: "error" }))), /openai: the stream gave an error/);
});

test("abort: the signal cancels the request and the stream throws", async () => {
  let fetched: AbortSignal | undefined;
  const hanging = new OpenAI({
    apiKey: "test",
    maxRetries: 0,
    fetch: async (_url, init) => {
      fetched = init?.signal ?? undefined;
      const opening = new TextEncoder().encode(
        sse(speaks(0, "msg_1", ["hi"]).slice(0, 3)),
      );
      const body = new ReadableStream({
        start: (c) => {
          c.enqueue(opening);
          init?.signal?.addEventListener("abort", () =>
            c.error(init.signal?.reason),
          );
        },
      });
      return new Response(body, {
        headers: { "content-type": "text/event-stream" },
      });
    },
  });
  const controller = new AbortController();
  const chunks: string[] = [];
  const running = (async () => {
    for await (const chunk of gptWith(hanging)({
      messages: hi,
      signal: controller.signal,
    }))
      chunks.push(chunk.type);
  })();
  await new Promise((resolve) => setTimeout(resolve, 20));
  controller.abort();
  await assert.rejects(running);
  assert.deepEqual(chunks, ["text"]);
  assert.equal(fetched?.aborted, true);
});

test("a history is plain JSON: stored and loaded, it is equal and sends the same request", async () => {
  const gpt = gptWith(client([], thinksThenCalls));
  const messages: OpenAIMessage[] = [user(textPart("weather?"))];
  messages.push(...(await collect(gpt({ messages, tools: [weather] }))));
  messages.push({ from: "tool", content: pendingToolCalls(messages).map(answered) });
  const loaded: OpenAIMessage[] = JSON.parse(JSON.stringify(messages));
  assert.deepEqual(loaded, messages);
  assert.deepEqual(asked({ messages: loaded }), asked({ messages }));
});

test("a picture the model drew is a file, with the rest of the drawing in its details; it goes back to OpenAI as the drawing it was", async () => {
  const drawing = {
    type: "image_generation_call",
    id: "ig_1",
    status: "completed",
    output_format: "webp",
    revised_prompt: "A red circle.",
    result: "AQID",
  };
  const { result, ...rest } = drawing;
  const reply = sse([
    ...item(0, { ...drawing, status: "in_progress", result: null }, drawing),
    finish(),
  ]);
  const messages: OpenAIMessage[] = [user(textPart("draw"))];
  messages.push(...(await collect(gptWith(client([], reply))({ messages }))));
  const turn = messages[1];
  assert.deepEqual(turn?.content, [
    { type: "file", mediaType: "image/webp", data: "AQID", details: { openai: rest } },
  ]);
  assert.deepEqual(asked({ messages }).input[1], drawing);

  // A drawing that failed holds no picture, and is a native part.
  const failed = { type: "image_generation_call", id: "ig_2", status: "failed", result: null };
  const [none] = await collect(
    gptWith(client([], sse([...item(0, failed), finish()])))({ messages: hi }),
  );
  assert.deepEqual(none?.content, [
    { type: "native", provider: "openai", value: failed },
  ]);

  // Any other file in a model turn is refused: OpenAI's API takes none there.
  assert.throws(
    () =>
      asked({
        messages: [
          { from: "model", content: [file("image/png", new Uint8Array([1]))], end: "stop" },
        ],
      }),
    /openai: cannot send a file in a model turn/,
  );
});

test("non-tool_result parts and malformed entries in a tool message are refused with a named error", () => {
  const shot = file("image/png", new Uint8Array([1, 2, 3]));
  assert.throws(
    () => asked({ messages: [{ from: "tool", content: [shot] } as never] }),
    /^Error: openai: cannot send a "file" part in a tool message$/,
  );
  assert.throws(
    () => asked({ messages: [{ from: "tool", content: [textPart("hi")] } as never] }),
    /^Error: openai: cannot send a "text" part in a tool message$/,
  );
  assert.throws(
    () => asked({ messages: [{ from: "tool", content: [null] } as never] }),
    /^Error: openai: cannot send a non-tool_result value in a tool message$/,
  );
  assert.throws(
    () =>
      asked({
        messages: [
          { from: "tool", content: [{ type: "tool_result", id: "1", content: "oops" }] } as never,
        ],
      }),
    /^Error: openai: a tool_result needs a content list$/,
  );
  assert.throws(
    () => asked({ messages: [{ from: "tool", content: "oops" } as never] }),
    /^Error: openai: a "tool" message needs a content list$/,
  );
});

test("a source is told when OpenAI tells of it, after the text so far, and says where its passage begins", async () => {
  // OpenAI counts whole characters: the emoji is one to it, and two to a string.
  const pieces = ["🙂 Node is at 26. (", "nodejs.org", ")\n", "And more."];
  const annotation = {
    type: "url_citation",
    start_index: 17,
    end_index: 29,
    title: "Node.js",
    url: "https://nodejs.org/",
  };
  const message = { type: "message", id: "msg_1", role: "assistant" };
  const delta = (delta: string) => ({
    type: "response.output_text.delta",
    output_index: 0,
    content_index: 0,
    delta,
  });
  const reply = sse([
    { type: "response.output_item.added", output_index: 0, item: { ...message, content: [] } },
    ...pieces.slice(0, 3).map(delta),
    {
      type: "response.output_text.annotation.added",
      output_index: 0,
      content_index: 0,
      annotation_index: 0,
      annotation,
    },
    delta(pieces[3]!),
    {
      type: "response.output_item.done",
      output_index: 0,
      item: {
        ...message,
        content: [{ type: "output_text", text: pieces.join(""), annotations: [annotation] }],
      },
    },
    finish(),
  ]);
  const messages: OpenAIMessage[] = [user(textPart("node?"))];
  messages.push(...(await collect(gptWith(client([], reply))({ messages }))));
  const content = messages[1]!.content;
  assert.deepEqual(content.map((part) => part.type), ["text", "source", "text"]);
  assert.deepEqual(content[1], {
    type: "source",
    span: 12,
    inset: 1,
    title: "Node.js",
    url: "https://nodejs.org/",
    details: { openai: annotation },
  });
  // `inset` excludes the line break that came in the same piece after the passage.
  assert.ok(isSource(content[1]!));
  assert.equal(supported(content, 1), "(nodejs.org)");
  // It was told once: the whole message, when it arrives, tells nothing again.
  // No source is sent back, and the text around it goes back as one message.
  assert.deepEqual(asked({ messages }).input[1], {
    type: "message",
    role: "assistant",
    content: pieces.join(""),
  });
});

test("whole-message annotations with end_index set exact span and inset, including across non-BMP code points", async () => {
  const whole = "🚀 Rocket Café opens at 07:30 daily, and espresso is 5.50 CHF.";
  // OpenAI indices are Unicode code points: 🚀 is 1 code point (2 UTF-16 units).
  const cpIndex = (needle: string) => [...whole.slice(0, whole.indexOf(needle))].length;
  const cpLen = (s: string) => [...s].length;
  const firstPhrase = "07:30 daily";
  const secondPhrase = "5.50 CHF";
  const a1 = {
    type: "url_citation",
    start_index: cpIndex(firstPhrase),
    end_index: cpIndex(firstPhrase) + cpLen(firstPhrase),
    title: "Hours",
    url: "https://example.com/hours",
  };
  const a2 = {
    type: "url_citation",
    start_index: cpIndex(secondPhrase),
    end_index: cpIndex(secondPhrase) + cpLen(secondPhrase),
    title: "Menu",
    url: "https://example.com/menu",
  };
  const reply = await collect(
    read(
      events(
        {
          type: "response.output_item.done",
          output_index: 0,
          item: {
            type: "message",
            id: "msg_whole",
            role: "assistant",
            content: [{ type: "output_text", text: whole, annotations: [a1, a2] }],
          },
        },
        finish(),
      ),
    ),
  );
  const content = reply[0]!.content;
  assert.equal(supported(content, 1), firstPhrase);
  assert.equal(supported(content, 2), secondPhrase);
  assert.deepEqual(content[1], {
    type: "source",
    span: firstPhrase.length,
    inset: whole.length - (whole.indexOf(firstPhrase) + firstPhrase.length),
    title: "Hours",
    url: "https://example.com/hours",
    details: { openai: a1 },
  });
  assert.deepEqual(content[2], {
    type: "source",
    span: secondPhrase.length,
    inset: 1,
    title: "Menu",
    url: "https://example.com/menu",
    details: { openai: a2 },
  });
});

test("a message that was never told in pieces is told whole, with its sources after it", async () => {
  const annotation = { type: "file_citation", file_id: "file_1", filename: "notes.txt", index: 5 };
  const whole = {
    type: "message",
    id: "msg_1",
    role: "assistant",
    content: [{ type: "output_text", text: "Hello.", annotations: [annotation] }],
  };
  const reply = collect(
    read(
      events(
        { type: "response.output_item.done", output_index: 0, item: whole },
        finish(),
      ),
    ),
  );
  assert.deepEqual((await reply)[0]?.content, [
    { type: "text", text: "Hello." },
    // An annotation that names a place and no passage has no span.
    { type: "source", title: "notes.txt", details: { openai: annotation } },
  ]);
});

test("text from two of OpenAI's messages goes back as two, each with its phase", () => {
  const { input } = asked({
    messages: [
      {
        from: "model",
        content: [
          { type: "text", text: "Looking. ", details: { openai: { id: "msg_1", phase: "commentary" } } },
          { type: "reasoning", text: "shown" },
          { type: "text", text: "Still looking." },
          { type: "text", text: "Found it.", details: { openai: { id: "msg_2", phase: "final_answer" } } },
        ],
        end: "stop",
      },
    ],
  });
  assert.deepEqual(input, [
    { type: "message", role: "assistant", content: "Looking. Still looking.", phase: "commentary" },
    { type: "message", role: "assistant", content: "Found it.", phase: "final_answer" },
  ]);
});

test("a shape is asked for as OpenAI's format: its schema as it was written, under the name its settings say", () => {
  const schema = {
    type: "object",
    properties: { kind: { const: "cat" }, owner: { type: "string" } },
    required: ["kind"],
  } as const;
  const named = { schema, settings: { openai: { name: "pet" } } };
  // Nothing is added: no `strict`, and no change to the schema.
  assert.deepEqual(asked({ messages: hi, shape: named }).text, {
    format: { name: "pet", type: "json_schema", schema },
  });
  // Whether the model is held to the schema is the shape's to say, and is sent as said.
  const held = { schema, settings: { openai: { name: "pet", description: "A pet.", strict: true } } };
  assert.deepEqual(asked({ messages: hi, shape: held }).text.format, {
    name: "pet",
    description: "A pet.",
    strict: true,
    type: "json_schema",
    schema,
  });
  // The shape shares `text` with the request's settings, and is used in place of a format there.
  const body = asked(
    { messages: hi, shape: named },
    { ...options, text: { verbosity: "low", format: { type: "text" } } },
  );
  assert.deepEqual(body.text, {
    verbosity: "low",
    format: { name: "pet", type: "json_schema", schema },
  });
  // What the format is cannot be set among its settings.
  const sly = { schema, settings: { openai: { name: "pet", type: "text", schema: {} } as never } };
  assert.deepEqual(asked({ messages: hi, shape: sly }).text.format, {
    name: "pet",
    type: "json_schema",
    schema,
  });
});

test("a shape needs a name, which OpenAI asks for and a shape lacks: without one the request is refused here, saying where it goes", async () => {
  const schema = { type: "object", properties: {} };
  const sent: any[] = [];
  for (const shape of [
    { schema },
    { schema, settings: {} },
    { schema, settings: { anthropic: { name: "pet" } } },
  ])
    await assert.rejects(
      collect(gptWith(client(sent))({ messages: hi, shape: shape as never })),
      /openai: a shape needs a name, in the shape's settings\.openai\.name/,
    );
  assert.equal(sent.length, 0);
});

test("a request's settings for OpenAI are sent as they are, and cannot replace what the request is", () => {
  const body = asked(
    { system: [textPart("Mine.")], messages: hi },
    {
      model: "gpt-5.4-mini",
      store: false,
      include: ["reasoning.encrypted_content"],
      reasoning: { effort: "low" },
      input: "Not this.",
      instructions: "Nor this.",
      stream: false,
    } as never,
  );
  assert.deepEqual(body, {
    model: "gpt-5.4-mini",
    store: false,
    include: ["reasoning.encrypted_content"],
    reasoning: { effort: "low" },
    instructions: "Mine.",
    input: [{ type: "message", role: "user", content: [{ type: "input_text", text: "hi" }] }],
    stream: true,
  });
  // With no system prompt, instructions in the settings are still not sent.
  assert.equal("instructions" in asked({ messages: hi }, { ...options, instructions: "No." } as never), false);
});

test("a request with no settings is refused here, and nothing is sent", async () => {
  const sent: any[] = [];
  for (const settings of [undefined, null, "gpt-5.4-mini", [options]])
    await assert.rejects(
      collect(openai(client(sent))({ messages: hi, settings } as never)),
      /openai: a request needs this provider's settings, in settings: /,
    );
  assert.equal(sent.length, 0);
  // Settings that are there are sent as they are, whatever they hold. Ones written for another
  // vendor carry no name to tell them by: what to make of them is OpenAI's to say.
  const theirs = { model: "claude-opus-5-5", max_tokens: 1024 };
  const body = asked({ messages: hi }, theirs as never);
  assert.deepEqual([body.model, body.max_tokens], ["claude-opus-5-5", 1024]);
});

test("OpenAI's own tools go in its settings and are sent as they are, before the request's, whatever their names; a function there is refused", () => {
  const search = { type: "web_search" as const };
  const custom = { type: "custom" as const, name: "get_weather" };
  const body = asked(
    { messages: hi, tools: [weather] },
    { ...options, tools: [search, custom] },
  );
  // Every one is sent. A tool of OpenAI's and one of the request's with its name both go:
  // the provider takes neither out, and OpenAI took both when it was tried.
  assert.deepEqual(
    body.tools.map((tool: any) => [tool.type, tool.name]),
    [["web_search", undefined], ["custom", "get_weather"], ["function", "get_weather"]],
  );
  assert.throws(
    () =>
      asked(
        { messages: hi },
        { ...options, tools: [{ type: "function", name: "mine" }] } as never,
      ),
    /openai: settings\.tools holds only tools OpenAI defines; a function of your own "mine" goes in the request's tools/,
  );
});

test("what OpenAI's tools did arrives as native parts, in order, and goes back as it came", async () => {
  const searched = { type: "web_search_call", id: "ws_1", status: "completed", action: { type: "search", query: "rain" } };
  const reply = sse([
    ...item(0, { ...searched, status: "in_progress" }, searched),
    ...speaks(1, "msg_1", ["It rains."]),
    finish(),
  ]);
  const messages: OpenAIMessage[] = [user(textPart("rain?"))];
  messages.push(...(await collect(gptWith(client([], reply))({ messages }))));
  assert.deepEqual(
    messages[1]!.content.map((part) => part.type),
    ["native", "text"],
  );
  // Not the caller's to run.
  assert.deepEqual(pendingToolCalls(messages), []);
  assert.deepEqual(asked({ messages }).input.slice(1), [
    searched,
    { type: "message", role: "assistant", content: "It rains." },
  ]);
});

test("a call to one of OpenAI's tools that the caller runs is a call like any other, and goes back as the kind it was", async () => {
  const shell = {
    type: "shell_call",
    id: "sh_1",
    call_id: "call_s",
    status: "completed",
    environment: null,
    action: { commands: ["pwd"], max_output_length: 4000, timeout_ms: null },
  };
  const patch = {
    type: "apply_patch_call",
    id: "apc_1",
    call_id: "call_p",
    status: "completed",
    operation: { type: "create_file", path: "rain.txt", diff: "+Soft rain.\n" },
  };
  const custom = { type: "custom_tool_call", id: "ctc_1", call_id: "call_c", name: "shout", input: "rain" };
  const computer = {
    type: "computer_call",
    id: "cu_1",
    call_id: "call_u",
    status: "completed",
    pending_safety_checks: [],
    actions: [{ type: "screenshot" }],
  };
  const reply = sse([
    ...item(0, shell),
    ...item(1, patch),
    ...item(2, custom),
    ...item(3, computer),
    finish(),
  ]);
  const messages: OpenAIMessage[] = [user(textPart("go"))];
  messages.push(...(await collect(gptWith(client([], reply))({ messages }))));
  const calls = pendingToolCalls(messages);
  assert.deepEqual(
    calls.map(({ id, name, input }) => ({ id, name, input })),
    [
      { id: "call_s", name: "shell", input: shell.action },
      { id: "call_p", name: "apply_patch", input: patch.operation },
      { id: "call_c", name: "shout", input: "rain" },
      { id: "call_u", name: "computer", input: computer.actions },
    ],
  );
  // The kind is in the call's details, where OpenAI's account of it is.
  assert.deepEqual(calls[0]!.details, {
    openai: { type: "shell_call", id: "sh_1", status: "completed", environment: null },
  });

  messages.push({
    from: "tool",
    content: [
      {
        ...toolResult(calls[0]!, []),
        settings: {
          openai: {
            output: [{ stdout: "/home/rain\n", stderr: "", outcome: { type: "exit", exit_code: 0 } }],
          },
        },
      },
      toolResult(calls[1]!, [textPart("No such folder.")], { error: true }),
      toolResult(calls[2]!, [textPart("RAIN")]),
      {
        ...toolResult(calls[3]!, [file("image/png", new Uint8Array([1, 2, 3]))]),
        settings: { openai: { acknowledged_safety_checks: [{ id: "sc_1" }] } },
      },
    ],
  });
  assert.deepEqual(asked({ messages }).input.slice(1), [
    shell,
    patch,
    custom,
    computer,
    {
      type: "shell_call_output",
      call_id: "call_s",
      output: [{ stdout: "/home/rain\n", stderr: "", outcome: { type: "exit", exit_code: 0 } }],
      max_output_length: 4000,
    },
    { type: "apply_patch_call_output", call_id: "call_p", status: "failed", output: "No such folder." },
    { type: "custom_tool_call_output", call_id: "call_c", output: "RAIN" },
    {
      type: "computer_call_output",
      call_id: "call_u",
      output: { type: "computer_screenshot", image_url: "data:image/png;base64,AQID" },
      acknowledged_safety_checks: [{ id: "sc_1" }],
    },
  ]);
});

test("a shell result's settings say what each command gave; a shell that OpenAI runs is not the caller's", async () => {
  const output = [
    { stdout: "", stderr: "not found\n", outcome: { type: "exit" as const, exit_code: 127 } },
    { stdout: "", stderr: "", outcome: { type: "timeout" as const } },
  ];
  const { input } = asked({
    messages: [
      {
        from: "model",
        content: [
          {
            type: "tool_call",
            id: "call_s",
            name: "shell",
            input: { commands: ["nope", "sleep 99"] },
            details: { openai: { type: "shell_call", id: "sh_1", status: "completed", environment: null } },
          },
        ],
        end: "stop",
      },
      {
        from: "tool",
        content: [
          { type: "tool_result", id: "call_s", content: [textPart("ignored")], settings: { openai: { output } } },
        ],
      },
    ],
  });
  assert.deepEqual(input[1], { type: "shell_call_output", call_id: "call_s", output });
  // Text cannot say how a command ended, and nothing is made up for it.
  assert.throws(
    () =>
      asked({
        messages: [
          {
            from: "model",
            content: [
              {
                type: "tool_call",
                id: "call_s",
                name: "shell",
                input: { commands: ["pwd"] },
                details: { openai: { type: "shell_call", id: "sh_1", status: "completed", environment: null } },
              },
            ],
            end: "stop",
          },
          { from: "tool", content: [{ type: "tool_result", id: "call_s", content: [textPart("/home")] }] },
        ],
      }),
    /openai: the result of a shell call says what each command gave, in the result's settings\.openai\.output/,
  );

  const hosted = {
    type: "shell_call",
    id: "sh_2",
    call_id: "call_h",
    status: "completed",
    environment: { type: "container_reference", container_id: "cntr_1" },
    action: { commands: ["pwd"], max_output_length: null, timeout_ms: null },
  };
  const reply = await collect(
    gptWith(client([], sse([...item(0, hosted), finish()])))({ messages: hi }),
  );
  assert.deepEqual(reply[0]?.content, [{ type: "native", provider: "openai", value: hosted }]);
  assert.deepEqual(pendingToolCalls(reply), []);
});

test("a call that a program of OpenAI's made is answered to that program", () => {
  const caller = { type: "program", caller_id: "prog_1" };
  const { input } = asked({
    messages: [
      {
        from: "model",
        content: [
          {
            type: "tool_call",
            id: "call_1",
            name: "get_weather",
            input: {},
            details: { openai: { type: "function_call", id: "fc_1", caller, namespace: "home" } as never },
          },
        ],
        end: "stop",
      },
      { from: "tool", content: [{ type: "tool_result", id: "call_1", content: [textPart("18C")] }] },
    ],
  });
  assert.deepEqual(input, [
    { type: "function_call", id: "fc_1", caller, namespace: "home", call_id: "call_1", name: "get_weather", arguments: "{}" },
    { type: "function_call_output", call_id: "call_1", output: "18C", caller },
  ]);
});

test("a call whose input never became JSON keeps the text the model wrote, and sends it back as it is", async () => {
  const broken = { ...weatherCall, arguments: '{"city":"Tor', status: "incomplete" };
  const reply = sse([
    ...item(0, broken),
    finish({ status: "incomplete", incomplete_details: { reason: "max_output_tokens" } }, "response.incomplete"),
  ]);
  const messages: OpenAIMessage[] = [user(textPart("weather?"))];
  messages.push(...(await collect(gptWith(client([], reply))({ messages }))));
  const [call] = messages[1]!.content;
  assert.ok(call?.type === "tool_call");
  assert.equal(call.input, '{"city":"Tor');
  // The turn was cut off, so the call is not pending and is never run.
  assert.deepEqual(pendingToolCalls(messages), []);
  assert.equal(asked({ messages }).input[1].arguments, '{"city":"Tor');
});

test("reasoning and tool input are never sent: with them in a history or taken out, the request is the same", async () => {
  const gpt = gptWith(client([], thinksThenCalls));
  const messages: OpenAIMessage[] = [user(textPart("weather?"))];
  let reply: Reply<OpenAIOut> = [];
  // Folded up to the last piece of the call's input, as a stream that broke off would leave it.
  for await (const chunk of gpt({ messages }))
    if (chunk.type !== "tool_call" && chunk.type !== "end")
      reply = append<OpenAIOut>(reply, chunk);
  const shown = [...messages, ...reply];
  assert.ok(shown[1]!.content.some((part) => part.type === "tool_input"));
  const without = shown.map((m) =>
    m.from === "model"
      ? { ...m, content: m.content.filter((p) => p.type !== "reasoning" && p.type !== "tool_input") }
      : m,
  ) as OpenAIMessage[];
  assert.deepEqual(asked({ messages: shown }), asked({ messages: without }));
});

test("a summary in several parts is told as paragraphs", async () => {
  const part = (summary_index: number, delta: string) => [
    { type: "response.reasoning_summary_part.added", output_index: 0, summary_index },
    { type: "response.reasoning_summary_text.delta", output_index: 0, summary_index, delta },
  ];
  const reply = await collect(
    read(
      events(
        { type: "response.output_item.added", output_index: 0, item: { type: "reasoning", id: "rs_1", summary: [] } },
        ...part(0, "First."),
        ...part(1, "Second."),
        finish(),
      ),
    ),
  );
  assert.deepEqual(reply[0]?.content, [{ type: "reasoning", text: "First.\n\nSecond." }]);
});

test("late output_item.done for an earlier reasoning item preserves tool_input -> tool_call adjacency and output_index order (#287)", async () => {
  // Exact Mistral /v1/responses SSE order: function_call(1) adds and streams deltas
  // before reasoning(0) emits output_item.done.
  const mistralOrder = [
    { type: "response.output_item.added", output_index: 0, item: { type: "reasoning", id: "rs_1", summary: [] } },
    { type: "response.reasoning_text.delta", item_id: "rs_1", output_index: 0, delta: "Check weather." },
    { type: "response.output_item.added", output_index: 1, item: { ...weatherCall, arguments: "", status: "in_progress" } },
    { type: "response.function_call_arguments.delta", item_id: "fc_1", output_index: 1, delta: '{"city":' },
    { type: "response.function_call_arguments.delta", item_id: "fc_1", output_index: 1, delta: '"Toronto"}' },
    { type: "response.output_item.done", output_index: 0, item: reasoning },
    { type: "response.output_item.done", output_index: 1, item: weatherCall },
    finish(),
  ];

  const streamed: string[] = [];
  const reply = await collect(
    (async function* () {
      for await (const chunk of read(events(...mistralOrder))) {
        streamed.push(chunk.type);
        yield chunk;
      }
    })(),
  );

  // Raw stream emits native reasoning first, then contiguous tool_input chunks directly followed by tool_call.
  assert.deepEqual(streamed, ["reasoning", "reasoning", "native", "tool_input", "tool_input", "tool_input", "tool_call", "end"]);
  // Folded content has no dangling tool_input, and keeps native reasoning before tool_call.
  assert.deepEqual(
    reply[0]?.content.map((p) => p.type),
    ["reasoning", "native", "tool_call"],
  );
  assert.deepEqual(reply[0]?.content[2], {
    type: "tool_call",
    id: "call_1",
    name: "get_weather",
    input: { city: "Toronto" },
    details: { openai: { type: "function_call", id: "fc_1", status: "completed" } },
  });
});

test("function_call completing before an earlier reasoning item still flushes native reasoning before tool_call", async () => {
  const reply = await collect(
    read(
      events(
        { type: "response.output_item.added", output_index: 0, item: { type: "reasoning", id: "rs_1", summary: [] } },
        { type: "response.reasoning_text.delta", item_id: "rs_1", output_index: 0, delta: "Thinking." },
        { type: "response.output_item.added", output_index: 1, item: { ...weatherCall, arguments: "", status: "in_progress" } },
        { type: "response.function_call_arguments.delta", item_id: "fc_1", output_index: 1, delta: '{"city":"Toronto"}' },
        { type: "response.output_item.done", output_index: 1, item: weatherCall },
        { type: "response.output_item.done", output_index: 0, item: reasoning },
        finish(),
      ),
    ),
  );

  assert.deepEqual(
    reply[0]?.content.map((p) => p.type),
    ["reasoning", "native", "tool_call"],
  );
});

test("interleaved parallel function calls keep each call's tool_input contiguous before its tool_call", async () => {
  const secondCall = { ...weatherCall, id: "fc_2", call_id: "call_2", arguments: '{"city":"Oslo"}' };
  const reply = await collect(
    read(
      events(
        { type: "response.output_item.added", output_index: 0, item: { ...weatherCall, arguments: "", status: "in_progress" } },
        { type: "response.function_call_arguments.delta", item_id: "fc_1", output_index: 0, delta: '{"city":' },
        { type: "response.output_item.added", output_index: 1, item: { ...secondCall, arguments: "", status: "in_progress" } },
        { type: "response.function_call_arguments.delta", item_id: "fc_2", output_index: 1, delta: '{"city":' },
        { type: "response.function_call_arguments.delta", item_id: "fc_1", output_index: 0, delta: '"Toronto"}' },
        { type: "response.output_item.done", output_index: 0, item: weatherCall },
        { type: "response.function_call_arguments.delta", item_id: "fc_2", output_index: 1, delta: '"Oslo"}' },
        { type: "response.output_item.done", output_index: 1, item: secondCall },
        finish(),
      ),
    ),
  );

  assert.deepEqual(
    reply[0]?.content.map((p) => (p.type === "tool_call" ? p.id : p.type)),
    ["call_1", "call_2"],
  );
});

test("an un-added item closing mid-call is deferred until the active tool_call completes", async () => {
  const reply = await collect(
    read(
      events(
        { type: "response.output_item.added", output_index: 1, item: { ...weatherCall, arguments: "", status: "in_progress" } },
        { type: "response.function_call_arguments.delta", item_id: "fc_1", output_index: 1, delta: '{"city":"Toronto"}' },
        { type: "response.output_item.done", output_index: 0, item: reasoning },
        { type: "response.output_item.done", output_index: 1, item: weatherCall },
        finish(),
      ),
    ),
  );

  assert.deepEqual(
    reply[0]?.content.map((p) => p.type),
    ["tool_call", "native"],
  );
});

test("incomplete response flushes held tool_input without synthesizing a tool_call", async () => {
  const reply = await collect(
    read(
      events(
        { type: "response.output_item.added", output_index: 0, item: { type: "reasoning", id: "rs_1", summary: [] } },
        { type: "response.output_item.added", output_index: 1, item: { ...weatherCall, arguments: "", status: "in_progress" } },
        { type: "response.function_call_arguments.delta", item_id: "fc_1", output_index: 1, delta: '{"city":"Tor' },
        {
          type: "response.incomplete",
          response: response({ status: "incomplete", incomplete_details: { reason: "max_output_tokens" } }),
        },
      ),
    ),
  );

  assert.deepEqual(reply[0]?.content, [
    { type: "reasoning", text: "" },
    { type: "tool_input", id: "call_1", name: "get_weather", text: '{"city":"Tor' },
  ]);
  assert.equal(reply[0]?.from === "model" ? reply[0].end : undefined, "length");
});

const asksWeather: OpenAIRequest = {
  messages: [user(textPart("weather?"))],
  tools: [weather],
  settings: options,
};

test("the provider is its two halves put together: it asks what `params` makes, and yields what `read` reads", async () => {
  const sent: any[] = [];
  const whole: object[] = [];
  for await (const chunk of openai(client(sent, thinksThenCalls))(asksWeather))
    whole.push(chunk);
  assert.deepEqual(sent[0], JSON.parse(JSON.stringify(params(asksWeather))));

  const halves: object[] = [];
  const stream = await client([], thinksThenCalls).responses.create(params(asksWeather));
  for await (const chunk of read(stream)) halves.push(chunk);
  assert.deepEqual(halves, whole);

  // The SDK's other streaming call takes the same body, and `read` its stream.
  const helped: object[] = [];
  for await (const chunk of read(client([], thinksThenCalls).responses.stream(params(asksWeather))))
    helped.push(chunk);
  assert.deepEqual(helped, whole);
});

test("the provider sends nothing until its stream is first read", async () => {
  const sent: any[] = [];
  const stream = openai(client(sent, says("Hi.")))(asksWeather);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(sent.length, 0);
  assert.equal(await text(stream), "Hi.");
  assert.equal(sent.length, 1);
});

test("the SDK's Azure client is taken as it is, and so is a client of your own with the one call", async () => {
  const urls: string[] = [];
  const azure = new AzureOpenAI({
    apiKey: "test",
    apiVersion: "2026-10-01",
    endpoint: "https://example.openai.azure.com",
    fetch: async (url) => {
      urls.push(String(url));
      return new Response(says("Hi."), { headers: { "content-type": "text/event-stream" } });
    },
  });
  assert.equal(await text(gptWith(azure)({ messages: hi })), "Hi.");
  assert.equal(new URL(urls[0]!).hostname, "example.openai.azure.com");

  const seen: unknown[] = [];
  const real = client([], says("Hi."));
  const watched: OpenAIClient = {
    responses: {
      create: (body, options) => {
        seen.push(body.model);
        return real.responses.create(body, options);
      },
    },
  };
  assert.equal(await text(gptWith(watched)({ messages: hi })), "Hi.");
  assert.deepEqual(seen, ["gpt-5.4-mini"]);
});

// Must compile: each client the SDK makes is one the provider takes.
export const taken = (own: OpenAI, azure: AzureOpenAI) => [openai(own), openai(azure)];

test("under another name the provider is the same but for the name: in what it yields, and in what it reads", async () => {
  const { provider, params: asks } = named("acme");
  const sent: any[] = [];
  const messages: OpenAIMessage<"acme">[] = [user(textPart("weather?"))];
  messages.push(
    ...(await collect(
      provider(client(sent, thinksThenCalls))({ messages, settings: options }),
    )),
  );
  const turn = messages[1]!;
  assert.ok(turn.from === "model");
  assert.deepEqual(
    turn.content.flatMap((part) => (part.type === "native" ? [part.provider] : [])),
    ["acme"],
  );
  assert.deepEqual(Object.keys(turn.details ?? {}), ["acme"]);
  assert.deepEqual(Object.keys(turn.content.at(-1)?.details ?? {}), ["acme"]);

  // Cleaned and sent under OpenAI's own name, nothing addressed to the vendor goes along:
  // not its reasoning, not the message's phase, and its call is a plain function's.
  const crossed = asked({ messages: cleaned(messages as unknown as OpenAIMessage[]) });
  assert.deepEqual(crossed.input.slice(1), [
    { type: "message", role: "assistant", content: "Checking." },
    { type: "function_call", call_id: "call_1", name: "get_weather", arguments: '{"city":"Toronto"}' },
    {
      type: "function_call_output",
      call_id: "call_1",
      output: "Not run: this call was never given a result.",
    },
  ]);
  // An error says whose it is.
  assert.throws(
    () => asks({ messages } as never),
    /acme: a request needs this provider's settings, in settings: /,
  );
});

// Must compile: a portable request with OpenAI's settings is one the provider
// takes, shape and all. Whether its shape says a name for OpenAI is found out
// when it is sent. And must not: an entry for OpenAI that leaves the name out.
export const portable = (client: OpenAI, request: Request<PortableMessage>) => {
  const settings = options;
  const native: NativePart | undefined = undefined;
  return [
    openai(client)({ ...request, settings }),
    openai(client)({
      ...request,
      // @ts-expect-error
      shape: { schema: {}, settings: { openai: { strict: true } } },
      settings,
    }),
    native,
  ];
};

// ── A name: one the compiler cannot see, and one every object inherits something under ──────────

// A history in which another provider, `other`, has a hint and a `details` on every part, on the
// turn, on a tool's result and on a tool. A provider under any other name passes over all of it.
const theirsOn = { settings: { other: { cache_control: { type: "ephemeral" } } }, details: { other: { id: "x" } } };
const withTheirs: PortableMessage[] = [
  user({ ...textPart("Hi."), ...theirsOn }),
  {
    from: "model",
    end: "stop",
    content: [{ ...textPart("Hello."), ...theirsOn }, { type: "tool_call", id: "call_1", name: "get_weather", input: {}, ...theirsOn }],
    ...theirsOn,
  },
  { from: "tool", content: [{ type: "tool_result", id: "call_1", content: [textPart("Sunny.")], ...theirsOn }] },
];
const theirTool = { name: "get_weather", description: "Weather.", schema: { type: "object" }, settings: { other: { strict: true } } };

test("under a name that every object inherits something under, only an entry of the object's own is read", () => {
  const sent = (name: string) =>
    JSON.stringify(named(name).params({ messages: withTheirs, tools: [theirTool], settings: options } as never));
  for (const name of ["__proto__", "constructor", "toString", "hasOwnProperty"])
    assert.equal(sent(name), sent("acme"), name);
});

// Must compile: with a name the compiler cannot see, such as one read from a setting, the types
// let go, and ordinary code is taken: a plain message, a portable history, and the provider's own
// reply sent back to it. With a literal name, hints and details are checked as before.
export const anyName = async (client: OpenAI, name: string, history: PortableMessage[]) => {
  const vendor = named(name).provider(client);
  vendor({ messages: [user(textPart("Hi."))], settings: options });
  vendor({ messages: history, settings: options });
  const reply = await collect(vendor({ messages: history, settings: options }));
  vendor({ messages: reply, settings: options });
};

// Collected turns keep OpenAIEnd's `details` type directly (#143).
export const collectedTurnDetails = async (sdk: OpenAI) => {
  const [turn] = await collect(
    openai(sdk)({ messages: [user(textPart("hi"))], settings: options }),
  );
  if (turn?.from === "model") {
    const totalTokens: number | undefined = turn.details?.openai?.usage?.total_tokens;
    const status: string | undefined = turn.details?.openai?.status;
    // @ts-expect-error wrong vendor namespace is unknown
    turn.details?.anthropic?.usage;
    void [totalTokens, status];
  }

  const [orTurn] = await collect(
    named("openrouter").provider(sdk)({
      messages: [user(textPart("hi"))],
      settings: options,
    }),
  );
  if (orTurn?.from === "model") {
    const orTokens: number | undefined = orTurn.details?.openrouter?.usage?.total_tokens;
    void orTokens;
  }
};

