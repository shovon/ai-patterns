import { test } from "node:test";
import assert from "node:assert/strict";
import Anthropic from "@anthropic-ai/sdk";
import {
  AnthropicBedrock,
  AnthropicBedrockMantle,
} from "@anthropic-ai/bedrock-sdk";
import { AnthropicFoundry } from "@anthropic-ai/foundry-sdk";
import { AnthropicVertex } from "@anthropic-ai/vertex-sdk";
import {
  anthropic,
  boundsInWords,
  cleaned,
  closed,
  fitsId,
  fitted,
  freshId,
  named,
  notRun,
  params,
  read,
  type AnthropicBody,
  type AnthropicClient,
  type AnthropicEnd,
  type AnthropicMessage,
  type AnthropicNative,
  type AnthropicOut,
  type AnthropicOwnTool,
  type AnthropicRequest,
  type AnthropicSettings,
  type AnthropicTool,
} from "./anthropic.ts";
import {
  answerToolCalls,
  append,
  collect,
  file,
  fitSchema,
  fitToolIds,
  isEnd,
  isSource,
  isText,
  isToolInput,
  parse,
  pendingToolCalls,
  supported,
  text,
  textPart,
  toolResult,
  totalUsage,
  user,
  type AnyMessage,
  type NativePart,
  type Part,
  type PortableMessage,
  type Provider,
  type ReasoningPart,
  type Reply,
  type Request,
  type SourcePart,
  type Takes,
  type TextPart,
  type ToolCall,
  type ToolInputPart,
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

const start = {
  type: "message_start",
  message: {
    id: "msg_1",
    type: "message",
    role: "assistant",
    model: "m",
    content: [],
    stop_reason: null,
    stop_sequence: null,
    usage: { input_tokens: 1, output_tokens: 1 },
  },
};
const finish = (stop_reason: string) => [
  {
    type: "message_delta",
    delta: { stop_reason, stop_sequence: null },
    usage: { output_tokens: 5 },
  },
  { type: "message_stop" },
];
const thinks = [
  {
    type: "content_block_start",
    index: 0,
    content_block: { type: "thinking", thinking: "", signature: "" },
  },
  {
    type: "content_block_delta",
    index: 0,
    delta: { type: "thinking_delta", thinking: "hmm" },
  },
  {
    type: "content_block_delta",
    index: 0,
    delta: { type: "signature_delta", signature: "sig" },
  },
  { type: "content_block_stop", index: 0 },
];
const speaks = (index: number, ...pieces: string[]) => [
  {
    type: "content_block_start",
    index,
    content_block: { type: "text", text: "" },
  },
  ...pieces.map((piece) => ({
    type: "content_block_delta",
    index,
    delta: { type: "text_delta", text: piece },
  })),
  { type: "content_block_stop", index },
];
const callsWeather = [
  {
    type: "content_block_start",
    index: 2,
    content_block: {
      type: "tool_use",
      id: "toolu_1",
      name: "get_weather",
      input: {},
    },
  },
  {
    type: "content_block_delta",
    index: 2,
    delta: { type: "input_json_delta", partial_json: '{"city":' },
  },
  {
    type: "content_block_delta",
    index: 2,
    delta: { type: "input_json_delta", partial_json: '"Toronto"}' },
  },
  { type: "content_block_stop", index: 2 },
];
const thinksThenCalls = sse([
  start,
  ...thinks,
  ...speaks(1, "Chec", "king."),
  ...callsWeather,
  ...finish("tool_use"),
]);
const thinksThenSays = (words: string) =>
  sse([start, ...thinks, ...speaks(1, words), ...finish("end_turn")]);
const says = (words: string) =>
  sse([start, ...speaks(0, words), ...finish("end_turn")]);

/** A client that answers each request with the next canned reply and records what was sent. */
const client = (sent: any[], ...replies: string[]) =>
  new Anthropic({
    apiKey: "test",
    fetch: async (_url, init) => {
      sent.push(JSON.parse(String(init?.body)));
      return new Response(replies[sent.length - 1], {
        headers: { "content-type": "text/event-stream" },
      });
    },
  });
const options = { model: "claude-opus-5-5", max_tokens: 1024 };
// The provider with the settings a test's requests share. It is made the way
// a program makes one: a function of its own around the provider, which puts
// the settings on each request.
const claudeWith =
  (client: Anthropic, settings: AnthropicSettings) =>
  (request: Omit<AnthropicRequest, "settings">) =>
    anthropic(client)({ ...request, settings });
// The same, with `cleaned` before it: a history is changed so that Anthropic
// will take it, by a function of the caller's own. The provider alone sends
// the history it is given.
const tidyWith =
  (client: Anthropic, settings: AnthropicSettings) =>
  (request: Omit<AnthropicRequest, "settings">) =>
    claudeWith(client, settings)({ ...request, messages: cleaned(request.messages) });
const weather: ToolSpec = {
  name: "get_weather",
  description: "Weather.",
  schema: { type: "object" },
};
// Running a tool is the caller's business: here every call comes to the same thing.
const answered = (call: ToolCall) => toolResult(call, [textPart("18C")]);
const blocks = (m: any) => m.content.map((b: any) => b.type).join("+");

test("a tool call is told as it is written: that it has begun, each piece of its input, then the call itself, whole", async () => {
  const provider = claudeWith(client([], thinksThenCalls), options);
  const chunks: object[] = [];
  let reply: Reply<AnthropicOut> = [];
  const growing: unknown[] = [];
  for await (const chunk of provider({ messages: [user(textPart("weather?"))] })) {
    chunks.push(chunk);
    reply = append(reply, chunk);
    growing.push(reply[0]?.content.at(-1));
  }
  const writes = (text: string) => ({
    type: "tool_input",
    id: "toolu_1",
    name: "get_weather",
    text,
  });
  const called = {
    type: "tool_call",
    id: "toolu_1",
    name: "get_weather",
    input: { city: "Toronto" },
  };
  // From the call's beginning to the call itself, in order; only the turn's end comes after.
  assert.deepEqual(chunks.slice(-5, -1), [
    writes(""),
    writes('{"city":'),
    writes('"Toronto"}'),
    called,
  ]);
  assert.equal((chunks.at(-1) as { type: string }).type, "end");
  // Folded as it arrives, the input is one part that grows, and the call takes its place.
  assert.deepEqual(growing.slice(-5), [
    writes(""),
    writes('{"city":'),
    writes('{"city":"Toronto"}'),
    called,
    called,
  ]);
  assert.ok(!reply[0]?.content.some(isToolInput));
});

test("reply: text streams; a tool call is left whole; thinking is told as reasoning and arrives whole as a native part", async () => {
  const provider = claudeWith(client([], thinksThenCalls), options);
  const reply = await collect(provider({ messages: [user(textPart("weather?"))] }));
  assert.equal(reply.length, 1);
  const [turn] = reply;
  assert.ok(turn?.from === "model" && turn.end === "stop");
  assert.deepEqual(turn.content, [
    { type: "reasoning", text: "hmm" },
    {
      type: "native",
      provider: "anthropic",
      value: { type: "thinking", thinking: "hmm", signature: "sig" },
    },
    { type: "text", text: "Checking." },
    {
      type: "tool_call",
      id: "toolu_1",
      name: "get_weather",
      input: { city: "Toronto" },
    },
  ]);
  // The value keeps Anthropic's own type: plain narrowing reaches its fields.
  const [, first] = turn.content;
  assert.ok(
    first?.type === "native" &&
      first.value.type === "thinking" &&
      first.value.signature === "sig",
  );
});

test("request: each origin is translated to its role; the model turn echoes back unchanged", async () => {
  const sent: any[] = [];
  const provider = claudeWith(
    client(sent, thinksThenCalls, says("ok")),
    options,
  );
  const messages: AnthropicMessage[] = [
    user(file("image/png", new Uint8Array([1, 2, 3])), textPart("weather?")),
  ];
  messages.push(...(await collect(provider({ messages }))));
  messages.push({
    from: "tool",
    content: [
      {
        type: "tool_result",
        id: "toolu_1",
        content: [{ type: "text", text: "18C" }],
      },
    ],
  });
  await collect(provider({ system: [textPart("Be brief.")], messages, tools: [weather] }));

  const body = sent[1];
  assert.equal(body.system, "Be brief.");
  assert.deepEqual(body.tools, [
    {
      name: "get_weather",
      description: "Weather.",
      input_schema: { type: "object" },
    },
  ]);
  assert.deepEqual(
    body.messages.map((m: any) => m.role),
    ["user", "assistant", "user"],
  );
  assert.deepEqual(body.messages[0].content[0], {
    type: "image",
    source: { type: "base64", media_type: "image/png", data: "AQID" },
  });
  assert.deepEqual(body.messages[1].content[0], {
    type: "thinking",
    thinking: "hmm",
    signature: "sig",
  });
  assert.equal(blocks(body.messages[1]), "thinking+text+tool_use");
  assert.deepEqual(body.messages[2].content, [
    {
      type: "tool_result",
      tool_use_id: "toolu_1",
      content: [{ type: "text", text: "18C" }],
    },
  ]);
});

test("an empty list of tools is the same as none: the request does not mention tools", async () => {
  const sent: any[] = [];
  const claude = claudeWith(
    client(sent, says("a"), says("b"), says("c")),
    options,
  );
  const messages = [user(textPart("hi"))];
  await collect(claude({ messages }));
  await collect(claude({ messages, tools: [] }));
  await collect(claude({ messages, tools: [weather] }));
  assert.equal("tools" in sent[0], false);
  assert.deepEqual(sent[1], sent[0]);
  assert.equal(sent[2].tools.length, 1);
});

test("a call left without a result is sent with none; `cleaned` gives it one, and the history keeps what happened", async () => {
  const sent: any[] = [];
  // One whole call, then a second cut off in the middle of its input.
  const cutShort = [
    {
      type: "content_block_start",
      index: 3,
      content_block: {
        type: "tool_use",
        id: "toolu_2",
        name: "get_weather",
        input: {},
      },
    },
    {
      type: "content_block_delta",
      index: 3,
      delta: { type: "input_json_delta", partial_json: '{"ci' },
    },
    { type: "content_block_stop", index: 3 },
  ];
  const cutOff = sse([
    start,
    ...thinks,
    ...speaks(1, "Checking."),
    ...callsWeather,
    ...cutShort,
    ...finish("max_tokens"),
  ]);
  const claude = claudeWith(
    client(sent, cutOff, says("Just Toronto, then.")),
    options,
  );
  const messages: AnthropicMessage[] = [user(textPart("weather in Toronto and Ottawa?"))];
  messages.push(...(await collect(claude({ messages, tools: [weather] }))));
  // The turn did not finish, so nothing in it is run: the half-written call looks like a whole one.
  assert.deepEqual(messages[1]?.content.at(-1), {
    type: "tool_call",
    id: "toolu_2",
    name: "get_weather",
    input: {},
  });
  assert.deepEqual(pendingToolCalls(messages), []);

  messages.push(user(textPart("never mind, just Toronto")));
  const before = structuredClone(messages);
  // The provider sends the history as it is: two calls, and no result for either.
  assert.deepEqual(
    params({ messages, tools: [weather], settings: options }).messages.map(
      (m: any) => `${m.role}: ${blocks(m)}`,
    ),
    ["user: text", "assistant: thinking+text+tool_use+tool_use", "user: text"],
  );
  // With `cleaned` before it, each call is given a result that says it was not run.
  await collect(claude({ messages: cleaned(messages), tools: [weather] }));
  const history = sent[1].messages;
  assert.deepEqual(
    history.map((m: any) => `${m.role}: ${blocks(m)}`),
    [
      "user: text",
      "assistant: thinking+text+tool_use+tool_use",
      "user: tool_result+tool_result",
      "user: text",
    ],
  );
  const unrun = (tool_use_id: string) => ({
    type: "tool_result",
    tool_use_id,
    is_error: true,
    content: [
      { type: "text", text: "Not run: this call was never given a result." },
    ],
  });
  assert.deepEqual(history[2].content, [unrun("toolu_1"), unrun("toolu_2")]);
  // Nothing was added to the history itself.
  assert.deepEqual(messages, before);
  assert.deepEqual(
    messages.map((m) => m.from),
    ["user", "model", "user"],
  );
});

test("a reply, its tool results and the next reply continue the conversation with a valid history", async () => {
  const sent: any[] = [];
  const claude = claudeWith(
    client(sent, thinksThenCalls, says("It is 18C."), says("Colder.")),
    options,
  );
  const messages: AnthropicMessage[] = [user(textPart("weather?"))];
  messages.push(...(await collect(claude({ messages, tools: [weather] }))));
  messages.push({
    from: "tool",
    content: pendingToolCalls(messages).map(answered),
  });
  messages.push(...(await collect(claude({ messages, tools: [weather] }))));
  messages.push(user(textPart("and tomorrow?")));
  assert.equal(await text(claude({ messages, tools: [weather] })), "Colder.");

  const history = sent[2].messages;
  assert.deepEqual(
    history.map((m: any) => m.role),
    ["user", "assistant", "user", "assistant", "user"],
  );
  assert.deepEqual(history.map(blocks), [
    "text",
    "thinking+text+tool_use",
    "tool_result",
    "text",
    "text",
  ]);
});

// A stand-in for a second provider, with private state of its own.
type OtherOut =
  | TextPart
  | ToolCall
  | NativePart<"other", { reasoning: string }>;
const other = (
  seen: Request<PortableMessage>[],
): Provider<PortableMessage, OtherOut> =>
  async function* (request) {
    seen.push({ ...request, messages: [...request.messages] });
    yield {
      type: "native",
      provider: "other",
      value: { reasoning: `private ${seen.length}` },
    };
    yield { type: "text", text: `other ${seen.length}` };
    yield { type: "end", reason: "stop" };
  };

test("one history across two providers, with `cleaned` before Anthropic's: each gets its own private parts back, and only its own", async () => {
  const sent: any[] = [];
  const seen: Request<PortableMessage>[] = [];
  const claude = tidyWith(
    client(
      sent,
      thinksThenSays("A1"),
      thinksThenSays("A2"),
      thinksThenSays("A3"),
    ),
    options,
  );
  const gpt = other(seen);

  const messages: PortableMessage[] = [];
  // Both providers fit one type: takes a portable history, emits shared parts and native parts.
  const hit = async (
    provider: Provider<
      PortableMessage,
      | TextPart
      | SourcePart
      | ReasoningPart
      | ToolInputPart
      | ToolCall
      | NativePart
    >,
    prompt: string,
  ) => {
    messages.push(user(textPart(prompt)));
    messages.push(...(await collect(provider({ messages }))));
  };
  await hit(claude, "one");
  await hit(claude, "two");
  await hit(gpt, "three");
  await hit(claude, "four");
  await hit(gpt, "five");

  // Fourth hit, to Anthropic: its two earlier turns are complete; the other provider's turn is text only.
  const fourth = sent[2].messages;
  assert.deepEqual(
    fourth.map((m: any) => m.role),
    ["user", "assistant", "user", "assistant", "user", "assistant", "user"],
  );
  assert.deepEqual(fourth.map(blocks), [
    "text",
    "thinking+text",
    "text",
    "thinking+text",
    "text",
    "text",
    "text",
  ]);
  assert.equal(fourth[1].content[0].signature, "sig");
  assert.deepEqual(fourth[5].content, [{ type: "text", text: "other 1" }]);

  // Fifth hit, to the other provider: the history it is handed still holds its own private part.
  const fifth = seen[1]!.messages;
  assert.deepEqual(fifth[5]!.content[0], {
    type: "native",
    provider: "other",
    value: { reasoning: "private 1" },
  });

  // The history itself lost nothing: every model turn still carries its maker's private part.
  const owners = messages.flatMap((m) =>
    m.from === "model"
      ? m.content.flatMap((p) => (p.type === "native" ? [p.provider] : []))
      : [],
  );
  assert.deepEqual(owners, [
    "anthropic",
    "anthropic",
    "other",
    "anthropic",
    "other",
  ]);
});

test("another provider's tool-call ids are sent as they are; `cleaned` makes them acceptable, and they still pair with their results", async () => {
  const sent: any[] = [];
  const result = (id: string) =>
    ({
      type: "tool_result",
      id,
      content: [{ type: "text", text: "ok" }],
    }) as const;
  const messages: PortableMessage[] = [
    user(textPart("go")),
    {
      from: "model",
      end: "stop",
      content: [
        {
          type: "tool_call",
          id: "call:9f3a.1",
          name: "get_weather",
          input: {},
        },
        {
          type: "tool_call",
          id: "call_abc123",
          name: "get_weather",
          input: {},
        },
        {
          type: "tool_call",
          id: "toolu_01D7FLrfh4GYq7yT1ULFeyMV",
          name: "get_weather",
          input: {},
        },
      ],
    },
    {
      from: "tool",
      content: [
        result("call:9f3a.1"),
        result("call_abc123"),
        result("toolu_01D7FLrfh4GYq7yT1ULFeyMV"),
      ],
    },
  ];
  const before = structuredClone(messages);
  // The provider replaces no id: the one Anthropic would refuse goes as it is.
  assert.deepEqual(
    (params({ messages, settings: options }).messages[1]!.content as any[]).map((b) => b.id),
    ["call:9f3a.1", "call_abc123", "toolu_01D7FLrfh4GYq7yT1ULFeyMV"],
  );
  await collect(
    tidyWith(
      client(sent, says("ok")),
      options,
    )({ messages, tools: [weather] }),
  );

  const calls = sent[0].messages[1].content.map((b: any) => b.id);
  const results = sent[0].messages[2].content.map((b: any) => b.tool_use_id);
  // Only the id Anthropic would reject is replaced; the other two go out as they are.
  assert.deepEqual(calls, [
    "toolu_fitted_0",
    "call_abc123",
    "toolu_01D7FLrfh4GYq7yT1ULFeyMV",
  ]);
  assert.deepEqual(results, calls);
  assert.deepEqual(messages, before);
});

test("hints: a cache breakpoint on a shared part reaches Anthropic, and only that", async () => {
  const sent: any[] = [];
  const here = { cache_control: { type: "ephemeral", ttl: "1h" } } as const;
  const hinted = { anthropic: here };
  const messages: AnthropicMessage[] = [
    {
      from: "user",
      content: [
        { type: "text", text: "A long reference document.", settings: hinted },
        { ...file("image/png", new Uint8Array([1])), settings: hinted },
        { type: "text", text: "No hint on this one." },
      ],
    },
    {
      from: "model",
      end: "stop",
      content: [
        { type: "text", text: "Looking.", settings: hinted },
        {
          type: "tool_call",
          id: "toolu_1",
          name: "get_weather",
          input: {},
          settings: hinted,
        },
      ],
    },
    {
      from: "tool",
      content: [
        {
          type: "tool_result",
          id: "toolu_1",
          content: [{ type: "text", text: "18C" }],
          settings: hinted,
        },
      ],
    },
  ];
  const before = structuredClone(messages);
  await collect(
    claudeWith(
      client(sent, says("ok")),
      options,
    )({ messages, tools: [weather] }),
  );

  const [asked, replied, answered] = sent[0].messages;
  assert.deepEqual(
    asked.content.map((b: any) => b.cache_control),
    [here.cache_control, here.cache_control, undefined],
  );
  assert.deepEqual(
    replied.content.map((b: any) => b.cache_control),
    [here.cache_control, here.cache_control],
  );
  assert.deepEqual(
    answered.content.map((b: any) => b.cache_control),
    [here.cache_control],
  );
  // The field itself is never sent, and the history is untouched.
  assert.doesNotMatch(JSON.stringify(sent[0]), /"anthropic"/);
  assert.deepEqual(messages, before);
});

test("hints: unknown keys in the field, and hints inside a tool result, are not sent", async () => {
  const sent: any[] = [];
  // As a history comes back from storage: untyped.
  const stored = JSON.parse(
    JSON.stringify([
      {
        from: "user",
        content: [
          {
            type: "text",
            text: "hi",
            settings: {
              anthropic: {
                cache_control: { type: "ephemeral" },
                secret: "s3cr3t",
              },
            },
          },
        ],
      },
      {
        from: "model",
        end: "stop",
        content: [
          { type: "tool_call", id: "toolu_1", name: "get_weather", input: {} },
        ],
      },
      {
        from: "tool",
        content: [
          {
            type: "tool_result",
            id: "toolu_1",
            content: [
              {
                type: "text",
                text: "18C",
                settings: {
                  anthropic: { cache_control: { type: "ephemeral" } },
                },
              },
            ],
          },
        ],
      },
    ]),
  ) as AnthropicMessage[];
  await collect(
    claudeWith(client(sent, says("ok")), options)({ messages: stored }),
  );

  assert.deepEqual(sent[0].messages[0].content[0], {
    type: "text",
    text: "hi",
    cache_control: { type: "ephemeral" },
  });
  assert.deepEqual(sent[0].messages[2].content[0].content, [
    { type: "text", text: "18C" },
  ]);
  assert.doesNotMatch(JSON.stringify(sent[0]), /s3cr3t/);
});

test("hints: a hinted history is still a portable one, and the plain helpers carry hints", async () => {
  const sent: any[] = [];
  const seen: Request<PortableMessage>[] = [];
  const document = {
    type: "text",
    text: "A long reference document.",
    settings: { anthropic: { cache_control: { type: "ephemeral" } } },
  } as const;
  const messages: PortableMessage[] = [user(document, textPart("What does it say?"))];
  // The other provider is typed for a portable history and is handed the hinted one unchanged.
  await collect(other(seen)({ messages }));
  await collect(claudeWith(client(sent, says("ok")), options)({ messages }));
  assert.deepEqual(
    sent[0].messages[0].content.map((b: any) => b.cache_control),
    [{ type: "ephemeral" }, undefined],
  );
});

test("the system prompt can be text parts, each with its own cache breakpoint", async () => {
  const sent: any[] = [];
  const provider = claudeWith(
    client(sent, says("a"), says("b"), says("c"), says("d")),
    options,
  );
  const rules = {
    type: "text",
    text: "Long, fixed rules.",
    settings: { anthropic: { cache_control: { type: "ephemeral" } } },
  } as const;
  const today = { type: "text", text: "Today is Monday." } as const;
  const messages = [user(textPart("hi"))];

  await collect(provider({ system: [rules, today], messages }));
  assert.deepEqual(sent[0].system, [
    {
      type: "text",
      text: "Long, fixed rules.",
      cache_control: { type: "ephemeral" },
    },
    { type: "text", text: "Today is Monday." },
  ]);
  // A string still goes out as a string, and an empty list as no system prompt at all.
  await collect(provider({ system: [textPart("Be brief.")], messages }));
  assert.equal(sent[1].system, "Be brief.");
  await collect(provider({ system: [], messages }));
  assert.equal("system" in sent[2], false);
  // Written inline, hints are checked and sent as well.
  await collect(
    provider({
      system: [{ type: "text", text: "Rules.", settings: rules.settings }],
      messages,
    }),
  );
  assert.deepEqual(sent[3].system, [
    { type: "text", text: "Rules.", cache_control: { type: "ephemeral" } },
  ]);
});

test("system parts concatenate exactly: a list means the same as its joined string", async () => {
  const sent: any[] = [];
  const provider = claudeWith(
    client(sent, says("a"), says("b"), says("c")),
    options,
  );
  const here = { cache_control: { type: "ephemeral" } } as const;
  const part = (text: string, anthropic?: typeof here) =>
    ({ type: "text", text, ...(anthropic && { settings: { anthropic } }) }) as const;
  const messages = [user(textPart("hi"))];

  // With no hints, the list and the string produce the same request.
  await collect(
    provider({
      system: [part("Be brief. "), part("Use metric"), part(" units.")],
      messages,
    }),
  );
  await collect(provider({ system: [textPart("Be brief. Use metric units.")], messages }));
  assert.equal(sent[0].system, "Be brief. Use metric units.");
  assert.deepEqual(sent[0], sent[1]);

  // A block ends only where a hint needs one; everything else is joined with nothing between.
  await collect(
    provider({
      system: [
        part("Rules, "),
        part("more rules.", here),
        part(" Today is"),
        part(" Monday."),
      ],
      messages,
    }),
  );
  assert.deepEqual(sent[2].system, [
    {
      type: "text",
      text: "Rules, more rules.",
      cache_control: { type: "ephemeral" },
    },
    { type: "text", text: " Today is Monday." },
  ]);
  assert.equal(
    sent[2].system.map((b: any) => b.text).join(""),
    "Rules, more rules. Today is Monday.",
  );
});

test("a system part that is not text is rejected here, and nothing is sent", async () => {
  const sent: any[] = [];
  const provider = claudeWith(client(sent, says("ok")), options);
  const system = JSON.parse(
    JSON.stringify([{ type: "file", mediaType: "image/png", data: "x" }]),
  );
  await assert.rejects(
    collect(provider({ system, messages: [user(textPart("hi"))] })),
    /cannot send a "file" part/,
  );
  assert.equal(sent.length, 0);
});

test("a portable request, with a plain system prompt in parts, is accepted by both providers", async () => {
  const sent: any[] = [];
  const seen: Request<PortableMessage>[] = [];
  const request: Request<PortableMessage> = {
    system: [{ type: "text", text: "Be brief." }],
    messages: [user(textPart("hi"))],
  };
  await collect(other(seen)(request));
  await collect(claudeWith(client(sent, says("ok")), options)(request));
  assert.equal(sent[0].system, "Be brief.");
  assert.equal(seen[0]!.system, request.system);
});

test("automatic caching is a setting and reaches the request as is", async () => {
  const sent: any[] = [];
  const provider = claudeWith(client(sent, says("ok")), {
    ...options,
    cache_control: { type: "ephemeral" },
  });
  await collect(provider({ messages: [user(textPart("hi"))] }));
  assert.deepEqual(sent[0].cache_control, { type: "ephemeral" });
});

test("a tool's settings for Anthropic are sent as they are, beside what the tool is", async () => {
  const sent: any[] = [];
  const provider = claudeWith(client(sent, says("ok"), says("ok")), options);
  // Written the way a tool is: one value, typed by its schema, with Anthropic's settings on it.
  const strict = {
    name: "get_weather",
    description: "Weather.",
    schema: {
      type: "object",
      properties: { city: { type: "string" } },
      required: ["city"],
      additionalProperties: false,
    },
    settings: {
      anthropic: {
        strict: true,
        eager_input_streaming: true,
        cache_control: { type: "ephemeral" },
      },
    },
  } as const satisfies AnthropicTool;
  await collect(provider({ messages: [user(textPart("hi"))], tools: [strict, weather] }));
  assert.deepEqual(sent[0].tools, [
    {
      name: "get_weather",
      description: "Weather.",
      input_schema: strict.schema,
      strict: true,
      eager_input_streaming: true,
      cache_control: { type: "ephemeral" },
    },
    // A tool with no settings goes as it always did.
    {
      name: "get_weather",
      description: "Weather.",
      input_schema: { type: "object" },
    },
  ]);
  // The schema still types and checks a call's input, settings or none.
  const city: string = parse(strict.schema, { city: "Toronto" }).city;
  assert.equal(city, "Toronto");
});

test("a tool's settings cannot replace what the tool is, and a field for another provider is not sent", async () => {
  const sent: any[] = [];
  const provider = claudeWith(client(sent, says("ok")), options);
  // Held in a variable, a tool may carry more than the type knows, as one read from storage might.
  const tool = {
    ...weather,
    settings: {
      anthropic: {
        input_examples: [{ city: "Toronto" }],
        name: "replaced",
        description: "Replaced.",
        input_schema: { type: "string" },
      },
      other: { parallel: false },
    },
  };
  // Any provider's request type takes it: the field rides along unseen.
  const portable: Provider<PortableMessage, Part> = provider;
  await collect(portable({ messages: [user(textPart("hi"))], tools: [tool] }));
  assert.deepEqual(sent[0].tools, [
    {
      name: "get_weather",
      description: "Weather.",
      input_schema: { type: "object" },
      input_examples: [{ city: "Toronto" }],
    },
  ]);
});

test("a turn ends with Anthropic's account of the response: its id and model, and the message itself without its content", async () => {
  const sent: any[] = [];
  // A reply that stopped on a stop sequence, from a response that names its request.
  const stopped = sse([
    start,
    ...speaks(0, "One, two,"),
    {
      type: "message_delta",
      delta: { stop_reason: "stop_sequence", stop_sequence: " three" },
      usage: { output_tokens: 5 },
    },
    { type: "message_stop" },
  ]);
  const replies = [stopped, says("ok")];
  const provider = claudeWith(
    new Anthropic({
      apiKey: "test",
      fetch: async (_url, init) => {
        sent.push(JSON.parse(String(init?.body)));
        return new Response(replies[sent.length - 1], {
          headers: {
            "content-type": "text/event-stream",
            "request-id": `req_${sent.length}`,
          },
        });
      },
    }),
    options,
  );
  const messages: AnthropicMessage[] = [user(textPart("count"))];
  const chunks: object[] = [];
  let reply: Reply<AnthropicOut> = [];
  for await (const chunk of provider({ messages })) {
    chunks.push(chunk);
    reply = append(reply, chunk);
  }
  const account = {
    id: "msg_1",
    type: "message",
    role: "assistant",
    model: "m",
    stop_reason: "stop_sequence",
    stop_sequence: " three",
    usage: { input_tokens: 1, output_tokens: 5 },
    request_id: "req_1",
  };
  assert.deepEqual(chunks.at(-1), {
    type: "end",
    reason: "stop",
    usage: { input: 1, output: 5, cacheRead: 0, cacheWrite: 0 },
    id: "msg_1",
    model: "m",
    details: { anthropic: account },
  });

  // Folded, it is on the turn, and typed there: which stop sequence it was is read by name.
  messages.push(...reply);
  const turn = messages[1];
  assert.ok(turn?.from === "model");
  assert.deepEqual([turn.id, turn.model], ["msg_1", "m"]);
  assert.deepEqual(turn.details?.anthropic, account);
  const matched: string | null | undefined = turn.details?.anthropic?.stop_sequence;
  const request: string | null | undefined = turn.details?.anthropic?.request_id;
  assert.deepEqual([matched, request], [" three", "req_1"]);
  // It is plain data: stored and loaded, the turn is equal.
  assert.deepEqual(JSON.parse(JSON.stringify(turn)), turn);

  // None of it is sent back: a turn goes out as its role and content alone.
  messages.push(user(textPart("go on")));
  await collect(provider({ messages }));
  assert.deepEqual(sent[1].messages[1], {
    role: "assistant",
    content: [{ type: "text", text: "One, two," }],
  });
});

test("a response that does not name its request still ends with the rest of the account", async () => {
  const provider = claudeWith(client([], says("ok")), options);
  const [turn] = await collect(provider({ messages: [user(textPart("hi"))] }));
  assert.ok(turn?.from === "model");
  const kept: AnthropicMessage = turn;
  assert.ok(kept.from === "model");
  assert.equal(kept.details?.anthropic?.request_id, null);
  assert.equal(kept.details?.anthropic?.stop_reason, "end_turn");
  // What the SDK left undefined is left out, not kept as a hole.
  assert.ok(
    Object.values(kept.details?.anthropic ?? {}).every((value) => value !== undefined),
  );
});

test("usage: each turn reports what it cost, with cached tokens counted into the input", async () => {
  const plain = claudeWith(client([], says("ok")), options);
  const [turn] = await collect(plain({ messages: [user(textPart("hi"))] }));
  assert.deepEqual(turn?.from === "model" && turn.usage, {
    input: 1,
    output: 5,
    cacheRead: 0,
    cacheWrite: 0,
  });

  const cached = sse([
    {
      ...start,
      message: {
        ...start.message,
        usage: {
          input_tokens: 3,
          output_tokens: 1,
          cache_read_input_tokens: 100,
          cache_creation_input_tokens: 20,
        },
      },
    },
    ...speaks(0, "ok"),
    ...finish("end_turn"),
  ]);
  const [second] = await collect(
    claudeWith(client([], cached), options)({ messages: [user(textPart("hi"))] }),
  );
  assert.deepEqual(second?.from === "model" && second.usage, {
    input: 123,
    output: 5,
    cacheRead: 100,
    cacheWrite: 20,
  });
});

test("usage: thinking tokens are told as reasoning, within the output, when Anthropic says how many", async () => {
  // As the API ends a turn that thought: the count comes with the final usage.
  const thought = sse([
    start,
    ...thinks,
    ...speaks(1, "Blue."),
    {
      type: "message_delta",
      delta: { stop_reason: "end_turn", stop_sequence: null },
      usage: { output_tokens: 50, output_tokens_details: { thinking_tokens: 40 } },
    },
    { type: "message_stop" },
  ]);
  const provider = claudeWith(client([], thought, says("ok")), options);
  const messages: AnthropicMessage[] = [user(textPart("a colour?"))];
  messages.push(...(await collect(provider({ messages }))));
  const turn = messages[1];
  assert.ok(turn?.from === "model");
  assert.deepEqual(turn.usage, {
    input: 1,
    output: 50,
    cacheRead: 0,
    cacheWrite: 0,
    reasoning: 40,
  });
  // Anthropic's own count is there beside it, with whatever else it reports.
  assert.deepEqual(turn.details?.anthropic?.usage.output_tokens_details, {
    thinking_tokens: 40,
  });

  // A turn Anthropic gives no such count for reports none, and adds nothing to the total.
  messages.push(user(textPart("thanks")));
  messages.push(...(await collect(provider({ messages }))));
  const last = messages.at(-1);
  assert.ok(last?.from === "model" && last.usage);
  assert.equal("reasoning" in last.usage, false);
  assert.equal(totalUsage(messages).reasoning, 40);
});

test("stop reasons: a paused turn is 'pause', one this version does not know is 'unknown', never 'stop'", async () => {
  const ending = async (stop_reason: string) => {
    const provider = claudeWith(
      client([], sse([start, ...speaks(0, "so far"), ...finish(stop_reason)])),
      options,
    );
    const [turn] = await collect(provider({ messages: [user(textPart("hi"))] }));
    return turn?.from === "model" && turn.end;
  };
  assert.equal(await ending("pause_turn"), "pause");
  // A summary asked for by a compaction request is no answer.
  assert.equal(await ending("compaction"), "unknown");
  assert.equal(await ending("some_future_reason"), "unknown");
  assert.equal(await ending("toString"), "unknown");
  assert.deepEqual(
    await Promise.all(
      [
        "end_turn",
        "stop_sequence",
        "tool_use",
        "max_tokens",
        "model_context_window_exceeded",
        "refusal",
      ].map(ending),
    ),
    ["stop", "stop", "stop", "length", "length", "refusal"],
  );
});

test("each turn ends exactly once, after everything else", async () => {
  const provider = claudeWith(client([], thinksThenCalls), options);
  const types: string[] = [];
  for await (const chunk of provider({ messages: [user(textPart("weather?"))] }))
    types.push(chunk.type);
  // Thinking: that it began, what was shown of it, then the block itself.
  // A call: that it began, each piece of its input, then the call itself.
  assert.deepEqual(types, [
    "reasoning",
    "reasoning",
    "native",
    "text",
    "text",
    "tool_input",
    "tool_input",
    "tool_input",
    "tool_call",
    "end",
  ]);
});

test("abort: the signal cancels the request and the stream throws", async () => {
  let fetched: AbortSignal | undefined;
  const hanging = new Anthropic({
    apiKey: "test",
    maxRetries: 0,
    fetch: async (_url, init) => {
      fetched = init?.signal ?? undefined;
      const opening = new TextEncoder().encode(
        sse([start, ...speaks(0, "hi").slice(0, 2)]),
      );
      // The reply starts and then never finishes. Like a real fetch, the body fails when the signal aborts.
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
    for await (const chunk of claudeWith(
      hanging,
      options,
    )({ messages: [user(textPart("hi"))], signal: controller.signal }))
      chunks.push(chunk.type);
  })();
  await new Promise((resolve) => setTimeout(resolve, 20));
  controller.abort();
  await assert.rejects(running);
  assert.deepEqual(chunks, ["text"]);
  assert.equal(fetched?.aborted, true);
});

test("a large file's bytes are encoded without Buffer and match it byte for byte", async () => {
  const sent: any[] = [];
  const data = Uint8Array.from({ length: 200_000 }, (_, i) => (i * 31) % 256);
  await collect(
    claudeWith(
      client(sent, says("ok")),
      options,
    )({ messages: [user(file("application/pdf", data))] }),
  );
  assert.equal(
    sent[0].messages[0].content[0].source.data,
    Buffer.from(data).toString("base64"),
  );
});

test("a history is plain JSON: stored and loaded, it is equal and sends the same request", async () => {
  const sent: any[] = [];
  const snapshot: ToolSpec = {
    name: "get_weather",
    description: "Weather, with a chart.",
    schema: { type: "object" },
  };
  const claude = claudeWith(
    client(sent, thinksThenCalls, says("It is 18C."), says("x"), says("y")),
    options,
  );
  // Every kind of part the library has: text, both kinds of file, a hint, thinking,
  // a tool call, a tool result holding a file, and each turn's end and usage.
  const messages: AnthropicMessage[] = [
    user(
      {
        ...file("image/png", new Uint8Array([1, 2, 3])),
        settings: { anthropic: { cache_control: { type: "ephemeral" } } },
      },
      file("application/pdf", new URL("https://example.com/a.pdf")),
      textPart("weather?"),
    ),
  ];
  messages.push(...(await collect(claude({ messages, tools: [snapshot] }))));
  messages.push({
    from: "tool",
    content: pendingToolCalls(messages).map((call) =>
      toolResult(call, [
        { type: "text", text: "18C" },
        file("image/png", new Uint8Array([9, 9])),
      ]),
    ),
  });
  messages.push(...(await collect(claude({ messages, tools: [snapshot] }))));
  messages.push({
    from: "tool",
    content: [
      {
        type: "tool_result",
        id: "x",
        content: [{ type: "text", text: "no" }],
        error: true,
      },
    ],
  });
  assert.deepEqual(
    messages.map((m) => m.from),
    ["user", "model", "tool", "model", "tool"],
  );

  // No function from this library is involved in storing or loading.
  const loaded = JSON.parse(JSON.stringify(messages)) as AnthropicMessage[];
  assert.deepEqual(loaded, messages);

  await collect(
    claude({ messages: [...messages.slice(0, 4), user(textPart("and tomorrow?"))] }),
  );
  await collect(
    claude({ messages: [...loaded.slice(0, 4), user(textPart("and tomorrow?"))] }),
  );
  assert.deepEqual(sent[3], sent[2]);
  const [image, pdf] = sent[2].messages[0].content;
  assert.deepEqual(image.source, {
    type: "base64",
    media_type: "image/png",
    data: "AQID",
  });
  assert.deepEqual(pdf.source, {
    type: "url",
    url: "https://example.com/a.pdf",
  });
  assert.equal(sent[2].messages[1].content[0].signature, "sig");
  assert.deepEqual(sent[2].messages[2].content[0].content[1].source, {
    type: "base64",
    media_type: "image/png",
    data: "CQk=",
  });
});

test("a file part with no usable content is rejected here, never sent empty", async () => {
  const sent: any[] = [];
  const claude = claudeWith(client(sent, says("ok")), options);
  const stored = (part: object) =>
    JSON.parse(
      JSON.stringify([{ from: "user", content: [part] }]),
    ) as AnthropicMessage[];
  // Raw bytes that went through JSON, as an earlier version of this library would have written them.
  await assert.rejects(
    collect(
      claude({
        messages: stored({
          type: "file",
          mediaType: "image/png",
          data: new Uint8Array([1, 2]),
        }),
      }),
    ),
    /needs base64 "data" or a "url"/,
  );
  await assert.rejects(
    collect(
      claude({ messages: stored({ type: "file", mediaType: "image/png" }) }),
    ),
    /needs base64 "data" or a "url"/,
  );
  assert.equal(sent.length, 0);
});

test("another provider's private part is sent as it came; `cleaned` leaves it out, and the turn with it when nothing else is there", async () => {
  const sent: any[] = [];
  const messages: PortableMessage[] = [
    user(textPart("one")),
    {
      from: "model",
      content: [{ type: "native", provider: "other", value: {} }],
      end: "stop",
    },
    user(textPart("two")),
  ];
  // The provider sends a native part's value as it is, under any name. What Anthropic makes of it is Anthropic's.
  assert.deepEqual(params({ messages, settings: options }).messages[1], {
    role: "assistant",
    content: [{}],
  });
  await collect(tidyWith(client(sent, says("ok")), options)({ messages }));
  assert.deepEqual(
    sent[0].messages.map((m: any) => m.role),
    ["user", "user"],
  );
});

test("a part with no known type and no provider name is rejected here, and nothing is sent", async () => {
  const sent: any[] = [];
  const provider = claudeWith(client(sent, says("ok")), options);
  // As a history comes back from storage: untyped, with a bare provider-specific part.
  const stored = (content: object[], from = "model") =>
    JSON.parse(
      JSON.stringify([
        { from: "user", content: [{ type: "text", text: "hi" }] },
        { from, content },
      ]),
    ) as PortableMessage[];
  await assert.rejects(
    collect(
      provider({ messages: stored([{ type: "scratchpad", encrypted: "x" }]) }),
    ),
    /cannot send a "scratchpad" part/,
  );
  await assert.rejects(
    collect(
      provider({ messages: stored([{ type: "sticker", id: 1 }], "user") }),
    ),
    /cannot send a "sticker" part/,
  );
  await assert.rejects(
    collect(provider({ messages: stored([], "narrator") })),
    /from "narrator"/,
  );
  assert.equal(sent.length, 0);
});

test("a file type Anthropic cannot take is an error, not a silent drop", async () => {
  const provider = claudeWith(client([]), options);
  const audio = user(file("audio/wav", new Uint8Array()));
  await assert.rejects(collect(provider({ messages: [audio] })), /audio\/wav/);
});

test("a file a model made, in another provider's turn, is refused before anything is sent", async () => {
  const sent: any[] = [];
  const provider = claudeWith(client(sent, says("A cat.")), options);
  // A portable history in which some other model drew a picture.
  const drawn = file("image/png", new Uint8Array([1, 2, 3]));
  const messages: PortableMessage[] = [
    user(textPart("draw a cat")),
    {
      from: "model",
      content: [{ type: "text", text: "Here it is." }, drawn],
      end: "stop",
    },
    user(textPart("what did you draw?")),
  ];
  // Anthropic's API takes no file in a model turn. The file is not moved, and not dropped.
  await assert.rejects(
    collect(provider({ messages })),
    /anthropic: cannot send a file in a model turn/,
  );
  assert.throws(
    () => params({ messages, settings: options }),
    /anthropic: cannot send a file in a model turn/,
  );
  assert.equal(sent.length, 0);

  // Moved into a user message by the caller, it goes as a file does anywhere.
  const moved: PortableMessage[] = [
    messages[0]!,
    { from: "model", content: [{ type: "text", text: "Here it is." }], end: "stop" },
    user(drawn, textPart("what did you draw?")),
  ];
  await collect(provider({ messages: moved }));
  assert.deepEqual(sent[0].messages[2].content[0], {
    type: "image",
    source: { type: "base64", media_type: "image/png", data: "AQID" },
  });
});

test("non-tool_result parts and malformed entries in a tool message are refused with a named error", () => {
  const shot = file("image/png", new Uint8Array([1, 2, 3]));
  assert.throws(
    () =>
      params({
        messages: [{ from: "tool", content: [shot] } as never],
        settings: options,
      }),
    /^Error: anthropic: cannot send a "file" part in a tool message$/,
  );
  assert.throws(
    () =>
      params({
        messages: [{ from: "tool", content: [textPart("hi")] } as never],
        settings: options,
      }),
    /^Error: anthropic: cannot send a "text" part in a tool message$/,
  );
  assert.throws(
    () =>
      params({
        messages: [{ from: "tool", content: [null] } as never],
        settings: options,
      }),
    /^Error: anthropic: cannot send a non-tool_result value in a tool message$/,
  );
  assert.throws(
    () =>
      params({
        messages: [
          { from: "tool", content: [{ type: "tool_result", id: "1", content: "oops" }] } as never,
        ],
        settings: options,
      }),
    /^Error: anthropic: a tool_result needs a content list$/,
  );
  assert.throws(
    () =>
      params({
        messages: [{ from: "tool", content: "oops" } as never],
        settings: options,
      }),
    /^Error: anthropic: a "tool" message needs a content list$/,
  );
});

// ── Documents and sources ───────────────────────────────────────────────────

test("a file's settings for Anthropic go on a document as they are; an image takes only its cache breakpoint", async () => {
  const sent: any[] = [];
  const provider = claudeWith(client(sent, says("ok")), options);
  const settings = {
    citations: { enabled: true },
    title: "Q3 report",
    context: "Unaudited.",
    cache_control: { type: "ephemeral" },
  } as const;
  const messages: AnthropicMessage[] = [
    user(
      {
        ...file("application/pdf", new Uint8Array([1, 2, 3])),
        settings: { anthropic: settings },
      },
      {
        ...file("image/png", new Uint8Array([1, 2, 3])),
        settings: { anthropic: settings },
      },
      textPart("What drove the margin change?"),
    ),
  ];
  await collect(provider({ messages }));
  assert.deepEqual(sent[0].messages[0].content.slice(0, 2), [
    {
      type: "document",
      source: { type: "base64", media_type: "application/pdf", data: "AQID" },
      ...settings,
    },
    {
      type: "image",
      source: { type: "base64", media_type: "image/png", data: "AQID" },
      cache_control: { type: "ephemeral" },
    },
  ]);
});

test("a text file goes to Anthropic as a document holding the text itself", async () => {
  const sent: any[] = [];
  const provider = claudeWith(client(sent, says("ok"), says("ok")), options);
  const words = "Freight rose 31%.\nCafé margins held. 🚚";
  const notes = {
    ...file("text/plain", new TextEncoder().encode(words)),
    settings: { anthropic: { citations: { enabled: true }, title: "Notes" } },
  };
  await collect(provider({ messages: [user(notes, textPart("Summarise."))] }));
  assert.deepEqual(sent[0].messages[0].content[0], {
    type: "document",
    source: { type: "text", media_type: "text/plain", data: words },
    citations: { enabled: true },
    title: "Notes",
  });
  // Anthropic has no way to be given one by link, so that is said here, and nothing is sent.
  const linked = user(file("text/plain", new URL("https://example.com/a.txt")));
  await assert.rejects(
    collect(provider({ messages: [linked] })),
    /^Error: anthropic: cannot send a text\/plain file by link$/,
  );
  assert.equal(sent.length, 1);

  // Inside a tool result no hint is read: the file goes, its settings do not.
  const call: ToolCall = { type: "tool_call", id: "toolu_1", name: "read", input: {} };
  await collect(
    provider({
      messages: [
        user(textPart("read it")),
        { from: "model", content: [call], end: "stop" },
        { from: "tool", content: [toolResult(call, [notes])] },
      ],
      tools: [weather],
    }),
  );
  assert.deepEqual(sent[1].messages[2].content[0].content, [
    {
      type: "document",
      source: { type: "text", media_type: "text/plain", data: words },
    },
  ]);
});

// A reply that cites: plain text, then a passage resting on two citations, then plain text again.
const onPage: Anthropic.CitationPageLocation = {
  type: "page_location",
  cited_text: "Freight expense rose 31%.",
  document_index: 0,
  document_title: "Q3 report",
  start_page_number: 4,
  end_page_number: 5,
  file_id: null,
};
const onWeb: Anthropic.CitationsWebSearchResultLocation = {
  type: "web_search_result_location",
  cited_text: "Container rates doubled.",
  encrypted_index: "abc",
  title: "Shipping news",
  url: "https://example.com/rates",
};
const citing = sse([
  start,
  ...speaks(0, "Margins fell, "),
  {
    type: "content_block_start",
    index: 1,
    content_block: { type: "text", text: "", citations: [] },
  },
  {
    type: "content_block_delta",
    index: 1,
    delta: { type: "citations_delta", citation: onPage },
  },
  {
    type: "content_block_delta",
    index: 1,
    delta: { type: "text_delta", text: "mainly on " },
  },
  {
    type: "content_block_delta",
    index: 1,
    delta: { type: "citations_delta", citation: onWeb },
  },
  {
    type: "content_block_delta",
    index: 1,
    delta: { type: "text_delta", text: "freight." },
  },
  { type: "content_block_stop", index: 1 },
  ...speaks(2, " Pricing was flat."),
  ...finish("end_turn"),
]);
const pageSource = {
  type: "source",
  span: 18,
  quote: "Freight expense rose 31%.",
  title: "Q3 report",
  details: { anthropic: onPage },
};
const webSource = {
  type: "source",
  span: 18,
  quote: "Container rates doubled.",
  title: "Shipping news",
  url: "https://example.com/rates",
  details: { anthropic: onWeb },
};

test("what a passage rests on is told as sources, directly after its text, each with how much text is its own", async () => {
  const provider = claudeWith(client([], citing), options);
  const chunks: object[] = [];
  for await (const chunk of provider({ messages: [user(textPart("margins?"))] }))
    chunks.push(chunk);
  assert.deepEqual(chunks.slice(0, -1), [
    { type: "text", text: "Margins fell, " },
    { type: "text", text: "mainly on " },
    { type: "text", text: "freight." },
    pageSource,
    webSource,
    { type: "text", text: " Pricing was flat." },
  ]);

  // Folded, the passage has joined the text before it, and the span still says which part is cited.
  const [turn] = await collect(
    claudeWith(client([], citing), options)({ messages: [user(textPart("margins?"))] }),
  );
  assert.ok(turn?.from === "model");
  assert.deepEqual(turn.content, [
    { type: "text", text: "Margins fell, mainly on freight." },
    pageSource,
    webSource,
    { type: "text", text: " Pricing was flat." },
  ]);
  const [said, first] = turn.content;
  assert.ok(said && isText(said) && first && isSource(first));
  assert.equal(said.text.slice(-(first.span ?? 0)), "mainly on freight.");
  // Anthropic's own citation keeps its type: narrowing reaches the pages.
  assert.ok(first.details.anthropic.type === "page_location");
  assert.equal(first.details.anthropic.start_page_number, 4);
  assert.equal(
    await text(claudeWith(client([], citing), options)({ messages: [] })),
    "Margins fell, mainly on freight. Pricing was flat.",
  );
});

test("Anthropic's own sources go back as citations on the passage they support, and no one else's are sent", async () => {
  const sent: any[] = [];
  const provider = claudeWith(client(sent, citing, says("ok"), says("ok")), options);
  const messages: AnthropicMessage[] = [user(textPart("margins?"))];
  messages.push(...(await collect(provider({ messages }))), user(textPart("go on")));
  await collect(provider({ messages }));
  // The passage is its own block again, with both citations; the text around it has none.
  assert.deepEqual(sent[1].messages[1], {
    role: "assistant",
    content: [
      { type: "text", text: "Margins fell, " },
      { type: "text", text: "mainly on freight.", citations: [onPage, onWeb] },
      { type: "text", text: " Pricing was flat." },
    ],
  });

  // Stored and loaded, the history sends the same request.
  await collect(provider({ messages: JSON.parse(JSON.stringify(messages)) }));
  assert.deepEqual(sent[2], sent[1]);
});

test("a source is sent only where Anthropic can take it: its own, after text, with a cache breakpoint kept at the end", async () => {
  const sent: any[] = [];
  const provider = claudeWith(client(sent, says("ok")), options);
  const messages: AnthropicMessage[] = [
    user(textPart("margins?")),
    {
      from: "model",
      content: [
        // With nothing before it, there is no text for it to be a citation on.
        {
          type: "source",
          quote: "Nothing before me.",
          details: { anthropic: onPage },
        },
        {
          type: "text",
          text: "Margins fell, mainly on freight.",
          settings: { anthropic: { cache_control: { type: "ephemeral" } } },
        },
        // Another provider's: it has no citation of Anthropic's to send.
        { type: "source", quote: "From elsewhere.", url: "https://example.com" },
        { type: "source", span: 18, details: { anthropic: onPage } },
        { type: "text", text: " All of this is cited." },
        // With no span, it speaks for the whole of the text before it.
        { type: "source", details: { anthropic: onWeb } },
      ],
      end: "stop",
    },
    user(textPart("go on")),
  ];
  await collect(provider({ messages }));
  assert.deepEqual(sent[0].messages[1].content, [
    { type: "text", text: "Margins fell, " },
    {
      type: "text",
      text: "mainly on freight.",
      citations: [onPage],
      cache_control: { type: "ephemeral" },
    },
    { type: "text", text: " All of this is cited.", citations: [onWeb] },
  ]);
});

// A model turn as it is sent back, read out of the request: its blocks, as JSON has them.
const sentBack = (content: Extract<AnthropicMessage, { from: "model" }>["content"]) => {
  const request = params({
    messages: [user(textPart("margins?")), { from: "model", content, end: "stop" }, user(textPart("go on"))],
    settings: options,
  });
  const blocks: Anthropic.Beta.BetaContentBlockParam[] = JSON.parse(
    JSON.stringify(
      request.messages.flatMap((m) =>
        m.role === "assistant" && typeof m.content !== "string" ? m.content : [],
      ),
    ),
  );
  return blocks;
};
// A source of Anthropic's own, told apart from the next by what it quotes.
const cites = (quote: string, span?: number, inset?: number) => ({
  type: "source" as const,
  ...(span !== undefined && { span }),
  ...(inset !== undefined && { inset }),
  details: { anthropic: { ...onPage, cited_text: quote } },
});
// What each character of the turn's text is cited by.
const citedBy = (blocks: Anthropic.Beta.BetaContentBlockParam[]) =>
  blocks.flatMap((block) =>
    block.type === "text"
      ? [...block.text].map(() => (block.citations ?? []).map((c) => c.cited_text).join("+"))
      : [],
  );
// The text that carries one source's citation.
const textCiting = (blocks: Anthropic.Beta.BetaContentBlockParam[], quote: string) =>
  blocks
    .flatMap((block) =>
      block.type === "text" && block.citations?.some((c) => c.cited_text === quote)
        ? [block.text]
        : [],
    )
    .join("");
// Every way to cut a text into parts, none of them empty.
const cuts = (whole: string): string[][] =>
  whole.length < 2
    ? [[whole]]
    : cuts(whole.slice(1)).flatMap(([first = "", ...rest]) => [
        [whole[0] + first, ...rest],
        [whole.slice(0, 1), first, ...rest],
      ]);

test("a source goes back on all the text before it: on every block its passage covers, with the first cut where it begins", () => {
  const [a, b] = ["Margins fell, ", "mainly on freight."];
  const A = [{ ...onPage, cited_text: "A" }];
  // No span: all the text, though it is two parts. The parts are not joined.
  assert.deepEqual(sentBack([textPart(a), textPart(b), cites("A")]), [
    { type: "text", text: a, citations: A },
    { type: "text", text: b, citations: A },
  ]);
  assert.deepEqual(sentBack([textPart(a + b), cites("A")]), [
    { type: "text", text: a + b, citations: A },
  ]);
  // A span that ends where a part begins cuts nothing.
  for (const content of [
    [textPart(a), textPart(b), cites("A", 18)],
    [textPart(a + b), cites("A", 18)],
  ])
    assert.deepEqual(sentBack(content), [
      { type: "text", text: a },
      { type: "text", text: b, citations: A },
    ]);
  // A span that reaches past the last part goes on into the one before.
  assert.deepEqual(sentBack([textPart(a), textPart(b), cites("A", 25)]), [
    { type: "text", text: "Margins" },
    { type: "text", text: " fell, ", citations: A },
    { type: "text", text: b, citations: A },
  ]);
  assert.deepEqual(sentBack([textPart(a + b), cites("A", 25)]), [
    { type: "text", text: "Margins" },
    { type: "text", text: " fell, " + b, citations: A },
  ]);
});

test("however the text before a source is cut into parts, every character is cited alike", () => {
  const whole = "abcdefg";
  for (const span of [undefined, 0, 1, 3, 6, 7, 8]) {
    const sources = [cites("A", span), cites("B", 2)];
    const alike = citedBy(sentBack([textPart(whole), ...sources]));
    for (const pieces of cuts(whole)) {
      const blocks = sentBack([...pieces.map(textPart), ...sources]);
      assert.deepEqual(citedBy(blocks), alike);
      assert.equal(blocks.map((block) => (block.type === "text" ? block.text : "")).join(""), whole);
    }
  }
});

test("sources in a row each keep their own span", () => {
  const whole = textPart("Margins fell, mainly on freight.");
  const [A, B] = [{ ...onPage, cited_text: "A" }, { ...onPage, cited_text: "B" }];
  assert.deepEqual(sentBack([whole, cites("A", 18), cites("B", 8)]), [
    { type: "text", text: "Margins fell, " },
    { type: "text", text: "mainly on ", citations: [A] },
    { type: "text", text: "freight.", citations: [A, B] },
  ]);
  assert.deepEqual(sentBack([whole, cites("A", 8), cites("B", 25)]), [
    { type: "text", text: "Margins" },
    { type: "text", text: " fell, mainly on ", citations: [B] },
    { type: "text", text: "freight.", citations: [A, B] },
  ]);
});

test("the text a source goes on is read from the turn, not from what is sent", () => {
  const [a, b] = ["Margins fell, ", "mainly on freight."];
  const A = [{ ...onPage, cited_text: "A" }];
  const onlyB = [
    { type: "text", text: a },
    { type: "text", text: b, citations: A },
  ];
  // Another provider's source is not sent, and still ends the text before it.
  const elsewhere: SourcePart = { type: "source", url: "https://example.com" };
  assert.deepEqual(sentBack([textPart(a), elsewhere, textPart(b), cites("A", 25)]), onlyB);
  // Reasoning is not sent either, and ends it too.
  const thought: ReasoningPart = { type: "reasoning", text: "hm" };
  assert.deepEqual(sentBack([textPart(a), thought, textPart(b), cites("A")]), onlyB);
});

test("a cache breakpoint stays at the end of its part, whether a passage begins inside the part or runs across it", () => {
  const breakpoint = { cache_control: { type: "ephemeral" as const } };
  const hinted = (t: string) => ({ ...textPart(t), settings: { anthropic: breakpoint } });
  const A = [{ ...onPage, cited_text: "A" }];
  assert.deepEqual(sentBack([hinted("Margins fell, "), textPart("mainly on freight."), cites("A", 25)]), [
    { type: "text", text: "Margins" },
    { type: "text", text: " fell, ", citations: A, ...breakpoint },
    { type: "text", text: "mainly on freight.", citations: A },
  ]);
});

test("inset splits around trailing uncited text while preserving cache_control and overlapping consecutive sources", () => {
  const breakpoint = { cache_control: { type: "ephemeral" as const } };
  const hinted = (t: string) => ({ ...textPart(t), settings: { anthropic: breakpoint } });
  const A = { ...onPage, cited_text: "A" };
  const B = { ...onPage, cited_text: "B" };

  // Middle citation splits a single text block in three; cache_control stays on the final slice.
  assert.deepEqual(sentBack([hinted("Margins fell, mainly."), cites("A", 4, 9)]), [
    { type: "text", text: "Margins " },
    { type: "text", text: "fell", citations: [A] },
    { type: "text", text: ", mainly.", ...breakpoint },
  ]);

  // Consecutive sources with overlapping intervals and distinct insets compose cleanly.
  const overlapping = [textPart("0123456789"), cites("A", 5, 4), cites("B", 5, 1)];
  const blocks = sentBack(overlapping);
  assert.equal(textCiting(blocks, "A"), supported(overlapping, 1));
  assert.equal(textCiting(blocks, "B"), supported(overlapping, 2));
  assert.equal(textCiting(blocks, "A"), "12345");
  assert.equal(textCiting(blocks, "B"), "45678");

  // Inset at or beyond text length attaches no citation.
  assert.deepEqual(sentBack([textPart("short"), cites("A", 2, 5)]), [
    { type: "text", text: "short" },
  ]);
});

test("what the provider cites is what supported() reads, for every source of its own", () => {
  // Every turn of up to five parts drawn from these. Each source of Anthropic's is given a quote of its own.
  const kinds = ["ab", "c", "thought", "none", "two", "inset", "elsewhere"] as const;
  const turns = (length: number): (typeof kinds)[number][][] =>
    length === 0
      ? [[]]
      : turns(length - 1).flatMap((turn) => [
          turn,
          ...(turn.length === length - 1 ? kinds.map((kind) => [...turn, kind]) : []),
        ]);
  let sources = 0;
  for (const turn of turns(4)) {
    const content = turn.map((kind, at) =>
      kind === "thought"
        ? ({ type: "reasoning", text: "hm" } satisfies ReasoningPart)
        : kind === "elsewhere"
          ? ({ type: "source", url: "https://example.com" } satisfies SourcePart)
          : kind === "none"
            ? cites(`at ${at}`)
            : kind === "two"
              ? cites(`at ${at}`, 2)
              : kind === "inset"
                ? cites(`at ${at}`, 2, 1)
                : textPart(kind),
    );
    const blocks = sentBack(content);
    for (const [at, kind] of turn.entries())
      if (kind === "none" || kind === "two" || kind === "inset") {
        assert.equal(textCiting(blocks, `at ${at}`), supported(content, at));
        sources++;
      }
  }
  assert.ok(sources > 1000);
});

// ── Shapes ──────────────────────────────────────────────────────────────────

// A schema Anthropic takes as it is: closed objects, and no bound it refuses.
const verdict = {
  schema: {
    type: "object",
    properties: {
      ok: { type: "boolean" },
      why: { anyOf: [{ type: "string" }, { type: "null" }] },
      steps: { type: "array", items: { type: "string" }, minItems: 1 },
    },
    required: ["ok", "why", "steps"],
    additionalProperties: false,
  },
} as const;
// The schema Anthropic was sent for a shape, and nothing else of the request.
// It is sent as it was given: what is fitted is fitted by the test, before.
const sentFor = async (schema: object) => {
  const sent: any[] = [];
  const claude = claudeWith(client(sent, says("{}")), options);
  await collect(claude({ messages: [user(textPart("go"))], shape: { schema } }));
  return sent[0].output_config.format.schema;
};
const strings = { type: "array", items: { type: "string" } };

test("a shape is asked for as Anthropic's output format, and the answer comes back as text to parse", async () => {
  const sent: any[] = [];
  const written = '{"ok":true,"why":null,"steps":["look"]}';
  const inPieces = sse([
    start,
    ...speaks(0, written.slice(0, 12), written.slice(12)),
    ...finish("end_turn"),
  ]);
  const claude = claudeWith(client(sent, inPieces, says("plain")), options);
  const messages = [user(textPart("Is it safe?"))];
  const before = structuredClone(verdict.schema);
  const answer = parse(
    verdict.schema,
    JSON.parse(await text(claude({ messages, shape: verdict }))),
  );
  assert.deepEqual(answer, { ok: true, why: null, steps: ["look"] });
  assert.deepEqual(sent[0].output_config, {
    format: { type: "json_schema", schema: verdict.schema },
  });
  // Only the schema is sent: nothing else of the shape, and the shape is as it was.
  assert.deepEqual(Object.keys(sent[0].output_config.format), [
    "type",
    "schema",
  ]);
  assert.deepEqual(verdict.schema, before);
  // With no shape, the request says nothing of a format.
  await collect(claude({ messages }));
  assert.equal("output_config" in sent[1], false);
});

test("a shape shares output_config with the request's settings, and is used in place of a format there", async () => {
  const sent: any[] = [];
  const elsewhere = {
    type: "json_schema",
    schema: { type: "string" },
  } as const;
  const claude = claudeWith(client(sent, says("{}"), says('""')), {
    ...options,
    output_config: { effort: "low", format: elsewhere },
  });
  const messages = [user(textPart("go"))];
  await collect(claude({ messages, shape: verdict }));
  assert.deepEqual(sent[0].output_config, {
    effort: "low",
    format: { type: "json_schema", schema: verdict.schema },
  });
  // Without a shape, the settings go out as they were given.
  await collect(claude({ messages }));
  assert.deepEqual(sent[1].output_config, { effort: "low", format: elsewhere });
});

// ── Settings ────────────────────────────────────────────────────────────────

// Everything a request was sent with but its messages.
const settingsSent = ({ messages, ...rest }: any) => rest;

test("a request's settings are Anthropic's own, with no name around them, and are sent as they are", async () => {
  const sent: any[] = [];
  const claude = anthropic(client(sent, says("ok"), says("ok"), says("ok")));
  const request = {
    messages: [user(textPart("go"))],
    settings: {
      model: "claude-haiku-5-5",
      max_tokens: 256,
      output_config: { effort: "low" },
      stop_sequences: ["\n"],
      tool_choice: { type: "none" },
    },
  } satisfies AnthropicRequest;
  await collect(claude(request));
  // The field itself is never sent: what is in it is, as it is.
  assert.deepEqual(settingsSent(sent[0]), {
    model: "claude-haiku-5-5",
    max_tokens: 256,
    output_config: { effort: "low" },
    stop_sequences: ["\n"],
    tool_choice: { type: "none" },
    stream: true,
  });
  // The provider keeps nothing from one request to the next: each says its own.
  await collect(
    claude({ messages: request.messages, settings: options }),
  );
  assert.deepEqual(settingsSent(sent[1]), { ...options, stream: true });
  // Settings are plain data: stored and loaded, the request is sent the same.
  await collect(claude(JSON.parse(JSON.stringify(request))));
  assert.deepEqual(sent[2], sent[0]);
});

test("a request with no settings is refused here, and nothing is sent", async () => {
  const sent: any[] = [];
  const claude = anthropic(client(sent, says("ok")));
  // As code that knows nothing of Anthropic might call it, or with a request read from storage.
  const loose = claude as (request: any) => ReturnType<typeof claude>;
  const without = [undefined, null, "claude-opus-5-5", [options]];
  for (const settings of without)
    await assert.rejects(
      collect(loose({ messages: [user(textPart("hi"))], settings })),
      /^Error: anthropic: a request needs this provider's settings, in settings: /,
    );
  assert.equal(sent.length, 0);
  // Settings that are there are sent as they are, whatever they hold. Ones that name no model, or
  // that were written for another vendor, are the vendor's to refuse: there is no name on them to tell.
  await collect(loose({ messages: [user(textPart("hi"))], settings: { temperature: 0 } }));
  assert.deepEqual(settingsSent(sent[0]), { temperature: 0, stream: true });
});

test("settings cannot replace what the request is", async () => {
  const sent: any[] = [];
  const claude = anthropic(client(sent, says("ok"), says("ok")));
  // Held in a variable, settings may carry more than the type knows, as ones read from storage might.
  const replacing = {
    ...options,
    messages: [],
    system: "Replaced.",
    stream: false,
  };
  await collect(
    claude({
      system: [textPart("Be brief.")],
      messages: [user(textPart("hi"))],
      tools: [weather],
      settings: replacing,
    }),
  );
  assert.equal(sent[0].system, "Be brief.");
  assert.equal(sent[0].messages.length, 1);
  assert.deepEqual(
    sent[0].tools.map((tool: any) => tool.name),
    ["get_weather"],
  );
  assert.equal(sent[0].stream, true);
  // A request with no system prompt and no tools still has none.
  await collect(
    claude({ messages: [user(textPart("hi"))], settings: replacing }),
  );
  assert.equal(sent[1].messages.length, 1);
  assert.equal("system" in sent[1], false);
  assert.equal("tools" in sent[1], false);
});

test("settings filled in by a function of the program's own make a provider that any wrapper takes", async () => {
  const sent: any[] = [];
  const claude = anthropic(client(sent, says("ok"), says("ok")));
  // Settings are a value, and what fills them in is plain TypeScript.
  const opus = {
    ...options,
    output_config: { effort: "high" },
  } satisfies AnthropicSettings;
  const provider: Provider<PortableMessage, Part> = (request) =>
    claude({ ...request, settings: opus });
  // A wrapper that knows nothing of Anthropic: it is typed against Provider,
  // changes one field and passes the rest of the request on.
  const brief =
    <In extends AnyMessage, Out extends Part>(
      inner: Provider<In, Out>,
    ): Provider<In, Out> =>
    (request) =>
      inner({ ...request, system: [textPart("Be brief.")] });
  await collect(brief(provider)({ messages: [user(textPart("hi"))] }));
  assert.deepEqual(settingsSent(sent[0]), {
    ...opus,
    system: "Be brief.",
    stream: true,
  });
  // A request that differs from the rest is the same value with one setting changed.
  await collect(
    claude({
      messages: [user(textPart("hi"))],
      settings: { ...opus, output_config: { effort: "low" } },
    }),
  );
  assert.deepEqual(settingsSent(sent[1]), {
    ...options,
    output_config: { effort: "low" },
    stream: true,
  });
});

// A schema with bounds Anthropic refuses.
const rated = {
  schema: {
    type: "object",
    properties: {
      score: { type: "integer", minimum: 1, maximum: 5 },
      title: {
        type: "string",
        description: "A headline.",
        minLength: 3,
        maxLength: 60,
      },
      tags: {
        type: "array",
        items: { type: "string", maxLength: 12 },
        minItems: 2,
        maxItems: 4,
      },
      some: { ...strings, minItems: 1 },
      any: { ...strings, minItems: 0 },
    },
    required: ["score", "title", "tags", "some", "any"],
    additionalProperties: false,
  },
};

test("a shape's schema is sent as it was written: its bounds are kept, its objects are left open, and none is refused", async () => {
  const before = structuredClone(rated.schema);
  assert.deepEqual(await sentFor(rated.schema), before);
  assert.deepEqual(rated.schema, before);
  // An object that is not closed goes as it is, at every depth.
  const open = {
    type: "object",
    properties: {
      where: { type: "object", properties: { lat: { type: "number" } } },
      rows: { type: "array", items: { type: "object", properties: {} } },
      extra: { type: "object", additionalProperties: true },
    },
  };
  assert.deepEqual(await sentFor(open), structuredClone(open));
  // So does one that Anthropic could only answer with {}, and one that is no object.
  assert.deepEqual(await sentFor({ type: "object" }), { type: "object" });
  assert.deepEqual(await sentFor({ type: "string" }), { type: "string" });
  // `params` says the same, with nothing sent.
  assert.deepEqual(
    (
      params({
        messages: [user(textPart("go"))],
        shape: rated,
        settings: options,
      }).output_config as any
    ).format.schema,
    before,
  );
});

test("`fitted` leaves out the bounds Anthropic refuses and says each in the description, and leaves a length as it was written; the reader still checks them", async () => {
  const before = structuredClone(rated.schema);
  const told = {
    type: "object",
    properties: {
      score: {
        type: "integer",
        description: "Must be 1 or more. Must be 5 or less.",
      },
      // A length is one Anthropic takes, so it goes as it was written.
      title: {
        type: "string",
        description: "A headline.",
        minLength: 3,
        maxLength: 60,
      },
      tags: {
        type: "array",
        items: { type: "string", maxLength: 12 },
        description: "Must have 2 or more items. Must have 4 or fewer items.",
      },
      // So is a list required to be non-empty, or said not to be.
      some: { ...strings, minItems: 1 },
      any: { ...strings, minItems: 0 },
    },
    required: ["score", "title", "tags", "some", "any"],
    additionalProperties: false,
  };
  assert.deepEqual(fitted(rated.schema), told);
  // With `fitted` before it, the provider sends what it once sent by itself.
  assert.deepEqual(await sentFor(fitted(rated.schema)), told);
  // The schema it was given is as it was, and the same schema is fitted the same way every time.
  assert.deepEqual(rated.schema, before);
  assert.deepEqual(fitted(rated.schema), fitted(rated.schema));
  // What Anthropic is not held to, parse() holds the answer to: it is given the schema as written.
  const outOfBounds = {
    score: 9,
    title: "ok",
    tags: ["a", "b"],
    some: ["x"],
    any: [],
  };
  assert.throws(
    () => parse(rated.schema, outOfBounds),
    /^Error: score must be 5 or less; title must be 3 or more characters long$/,
  );
});

const lat = { lat: { type: "number" } };
const id = { id: { type: "string" } };
const n = { n: { type: "integer" } };
// A schema whose objects are not closed, and the same with every one closed.
const loose = {
  type: "object",
  properties: {
    where: { type: "object", properties: lat, additionalProperties: true },
    rows: { type: "array", items: { properties: id } },
    either: {
      anyOf: [{ type: "null" }, { type: "object", properties: n }],
    },
    nothing: { type: "object", additionalProperties: false },
  },
};
const shut = {
  type: "object",
  properties: {
    where: { type: "object", properties: lat, additionalProperties: false },
    rows: {
      type: "array",
      items: { properties: id, additionalProperties: false },
    },
    either: {
      anyOf: [
        { type: "null" },
        { type: "object", properties: n, additionalProperties: false },
      ],
    },
    // Closed with nothing listed asks for exactly {}, which Anthropic can give.
    nothing: { type: "object", additionalProperties: false },
  },
  additionalProperties: false,
};

test("`fitted` closes every object, at every depth, and a schema that already fits is returned as it is", async () => {
  const before = structuredClone(loose);
  assert.deepEqual(fitted(loose), shut);
  assert.deepEqual(await sentFor(fitted(loose)), shut);
  assert.deepEqual(loose, before);
  // One that needs nothing is the very same schema, and not a copy.
  assert.equal(fitted(verdict.schema), verdict.schema);
  assert.equal(fitted(shut), shut);
  const text = { type: "string" };
  assert.equal(fitted(text), text);
  assert.deepEqual(await sentFor(fitted(verdict.schema)), verdict.schema);
});

test("`fitted` twice is `fitted` once", () => {
  for (const schema of [rated.schema, loose, shut, verdict.schema]) {
    const once = fitted(schema);
    assert.equal(fitted(once), once);
  }
});

test("`fitted` refuses an open object with no listed properties, saying where; the provider sends one as it is", async () => {
  assert.throws(
    () => fitted({ type: "object" }),
    /^Error: cannot close an object with no listed properties \(the whole answer\)$/,
  );
  const rows = {
    type: "object",
    properties: {
      rows: { type: "array", items: { type: "object", properties: {} } },
    },
  };
  assert.throws(() => fitted(rows), /no listed properties \(rows\[\]\)/);
  const extra = {
    type: "object",
    properties: { extra: { type: "object", additionalProperties: true } },
  };
  assert.throws(() => fitted(extra), /no listed properties \(extra\)/);
  // The provider refuses none of them: each is sent, and is Anthropic's to refuse.
  for (const schema of [{ type: "object" }, rows, extra])
    assert.deepEqual(await sentFor(schema), structuredClone(schema));
});

test("`boundsInWords` and `closed` are the two rules `fitted` is made of, and each does its own change alone", () => {
  const person = {
    type: "object",
    properties: {
      name: { type: "string", maxLength: 40 },
      age: { type: "integer", maximum: 150 },
      home: { type: "object", properties: { city: { type: "string" } } },
    },
  };
  const said = { type: "integer", description: "Must be 150 or less." };
  const { name, home } = person.properties;
  // The bounds said in words, and the objects left as they were.
  assert.deepEqual(fitSchema(person, boundsInWords), {
    type: "object",
    properties: { name, age: said, home },
  });
  // The objects closed, and the bounds left as they were.
  assert.deepEqual(fitSchema(person, closed), {
    type: "object",
    properties: {
      name,
      age: person.properties.age,
      home: { ...home, additionalProperties: false },
    },
    additionalProperties: false,
  });
  // The two together are `fitted`.
  assert.deepEqual(
    fitSchema(fitSchema(person, boundsInWords), closed),
    fitted(person),
  );
  // Each takes one schema, and gives the same one back when it needs nothing.
  const plain = { type: "string" };
  assert.equal(boundsInWords(plain), plain);
  assert.equal(closed(plain), plain);
  // A length is not one of the bounds: a schema with one alone needs nothing.
  assert.equal(boundsInWords(name), name);
  assert.equal(fitted(name), name);
  assert.deepEqual(boundsInWords({ type: "integer", maximum: 5 }), {
    type: "integer",
    description: "Must be 5 or less.",
  });
  // Given no place, `closed` speaks of the whole answer.
  assert.throws(() => closed({ type: "object" }), /\(the whole answer\)$/);
});

test("a shaped answer that was cut off ends as any other turn does: it is the reader that refuses it", async () => {
  const cutOff = sse([
    start,
    ...speaks(0, '{"ok":tr'),
    ...finish("max_tokens"),
  ]);
  const claude = claudeWith(client([], cutOff, cutOff), options);
  const request = { messages: [user(textPart("Is it safe?"))], shape: verdict };
  const [turn] = await collect(claude(request));
  assert.ok(turn?.from === "model" && turn.end === "length");
  assert.deepEqual(turn.content, [{ type: "text", text: '{"ok":tr' }]);
  await assert.rejects(text(claude(request)), /model stopped early: length/);
});

test("a shape and tools go in one request: the tools are called first, and the final answer is the JSON", async () => {
  const sent: any[] = [];
  const claude = claudeWith(
    client(
      sent,
      thinksThenCalls,
      says('{"ok":false,"why":"18C","steps":["ask"]}'),
    ),
    options,
  );
  const messages: AnthropicMessage[] = [user(textPart("Is it warm?"))];
  for (;;) {
    messages.push(
      ...(await collect(
        claude({ messages, tools: [weather], shape: verdict }),
      )),
    );
    const calls = pendingToolCalls(messages);
    if (calls.length === 0) break;
    messages.push({
      from: "tool",
      content: calls.map(answered),
    });
  }
  assert.deepEqual(
    sent.map((body) => [body.tools.length, body.output_config.format.type]),
    [
      [1, "json_schema"],
      [1, "json_schema"],
    ],
  );
  const last = messages.at(-1);
  assert.ok(last?.from === "model" && last.content[0]?.type === "text");
  assert.deepEqual(parse(verdict.schema, JSON.parse(last.content[0].text)), {
    ok: false,
    why: "18C",
    steps: ["ask"],
  });
});

// ── Anthropic's own tools ───────────────────────────────────────────────────

const webSearch = {
  type: "web_search_20260209",
  name: "web_search",
  max_uses: 5,
} as const satisfies AnthropicOwnTool;
const codeExecution = {
  type: "code_execution_20260521",
  name: "code_execution",
} as const satisfies AnthropicOwnTool;
const withTools = (...tools: AnthropicOwnTool[]) => ({ ...options, tools });

test("Anthropic's own tools go in its settings and are sent as they are, before the request's tools", async () => {
  const sent: any[] = [];
  const claude = anthropic(
    client(sent, says("ok"), says("ok"), says("ok"), says("ok")),
  );
  const messages = [user(textPart("hi"))];
  const settings = withTools(webSearch, codeExecution);
  await collect(claude({ messages, tools: [weather], settings }));
  assert.deepEqual(sent[0].tools, [
    webSearch,
    codeExecution,
    {
      name: "get_weather",
      description: "Weather.",
      input_schema: { type: "object" },
    },
  ]);
  // They are sent when the request has no tools of its own, or an empty list of them.
  await collect(claude({ messages, settings }));
  await collect(claude({ messages, tools: [], settings }));
  assert.deepEqual(sent[1].tools, [webSearch, codeExecution]);
  assert.deepEqual(sent[2].tools, sent[1].tools);
  // An empty list there is the same as none: the request does not mention tools.
  await collect(claude({ messages, settings: withTools() }));
  assert.equal("tools" in sent[3], false);
  // The settings are as they were, and are plain data.
  assert.deepEqual(settings, withTools(webSearch, codeExecution));
  assert.deepEqual(JSON.parse(JSON.stringify(settings)), settings);
});

test("a tool of the request's own and one of Anthropic's with its name are both sent: the provider takes neither out", async () => {
  const sent: any[] = [];
  const claude = anthropic(client(sent, says("ok")));
  const mine: ToolSpec = {
    name: "web_search",
    description: "Search our wiki.",
    schema: { type: "object" },
  };
  await collect(
    claude({
      messages: [user(textPart("hi"))],
      tools: [mine],
      settings: withTools(webSearch, codeExecution),
    }),
  );
  // Anthropic's first, then the request's, as they were given. Two of one name is the
  // request's own mistake, and Anthropic's to refuse: "Tool names must be unique."
  assert.deepEqual(sent[0].tools, [
    webSearch,
    codeExecution,
    {
      name: "web_search",
      description: "Search our wiki.",
      input_schema: { type: "object" },
    },
  ]);
  // To have a tool of the request's own take the place of Anthropic's, take Anthropic's out:
  // it is the caller's choice, and two lines.
  const taken = new Set([mine].map((tool) => tool.name));
  const theirs = [webSearch, codeExecution].filter((tool) => !("name" in tool && taken.has(tool.name)));
  assert.deepEqual(
    params({ messages: [user(textPart("hi"))], tools: [mine], settings: withTools(...theirs) }).tools?.map(
      (tool: any) => tool.type ?? tool.name,
    ),
    [codeExecution.type, "web_search"],
  );
});

test("a tool of your own in Anthropic's settings is refused, saying where it goes, and nothing is sent", async () => {
  const sent: any[] = [];
  const claude = anthropic(client(sent));
  // As settings read from storage might be: the type refuses each of these.
  const loose = claude as (request: any) => ReturnType<typeof claude>;
  const mine = { name: "get_weather", description: "Weather.", input_schema: {} };
  for (const tools of [
    [mine],
    [webSearch, { ...mine, type: "custom" }],
    [{ ...mine, type: null }],
  ])
    await assert.rejects(
      collect(
        loose({
          messages: [user(textPart("hi"))],
          settings: { ...options, tools },
        }),
      ),
      /a tool of your own "get_weather" goes in the request's tools/,
    );
  for (const tools of [webSearch, "web_search", [null], ["web_search"]])
    await assert.rejects(
      collect(
        loose({
          messages: [user(textPart("hi"))],
          settings: { ...options, tools },
        }),
      ),
      /settings\.tools/,
    );
  assert.equal(sent.length, 0);
});

// A turn in which Anthropic searched the web: its call, what came of it, and
// an answer resting on what was found.
const searches = {
  type: "content_block_start",
  index: 0,
  content_block: {
    type: "server_tool_use",
    id: "srvtoolu_1",
    name: "web_search",
    input: {},
    caller: { type: "direct" },
  },
};
const query = [
  {
    type: "content_block_delta",
    index: 0,
    delta: { type: "input_json_delta", partial_json: '{"query":' },
  },
  {
    type: "content_block_delta",
    index: 0,
    delta: { type: "input_json_delta", partial_json: '"node lts"}' },
  },
  { type: "content_block_stop", index: 0 },
];
const searched = {
  type: "server_tool_use",
  id: "srvtoolu_1",
  name: "web_search",
  input: { query: "node lts" },
  caller: { type: "direct" },
};
const found = {
  type: "web_search_tool_result",
  tool_use_id: "srvtoolu_1",
  caller: { type: "direct" },
  content: [
    {
      type: "web_search_result",
      url: "https://example.com/rates",
      title: "Shipping news",
      encrypted_content: "enc",
      page_age: null,
    },
  ],
};
const whole = (index: number, content_block: object) => [
  { type: "content_block_start", index, content_block },
  { type: "content_block_stop", index },
];
const citesWeb = (index: number, words: string) => [
  {
    type: "content_block_start",
    index,
    content_block: { type: "text", text: "", citations: [] },
  },
  {
    type: "content_block_delta",
    index,
    delta: { type: "citations_delta", citation: onWeb },
  },
  {
    type: "content_block_delta",
    index,
    delta: { type: "text_delta", text: words },
  },
  { type: "content_block_stop", index },
];
const searchesThenAnswers = sse([
  start,
  searches,
  ...query,
  ...whole(1, found),
  ...citesWeb(2, "Rates doubled."),
  ...finish("end_turn"),
]);

test("what Anthropic's tools did arrives as native parts, in order, and goes back as it came", async () => {
  const sent: any[] = [];
  const claude = anthropic(
    client(sent, searchesThenAnswers, searchesThenAnswers, says("ok"), says("ok")),
  );
  const settings = withTools(webSearch);
  const chunks: any[] = [];
  for await (const chunk of claude({ messages: [user(textPart("rates?"))], settings }))
    chunks.push(chunk);
  // The call is told once it is whole, and never as a call for the caller to run.
  assert.deepEqual(chunks.slice(0, -1), [
    { type: "native", provider: "anthropic", value: searched },
    { type: "native", provider: "anthropic", value: found },
    { type: "text", text: "Rates doubled." },
    { ...webSource, span: "Rates doubled.".length },
  ]);
  const messages: AnthropicMessage[] = [user(textPart("rates?"))];
  messages.push(...(await collect(claude({ messages, settings }))));
  // Nothing in the turn is the caller's to run or to answer.
  assert.deepEqual(pendingToolCalls(messages), []);
  const turn = messages.at(-1);
  assert.equal(turn?.from === "model" && turn.end, "stop");
  messages.push(user(textPart("and now?")));
  const echoed = [
    searched,
    found,
    { type: "text", text: "Rates doubled.", citations: [onWeb] },
  ];
  await collect(claude({ messages, settings }));
  assert.deepEqual(sent[2].messages[1], { role: "assistant", content: echoed });
  // Stored and loaded, the history sends the same request, and so it does with
  // the tool no longer declared.
  const stored: AnthropicMessage[] = JSON.parse(JSON.stringify(messages));
  await collect(claude({ messages: stored, settings: options }));
  assert.deepEqual(sent[3].messages, sent[2].messages);
  assert.equal("tools" in sent[3], false);
});

test("a failure of one of Anthropic's tools arrives in the turn, as what came of the call, and nothing is thrown", async () => {
  const failed = {
    type: "web_search_tool_result",
    tool_use_id: "srvtoolu_1",
    caller: { type: "direct" },
    content: {
      type: "web_search_tool_result_error",
      error_code: "max_uses_exceeded",
    },
  };
  const failing = sse([
    start,
    searches,
    ...query,
    ...whole(1, failed),
    ...speaks(2, "I could not search."),
    ...finish("end_turn"),
  ]);
  const claude = anthropic(client([], failing));
  const [turn] = await collect(
    claude({ messages: [user(textPart("rates?"))], settings: withTools(webSearch) }),
  );
  assert.ok(turn?.from === "model");
  assert.equal(turn.end, "stop");
  assert.deepEqual(turn.content, [
    { type: "native", provider: "anthropic", value: searched },
    { type: "native", provider: "anthropic", value: failed },
    { type: "text", text: "I could not search." },
  ]);
});

test("a turn paused while Anthropic's tools run goes back as it is, and the answer reads as one", async () => {
  const sent: any[] = [];
  const pausing = sse([
    start,
    ...speaks(0, "Searching. "),
    { ...searches, index: 1 },
    ...query.map((event) => ({ ...event, index: 1 })),
    ...finish("pause_turn"),
  ]);
  const resuming = sse([
    start,
    ...whole(0, found),
    ...speaks(1, "Found it."),
    ...finish("end_turn"),
  ]);
  const claude = anthropic(client(sent, pausing, resuming));
  const settings = withTools(webSearch);
  const messages: AnthropicMessage[] = [user(textPart("rates?"))];
  // The loop from the README: a paused turn asks for nothing, and is sent back.
  for (;;) {
    messages.push(...(await collect(claude({ messages, settings }))));
    const last = messages.at(-1);
    if (last?.from === "model" && last.end === "pause") continue;
    break;
  }
  assert.equal(sent.length, 2);
  // The paused turn is the last message of the second request, as it came.
  assert.deepEqual(sent[1].messages, [
    { role: "user", content: [{ type: "text", text: "rates?" }] },
    {
      role: "assistant",
      content: [{ type: "text", text: "Searching. " }, searched],
    },
  ]);
  const said = messages
    .flatMap((m) => (m.from === "model" ? m.content.filter(isText) : []))
    .map((part) => part.text)
    .join("");
  assert.equal(said, "Searching. Found it.");
});

test("a call to a tool of Anthropic's that the caller runs is a call like any other", async () => {
  const sent: any[] = [];
  const bash = { type: "bash_20250124", name: "bash" } as const;
  const callsBash = sse([
    start,
    {
      type: "content_block_start",
      index: 0,
      content_block: { type: "tool_use", id: "toolu_1", name: "bash", input: {} },
    },
    {
      type: "content_block_delta",
      index: 0,
      delta: { type: "input_json_delta", partial_json: '{"command":"ls"}' },
    },
    { type: "content_block_stop", index: 0 },
    ...finish("tool_use"),
  ]);
  const claude = anthropic(client(sent, callsBash, says("Two files.")));
  const settings = withTools(bash);
  const messages: AnthropicMessage[] = [user(textPart("what is here?"))];
  messages.push(...(await collect(claude({ messages, settings }))));
  const calls = pendingToolCalls(messages);
  assert.deepEqual(calls, [
    { type: "tool_call", id: "toolu_1", name: "bash", input: { command: "ls" } },
  ]);
  messages.push({
    from: "tool",
    content: calls.map((call) => toolResult(call, [textPart("a.txt\nb.txt")])),
  });
  messages.push(...(await collect(claude({ messages, settings }))));
  assert.deepEqual(sent[1].tools, [bash]);
  assert.deepEqual(sent[1].messages.slice(1).map(blocks), [
    "tool_use",
    "tool_result",
  ]);
});

// ── Toolsets ────────────────────────────────────────────────────────────────
//
// What is sent here is what Anthropic's API accepted on 2026-11-20, and what
// the tests say it refuses is what it refused then.

const computer = { type: "computer_toolset_20260801" } as const;
const browser = { type: "browser_toolset_20260801" } as const;
// A call to a toolset's member, as Anthropic streams one.
const callsMember = (toolset_name: string, name: string, input: object) =>
  sse([
    start,
    {
      type: "content_block_start",
      index: 0,
      content_block: {
        type: "tool_use",
        id: "toolu_1",
        name,
        toolset_name,
        caller: { type: "direct" },
        input: {},
      },
    },
    {
      type: "content_block_delta",
      index: 0,
      delta: { type: "input_json_delta", partial_json: JSON.stringify(input) },
    },
    { type: "content_block_stop", index: 0 },
    ...finish("tool_use"),
  ]);
// The same call as a history holds it.
const member = (toolset_name: string, name: string, id: string, input = {}) =>
  ({
    type: "tool_call",
    id,
    name,
    input,
    details: { anthropic: { toolset_name } },
  }) as const;
const tabs = [
  { tab_id: "t1", title: "Example Domain", url: "https://example.com/", active: true },
  { tab_id: "t2", title: "Notes", url: "https://example.org/notes" },
];

test("a call to a toolset's member keeps the toolset's name, and it goes back on the call and on its result", async () => {
  const sent: any[] = [];
  const claude = anthropic(
    client(sent, callsMember("computer", "screenshot", {}), says("A blue square.")),
  );
  const settings = withTools(computer);
  const messages: AnthropicMessage[] = [user(textPart("what is on the screen?"))];
  messages.push(...(await collect(claude({ messages, settings }))));
  const calls = pendingToolCalls(messages);
  assert.deepEqual(calls, [
    {
      type: "tool_call",
      id: "toolu_1",
      name: "screenshot",
      input: {},
      details: { anthropic: { toolset_name: "computer" } },
    },
  ]);
  // The screenshot is a file in the result, as any tool's picture is.
  const picture = file("image/png", new Uint8Array([137, 80, 78, 71]));
  messages.push({
    from: "tool",
    content: calls.map((call) => toolResult(call, [picture])),
  });
  messages.push(...(await collect(claude({ messages, settings }))));
  assert.deepEqual(sent[1].tools, [computer]);
  assert.deepEqual(sent[1].messages.slice(1), [
    {
      role: "assistant",
      content: [
        {
          type: "tool_use",
          id: "toolu_1",
          name: "screenshot",
          input: {},
          toolset_name: "computer",
        },
      ],
    },
    {
      role: "user",
      content: [
        {
          type: "tool_result",
          tool_use_id: "toolu_1",
          toolset_name: "computer",
          content: [
            {
              type: "image",
              source: { type: "base64", media_type: "image/png", data: "iVBORw==" },
            },
          ],
        },
      ],
    },
  ]);
});

test("a toolset's name is on a call and its result together, or on neither", async () => {
  const sent: any[] = [];
  // As a history comes back from storage: untyped. Anthropic refuses a name on
  // one of the two alone, so a call with no name it can read sends none on either.
  const stored: any[] = [
    user(textPart("go")),
    {
      from: "model",
      end: "stop",
      content: [
        member("computer", "left_click", "toolu_named"),
        // Made before the name was kept, or by a tool of the caller's own.
        { type: "tool_call", id: "toolu_plain", name: "left_click", input: {} },
        // Not a name.
        { ...member("computer", "left_click", "toolu_number"), details: { anthropic: { toolset_name: 5 } } },
        { ...member("computer", "left_click", "toolu_bare"), details: { anthropic: "computer" } },
        // Another provider's.
        { ...member("computer", "left_click", "toolu_other"), details: { other: { toolset_name: "computer" } } },
      ],
    },
    {
      from: "tool",
      content: ["toolu_named", "toolu_plain", "toolu_number", "toolu_bare", "toolu_other"].map(
        // A name written on a result is not read: a result's is its call's.
        (id) => ({ type: "tool_result", id, content: [], details: { anthropic: { toolset_name: "browser" } } }),
      ),
    },
  ];
  await collect(
    anthropic(client(sent, says("ok")))({ messages: stored, settings: withTools(computer) }),
  );
  const [, turn, results] = sent[0].messages;
  assert.deepEqual(
    turn.content.map((b: any) => [b.id, b.toolset_name]),
    [
      ["toolu_named", "computer"],
      ["toolu_plain", undefined],
      ["toolu_number", undefined],
      ["toolu_bare", undefined],
      ["toolu_other", undefined],
    ],
  );
  assert.deepEqual(
    results.content.map((b: any) => [b.tool_use_id, b.toolset_name]),
    turn.content.map((b: any) => [b.id, b.toolset_name]),
  );
  // Nothing else of a call's details is sent.
  assert.deepEqual(Object.keys(turn.content[0]).sort(), ["id", "input", "name", "toolset_name", "type"]);
});

// ── `cleaned`, and what it is made of ───────────────────────────────────────

// A history that wants all four changes: a turn that is another provider's
// private part alone, a turn that holds one beside Anthropic's own, an id
// Anthropic would refuse, and a call that was never answered.
const thinking = { type: "thinking", thinking: "hm", signature: "sig" };
const untidy = (): PortableMessage[] => [
  user(textPart("go")),
  { from: "model", content: [{ type: "native", provider: "other", value: { reasoning: "theirs" } }], end: "stop" },
  user(textPart("again")),
  {
    from: "model",
    end: "stop",
    content: [
      { type: "native", provider: "anthropic", value: thinking },
      { type: "native", provider: "other", value: { reasoning: "theirs" } },
      textPart("Checking."),
      { type: "tool_call", id: "call:9f3a.1", name: "get_weather", input: {} },
    ],
  },
  user(textPart("never mind")),
];

test("`cleaned` does the four things the provider no longer does, and leaves the history as it was", () => {
  const messages = untidy();
  const once = cleaned(messages);
  assert.deepEqual(messages, untidy());
  assert.deepEqual(once, [
    user(textPart("go")),
    user(textPart("again")),
    {
      from: "model",
      end: "stop",
      content: [
        { type: "native", provider: "anthropic", value: thinking },
        textPart("Checking."),
        { type: "tool_call", id: "toolu_fitted_0", name: "get_weather", input: {} },
      ],
    },
    { from: "tool", content: [notRun({ type: "tool_call", id: "toolu_fitted_0", name: "get_weather", input: {} })] },
    user(textPart("never mind")),
  ]);
  // What it gives is sent as it is: the provider has nothing left to change.
  assert.deepEqual(
    params({ messages: once, settings: options }).messages.map((m: any) => `${m.role}: ${blocks(m)}`),
    ["user: text", "user: text", "assistant: thinking+text+tool_use", "user: tool_result", "user: text"],
  );
});

test("cleaned twice is cleaned once, and a history that needs nothing is given back as it is", () => {
  const once = cleaned(untidy());
  assert.deepEqual(cleaned(once), once);
  assert.equal(cleaned(once), once);
  const tidy: PortableMessage[] = [user(textPart("hi")), { from: "model", content: [textPart("Hello.")], end: "stop" }];
  assert.equal(cleaned(tidy), tidy);
});

test("each piece `cleaned` is made of does its one thing alone", () => {
  const messages = untidy();
  // A call with no result is given one, and nothing else is touched.
  const answered = answerToolCalls(messages, notRun);
  assert.deepEqual(answered.map((m) => m.from), ["user", "model", "user", "model", "tool", "user"]);
  assert.deepEqual(answered[4]!.content, [notRun({ type: "tool_call", id: "call:9f3a.1", name: "get_weather", input: {} })]);
  assert.equal(answered[1], messages[1]);
  // An id Anthropic would refuse is replaced, and nothing else is touched.
  assert.deepEqual([fitsId("call:9f3a.1"), fitsId("call_abc123"), fitsId("")], [false, true, false]);
  const fitted = fitToolIds(messages, fitsId, freshId);
  assert.deepEqual(fitted.map((m) => m.from), messages.map((m) => m.from));
  assert.equal((fitted[3]!.content.at(-1) as ToolCall).id, "toolu_fitted_0");
  assert.equal(fitted[1], messages[1]);
});

test("under another name, `cleaned` keeps that name's native parts and leaves out Anthropic's", () => {
  const deep = named("deepseek");
  const messages: PortableMessage[] = [
    user(textPart("go")),
    {
      from: "model",
      end: "stop",
      content: [
        { type: "native", provider: "anthropic", value: thinking },
        { type: "native", provider: "deepseek", value: { ...thinking, signature: "theirs" } },
        textPart("Hello."),
      ],
    },
  ];
  assert.deepEqual(deep.cleaned(messages)[1]!.content, [
    { type: "native", provider: "deepseek", value: { ...thinking, signature: "theirs" } },
    textPart("Hello."),
  ]);
  assert.deepEqual(cleaned(messages)[1]!.content, [
    { type: "native", provider: "anthropic", value: thinking },
    textPart("Hello."),
  ]);
});

test("a result finds its call's toolset when `cleaned` made the id acceptable, and when it filled the result in", async () => {
  const sent: any[] = [];
  const messages: AnthropicMessage[] = [
    user(textPart("go")),
    {
      from: "model",
      end: "stop",
      content: [
        member("browser", "scroll", "call:9f3a.1"),
        // Never answered.
        member("browser", "wait", "toolu_unanswered"),
      ],
    },
    {
      from: "tool",
      content: [{ type: "tool_result", id: "call:9f3a.1", content: [{ type: "text", text: "OK" }] }],
    },
  ];
  await collect(
    anthropic(client(sent, says("ok")))({ messages: cleaned(messages), settings: withTools(browser) }),
  );
  const [, turn, results] = sent[0].messages;
  assert.deepEqual(
    turn.content.map((b: any) => [b.id, b.toolset_name]),
    [
      ["toolu_fitted_0", "browser"],
      ["toolu_unanswered", "browser"],
    ],
  );
  assert.deepEqual(results.content, [
    {
      type: "tool_result",
      tool_use_id: "toolu_fitted_0",
      toolset_name: "browser",
      content: [{ type: "text", text: "OK" }],
    },
    {
      type: "tool_result",
      tool_use_id: "toolu_unanswered",
      toolset_name: "browser",
      is_error: true,
      content: [{ type: "text", text: "Not run: this call was never given a result." }],
    },
  ]);
});

test("the browser's state goes in a result's settings: sent after the result's other parts, and alone where there are none", async () => {
  const sent: any[] = [];
  const navigate = member("browser", "navigate", "toolu_1", { url: "example.com" });
  const listTabs = member("browser", "list_tabs", "toolu_2");
  const newTab = member("browser", "new_tab", "toolu_3");
  const opened = { tabs, state_changes: [{ type: "tab_opened" as const, tab_id: "t2" }] };
  const messages: AnthropicMessage[] = [
    user(textPart("go to example.com, then say which tabs are open")),
    { from: "model", end: "stop", content: [navigate, listTabs, newTab] },
    {
      from: "tool",
      content: [
        // Text and the state: the state comes last.
        { ...toolResult(navigate, [textPart("Navigated.")]), settings: { anthropic: { browser_state: { tabs } } } },
        // The state is all Anthropic takes for this member, so the content is empty.
        { ...toolResult(listTabs, []), settings: { anthropic: { browser_state: { tabs } } } },
        // Beside a cache breakpoint, and another provider's entry, which is not sent.
        {
          ...toolResult(newTab, []),
          settings: {
            anthropic: { browser_state: opened, cache_control: { type: "ephemeral" } },
            other: { browser_state: { tabs: [] } },
          },
        },
      ],
    },
  ];
  await collect(
    anthropic(client(sent, says("Two tabs.")))({ messages, settings: withTools(browser) }),
  );
  assert.deepEqual(sent[0].messages[2].content, [
    {
      type: "tool_result",
      tool_use_id: "toolu_1",
      toolset_name: "browser",
      content: [
        { type: "text", text: "Navigated." },
        { type: "browser_state", tabs },
      ],
    },
    {
      type: "tool_result",
      tool_use_id: "toolu_2",
      toolset_name: "browser",
      content: [{ type: "browser_state", tabs }],
    },
    {
      type: "tool_result",
      tool_use_id: "toolu_3",
      toolset_name: "browser",
      content: [{ type: "browser_state", ...opened }],
      cache_control: { type: "ephemeral" },
    },
  ]);
});

test("what the browser's state is cannot be set among its fields, and a result with no state is sent as before", async () => {
  const sent: any[] = [];
  const click = member("browser", "left_click", "toolu_1");
  const stored: any[] = [
    user(textPart("go")),
    { from: "model", end: "stop", content: [click, { ...click, id: "toolu_2" }] },
    {
      from: "tool",
      content: [
        { ...toolResult(click, [textPart("OK")]), settings: { anthropic: { browser_state: { tabs, type: "text" } } } },
        toolResult({ ...click, id: "toolu_2" }, [textPart("OK")]),
      ],
    },
  ];
  await collect(
    anthropic(client(sent, says("ok")))({ messages: stored, settings: withTools(browser) }),
  );
  assert.deepEqual(
    sent[0].messages[2].content.map((b: any) => b.content),
    [
      [
        { type: "text", text: "OK" },
        { type: "browser_state", tabs },
      ],
      [{ type: "text", text: "OK" }],
    ],
  );
});

// Must not compile: a provider-specific part with no provider name on it.
export const illegal = (
  claude: ReturnType<typeof claudeWith>,
  bare: ReturnType<typeof anthropic>,
) => {
  claude({
    messages: [
      // @ts-expect-error a bare provider-specific part is not part of a portable history
      { from: "model", content: [{ type: "reasoning", encrypted: "x" }] },
    ],
  });
  claude({
    messages: [
      {
        from: "user",
        content: [
          // @ts-expect-error a hint has to be one Anthropic defines
          {
            type: "text",
            text: "hi",
            settings: { anthropic: { cache_control: { type: "forever" } } },
          },
        ],
      },
    ],
  });
  claude({
    messages: [
      {
        from: "user",
        // @ts-expect-error and nothing else may ride in the entry
        content: [{ type: "text", text: "hi", settings: { anthropic: { temperature: 0 } } }],
      },
    ],
  });
  claude({
    messages: [
      {
        from: "model",
        content: [
          // @ts-expect-error a toolset's name is a string
          { type: "tool_call", id: "a", name: "screenshot", input: {}, details: { anthropic: { toolset_name: 5 } } },
        ],
      },
    ],
  });
  claude({
    messages: [
      {
        from: "tool",
        content: [
          // @ts-expect-error the browser's state is the SDK's own block: its tabs have to be there
          { type: "tool_result", id: "a", content: [], settings: { anthropic: { browser_state: {} } } },
          // @ts-expect-error and what the block is cannot be set among its fields
          { type: "tool_result", id: "a", content: [], settings: { anthropic: { browser_state: { tabs: [], type: "browser_state" } } } },
        ],
      },
    ],
  });
  claude({
    messages: [
      {
        from: "user",
        // @ts-expect-error a hint goes in the part's `settings`, never beside the part's own fields
        content: [{ type: "text", text: "hi", anthropic: { cache_control: { type: "ephemeral" } } }],
      },
    ],
  });
  claude({
    system: [
      {
        type: "text",
        text: "Rules.",
        // @ts-expect-error the same holds for a hint on a system part
        settings: { anthropic: { cache_control: { type: "forever" } } },
      },
    ],
    messages: [],
  });
  claude({
    // @ts-expect-error a system part is text, never a file
    system: [{ type: "file", mediaType: "image/png", data: "" }],
    messages: [],
  });
  // @ts-expect-error a tool's settings have to be ones Anthropic defines
  claude({ messages: [], tools: [{ ...weather, settings: { anthropic: { loud: true } } }] });
  // @ts-expect-error and what the tool is cannot be set among them
  claude({ messages: [], tools: [{ ...weather, settings: { anthropic: { name: "x" } } }] });
  // @ts-expect-error a request to Anthropic says its settings: nothing else names a model
  bare({ messages: [] });
  bare({
    messages: [],
    // @ts-expect-error and a model and a limit are among them
    settings: { output_config: { effort: "low" } },
  });
  bare({
    messages: [],
    // @ts-expect-error a setting has to be one Anthropic defines
    settings: { ...options, output_config: { effort: "lowest" } },
  });
  bare({
    messages: [],
    // @ts-expect-error the provider always streams, so that is not a setting
    settings: { ...options, stream: false },
  });
  bare({
    messages: [],
    // @ts-expect-error what the request is cannot be set among them
    settings: { ...options, system: "Replaced." },
  });
  bare({
    messages: [],
    settings: options,
    // @ts-expect-error a vendor's settings go in `settings`, never beside the request's own fields
    anthropic: options,
  });
  // @ts-expect-error until its settings are filled in, it does not take a portable request
  const portable: Provider<PortableMessage, Part> = bare;
  String(portable);
  // A wrapper that leaves the request's type as it is keeps its settings checked.
  const same =
    <R, Out extends Part>(provider: Takes<R, Out>): Takes<R, Out> =>
    (request) =>
      provider(request);
  same(bare)({
    messages: [],
    // @ts-expect-error through such a wrapper, a setting still has to be one Anthropic defines
    settings: { ...options, output_config: { effort: "lowest" } },
  });
  same(bare)({ messages: [], settings: options });
  // Anthropic's own tools go in its settings: those it runs, those the caller
  // runs, and a whole family of them in one entry.
  bare({
    messages: [],
    settings: {
      ...options,
      tools: [
        { type: "web_search_20260209", name: "web_search" },
        { type: "bash_20250124", name: "bash" },
        { type: "computer_toolset_20260801" },
      ],
    },
  });
  bare({
    messages: [],
    settings: {
      ...options,
      // @ts-expect-error a tool of your own goes in the request's tools, never in the settings
      tools: [{ name: "get_weather", description: "Weather.", input_schema: { type: "object" } }],
    },
  });
  bare({
    messages: [],
    // @ts-expect-error and one of Anthropic's goes in the settings, never in the request's tools
    tools: [{ type: "web_search_20260209", name: "web_search" }],
    settings: options,
  });
};

// ── Reasoning ───────────────────────────────────────────────────────────────

test("thinking is told the moment it begins, before anything of it can be shown", async () => {
  const provider = claudeWith(client([], thinksThenSays("Blue.")), options);
  const chunks: object[] = [];
  for await (const chunk of provider({ messages: [user(textPart("a colour?"))] }))
    chunks.push(chunk);
  assert.deepEqual(chunks.slice(0, 3), [
    { type: "reasoning", text: "" },
    { type: "reasoning", text: "hmm" },
    {
      type: "native",
      provider: "anthropic",
      value: { type: "thinking", thinking: "hmm", signature: "sig" },
    },
  ]);
});

test("thinking that Anthropic does not show is still told: a reasoning part with nothing in it", async () => {
  // As the API sends it when no summary was asked for: one empty delta, then the signature.
  const silent = [
    {
      type: "content_block_start",
      index: 0,
      content_block: { type: "thinking", thinking: "", signature: "" },
    },
    {
      type: "content_block_delta",
      index: 0,
      delta: { type: "thinking_delta", thinking: "" },
    },
    {
      type: "content_block_delta",
      index: 0,
      delta: { type: "signature_delta", signature: "sig" },
    },
    { type: "content_block_stop", index: 0 },
  ];
  const redacted = [
    {
      type: "content_block_start",
      index: 1,
      content_block: { type: "redacted_thinking", data: "opaque" },
    },
    { type: "content_block_stop", index: 1 },
  ];
  const provider = claudeWith(
    client(
      [],
      sse([
        start,
        ...silent,
        ...redacted,
        ...speaks(2, "Blue."),
        ...finish("end_turn"),
      ]),
    ),
    options,
  );
  const types: string[] = [];
  const [turn] = await collect(
    (async function* () {
      for await (const chunk of provider({ messages: [user(textPart("a colour?"))] })) {
        types.push(chunk.type);
        yield chunk;
      }
    })(),
  );
  // One piece per block, at its start, and none for the empty delta.
  assert.deepEqual(types, [
    "reasoning",
    "native",
    "reasoning",
    "native",
    "text",
    "end",
  ]);
  assert.deepEqual(
    turn?.content.map((part) => (part.type === "reasoning" ? part : part.type)),
    [
      { type: "reasoning", text: "" },
      "native",
      { type: "reasoning", text: "" },
      "native",
      "text",
    ],
  );
});

test("reasoning is never sent: with it in a history or taken out, the request is the same", async () => {
  const sent: any[] = [];
  const provider = claudeWith(
    client(sent, thinksThenSays("Blue."), says("ok"), says("ok")),
    options,
  );
  const messages: PortableMessage[] = [user(textPart("a colour?"))];
  messages.push(...(await collect(provider({ messages }))), user(textPart("another")));
  assert.ok(messages[1]?.content.some((part) => part.type === "reasoning"));

  const without = messages.map(
    (message): PortableMessage =>
      message.from === "model"
        ? {
            ...message,
            content: message.content.filter(
              (part) => part.type !== "reasoning",
            ),
          }
        : message,
  );
  await collect(provider({ messages }));
  await collect(provider({ messages: without }));
  assert.deepEqual(sent[1], sent[2]);
  // What does go back is the thinking block itself, whole.
  assert.deepEqual(sent[1].messages.map(blocks), [
    "text",
    "thinking+text",
    "text",
  ]);
});

test("tool input is never sent: with it in a history or taken out, the request is the same", async () => {
  const sent: any[] = [];
  const provider = claudeWith(client(sent, says("ok"), says("ok")), options);
  // A turn whose stream stopped while a call was being written, kept as it was.
  const messages: PortableMessage[] = [
    user(textPart("the weather?")),
    {
      from: "model",
      content: [
        { type: "text", text: "Checking." },
        {
          type: "tool_input",
          id: "toolu_1",
          name: "get_weather",
          text: '{"city":"Tor',
        },
      ],
    },
    user(textPart("well?")),
  ];
  const without = messages.map(
    (message): PortableMessage =>
      message.from === "model"
        ? {
            ...message,
            content: message.content.filter(
              (part) => part.type !== "tool_input",
            ),
          }
        : message,
  );
  await collect(provider({ messages }));
  await collect(provider({ messages: without }));
  assert.deepEqual(sent[0], sent[1]);
  assert.deepEqual(sent[0].messages.map(blocks), ["text", "text", "text"]);
});

test("a turn holding only reasoning is sent empty; `cleaned` leaves it out", async () => {
  const sent: any[] = [];
  const provider = tidyWith(client(sent, says("ok")), options);
  const messages: PortableMessage[] = [
    user(textPart("a colour?")),
    {
      from: "model",
      content: [{ type: "reasoning", text: "thinking it over" }],
    },
    user(textPart("well?")),
  ];
  // The provider takes no turn out: this one is sent with nothing in it, for Anthropic to refuse.
  assert.deepEqual(params({ messages, settings: options }).messages[1], {
    role: "assistant",
    content: [],
  });
  await collect(provider({ messages }));
  assert.deepEqual(
    sent[0].messages.map((m: any) => m.role),
    ["user", "user"],
  );
});

// ── The provider's two halves ───────────────────────────────────────────────

const asksWeather = {
  messages: [user(textPart("weather?"))],
  tools: [weather],
  settings: options,
} satisfies AnthropicRequest;

test("the provider is its two halves put together: it asks what `params` makes, and yields what `read` reads", async () => {
  for (const reply of [thinksThenCalls, citing, searchesThenAnswers]) {
    const whole: any[] = [];
    const halves: any[] = [];
    const yielded = await Array.fromAsync(
      anthropic(client(whole, reply))(asksWeather),
    );
    const readBack = await Array.fromAsync(
      read(client(halves, reply).beta.messages.stream(params(asksWeather))),
    );
    assert.deepEqual(readBack, yielded);
    assert.deepEqual(halves, whole);
    // The body is `params` and nothing more; the SDK adds that it is streamed.
    assert.deepEqual(
      whole[0],
      JSON.parse(JSON.stringify({ ...params(asksWeather), stream: true })),
    );
  }
});

test("the provider sends nothing until its stream is first read; the SDK sends when its stream is made", async () => {
  const sent: any[] = [];
  const stream = anthropic(client(sent, says("Hi.")))(asksWeather);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(sent.length, 0);
  assert.equal(await text(stream), "Hi.");
  assert.equal(sent.length, 1);

  // The SDK's stream, made and never read, has asked all the same.
  const asked: any[] = [];
  const made = client(asked, says("Hi.")).beta.messages.stream(params(asksWeather));
  await made.finalMessage();
  assert.equal(asked.length, 1);
});

test("a caller who makes the call reaches what the provider does not pass on: every event, the response, and the SDK's options for one request", async () => {
  const asked: Headers[] = [];
  const sdk = new Anthropic({
    apiKey: "test",
    fetch: async (_url, init) => {
      asked.push(new Headers(init?.headers));
      return new Response(searchesThenAnswers, {
        headers: {
          "content-type": "text/event-stream",
          "anthropic-ratelimit-requests-remaining": "41",
        },
      });
    },
  });
  const stream = sdk.beta.messages.stream(params(asksWeather), {
    headers: { "x-trace": "t1" },
  });
  const events: string[] = [];
  let query = "";
  stream.on("streamEvent", (event) => {
    events.push(event.type);
    if (
      event.type === "content_block_delta" &&
      event.delta.type === "input_json_delta"
    )
      query += event.delta.partial_json;
  });
  const chunks = await Array.fromAsync(read(stream));

  // Listening takes nothing from what is read.
  assert.deepEqual(
    chunks,
    await Array.fromAsync(
      anthropic(client([], searchesThenAnswers))(asksWeather),
    ),
  );
  // What `read` makes no part of: the start of the response, and the input
  // of a call Anthropic runs, as it is written.
  assert.equal(events[0], "message_start");
  assert.equal(chunks.some(isToolInput), false);
  assert.equal(query, '{"query":"node lts"}');
  // The response, and so its headers.
  assert.equal(
    stream.response?.headers.get("anthropic-ratelimit-requests-remaining"),
    "41",
  );
  // The SDK's second argument is the caller's to give.
  assert.equal(asked[0]?.get("x-trace"), "t1");
});

// The recipe in this package's README, as it is written there: a provider of
// the caller's own, made from the two halves, that keeps what the response's
// headers say of the rate limits.
const rateLimits = (headers: Headers | undefined) =>
  Object.fromEntries(
    [...(headers ?? [])].filter(([name]) =>
      name.startsWith("anthropic-ratelimit-"),
    ),
  );
const keepingHeaders = (
  client: AnthropicClient,
): Takes<AnthropicRequest, AnthropicOut> =>
  async function* (request) {
    const stream = client.beta.messages.stream(params(request), {
      signal: request.signal,
    });
    for await (const chunk of read(stream))
      yield isEnd(chunk)
        ? {
            ...chunk,
            details: {
              ...chunk.details,
              anthropic: {
                ...chunk.details?.anthropic,
                headers: rateLimits(stream.response?.headers),
              },
            },
          }
        : chunk;
  };
type KeepingHeaders = AnthropicMessage & {
  details?: { anthropic?: { headers?: Record<string, string> } };
};

test("a provider of the caller's own, made from the two halves, keeps a response's headers on the turn", async () => {
  const sent: any[] = [];
  const sdk = new Anthropic({
    apiKey: "test",
    fetch: async (_url, init) => {
      sent.push(JSON.parse(String(init?.body)));
      return new Response(says("Hi."), {
        headers: {
          "content-type": "text/event-stream",
          "request-id": "req_1",
          "anthropic-organization-id": "org_1",
          "anthropic-ratelimit-requests-remaining": "41",
          "anthropic-ratelimit-tokens-remaining": "9000",
        },
      });
    },
  });
  // It is a provider like the one it is made from, and fits where that does.
  const provider: Takes<AnthropicRequest, AnthropicOut> = keepingHeaders(sdk);
  const request = (messages: KeepingHeaders[]): AnthropicRequest => ({
    messages,
    settings: options,
  });

  const made = provider(request([user(textPart("hi"))]));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(sent.length, 0);

  const messages: KeepingHeaders[] = [user(textPart("hi"))];
  messages.push(...(await collect(provider(request(messages)))));
  const turn = messages[1];
  assert.ok(turn?.from === "model");
  // Only the headers the caller chose, beside the rest of Anthropic's account.
  assert.deepEqual(turn.details?.anthropic?.headers, {
    "anthropic-ratelimit-requests-remaining": "41",
    "anthropic-ratelimit-tokens-remaining": "9000",
  });
  assert.equal(turn.details?.anthropic?.request_id, "req_1");
  assert.equal(turn.id, "msg_1");
  // The turn is still plain JSON, and nothing kept on it is sent.
  assert.deepEqual(JSON.parse(JSON.stringify(messages)), messages);
  messages.push(user(textPart("again")));
  await collect(provider(request(messages)));
  assert.deepEqual(sent[1].messages[1], {
    role: "assistant",
    content: [{ type: "text", text: "Hi." }],
  });
  assert.equal(await text(made), "Hi.");
});

// The recipe in this package's README, as it is written there: a provider of
// the caller's own, made from the two halves, that gives the SDK its options
// for one request.
const withOptions = (
  client: AnthropicClient,
  options: Anthropic.RequestOptions,
): Takes<AnthropicRequest, AnthropicOut> =>
  async function* (request) {
    yield* read(
      client.beta.messages.stream(params(request), {
        ...options,
        signal: request.signal,
      }),
    );
  };

test("a provider of the caller's own, made from the two halves, gives the SDK its options for one request", async () => {
  const asked: Headers[] = [];
  const sdk = new Anthropic({
    apiKey: "test",
    fetch: async (_url, init) => {
      asked.push(new Headers(init?.headers));
      return new Response(says("Hi."), {
        headers: { "content-type": "text/event-stream" },
      });
    },
  });
  const request: AnthropicRequest = {
    messages: [user(textPart("hi"))],
    settings: options,
  };

  // It is a provider like the one it is made from, and fits where that does.
  const traced: Takes<AnthropicRequest, AnthropicOut> = withOptions(sdk, {
    headers: { "x-trace": "t1" },
  });
  const made = traced(request);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(asked.length, 0);
  assert.equal(await text(made), "Hi.");
  assert.equal(asked[0]?.get("x-trace"), "t1");

  // One client serves both, and each call is made with its own options.
  assert.equal(await text(anthropic(sdk)(request)), "Hi.");
  assert.equal(asked[1]?.get("x-trace"), null);

  // Cancelling is the request's own: a signal among the options is not used.
  const stopped = new AbortController();
  stopped.abort();
  assert.equal(
    await text(withOptions(sdk, { signal: stopped.signal })(request)),
    "Hi.",
  );
  await assert.rejects(
    text(withOptions(sdk, {})({ ...request, signal: stopped.signal })),
  );
});

// The second recipe of that section, as it is written there: a provider whose
// request carries the SDK's options, in a field of the caller's own.
type RequestWithOptions = AnthropicRequest & {
  options?: Anthropic.RequestOptions;
};
const takingOptions = (
  client: AnthropicClient,
): Takes<RequestWithOptions, AnthropicOut> =>
  async function* (request) {
    yield* read(
      client.beta.messages.stream(params(request), {
        ...request.options,
        signal: request.signal,
      }),
    );
  };

test("a provider of the caller's own takes the SDK's options from a field of its own on the request, and never sends the field", async () => {
  const asked: Headers[] = [];
  const sent: any[] = [];
  const sdk = new Anthropic({
    apiKey: "test",
    fetch: async (_url, init) => {
      asked.push(new Headers(init?.headers));
      sent.push(JSON.parse(String(init?.body)));
      return new Response(says("Hi."), {
        headers: { "content-type": "text/event-stream" },
      });
    },
  });
  const claude = takingOptions(sdk);
  const request: AnthropicRequest = {
    messages: [user(textPart("hi"))],
    settings: options,
  };

  // One provider serves every request, and each says its own options.
  assert.equal(
    await text(
      claude({ ...request, options: { headers: { "x-trace": "t1" } } }),
    ),
    "Hi.",
  );
  assert.equal(await text(claude(request)), "Hi.");
  assert.equal(asked[0]?.get("x-trace"), "t1");
  assert.equal(asked[1]?.get("x-trace"), null);
  // The field is the caller's: nothing of it is sent.
  assert.equal("options" in sent[0], false);
  assert.deepEqual(sent[0], sent[1]);

  // A request with no options is Anthropic's own, so the provider fits where
  // `anthropic(client)` does, and sends nothing until its stream is first read.
  const provider: Takes<AnthropicRequest, AnthropicOut> = claude;
  const made = provider(request);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(asked.length, 2);
  assert.equal(await text(made), "Hi.");

  // The options that are plain data go through JSON with the request.
  const stored: RequestWithOptions = JSON.parse(
    JSON.stringify({
      ...request,
      options: { timeout: 5_000, headers: { "x-trace": "t2" } },
    }),
  );
  assert.equal(await text(claude(stored)), "Hi.");
  assert.equal(asked.at(-1)?.get("x-trace"), "t2");

  // Cancelling is still the request's own: a signal among the options is not used.
  const stopped = new AbortController();
  stopped.abort();
  assert.equal(
    await text(claude({ ...request, options: { signal: stopped.signal } })),
    "Hi.",
  );
  await assert.rejects(text(claude({ ...request, signal: stopped.signal })));
});

// ── The clients it takes ────────────────────────────────────────────────────
// The provider asks a client for the one call it makes. So the SDK's clients
// for Anthropic's clouds are taken as they are, though none is an `Anthropic`.

/** Each of the SDK's cloud clients, with a made-up sign-in and `fetch` replaced. */
const clouds = (fetch: typeof globalThis.fetch) => ({
  bedrock: new AnthropicBedrock({
    awsAccessKey: "test",
    awsSecretKey: "test",
    awsRegion: "us-east-1",
    fetch,
  }),
  "bedrock mantle": new AnthropicBedrockMantle({
    apiKey: "test",
    awsRegion: "us-east-1",
    fetch,
  }),
  vertex: new AnthropicVertex({
    projectId: "example",
    region: "us-east5",
    // Stands in for a signed-in Google client, so none is looked for.
    authClient: {
      getRequestHeaders: async () => new Headers({ authorization: "Bearer test" }),
    } as unknown as NonNullable<
      NonNullable<ConstructorParameters<typeof AnthropicVertex>[0]>["authClient"]
    >,
    fetch,
  }),
  foundry: new AnthropicFoundry({ apiKey: "test", resource: "example", fetch }),
});

for (const name of ["bedrock", "bedrock mantle", "vertex", "foundry"] as const)
  test(`the SDK's ${name} client is taken as it is: the request goes where that client sends it, and the reply is read whole`, async () => {
    const asked: { url: string; beta: string | null; body: any }[] = [];
    const cloud: AnthropicClient = clouds(async (url, init) => {
      asked.push({
        url: String(url),
        beta: new Headers(init?.headers).get("anthropic-beta"),
        body: JSON.parse(String(init?.body)),
      });
      return new Response(says("Hi."), {
        headers: { "content-type": "text/event-stream" },
      });
    })[name];
    const reply: readonly AnthropicMessage[] = await collect(
      anthropic(cloud)({
        messages: [user(textPart("hi"))],
        settings: { ...options, betas: ["context-management-2025-06-27"] },
      }),
    );
    assert.equal(asked.length, 1);
    assert.equal(new URL(asked[0]!.url).hostname, {
      bedrock: "bedrock-runtime.us-east-1.amazonaws.com",
      "bedrock mantle": "bedrock-mantle.us-east-1.api.aws",
      vertex: "us-east5-aiplatform.googleapis.com",
      foundry: "example.services.ai.azure.com",
    }[name]);
    assert.equal(asked[0]!.beta, "context-management-2025-06-27");
    assert.deepEqual(asked[0]!.body.messages, [
      { role: "user", content: [{ type: "text", text: "hi" }] },
    ]);
    const [turn] = reply;
    assert.ok(turn?.from === "model");
    assert.deepEqual(turn.content, [{ type: "text", text: "Hi." }]);
    // What comes back is Anthropic's on every cloud, so it goes by that name.
    assert.equal(turn.details?.anthropic?.id, "msg_1");
  });

test("a client of your own is one too: anything with the SDK's one call", async () => {
  const sent: any[] = [];
  const real = client(sent, says("Hi."));
  const seen: unknown[] = [];
  const watched: AnthropicClient = {
    beta: {
      messages: {
        stream: (body, options) => {
          seen.push(body.model);
          return real.beta.messages.stream(body, options);
        },
      },
    },
  };
  assert.equal(
    await text(
      anthropic(watched)({ messages: [user(textPart("hi"))], settings: options }),
    ),
    "Hi.",
  );
  assert.deepEqual(seen, ["claude-opus-5-5"]);
});

// Must compile: each client the SDK makes is one the provider takes. And must
// not: the stable namespace's call is another, whose stream `read` cannot take.
export const taken = (
  own: Anthropic,
  bedrock: AnthropicBedrock,
  mantle: AnthropicBedrockMantle,
  vertex: AnthropicVertex,
  foundry: AnthropicFoundry,
) => [
  anthropic(own),
  anthropic(bedrock),
  anthropic(mantle),
  anthropic(vertex),
  anthropic(foundry),
  // @ts-expect-error the beta namespace's call is the one that is made
  anthropic({ beta: { messages: { stream: own.messages.stream } } }),
  // @ts-expect-error and a client with no such call is not one
  anthropic({ messages: own.messages }),
];

// ── Another vendor's API, under its own name ────────────────────────────────
// A vendor may serve an API that takes and gives what Anthropic's does. Its
// provider is made by `named`, under the vendor's name, so that neither
// vendor's parts and settings are taken for the other's.

const deepseek = named("deepseek");
type DeepseekRequest = AnthropicRequest<"deepseek">;
const theirOptions = { model: "deepseek-v4-pro", max_tokens: 1024 };

const isEntries = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
/**
 * The same value under another provider's name: on its native parts, and in
 * every `settings` and `details`. Nothing else in it is touched.
 */
const renamed = (value: unknown, from: string, to: string): any => {
  if (Array.isArray(value)) return value.map((one) => renamed(one, from, to));
  if (!isEntries(value)) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, held]) => {
      if (key === "provider" && value.type === "native")
        return [key, held === from ? to : held];
      if ((key === "settings" || key === "details") && isEntries(held))
        return [
          key,
          Object.fromEntries(
            Object.entries(held).map(([name, entry]) => [
              name === from ? to : name,
              entry,
            ]),
          ),
        ];
      return [key, renamed(held, from, to)];
    }),
  );
};

// A history, a system prompt and tools that hold everything the provider reads under its name: a hint
// on a system part, a file's settings, its own thinking and source, a call
// that names its toolset, a result's settings and a tool's settings. The
// request's own settings are under no name: they are whoever's it is given to.
const navigates = member("browser", "navigate", "toolu_1", { url: "example.com" });
const everything: AnthropicRequest = {
  system: [
    {
      type: "text",
      text: "Be brief.",
      settings: { anthropic: { cache_control: { type: "ephemeral" } } },
    },
  ],
  messages: [
    user(textPart("what moved margins?"), {
      ...file("application/pdf", new Uint8Array([1, 2, 3])),
      settings: { anthropic: { title: "Q3 report", citations: { enabled: true } } },
    }),
    {
      from: "model",
      end: "stop",
      content: [
        {
          type: "native",
          provider: "anthropic",
          value: { type: "thinking", thinking: "hmm", signature: "sig" },
        },
        { type: "text", text: "Mainly on freight." },
        { type: "source", span: 8, quote: onPage.cited_text, details: { anthropic: onPage } },
        navigates,
      ],
    },
    {
      from: "tool",
      content: [
        {
          ...toolResult(navigates, [textPart("Navigated.")]),
          settings: { anthropic: { browser_state: { tabs } } },
        },
      ],
    },
  ],
  tools: [{ ...weather, settings: { anthropic: { strict: true } } }],
  settings: { ...options, tools: [browser] },
};
// What only the provider whose name it is under sends.
const ownOnly = [
  "cache_control",
  "Q3 report",
  "thinking",
  "cited_text",
  "toolset_name",
  "browser_state",
  "strict",
];

test("one history across Anthropic and a vendor whose API is alike, each with its own `cleaned` before it: each gets its own thinking back, and only its own", async () => {
  const toAnthropic: any[] = [];
  const toDeepseek: any[] = [];
  const claude = tidyWith(
    client(toAnthropic, thinksThenSays("A1"), thinksThenSays("A2")),
    options,
  );
  const theirs = deepseek.provider(
    client(toDeepseek, thinksThenSays("D1"), thinksThenSays("D2")),
  );
  const deep = (request: Omit<DeepseekRequest, "settings">) =>
    theirs({ ...request, messages: deepseek.cleaned(request.messages), settings: theirOptions });

  const messages: PortableMessage[] = [];
  // Both fit the one type any provider for a portable history fits.
  const hit = async (
    provider: Provider<
      PortableMessage,
      | TextPart
      | SourcePart
      | ReasoningPart
      | ToolInputPart
      | ToolCall
      | NativePart
    >,
    prompt: string,
  ) => {
    messages.push(user(textPart(prompt)));
    messages.push(...(await collect(provider({ messages }))));
  };
  await hit(claude, "one");
  await hit(deep, "two");
  await hit(claude, "three");
  await hit(deep, "four");

  // Each is asked for its own model.
  assert.deepEqual(
    [...toAnthropic, ...toDeepseek].map((body) => body.model),
    ["claude-opus-5-5", "claude-opus-5-5", "deepseek-v4-pro", "deepseek-v4-pro"],
  );
  // Second hit, to the vendor: Anthropic's turn is its words, without its thinking.
  assert.deepEqual(toDeepseek[0].messages.map(blocks), ["text", "text", "text"]);
  // Third hit, to Anthropic: its own thinking, as it signed it; the vendor's turn is its words.
  assert.deepEqual(toAnthropic[1].messages.map(blocks), [
    "text",
    "thinking+text",
    "text",
    "text",
    "text",
  ]);
  assert.equal(toAnthropic[1].messages[1].content[0].signature, "sig");
  assert.deepEqual(toAnthropic[1].messages[3].content, [
    { type: "text", text: "D1" },
  ]);
  // Fourth hit, to the vendor: its own thinking, and still none of Anthropic's.
  assert.deepEqual(toDeepseek[1].messages.map(blocks), [
    "text",
    "text",
    "text",
    "thinking+text",
    "text",
    "text",
    "text",
  ]);

  // The history lost nothing, and says whose each turn is: on its thinking,
  // and on what was said of the response.
  const turns = messages.filter((m) => m.from === "model");
  assert.deepEqual(
    turns.map((m) =>
      m.content.flatMap((p) => (p.type === "native" ? [p.provider] : [])),
    ),
    [["anthropic"], ["deepseek"], ["anthropic"], ["deepseek"]],
  );
  assert.deepEqual(
    turns.map((m) => Object.keys(m.details ?? {})),
    [["anthropic"], ["deepseek"], ["anthropic"], ["deepseek"]],
  );
});

test("under another name the provider is the same but for the name: in what it yields, and in what it asks", async () => {
  for (const reply of [
    thinksThenCalls,
    citing,
    searchesThenAnswers,
    callsMember("computer", "screenshot", {}),
  ]) {
    const ours = await Array.fromAsync(anthropic(client([], reply))(asksWeather));
    const theirs = await Array.fromAsync(
      deepseek.provider(client([], reply))(
        renamed(asksWeather, "anthropic", "deepseek"),
      ),
    );
    assert.deepEqual(renamed(theirs, "deepseek", "anthropic"), ours);
    // Nothing it yields goes by Anthropic's name.
    assert.ok(!JSON.stringify(theirs).includes('"anthropic"'));
    assert.ok(JSON.stringify(ours).includes('"anthropic"'));
  }

  // What it asks is the same, word for word, with everything it reads put
  // under its name.
  const asked = params(everything);
  for (const own of ownOnly) assert.ok(JSON.stringify(asked).includes(own), own);
  assert.deepEqual(
    deepseek.params(renamed(everything, "anthropic", "deepseek")),
    asked,
  );
});

test("a request made for one name, cleaned and sent under another: nothing that was addressed to the first goes along", () => {
  // Everything here is Anthropic's, but for the settings the vendor needs.
  const crossed = deepseek.params({
    ...everything,
    messages: deepseek.cleaned(everything.messages),
    settings: theirOptions,
  });
  for (const own of ownOnly)
    assert.ok(!JSON.stringify(crossed).includes(own), own);
  // What any provider can read is all that is sent.
  assert.deepEqual(JSON.parse(JSON.stringify(crossed)), {
    ...theirOptions,
    system: "Be brief.",
    messages: [
      {
        role: "user",
        content: [
          { type: "text", text: "what moved margins?" },
          {
            type: "document",
            source: { type: "base64", media_type: "application/pdf", data: "AQID" },
          },
        ],
      },
      {
        role: "assistant",
        content: [
          { type: "text", text: "Mainly on freight." },
          {
            type: "tool_use",
            id: "toolu_1",
            name: "navigate",
            input: { url: "example.com" },
          },
        ],
      },
      {
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: "toolu_1",
            content: [{ type: "text", text: "Navigated." }],
          },
        ],
      },
    ],
    tools: [
      {
        name: "get_weather",
        description: "Weather.",
        input_schema: { type: "object" },
      },
    ],
  });
  // And the other way round it is the same.
  const theirs = renamed(everything, "anthropic", "deepseek");
  const back = params({ ...theirs, messages: cleaned(theirs.messages), settings: theirOptions });
  // Not cleaned, the one thing that goes along is the other's native part, as it came.
  const raw = deepseek.params({ ...everything, settings: theirOptions });
  assert.ok(JSON.stringify(raw).includes('"thinking":"hmm"'));
  for (const own of ownOnly.filter((own) => own !== "thinking"))
    assert.ok(!JSON.stringify(raw).includes(own), own);
  assert.deepEqual(back, crossed);
});

test("under another name, an error says whose it is, and settings written for another vendor are sent as they are", async () => {
  const sent: any[] = [];
  // As code that knows nothing of the vendor might call it.
  const loose = deepseek.provider(client(sent)) as (
    request: any,
  ) => AsyncIterable<Part>;
  await assert.rejects(
    collect(loose({ messages: [user(textPart("hi"))] })),
    /^Error: deepseek: a request needs this provider's settings, in settings: /,
  );
  await assert.rejects(
    collect(
      loose({
        messages: [user(textPart("hi"))],
        settings: { ...theirOptions, tools: "web_search" },
      }),
    ),
    /^Error: deepseek: settings\.tools has to be a list$/,
  );
  await assert.rejects(
    collect(
      loose({
        messages: [user(file("text/plain", new URL("https://example.com/a.txt")))],
        settings: theirOptions,
      }),
    ),
    /^Error: deepseek: cannot send a text\/plain file by link$/,
  );
  assert.equal(sent.length, 0);
  // A request's settings carry no name. Ones written for Anthropic name a model of Anthropic's, and
  // are sent to this vendor as they are: what to make of them is the vendor's to say.
  assert.equal(
    deepseek.params({ messages: [user(textPart("hi"))], settings: options }).model,
    options.model,
  );
});

test("where the vendor's API is, is the client's to say: the request goes to its address", async () => {
  const asked: { url: string; body: any }[] = [];
  const sdk = new Anthropic({
    baseURL: "https://api.deepseek.com/anthropic",
    apiKey: "their-key",
    fetch: async (url, init) => {
      asked.push({ url: String(url), body: JSON.parse(String(init?.body)) });
      return new Response(says("Hi."), {
        headers: { "content-type": "text/event-stream" },
      });
    },
  });
  const reply: readonly AnthropicMessage<"deepseek">[] = await collect(
    deepseek.provider(sdk)({
      messages: [user(textPart("hi"))],
      settings: theirOptions,
    }),
  );
  assert.equal(asked.length, 1);
  assert.equal(asked[0]!.url, "https://api.deepseek.com/anthropic/v1/messages");
  assert.equal(asked[0]!.body.model, "deepseek-v4-pro");
  const [turn] = reply;
  assert.ok(turn?.from === "model");
  assert.equal(turn.details?.deepseek?.id, "msg_1");
});

test("under Anthropic's name, `named` gives the package's own `params`, `read` and `anthropic`", async () => {
  const own = named("anthropic");
  assert.deepEqual(own.params(everything), params(everything));
  for (const reply of [thinksThenCalls, citing, searchesThenAnswers]) {
    const yielded = await Array.fromAsync(anthropic(client([], reply))(asksWeather));
    assert.deepEqual(
      await Array.fromAsync(own.provider(client([], reply))(asksWeather)),
      yielded,
    );
    assert.deepEqual(
      await Array.fromAsync(
        own.read(client([], reply).beta.messages.stream(params(asksWeather))),
      ),
      yielded,
    );
  }
});

// Must compile, and must not where marked: the name is in the types.
export const underAName = (sdk: Anthropic, end: AnthropicEnd<"deepseek">) => {
  const deep = deepseek.provider(sdk);
  const settings = theirOptions;
  deep({ messages: [], settings });
  // A request's settings carry no name. Two vendors of one form share one type for them, so one
  // vendor's given to the other compiles: which is which is the caller's to keep straight.
  deep({ messages: [], settings: options });
  anthropic(sdk)({ messages: [], settings });
  // A hint for it goes under its name, and is checked as Anthropic's are.
  const hinted = { cache_control: { type: "ephemeral" } } as const;
  deep({
    messages: [
      { from: "user", content: [{ type: "text", text: "hi", settings: { deepseek: hinted } }] },
    ],
    tools: [{ ...weather, settings: { deepseek: { strict: true } } }],
    settings,
  });
  deep({
    messages: [
      {
        from: "user",
        // @ts-expect-error a hint has to be one the API defines
        content: [{ type: "text", text: "hi", settings: { deepseek: { loud: true } } }],
      },
    ],
    settings,
  });
  // The two halves take and give the same, under the same name.
  const body: AnthropicBody = deepseek.params({ messages: [], settings });
  const parts: AsyncIterable<AnthropicOut<"deepseek"> | AnthropicEnd<"deepseek">> =
    deepseek.read(sdk.beta.messages.stream(body));
  // What it says of a response is under its name.
  const id: string | undefined = end.details?.deepseek.id;
  // A history either made is one the other takes.
  const ours: AnthropicMessage[] = [];
  const theirs: AnthropicMessage<"deepseek">[] = [];
  deep({ messages: ours, settings });
  anthropic(sdk)({ messages: theirs, settings: options });
  // One history may be typed for both: each one's hints and details, by name.
  const both: AnthropicMessage<"anthropic" | "deepseek">[] = [...ours, ...theirs];
  deep({ messages: both, settings });
  anthropic(sdk)({ messages: both, settings: options });
  // And a reply from either is added to it.
  const add = async () => {
    both.push(...(await collect(deep({ messages: both, settings }))));
    both.push(
      ...(await collect(
        anthropic(sdk)({ messages: both, settings: options }),
      )),
    );
  };
  // It is a provider of its own kind: what it takes and gives is not Anthropic's.
  const kind: Takes<DeepseekRequest, AnthropicOut<"deepseek">> = deep;
  // @ts-expect-error so it does not stand where Anthropic's is asked for
  const not: Takes<AnthropicRequest, AnthropicOut> = deep;
  // With no name given, a type is Anthropic's.
  const same: Takes<
    AnthropicRequest<"anthropic">,
    AnthropicOut<"anthropic">
  > = anthropic(sdk);

  // Thinking block signatures stay required `string` under `"anthropic"`,
  // and become optional `string | undefined` under any third-party name,
  // multi-vendor union, or dynamic `string`.
  const checkSignatures = (
    claudePart: AnthropicOut,
    ollamaPart: AnthropicOut<"ollama">,
    deepseekPart: AnthropicOut<"deepseek">,
    mixedPart: AnthropicOut<"anthropic" | "deepseek">,
    dynamicPart: AnthropicOut<string>,
  ) => {
    if (claudePart.type === "native" && claudePart.value.type === "thinking") {
      const sig: string = claudePart.value.signature;
      void sig;
    }
    if (ollamaPart.type === "native" && ollamaPart.value.type === "thinking") {
      // @ts-expect-error third-party thinking blocks may omit `signature`
      const strictSig: string = ollamaPart.value.signature;
      const optSig: string | undefined = ollamaPart.value.signature;
      void [strictSig, optSig];
    }
    if (deepseekPart.type === "native" && deepseekPart.value.type === "thinking") {
      // @ts-expect-error third-party thinking blocks may omit `signature`
      const strictSig: string = deepseekPart.value.signature;
      const optSig: string | undefined = deepseekPart.value.signature;
      void [strictSig, optSig];
    }
    if (mixedPart.type === "native" && mixedPart.value.type === "thinking") {
      // @ts-expect-error mixed union includes non-Anthropic vendor
      const strictSig: string = mixedPart.value.signature;
      const optSig: string | undefined = mixedPart.value.signature;
      void [strictSig, optSig];
    }
    if (dynamicPart.type === "native" && dynamicPart.value.type === "thinking") {
      // @ts-expect-error dynamic vendor name may omit `signature`
      const strictSig: string = dynamicPart.value.signature;
      const optSig: string | undefined = dynamicPart.value.signature;
      void [strictSig, optSig];
    }
    // Both `"anthropic"` and `"deepseek"` native parts remain assignable to the combined union.
    const upcastClaude = (p: AnthropicNative<"anthropic">): AnthropicNative<"anthropic" | "deepseek"> => p;
    const upcastDeepseek = (p: AnthropicNative<"deepseek">): AnthropicNative<"anthropic" | "deepseek"> => p;
    return [upcastClaude, upcastDeepseek];
  };

  // Optional `Settings` parameter on `named<Name, Settings>()` and `AnthropicRequest<Name, Settings>`:
  type DeepSeekOwnTool =
    | Anthropic.Beta.BetaWebSearchTool20250305
    | Anthropic.Beta.BetaWebSearchTool20260209
    | { type: "deepseek_web_search"; name: "web_search" }
    | { type: "deepseek_read_url"; name: "read_url" };
  type DeepSeekSettings = Omit<AnthropicSettings, "tools"> & {
    tools?: readonly DeepSeekOwnTool[];
  };
  interface OpenRouterSettings extends AnthropicSettings {
    provider?: { order?: string[]; only?: string[]; allow_fallbacks?: boolean };
    models?: string[];
  }

  const dsCustom = named<"deepseek", DeepSeekSettings>("deepseek");
  const dsProvider = dsCustom.provider(sdk);
  const dsSettings: DeepSeekSettings = {
    model: "deepseek-v4-pro",
    max_tokens: 4096,
    tools: [
      { type: "web_search_20260209", name: "web_search", max_uses: 3 },
      { type: "deepseek_read_url", name: "read_url" },
    ],
  };
  dsProvider({ messages: [], settings: dsSettings });
  dsProvider({
    messages: [],
    settings: {
      model: "deepseek-v4-pro",
      max_tokens: 4096,
      // @ts-expect-error unsupported Anthropic tool excluded by DeepSeekSettings
      tools: [{ type: "bash_20250124", name: "bash" }],
    },
  });
  dsProvider({
    messages: [],
    settings: {
      model: "deepseek-v4-pro",
      max_tokens: 4096,
      // @ts-expect-error typo on known Anthropic tool option is still caught
      tools: [{ type: "web_search_20260209", name: "web_search", max_use: 3 }],
    },
  });

  // Closure-bound provider hides custom `Settings` from downstream callers:
  const boundDeepseek = (
    request: Omit<AnthropicRequest<"deepseek">, "settings">,
  ) => dsProvider({ ...request, settings: dsSettings });
  boundDeepseek({ messages: [user(textPart("hi"))] });

  // Interface settings (no index signature) work seamlessly with `named<Name, Settings>()`:
  const orCustom = named<"openrouter", OpenRouterSettings>("openrouter");
  const orProvider = orCustom.provider(sdk);
  orProvider({
    messages: [],
    settings: {
      model: "anthropic/claude-haiku-5.5",
      max_tokens: 2048,
      provider: { only: ["Anthropic"], allow_fallbacks: false },
      models: ["openai/gpt-5.4-nano"],
    },
  });

  return [parts, id, add, kind, not, same, checkSignatures, boundDeepseek];
};

// Collected turns keep AnthropicEnd's `details` type directly (#143).
export const collectedTurnDetails = async (sdk: Anthropic) => {
  const [turn] = await collect(
    anthropic(sdk)({ messages: [user(textPart("hi"))], settings: options }),
  );
  if (turn?.from === "model") {
    const reqId: string | null | undefined = turn.details?.anthropic?.request_id;
    const stopSeq: string | null | undefined = turn.details?.anthropic?.stop_sequence;
    const inputTokens: number | undefined = turn.details?.anthropic?.usage.input_tokens;
    // @ts-expect-error wrong vendor namespace is unknown
    turn.details?.deepseek?.request_id;
    void [reqId, stopSeq, inputTokens];
  }

  const [dsTurn] = await collect(
    named("deepseek").provider(sdk)({
      messages: [user(textPart("hi"))],
      settings: theirOptions,
    }),
  );
  if (dsTurn?.from === "model") {
    const dsReqId: string | null | undefined = dsTurn.details?.deepseek?.request_id;
    // @ts-expect-error wrong vendor namespace is unknown
    dsTurn.details?.anthropic?.request_id;
    void dsReqId;
  }

  // Caller-enriched End (such as response headers) flows through collect() too.
  type AnthropicEndWithHeaders = import("@ai-patterns/conversation").End<{
    anthropic: NonNullable<AnthropicEnd["details"]>["anthropic"] & {
      headers: Record<string, string>;
    };
  }>;
  const withHeaders: Takes<
    AnthropicRequest,
    AnthropicOut,
    AnthropicEndWithHeaders
  > = async function* (request) {
    const stream = sdk.beta.messages.stream(params(request), { signal: request.signal });
    for await (const chunk of read(stream))
      yield isEnd(chunk)
        ? {
            ...chunk,
            details: {
              anthropic: {
                ...chunk.details!.anthropic,
                headers: {},
              },
            },
          }
        : chunk;
  };
  const [headerTurn] = await collect(
    withHeaders({ messages: [user(textPart("hi"))], settings: options }),
  );
  if (headerTurn?.from === "model") {
    const remaining: string | undefined =
      headerTurn.details?.anthropic?.headers["anthropic-ratelimit-requests-remaining"];
    const reqId: string | null | undefined = headerTurn.details?.anthropic?.request_id;
    void [remaining, reqId];
  }
};

test("named<Name, Settings>() forwards custom vendor settings and tools verbatim, and read() handles unsigned thinking blocks", async () => {
  type DeepSeekSettings = Omit<AnthropicSettings, "tools"> & {
    tools?: readonly (
      | Anthropic.Beta.BetaWebSearchTool20260209
      | { type: "deepseek_read_url"; name: "read_url" }
    )[];
  };
  interface OpenRouterSettings extends AnthropicSettings {
    provider?: { only?: string[]; allow_fallbacks?: boolean };
    models?: string[];
  }

  const ds = named<"deepseek", DeepSeekSettings>("deepseek");
  const dsBody = ds.params({
    messages: [user(textPart("Read https://example.com"))],
    settings: {
      model: "deepseek-v4-pro",
      max_tokens: 1024,
      tools: [{ type: "deepseek_read_url", name: "read_url" }],
    },
  });
  assert.deepEqual(dsBody.tools, [{ type: "deepseek_read_url", name: "read_url" }]);

  const or = named<"openrouter", OpenRouterSettings>("openrouter");
  const orBody = or.params({
    messages: [user(textPart("Hi"))],
    settings: {
      model: "anthropic/claude-haiku-5.5",
      max_tokens: 256,
      provider: { only: ["Anthropic"], allow_fallbacks: false },
      models: ["openai/gpt-5.4-nano"],
    },
  }) as unknown as Record<string, unknown>;
  assert.deepEqual(orBody.provider, { only: ["Anthropic"], allow_fallbacks: false });
  assert.deepEqual(orBody.models, ["openai/gpt-5.4-nano"]);

  // Simulate an Ollama-style SSE thinking block that omits `signature` completely:
  const ollama = named("ollama");
  const unsignedReply = sse([
    start,
    {
      type: "content_block_start",
      index: 0,
      content_block: { type: "thinking", thinking: "" },
    },
    {
      type: "content_block_delta",
      index: 0,
      delta: { type: "thinking_delta", thinking: "Step 1." },
    },
    { type: "content_block_stop", index: 0 },
    ...speaks(1, "Done."),
    ...finish("end_turn"),
  ]);
  const turns = await collect(
    ollama.provider(client([], unsignedReply))({
      messages: [user(textPart("Think"))],
      settings: { model: "qwen3:4b", max_tokens: 256 },
    }),
  );
  assert.equal(turns.length, 1);
  const turn = turns[0]!;
  assert.equal(turn.from, "model");
  const nativePart = turn.content.find((p) => p.type === "native");
  assert.ok(nativePart && nativePart.type === "native");
  assert.equal(nativePart.provider, "ollama");
  assert.equal(nativePart.value.type, "thinking");
  assert.equal(nativePart.value.signature, undefined);

  // Round-trip back via params() cleanly:
  const replay = ollama.params({
    messages: [user(textPart("Think")), turn, user(textPart("Next"))],
    settings: { model: "qwen3:4b", max_tokens: 256 },
  });
  assert.deepEqual(replay.messages[1], {
    role: "assistant",
    content: [
      { type: "thinking", thinking: "Step 1." },
      { type: "text", text: "Done.", cache_control: undefined },
    ],
  });
});

// ── Betas ───────────────────────────────────────────────────────────────────
// The provider calls the SDK's beta namespace. A request names a beta in its
// settings, and what only that beta has is then in reach, with no cast.

const connector = {
  ...options,
  betas: ["mcp-client-2026-09-15"],
  mcp_servers: [{ type: "url", name: "docs", url: "https://example.com/mcp" }],
  tools: [{ type: "mcp_toolset", mcp_server_name: "docs" }],
} satisfies AnthropicSettings;

test("a beta is named in the settings: the SDK sends it as a header, never in the body, and what the beta takes goes as it is", async () => {
  const asked: { beta: string | null; body: any }[] = [];
  const sdk = new Anthropic({
    apiKey: "test",
    fetch: async (_url, init) => {
      asked.push({
        beta: new Headers(init?.headers).get("anthropic-beta"),
        body: JSON.parse(String(init?.body)),
      });
      return new Response(says("Hi."), {
        headers: { "content-type": "text/event-stream" },
      });
    },
  });
  const claude = anthropic(sdk);
  await text(
    claude({
      messages: [user(textPart("hi"))],
      tools: [weather],
      settings: connector,
    }),
  );
  assert.equal(asked[0]?.beta, "mcp-client-2026-09-15");
  assert.equal("betas" in asked[0]!.body, false);
  assert.deepEqual(asked[0]!.body.mcp_servers, connector.mcp_servers);
  // The toolset is one of Anthropic's own: sent as it is, before the request's tools.
  assert.deepEqual(asked[0]!.body.tools, [
    { type: "mcp_toolset", mcp_server_name: "docs" },
    {
      name: "get_weather",
      description: "Weather.",
      input_schema: { type: "object" },
    },
  ]);

  // A request that names no beta sends no such header.
  await text(
    claude({ messages: [user(textPart("hi"))], settings: options }),
  );
  assert.equal(asked[1]?.beta, null);
});

const listing = {
  type: "mcp_tool_listing",
  mcp_server_name: "docs",
  tools: [
    {
      name: "search",
      description: "Search the docs.",
      input_schema: { type: "object" },
    },
  ],
};
const serverFound = {
  type: "mcp_tool_result",
  tool_use_id: "mcptoolu_1",
  is_error: false,
  content: [{ type: "text", text: "Three pages." }],
};
// An MCP call, its input written in pieces as a tool call's is.
const callsServer = [
  {
    type: "content_block_start",
    index: 1,
    content_block: {
      type: "mcp_tool_use",
      id: "mcptoolu_1",
      name: "search",
      server_name: "docs",
      input: {},
    },
  },
  {
    type: "content_block_delta",
    index: 1,
    delta: { type: "input_json_delta", partial_json: '{"query":' },
  },
  {
    type: "content_block_delta",
    index: 1,
    delta: { type: "input_json_delta", partial_json: '"rain"}' },
  },
  { type: "content_block_stop", index: 1 },
];
const called = {
  type: "mcp_tool_use",
  id: "mcptoolu_1",
  name: "search",
  server_name: "docs",
  input: { query: "rain" },
};
const serverAnswers = sse([
  start,
  ...whole(0, listing),
  ...callsServer,
  ...whole(2, serverFound),
  ...speaks(3, "Three pages."),
  ...finish("end_turn"),
]);

test("what an MCP server did arrives as native parts, each call with its whole input, and goes back as it came", async () => {
  const sent: any[] = [];
  const claude = anthropic(
    client(sent, serverAnswers, serverAnswers, says("ok")),
  );
  const settings = connector;
  const chunks: any[] = [];
  for await (const chunk of claude({ messages: [user(textPart("rain?"))], settings }))
    chunks.push(chunk);
  // The call's input is joined from its pieces. It is Anthropic's call, so
  // none of it is told as a call still being written.
  assert.deepEqual(chunks.slice(0, -1), [
    { type: "native", provider: "anthropic", value: listing },
    { type: "native", provider: "anthropic", value: called },
    { type: "native", provider: "anthropic", value: serverFound },
    { type: "text", text: "Three pages." },
  ]);
  assert.equal(chunks.some(isToolInput), false);

  const messages: AnthropicMessage[] = [user(textPart("rain?"))];
  messages.push(...(await collect(claude({ messages, settings }))));
  // Nothing in the turn is the caller's to run or to answer.
  assert.deepEqual(pendingToolCalls(messages), []);
  assert.deepEqual(JSON.parse(JSON.stringify(messages)), messages);
  messages.push(user(textPart("and snow?")));
  await collect(claude({ messages, settings }));
  assert.deepEqual(sent[2].messages[1], {
    role: "assistant",
    content: [
      listing,
      called,
      serverFound,
      { type: "text", text: "Three pages." },
    ],
  });
});

const summary = {
  type: "compaction",
  content: "The user's favourite number is 41.",
  signature: "sig",
};

test("the reply to a compaction request is the summary alone: its turn ends as unknown, and it goes first in a new history", async () => {
  const sent: any[] = [];
  const claude = anthropic(
    client(
      sent,
      sse([start, ...whole(0, summary), ...finish("compaction")]),
      says("41"),
    ),
  );
  const compacting = {
    ...options,
    betas: ["compact-2026-09-04"],
    compaction: { type: "summarize" },
  } satisfies AnthropicSettings;
  // A turn's account of the response is typed in a history for Anthropic.
  const reply: AnthropicMessage[] = [
    ...(await collect(
      claude({
        messages: [user(textPart("My favourite number is 41."))],
        settings: compacting,
      }),
    )),
  ];
  assert.deepEqual(sent[0].compaction, { type: "summarize" });
  const [turn] = reply;
  assert.ok(turn?.from === "model");
  assert.deepEqual(turn.content, [
    { type: "native", provider: "anthropic", value: summary },
  ]);
  // It is no answer. Which reason Anthropic gave is on the turn.
  assert.equal(turn.end, "unknown");
  assert.equal(turn.details?.anthropic?.stop_reason, "compaction");

  // The summary takes the place of the messages it stands for.
  const messages: AnthropicMessage[] = [
    ...reply,
    user(textPart("What is my favourite number?")),
  ];
  const settings = { ...options, betas: ["compact-2026-09-04"] };
  assert.equal(await text(claude({ messages, settings })), "41");
  assert.deepEqual(sent[1].messages, [
    { role: "assistant", content: [summary] },
    {
      role: "user",
      content: [{ type: "text", text: "What is my favourite number?" }],
    },
  ]);
});

test("what context management cleared, and each attempt a fallback made, are on the turn", async () => {
  const cleared = {
    applied_edits: [
      {
        type: "clear_tool_uses_20250919",
        cleared_input_tokens: 5780,
        cleared_tool_uses: 2,
      },
    ],
  };
  const iterations = [{ type: "message", input_tokens: 1, output_tokens: 5 }];
  const sent: any[] = [];
  const claude = anthropic(
    client(
      sent,
      sse([
        start,
        ...speaks(0, "Done."),
        {
          type: "message_delta",
          delta: { stop_reason: "end_turn", stop_sequence: null },
          usage: { output_tokens: 5, iterations },
          context_management: cleared,
        },
        { type: "message_stop" },
      ]),
    ),
  );
  const managing = {
    ...options,
    betas: ["context-management-2025-06-27"],
    context_management: {
      edits: [
        {
          type: "clear_tool_uses_20250919",
          keep: { type: "tool_uses", value: 1 },
        },
      ],
    },
  } satisfies AnthropicSettings;
  const reply: AnthropicMessage[] = [
    ...(await collect(
      claude({ messages: [user(textPart("hi"))], settings: managing }),
    )),
  ];
  const [turn] = reply;
  assert.deepEqual(sent[0].context_management, managing.context_management);
  assert.ok(turn?.from === "model");
  assert.deepEqual(turn.details?.anthropic?.context_management, cleared);
  assert.deepEqual(turn.details?.anthropic?.usage.iterations, iterations);
});

const isFallbackBlock = (part: Part): boolean =>
  part.type === "native" &&
  (part as NativePart).provider === "anthropic" &&
  typeof (part as NativePart).value === "object" &&
  (part as NativePart).value !== null &&
  ((part as NativePart).value as { type?: unknown }).type === "fallback";

const cleanFallbackHistory = <M extends AnyMessage>(
  messages: readonly M[],
  { keepMarkers = true }: { keepMarkers?: boolean } = {},
): M[] => {
  const omittedCallIds = new Set<string>();
  let changed = false;
  const result: M[] = [];

  for (const msg of messages) {
    if (msg.from === "model") {
      let lastFallback = -1;
      for (let i = 0; i < msg.content.length; i++) {
        if (isFallbackBlock(msg.content[i]!)) lastFallback = i;
      }
      if (lastFallback === -1) {
        result.push(msg);
        continue;
      }

      // Collect server_tool_use IDs that have a matching result block in the same turn.
      const answeredServerIds = new Set<string>();
      for (const part of msg.content) {
        if (
          part.type === "native" &&
          (part as NativePart).provider === "anthropic" &&
          typeof (part as NativePart).value === "object" &&
          (part as NativePart).value !== null
        ) {
          const val = (part as NativePart).value as { tool_use_id?: unknown };
          if (typeof val.tool_use_id === "string") answeredServerIds.add(val.tool_use_id);
        }
      }

      const content = msg.content.filter((part, index) => {
        if (isFallbackBlock(part)) return keepMarkers;
        if (index > lastFallback) return true;
        if (part.type === "text" || part.type === "source") return true;
        if (part.type === "tool_call") {
          omittedCallIds.add((part as ToolCall).id);
          return false;
        }
        if (part.type === "reasoning" || part.type === "tool_input") return false;
        if (
          part.type === "native" &&
          (part as NativePart).provider === "anthropic" &&
          typeof (part as NativePart).value === "object" &&
          (part as NativePart).value !== null
        ) {
          const val = (part as NativePart).value as {
            type?: unknown;
            id?: unknown;
            tool_use_id?: unknown;
          };
          if (
            val.type === "thinking" ||
            val.type === "redacted_thinking" ||
            val.type === "connector_text"
          ) {
            return false;
          }
          if (val.type === "server_tool_use") {
            return typeof val.id === "string" && answeredServerIds.has(val.id);
          }
          return true;
        }
        return true;
      });

      if (content.length !== msg.content.length) {
        changed = true;
        if (content.length > 0) result.push({ ...msg, content } as M);
      } else {
        result.push(msg);
      }
    } else if (msg.from === "tool" && omittedCallIds.size > 0) {
      const content = msg.content.filter((r) => !omittedCallIds.has(r.id));
      if (content.length !== msg.content.length) {
        changed = true;
        if (content.length > 0) result.push({ ...msg, content } as M);
      } else {
        result.push(msg);
      }
    } else {
      result.push(msg);
    }
  }

  return changed ? result : (messages as M[]);
};

test("server-side fallback: streams fallback block as native, relabels turn.model, echoes verbatim, and cleans pre-fallback blocks via decorator", async () => {
  const fallbackBlock = {
    type: "fallback",
    from: { model: "claude-opus-5-5" },
    to: { model: "claude-opus-5" },
    trigger: { type: "refusal", category: "cyber" },
  };
  const iterations = [
    {
      type: "message",
      model: "claude-opus-5-5",
      input_tokens: 100,
      output_tokens: 40,
    },
    {
      type: "fallback_message",
      model: "claude-opus-5",
      input_tokens: 100,
      output_tokens: 25,
    },
  ];
  const midStreamFallback = sse([
    {
      type: "message_start",
      message: {
        ...start.message,
        model: "claude-opus-5-5",
      },
    },
    // 0: pre-fallback thinking (must be omitted on continuation)
    {
      type: "content_block_start",
      index: 0,
      content_block: { type: "thinking", thinking: "", signature: "" },
    },
    {
      type: "content_block_delta",
      index: 0,
      delta: { type: "thinking_delta", thinking: "pre-thought" },
    },
    {
      type: "content_block_delta",
      index: 0,
      delta: { type: "signature_delta", signature: "sig_pre" },
    },
    { type: "content_block_stop", index: 0 },
    // 1: pre-fallback text (kept on continuation)
    ...speaks(1, "Intro. "),
    // 2 & 3: paired pre-fallback server_tool_use + result (kept on continuation)
    {
      type: "content_block_start",
      index: 2,
      content_block: {
        type: "server_tool_use",
        id: "srvtoolu_paired",
        name: "web_search",
        input: { query: "bounds checks" },
      },
    },
    { type: "content_block_stop", index: 2 },
    {
      type: "content_block_start",
      index: 3,
      content_block: {
        type: "web_search_tool_result",
        tool_use_id: "srvtoolu_paired",
        content: [],
      },
    },
    { type: "content_block_stop", index: 3 },
    // 4: unpaired pre-fallback server_tool_use (must be omitted on continuation)
    {
      type: "content_block_start",
      index: 4,
      content_block: {
        type: "server_tool_use",
        id: "srvtoolu_orphan",
        name: "web_search",
        input: { query: "aborted" },
      },
    },
    { type: "content_block_stop", index: 4 },
    // 5: pre-fallback client tool_use (must be omitted; never send tool_result)
    {
      type: "content_block_start",
      index: 5,
      content_block: {
        type: "tool_use",
        id: "toolu_pre",
        name: "get_weather",
        input: { city: "Old" },
      },
    },
    { type: "content_block_stop", index: 5 },
    // 6: pre-fallback connector_text (must be omitted on continuation)
    {
      type: "content_block_start",
      index: 6,
      content_block: { type: "connector_text", text: "checking..." },
    },
    { type: "content_block_stop", index: 6 },
    // 7: fallback seam block (kept in place while server-side-fallback beta is active)
    {
      type: "content_block_start",
      index: 7,
      content_block: fallbackBlock,
    },
    { type: "content_block_stop", index: 7 },
    // 8: post-fallback thinking (kept)
    {
      type: "content_block_start",
      index: 8,
      content_block: { type: "thinking", thinking: "", signature: "" },
    },
    {
      type: "content_block_delta",
      index: 8,
      delta: { type: "thinking_delta", thinking: "post-thought" },
    },
    {
      type: "content_block_delta",
      index: 8,
      delta: { type: "signature_delta", signature: "sig_post" },
    },
    { type: "content_block_stop", index: 8 },
    // 9: post-fallback text (kept)
    ...speaks(9, "Safe answer."),
    // 10: post-fallback tool_use (kept)
    {
      type: "content_block_start",
      index: 10,
      content_block: {
        type: "tool_use",
        id: "toolu_post",
        name: "get_weather",
        input: { city: "Lima" },
      },
    },
    { type: "content_block_stop", index: 10 },
    {
      type: "message_delta",
      delta: { stop_reason: "tool_use", stop_sequence: null },
      usage: { output_tokens: 65, iterations },
    },
    { type: "message_stop" },
  ]);

  const sent: any[] = [];
  const claude = anthropic(client(sent, midStreamFallback, says("Final."), says("No beta.")));
  const withFallbackSettings = {
    model: "claude-opus-5-5",
    max_tokens: 1024,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: [{ model: "claude-opus-5" }],
  } satisfies AnthropicSettings;

  const prompt = user(textPart("Explain bounds checks."));
  const [turn] = await collect(
    claude({ messages: [prompt], tools: [weather], settings: withFallbackSettings }),
  );
  assert.ok(turn?.from === "model");

  // BetaMessageStream relabels snapshot.model from fallback.to.model, so End.model reflects the fallback model.
  assert.equal(turn.model, "claude-opus-5");
  assert.deepEqual(turn.details?.anthropic?.usage.iterations, iterations);

  // `fallback` block arrives in order as a native part under "anthropic".
  const nativeTypes = turn.content
    .filter((p) => p.type === "native")
    .map((p) => (p.value as { type: string }).type);
  assert.deepEqual(nativeTypes, [
    "thinking",
    "server_tool_use",
    "web_search_tool_result",
    "server_tool_use",
    "connector_text",
    "fallback",
    "thinking",
  ]);

  // `params()` echoes the raw turn verbatim (lossless core).
  const rawEcho = params({
    messages: [prompt, turn],
    settings: withFallbackSettings,
  });
  assert.deepEqual(
    (rawEcho.messages[1]!.content as { type: string }[]).map((b) => b.type),
    [
      "thinking",
      "text",
      "server_tool_use",
      "web_search_tool_result",
      "server_tool_use",
      "tool_use",
      "connector_text",
      "fallback",
      "thinking",
      "text",
      "tool_use",
    ],
  );

  // `cleanFallbackHistory()` strips disallowed pre-fallback blocks before `pendingToolCalls()` and `cleaned()`.
  const prepared = cleanFallbackHistory([prompt, turn]);
  assert.deepEqual(
    pendingToolCalls(prepared).map((c) => c.id),
    ["toolu_post"],
  );
  // Idempotent on already-cleaned history and preserves reference on turns without fallback.
  assert.strictEqual(cleanFallbackHistory(prepared), prepared);
  const plainHistory = [prompt];
  assert.strictEqual(cleanFallbackHistory(plainHistory), plainHistory);

  // Decorator composes `cleanFallbackHistory()` before `cleaned()` and checks `request.settings.betas`.
  const withFallbackHistory = (request: AnthropicRequest) => {
    const keepMarkers =
      request.settings.betas?.some((b) => b.startsWith("server-side-fallback-")) ?? false;
    return claude({
      ...request,
      messages: cleaned(cleanFallbackHistory(request.messages, { keepMarkers })),
    });
  };

  // Even if a caller accidentally includes a tool_result for the omitted pre-fallback call,
  // `cleanFallbackHistory()` drops it alongside the pre-fallback tool_call.
  const historyWithStaleResult: AnthropicMessage[] = [
    prompt,
    turn,
    {
      from: "tool",
      content: [
        toolResult({ type: "tool_call", id: "toolu_pre", name: "get_weather", input: {} }, [
          textPart("stale"),
        ]),
        toolResult({ type: "tool_call", id: "toolu_post", name: "get_weather", input: {} }, [
          textPart("Lima: 21C"),
        ]),
      ],
    },
  ];

  // Follow-up WITH server-side-fallback beta: keeps `fallback` marker, strips disallowed pre-fallback blocks,
  // and sends only the post-fallback tool_result (no `notRun` synthesized for `toolu_pre`).
  await collect(
    withFallbackHistory({
      messages: historyWithStaleResult,
      tools: [weather],
      settings: withFallbackSettings,
    }),
  );
  assert.deepEqual(
    sent[1].messages[1].content.map((b: { type: string; id?: string }) =>
      b.id ? `${b.type}:${b.id}` : b.type,
    ),
    [
      "text",
      "server_tool_use:srvtoolu_paired",
      "web_search_tool_result",
      "fallback",
      "thinking",
      "text",
      "tool_use:toolu_post",
    ],
  );
  assert.deepEqual(
    sent[1].messages[2].content.map((b: { tool_use_id: string }) => b.tool_use_id),
    ["toolu_post"],
  );

  // Follow-up WITHOUT server-side-fallback beta: strips `fallback` marker blocks too.
  await collect(
    withFallbackHistory({
      messages: historyWithStaleResult,
      tools: [weather],
      settings: { model: "claude-opus-5", max_tokens: 1024 },
    }),
  );
  assert.deepEqual(
    sent[2].messages[1].content.map((b: { type: string; id?: string }) =>
      b.id ? `${b.type}:${b.id}` : b.type,
    ),
    [
      "text",
      "server_tool_use:srvtoolu_paired",
      "web_search_tool_result",
      "thinking",
      "text",
      "tool_use:toolu_post",
    ],
  );
});

// A vendor's own sits in `settings` or in `details`, and nowhere else. So a
// field under Anthropic's name beside a part's own fields, as a history
// written before that rule holds it, is one the provider does not know.
test("a vendor's field beside a part's own fields is not read: not a hint, not a citation, not a tool's settings", async () => {
  const sent: any[] = [];
  const claude = anthropic(client(sent, says("ok")));
  const stored: any[] = [
    {
      from: "user",
      content: [
        { type: "text", text: "hi", anthropic: { cache_control: { type: "ephemeral" } } },
      ],
    },
    {
      from: "model",
      end: "stop",
      anthropic: { stop_reason: "end_turn" },
      content: [
        { type: "text", text: "Freight rose." },
        { type: "source", quote: "Freight rose 31%.", anthropic: onPage },
      ],
    },
    { from: "user", content: [{ type: "text", text: "and?" }] },
  ];
  const tool: any = { ...weather, anthropic: { strict: true } };
  await collect(
    claude({ messages: stored, tools: [tool], settings: options }),
  );
  assert.deepEqual(sent[0].messages, [
    { role: "user", content: [{ type: "text", text: "hi" }] },
    { role: "assistant", content: [{ type: "text", text: "Freight rose." }] },
    { role: "user", content: [{ type: "text", text: "and?" }] },
  ]);
  assert.deepEqual(sent[0].tools, [
    { name: "get_weather", description: "Weather.", input_schema: { type: "object" } },
  ]);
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
    content: [{ ...textPart("Hello."), ...theirsOn }, { type: "tool_call", id: "call_1", name: "get_weather", input: {}, ...theirsOn }],
    ...theirsOn,
  },
  { from: "tool", content: [{ type: "tool_result", id: "call_1", content: [textPart("Sunny.")], ...theirsOn }] },
];
const theirTool = { name: "get_weather", description: "Weather.", schema: { type: "object" }, settings: { other: { strict: true } } };

test("under a name that every object inherits something under, only an entry of the object's own is read", () => {
  const sent = (name: string) =>
    JSON.stringify(named(name).params({ messages: withTheirs, tools: [theirTool], settings: options } as never));
  // `__proto__` gives back `Object.prototype` for any object, and `constructor` a function. Neither is an entry.
  for (const name of ["__proto__", "constructor", "toString", "hasOwnProperty"])
    assert.equal(sent(name), sent("acme"), name);
  // An entry that is the object's own is still read, under such a name too.
  const hinted = JSON.parse(
    JSON.stringify({ from: "user", content: [{ type: "text", text: "Hi." }] }).replace(
      '"text":"Hi."',
      '"text":"Hi.","settings":{"__proto__":{"cache_control":{"type":"ephemeral"}}}',
    ),
  );
  assert.deepEqual(
    (named("__proto__").params({ messages: [hinted], settings: options } as never).messages[0]!.content as any[])[0].cache_control,
    { type: "ephemeral" },
  );
});

// Must compile: with a name the compiler cannot see, such as one read from a setting, the types
// let go, and ordinary code is taken: a plain message, a portable history, and the provider's own
// reply sent back to it. With a literal name, hints and details are checked, as `illegal` shows.
export const anyName = async (sdk: Anthropic, name: string, portable: PortableMessage[]) => {
  const vendor = named(name).provider(sdk);
  vendor({ messages: [user(textPart("Hi."))], settings: options });
  vendor({ messages: portable, settings: options });
  const reply = await collect(vendor({ messages: portable, settings: options }));
  vendor({ messages: reply, settings: options });
  // A hint under some name goes along unchecked: the compiler does not know which is this provider's.
  vendor({
    messages: [{ from: "user", content: [{ type: "text", text: "Hi.", settings: { anyone: { any: "thing" } } }] }],
    settings: options,
  });
};

