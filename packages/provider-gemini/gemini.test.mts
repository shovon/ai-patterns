import { test } from "node:test";
import assert from "node:assert/strict";
import { GoogleGenAI } from "@google/genai";
import Anthropic from "@anthropic-ai/sdk";
import {
  cleaned as forClaude,
  params as claudeParams,
} from "@ai-patterns/provider-anthropic";
import {
  cleaned as forGpt,
  params as gptParams,
} from "@ai-patterns/provider-openai";
import { named as chatNamed } from "@ai-patterns/provider-chat-completions";
import {
  cleaned,
  gemini,
  joined,
  named,
  params,
  read,
  resumed,
  standIn,
  type GeminiBreak,
  type GeminiClient,
  type GeminiEvent,
  type GeminiMessage,
  type GeminiOut,
  type GeminiRequest,
  type GeminiSettings,
  type GeminiStream,
  type GeminiTool,
} from "./gemini.ts";
import {
  append,
  collect,
  file,
  isSource,
  isText,
  pendingToolCalls,
  supported,
  text,
  textPart,
  toolResult,
  totalUsage,
  user,
  type End,
  type NativePart,
  type Part,
  type PortableMessage,
  type ToolCall,
  type ToolSpec,
} from "@ai-patterns/conversation";

// The real SDK, with fetch replaced by canned server-sent-event replies. The
// replies are in the form Google's API sent on 2026-12-06: each event under
// its name, and a last one that says the stream is done.
const sse = (events: object[]) =>
  events
    .map(
      (e) =>
        `event: ${(e as { event_type: string }).event_type}\ndata: ${JSON.stringify(e)}\n\n`,
    )
    .join("") + "event: done\ndata: [DONE]\n\n";

const usage = {
  total_tokens: 82,
  total_input_tokens: 14,
  input_tokens_by_modality: [{ modality: "text", tokens: 14 }],
  total_cached_tokens: 0,
  total_output_tokens: 1,
  total_tool_use_tokens: 0,
  total_thought_tokens: 67,
  initial_input_tokens: 14,
};
// An interaction as Google closes one that it did not keep: with no id.
const interaction = (more: object = {}) => ({
  status: "completed",
  usage,
  created: "2026-12-06T10:22:03Z",
  updated: "2026-12-06T10:22:03Z",
  service_tier: "standard",
  object: "interaction",
  model: "gemini-3.8-flash",
  ...more,
});
const finish = (more: object = {}) => ({
  event_type: "interaction.completed",
  interaction: interaction(more),
});
// How every reply of Google's begins. `read` makes nothing of it.
const begun = [
  {
    event_type: "interaction.created",
    interaction: { object: "interaction", model: "gemini-3.8-flash" },
  },
  { event_type: "interaction.status_update", status: "in_progress" },
];
// A step: how it begins, its pieces, and that it has stopped. Google never
// sends a step whole.
const step = (index: number, start: object, ...deltas: object[]) => [
  { event_type: "step.start", index, step: start },
  ...deltas.map((delta) => ({ event_type: "step.delta", index, delta })),
  { event_type: "step.stop", index },
];
// A thought, as Google sends one: its signature as a piece.
const thinks = (index: number, signature = "sealed", ...summary: string[]) =>
  step(
    index,
    { type: "thought" },
    ...summary.map((said) => ({
      type: "thought_summary",
      content: { type: "text", text: said },
    })),
    { type: "thought_signature", signature },
  );
// What the model says, a piece at a time.
const speaks = (index: number, ...pieces: string[]) =>
  step(
    index,
    { type: "model_output" },
    ...pieces.map((said) => ({ type: "text", text: said })),
  );
// A call to a function: it begins with no input, which then comes as text.
const calls = (
  index: number,
  id: string,
  name: string,
  ...pieces: string[]
) =>
  step(
    index,
    { type: "function_call", id, name, arguments: {} },
    ...pieces.map((written) => ({
      type: "arguments_delta",
      arguments: written,
    })),
  );
const thinksThenCalls = sse([
  ...begun,
  ...thinks(0, "sealed", "hmm"),
  ...speaks(1, "Chec", "king."),
  ...calls(2, "call_1", "get_weather", '{"city":', '"Toronto"}'),
  finish({ status: "requires_action" }),
]);
const says = (words: string, more?: object) =>
  sse([...begun, ...speaks(0, words), finish(more)]);

/**
 * Google's own client, with `fetch` answering each request with the next
 * canned reply and recording what was sent. The SDK takes no `fetch` of its
 * own, so the one every request goes through is replaced while a test runs.
 */
const client = (sent: any[], ...replies: string[]): GeminiClient => {
  const ai = new GoogleGenAI({ apiKey: "test" });
  const answering = async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input, init);
    sent.push(JSON.parse(await request.clone().text()));
    return new Response(replies[sent.length - 1], {
      headers: { "content-type": "text/event-stream" },
    });
  };
  return {
    interactions: {
      create: async (body, options) => {
        const real = globalThis.fetch;
        globalThis.fetch = answering as typeof fetch;
        try {
          return await ai.interactions.create(body, {
            ...options,
            maxRetries: 0,
          } as never);
        } finally {
          globalThis.fetch = real;
        }
      },
    },
  };
};
const options = { model: "gemini-3.8-flash", store: false };
// The provider with the settings a test's requests share. It is made the way
// a program makes one: a function of its own around the provider, which puts
// the settings on each request.
const flashWith =
  (client: GeminiClient, settings: GeminiSettings = options) =>
  (request: Omit<GeminiRequest, "settings">) =>
    gemini(client)({ ...request, settings });
// What `params` makes of some messages, as the JSON that is sent.
const asked = (
  request: Omit<GeminiRequest, "settings">,
  settings: GeminiSettings = options,
) => JSON.parse(JSON.stringify(params({ ...request, settings })));
const weather: ToolSpec = {
  name: "get_weather",
  description: "Weather.",
  schema: { type: "object" },
};
const answered = (call: ToolCall) => toolResult(call, [textPart("18C")]);
const hi = [user(textPart("hi"))];
// Events as a stream, for `read` alone.
const events = async function* (...given: object[]) {
  for (const event of given) yield event as GeminiEvent;
};
// What `read` makes of a stream, as one `collect` takes: its End is the
// shared one, with Google's details on it.
const readingAs =
  <Name extends string>(provider: {
    read: ReturnType<typeof named<Name>>["read"];
  }) =>
  (stream: AsyncIterable<GeminiEvent>) =>
    provider.read(stream) as AsyncIterable<GeminiOut<Name> | End>;
const reading = readingAs({ read });
const thought = (signature = "sealed", more: object = {}): NativePart => ({
  type: "native",
  provider: "gemini",
  value: { type: "thought", ...more, signature },
});
const call = (id: string, more: object = {}): ToolCall => ({
  type: "tool_call",
  id,
  name: "get_weather",
  input: { city: "Toronto" },
  ...more,
});

test("reply: text streams; a call is told as it is written and then whole; a thought is told and arrives whole as a native part", async () => {
  const sent: any[] = [];
  const flash = flashWith(client(sent, thinksThenCalls));
  const parts: (GeminiOut | { type: "end" })[] = [];
  for await (const part of flash({ messages: hi, tools: [weather] }))
    parts.push(part);
  assert.deepEqual(parts.slice(0, -1), [
    // The thought is told the moment it begins, then its summary as it comes.
    { type: "reasoning", text: "" },
    { type: "reasoning", text: "hmm" },
    // Google sends no step whole: the thought is joined from its pieces.
    thought("sealed", { summary: [{ type: "text", text: "hmm" }] }),
    { type: "text", text: "Chec" },
    { type: "text", text: "king." },
    { type: "tool_input", id: "call_1", name: "get_weather", text: "" },
    { type: "tool_input", id: "call_1", name: "get_weather", text: '{"city":' },
    { type: "tool_input", id: "call_1", name: "get_weather", text: '"Toronto"}' },
    {
      type: "tool_call",
      id: "call_1",
      name: "get_weather",
      input: { city: "Toronto" },
    },
  ]);
  // A turn that holds calls is one that finished: its calls wait to be run.
  assert.equal(parts.at(-1)?.type, "end");
  const [turn] = await collect(
    flashWith(client([], thinksThenCalls))({ messages: hi, tools: [weather] }),
  );
  assert.equal(turn?.from === "model" && turn.end, "stop");
  assert.deepEqual(
    pendingToolCalls([turn!]).map((c) => c.id),
    ["call_1"],
  );
  assert.equal(await text(flashWith(client([], says("Lima")))({ messages: hi })), "Lima");
});

test("a turn ends with Google's account of the interaction: its model, its id where Google kept it, and the interaction itself without its steps", async () => {
  const [unkept] = await collect(flashWith(client([], says("Lima")))({ messages: hi }));
  assert.ok(unkept?.from === "model");
  // With `store: false` Google gives no id, and none is made up.
  assert.equal("id" in unkept, false);
  assert.equal(unkept.model, "gemini-3.8-flash");
  assert.deepEqual(unkept.details, { gemini: interaction() });

  // On Vertex AI the id of an interaction that was not kept is empty, which is no id.
  const [empty] = await collect(flashWith(client([], says("Lima", { id: "" })))({ messages: hi }));
  assert.ok(empty?.from === "model");
  assert.equal("id" in empty, false);
  assert.deepEqual(empty.details, { gemini: interaction({ id: "" }) });

  const kept = says("Lima", { id: "v1_abc", steps: [{ type: "model_output" }] });
  const [turn] = await collect(flashWith(client([], kept))({ messages: hi }));
  assert.ok(turn?.from === "model");
  assert.equal(turn.id, "v1_abc");
  assert.deepEqual(turn.details, { gemini: interaction({ id: "v1_abc" }) });
});

test("request: each origin is translated to its step; the model turn goes back as it came", async () => {
  const sent: any[] = [];
  const flash = flashWith(
    client(sent, thinksThenCalls, says("It is 18C.")),
  );
  const messages: GeminiMessage[] = [user(textPart("Weather in Toronto?"))];
  const request = {
    system: [textPart("Be"), textPart(" brief.")],
    tools: [weather],
  };
  messages.push(...(await collect(flash({ ...request, messages }))));
  messages.push({
    from: "tool",
    content: pendingToolCalls(messages).map(answered),
  });
  messages.push(...(await collect(flash({ ...request, messages }))));

  assert.deepEqual(sent[1], {
    model: "gemini-3.8-flash",
    store: false,
    // Parts concatenate exactly.
    system_instruction: "Be brief.",
    input: [
      {
        type: "user_input",
        content: [{ type: "text", text: "Weather in Toronto?" }],
      },
      // The thought as it came, with its signature: Google refuses a call
      // that has none before it.
      {
        type: "thought",
        summary: [{ type: "text", text: "hmm" }],
        signature: "sealed",
      },
      // Text in a row is one text.
      { type: "model_output", content: [{ type: "text", text: "Checking." }] },
      {
        type: "function_call",
        id: "call_1",
        name: "get_weather",
        arguments: { city: "Toronto" },
      },
      // A result is sent with the name of its function, read from its call.
      {
        type: "function_result",
        call_id: "call_1",
        name: "get_weather",
        result: "18C",
      },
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
  // With no system prompt and no tools, the request says nothing of either.
  assert.deepEqual(asked({ messages: hi }), {
    model: "gemini-3.8-flash",
    store: false,
    input: [{ type: "user_input", content: [{ type: "text", text: "hi" }] }],
    stream: true,
  });
  assert.deepEqual(Object.keys(asked({ messages: hi, system: [], tools: [] })).sort(), [
    "input",
    "model",
    "store",
    "stream",
  ]);
});

test("a result names its function, which is read from its call; it may have failed, and may hold a file", () => {
  const messages: GeminiMessage[] = [
    ...hi,
    { from: "model", content: [thought(), call("a"), call("b"), call("c")] },
    {
      from: "tool",
      content: [
        toolResult(call("a"), [textPart("18"), textPart("C")]),
        toolResult(call("b"), [textPart("The service is down.")], { error: true }),
        toolResult(call("c"), [
          textPart("The sky:"),
          { type: "file", mediaType: "image/png", data: "aGk=" },
          { type: "file", mediaType: "application/pdf", url: "https://x.test/a.pdf" },
        ]),
        // A result whose call is not in the history: no name is made up.
        toolResult(call("gone"), [textPart("?")]),
      ],
    },
  ];
  assert.deepEqual(asked({ messages }).input.slice(5), [
    { type: "function_result", call_id: "a", name: "get_weather", result: "18C" },
    {
      type: "function_result",
      call_id: "b",
      name: "get_weather",
      result: "The service is down.",
      is_error: true,
    },
    {
      type: "function_result",
      call_id: "c",
      name: "get_weather",
      result: [
        { type: "text", text: "The sky:" },
        { type: "image", mime_type: "image/png", data: "aGk=" },
        { type: "document", mime_type: "application/pdf", uri: "https://x.test/a.pdf" },
      ],
    },
    { type: "function_result", call_id: "gone", result: "?" },
  ]);
});

test("a result whose call is not in the history may name its function in its settings, as when going on from a kept interaction", () => {
  const only: GeminiMessage[] = [
    {
      from: "tool",
      content: [
        // Going on from a kept interaction: the call is at Google, and the name goes in `settings`.
        { ...toolResult(call("a"), [textPart("19°C")]), settings: { gemini: { name: "get_weather" } } },
        // Another provider's entry is ignored, and an empty or non-string name sends none.
        { ...toolResult(call("b"), [textPart("?")]), settings: { other: { name: "get_weather" } } },
        { ...toolResult(call("c"), [textPart("?")]), settings: { gemini: { name: "" } } },
        { ...toolResult(call("d"), [textPart("?")]), settings: { gemini: { name: 42 as never } } },
      ],
    },
  ];
  assert.deepEqual(
    asked({ messages: only }, { ...options, previous_interaction_id: "v1_kept" }).input,
    [
      { type: "function_result", call_id: "a", name: "get_weather", result: "19°C" },
      { type: "function_result", call_id: "b", result: "?" },
      { type: "function_result", call_id: "c", result: "?" },
      { type: "function_result", call_id: "d", result: "?" },
    ],
  );
  // Where the call is in the history, its own name stands: settings cannot replace it.
  const withCall: GeminiMessage[] = [
    ...hi,
    { from: "model", content: [thought(), call("a")] },
    {
      from: "tool",
      content: [{ ...toolResult(call("a"), [textPart("18C")]), settings: { gemini: { name: "other_tool" } } }],
    },
  ];
  assert.deepEqual(asked({ messages: withCall }).input.at(-1), {
    type: "function_result",
    call_id: "a",
    name: "get_weather",
    result: "18C",
  });
});

// ── A history Google will not take, and `cleaned` ───────────────────────────

const steps = (messages: readonly PortableMessage[]) =>
  asked({ messages: messages as GeminiMessage[] }).input.map(
    (sent: { type: string; signature?: string }) =>
      sent.type === "thought" ? `thought:${sent.signature}` : sent.type,
  );
// A turn another vendor's model made: a call, with that vendor's own part before it.
const theirs: PortableMessage = {
  from: "model",
  content: [
    { type: "native", provider: "openai", value: { type: "reasoning", id: "rs_1" } },
    call("toolu_1"),
  ],
};
const theirResult: PortableMessage = {
  from: "tool",
  content: [answered(call("toolu_1"))],
};

test("a history is sent as it is: another provider's native part goes along, and a call with no thought before it goes with none", () => {
  const messages = [...hi, theirs, theirResult];
  assert.deepEqual(asked({ messages: messages as GeminiMessage[] }).input.slice(1, 3), [
    // Sent as it came, for Google to refuse.
    { type: "reasoning", id: "rs_1" },
    { type: "function_call", id: "toolu_1", name: "get_weather", arguments: { city: "Toronto" } },
  ]);
  // A call with no result is sent with none, and an id goes as it is.
  const odd = "an id with spaces/and:odd*chars+é";
  assert.deepEqual(
    steps([...hi, { from: "model", content: [call(odd)] }, ...hi]),
    ["user_input", "function_call", "user_input"],
  );
  assert.equal(
    asked({ messages: [...hi, { from: "model", content: [call(odd)] }] }).input[1].id,
    odd,
  );
});

test("`cleaned` leaves out another provider's native parts, and puts a stand-in thought before a call that has no thought of Google's, in the exchange under way", () => {
  const messages = [...hi, theirs, theirResult];
  const before = structuredClone(messages);
  const tidy = cleaned(messages);
  assert.deepEqual(steps(tidy), [
    "user_input",
    `thought:${standIn.signature}`,
    "function_call",
    "function_result",
  ]);
  assert.deepEqual(tidy[1], {
    from: "model",
    content: [{ type: "native", provider: "gemini", value: standIn }, call("toolu_1")],
  });
  // It gives back a copy, and the history is as it was.
  assert.deepEqual(messages, before);
  assert.notEqual(tidy, messages);
  // Messages that needed nothing are the very same ones.
  assert.equal(tidy[0], messages[0]);
  assert.equal(tidy[2], messages[2]);

  // One stand-in before the first call of a turn serves every call in it.
  const two: PortableMessage[] = [
    ...hi,
    { from: "model", content: [textPart("Looking."), call("a"), call("b")] },
  ];
  assert.deepEqual(steps(cleaned(two)), [
    "user_input",
    "model_output",
    `thought:${standIn.signature}`,
    "function_call",
    "function_call",
  ]);
  // Each model turn of the exchange under way is held to it, not the first alone.
  const twice: PortableMessage[] = [
    ...hi,
    { from: "model", content: [call("a")] },
    { from: "tool", content: [answered(call("a"))] },
    { from: "model", content: [call("b")] },
    { from: "tool", content: [answered(call("b"))] },
  ];
  assert.deepEqual(steps(cleaned(twice)), [
    "user_input",
    `thought:${standIn.signature}`,
    "function_call",
    "function_result",
    `thought:${standIn.signature}`,
    "function_call",
    "function_result",
  ]);
});

test("`cleaned` does no more than gets a history taken: an exchange that is over, a call of Google's own, a call with no result and an id are left as they are", () => {
  // An exchange that is over: Google holds no call in it to a signature.
  const over = [...hi, theirs, theirResult, { from: "model", content: [textPart("18C.")] } as PortableMessage, ...hi];
  assert.deepEqual(steps(cleaned(over)), [
    "user_input",
    // The other vendor's part is still left out: Google refuses it anywhere.
    "function_call",
    "function_result",
    "model_output",
    "user_input",
  ]);
  // A call Google's model made has its thought, and is not touched.
  const own: PortableMessage[] = [
    ...hi,
    { from: "model", content: [{ type: "reasoning", text: "" }, thought(), call("call_1")] },
    { from: "tool", content: [answered(call("call_1"))] },
  ];
  assert.equal(cleaned(own), own);
  // A thought with no signature is none, and one under another name is not Google's.
  const unsigned: PortableMessage[] = [
    ...hi,
    { from: "model", content: [thought(""), call("call_1")] },
  ];
  assert.deepEqual(steps(cleaned(unsigned)), [
    "user_input",
    "thought:",
    `thought:${standIn.signature}`,
    "function_call",
  ]);
  // A call with no result is given none, and an id is not replaced.
  const waiting: PortableMessage[] = [
    ...hi,
    { from: "model", content: [thought(), call("an id with spaces")] },
    ...hi,
  ];
  assert.equal(cleaned(waiting), waiting);
  // A history with no model turn, and an empty one.
  assert.equal(cleaned(hi), hi);
  const none: PortableMessage[] = [];
  assert.equal(cleaned(none), none);
});

test("cleaned twice is cleaned once, and under another name it keeps that name's parts and puts its stand-in under that name", () => {
  for (const messages of [
    [...hi, theirs, theirResult],
    [...hi, { from: "model", content: [call("a"), call("b")] } as PortableMessage],
    [...hi, theirs, theirResult, ...hi],
  ]) {
    const once = cleaned(messages);
    assert.equal(cleaned(once), once);
  }
  const other = named("other");
  const messages: PortableMessage[] = [
    ...hi,
    { from: "model", content: [thought(), { ...thought("theirs"), provider: "other" }, call("a")] },
  ];
  // Under "other", Google's own thought is another provider's, and is left out.
  assert.deepEqual(other.cleaned(messages)[1], {
    from: "model",
    content: [{ ...thought("theirs"), provider: "other" }, call("a")],
  });
  assert.deepEqual(other.cleaned([...hi, { from: "model", content: [call("a")] }])[1], {
    from: "model",
    content: [{ type: "native", provider: "other", value: standIn }, call("a")],
  });
});

test("one history across this provider and each of the other three, each with its own `cleaned` before it: each gets its own private parts back, and only its own", () => {
  // A turn each vendor's model made, with what only that vendor understands in it.
  const byClaude: PortableMessage = {
    from: "model",
    content: [
      { type: "native", provider: "anthropic", value: { type: "thinking", thinking: "hm", signature: "sig" } },
      call("toolu_01A"),
    ],
  };
  const byGpt: PortableMessage = {
    from: "model",
    content: [
      { type: "native", provider: "openai", value: { type: "reasoning", id: "rs_1", summary: [] } },
      call("call_abc"),
    ],
  };
  const byGemini: PortableMessage = {
    from: "model",
    content: [thought(), call("call_123")],
  };
  const result = (id: string): PortableMessage => ({ from: "tool", content: [answered(call(id))] });
  const history: PortableMessage[] = [
    ...hi,
    byClaude,
    result("toolu_01A"),
    byGpt,
    result("call_abc"),
    byGemini,
    result("call_123"),
  ];

  // To Google: its own thought, a stand-in before each of the others' calls, and neither vendor's own part.
  assert.deepEqual(steps(cleaned(history)), [
    "user_input",
    `thought:${standIn.signature}`,
    "function_call",
    "function_result",
    `thought:${standIn.signature}`,
    "function_call",
    "function_result",
    "thought:sealed",
    "function_call",
    "function_result",
  ]);
  // To Anthropic: its own thinking, and no thought of Google's.
  const toClaude = claudeParams({
    messages: forClaude(history),
    settings: { model: "claude-haiku-5-5", max_tokens: 100 },
  });
  assert.deepEqual(
    toClaude.messages.flatMap((m) =>
      typeof m.content === "string" ? ["text"] : (m.content ?? []).map((block) => block.type),
    ),
    ["text", "thinking", "tool_use", "tool_result", "tool_use", "tool_result", "tool_use", "tool_result"],
  );
  // To OpenAI: its own reasoning, and no thought of Google's.
  const toGpt = gptParams({ messages: forGpt(history), settings: { model: "gpt-5.4-mini" } });
  assert.deepEqual(
    (toGpt.input as { type?: string }[]).map((item) => item.type),
    ["message", "function_call", "function_call_output", "reasoning", "function_call", "function_call_output", "function_call", "function_call_output"],
  );
  // To a Chat Completions vendor, which takes no private part at all.
  const chat = chatNamed("some-vendor");
  const toChat = chat.params({ messages: chat.cleaned(history), settings: { model: "m" } });
  assert.deepEqual(
    toChat.messages.map((m) => m.role),
    ["user", "assistant", "tool", "assistant", "tool", "assistant", "tool"],
  );
  void Anthropic;
});

// ── Files ───────────────────────────────────────────────────────────────────

test("files: each goes as the kind its media type is, by its bytes or by link, with Google's settings for it", () => {
  const bytes = new Uint8Array([104, 105]);
  const sent = asked({
    messages: [
      user(
        textPart("Look."),
        file("image/png", bytes),
        { type: "file", mediaType: "application/pdf", url: "https://x.test/a.pdf" },
        { type: "file", mediaType: "audio/mpeg", data: "aGk=" },
        { type: "file", mediaType: "video/mp4", url: "https://x.test/a.mp4" },
        { type: "file", mediaType: "text/csv", data: "aGk=" },
        {
          type: "file",
          mediaType: "image/jpeg",
          data: "aGk=",
          // Addressed to Google, so sent as it is, and what the file is comes after.
          settings: {
            gemini: { resolution: "low", data: "replaced", mime_type: "text/plain" } as never,
            openai: { detail: "high" },
          },
        },
      ),
    ],
  }).input[0].content;
  assert.deepEqual(sent, [
    { type: "text", text: "Look." },
    { type: "image", mime_type: "image/png", data: "aGk=" },
    { type: "document", mime_type: "application/pdf", uri: "https://x.test/a.pdf" },
    { type: "audio", mime_type: "audio/mpeg", data: "aGk=" },
    { type: "video", mime_type: "video/mp4", uri: "https://x.test/a.mp4" },
    { type: "document", mime_type: "text/csv", data: "aGk=" },
    { resolution: "low", type: "image", mime_type: "image/jpeg", data: "aGk=" },
  ]);
  // A file with nothing in it is the one thing refused.
  assert.throws(
    () => params({ messages: [user({ type: "file", mediaType: "image/png" } as never)], settings: options }),
    /^Error: gemini: a file part needs base64 "data" or a "url", as a string$/,
  );
});

test("a file the model made is a file, with the rest of what Google said of it in its details; it goes back in the turn it was in", async () => {
  const drawn = sse([
    ...begun,
    ...speaks(0, "Here it is."),
    ...thinks(1),
    ...step(2, { type: "model_output" }, { type: "image", mime_type: "image/jpeg", data: "aGk=", resolution: "high" }),
    finish(),
  ]);
  const sent: any[] = [];
  const flash = flashWith(client(sent, drawn, says("Red.")));
  const messages: GeminiMessage[] = [user(textPart("Draw a red square."))];
  messages.push(...(await collect(flash({ messages }))));
  assert.deepEqual(messages[1]?.content, [
    { type: "text", text: "Here it is." },
    { type: "reasoning", text: "" },
    thought(),
    {
      type: "file",
      mediaType: "image/jpeg",
      data: "aGk=",
      details: { gemini: { type: "image", resolution: "high" } },
    },
  ]);
  messages.push(user(textPart("What colour?")));
  await collect(flash({ messages }));
  assert.deepEqual(sent[1].input.slice(1, 4), [
    { type: "model_output", content: [{ type: "text", text: "Here it is." }] },
    { type: "thought", signature: "sealed" },
    {
      type: "model_output",
      content: [{ type: "image", resolution: "high", mime_type: "image/jpeg", data: "aGk=" }],
    },
  ]);
  // A file another vendor's model made goes in the turn too, by its media type:
  // Google's form has a place for one.
  assert.deepEqual(
    asked({
      messages: [
        ...hi,
        {
          from: "model",
          content: [
            textPart("Here."),
            { type: "file", mediaType: "image/png", data: "aGk=", details: { openai: { type: "image_generation_call" } } },
            textPart(" Done."),
          ],
        },
      ],
    }).input[1],
    {
      type: "model_output",
      content: [
        { type: "text", text: "Here." },
        { type: "image", mime_type: "image/png", data: "aGk=" },
        { type: "text", text: " Done." },
      ],
    },
  );
  // A file by link is one too.
  const [linked] = await collect(reading(events(...step(0, { type: "model_output" }, { type: "video", mime_type: "video/mp4", uri: "https://x.test/v.mp4" }), finish())),
  );
  assert.deepEqual(linked?.content, [
    { type: "file", mediaType: "video/mp4", url: "https://x.test/v.mp4", details: { gemini: { type: "video" } } },
  ]);
});

test("a system part that is not text, and a part of no known type, are refused here", () => {
  assert.throws(
    () => params({ system: [{ type: "file" } as never], messages: hi, settings: options }),
    /^Error: gemini: cannot send a "file" part$/,
  );
  assert.throws(
    () => params({ messages: [user({ type: "hologram" } as never)], settings: options }),
    /^Error: gemini: cannot send a "hologram" part$/,
  );
  assert.throws(
    () => params({ messages: [{ from: "model", content: [{ type: "hologram" } as never] }], settings: options }),
    /^Error: gemini: cannot send a "hologram" part$/,
  );
  assert.throws(
    () => params({ messages: [{ from: "narrator", content: [] } as never], settings: options }),
    /^Error: gemini: cannot send a message from "narrator"$/,
  );
  assert.throws(
    () =>
      params({
        messages: [{ from: "tool", content: [file("image/png", new Uint8Array([1]))] } as never],
        settings: options,
      }),
    /^Error: gemini: cannot send a "file" part in a tool message$/,
  );
  assert.throws(
    () =>
      params({
        messages: [{ from: "tool", content: [textPart("hi")] } as never],
        settings: options,
      }),
    /^Error: gemini: cannot send a "text" part in a tool message$/,
  );
  assert.throws(
    () =>
      params({
        messages: [{ from: "tool", content: [null] } as never],
        settings: options,
      }),
    /^Error: gemini: cannot send a non-tool_result value in a tool message$/,
  );
  assert.throws(
    () =>
      params({
        messages: [
          { from: "tool", content: [{ type: "tool_result", id: "1", content: "oops" }] } as never,
        ],
        settings: options,
      }),
    /^Error: gemini: a tool_result needs a content list$/,
  );
  assert.throws(
    () =>
      params({
        messages: [{ from: "tool", content: "oops" } as never],
        settings: options,
      }),
    /^Error: gemini: a "tool" message needs a content list$/,
  );
});

// ── Tools and settings ──────────────────────────────────────────────────────

test("a tool's settings for Google are sent as they are, and cannot replace what the tool is", () => {
  const tool = {
    ...weather,
    settings: {
      gemini: { defer_loading: true, name: "replaced", parameters: { type: "null" } } as never,
      anthropic: { strict: true },
    },
  } satisfies GeminiTool;
  assert.deepEqual(asked({ messages: hi, tools: [tool] }).tools, [
    {
      defer_loading: true,
      type: "function",
      name: "get_weather",
      description: "Weather.",
      parameters: { type: "object" },
    },
  ]);
});

test("Google's own tools go in its settings and are sent as they are, before the request's; a function there is refused", () => {
  const settings: GeminiSettings = {
    ...options,
    tools: [{ type: "google_search" }, { type: "code_execution" }],
  };
  assert.deepEqual(
    asked({ messages: hi, tools: [weather] }, settings).tools.map(
      (tool: { type: string; name?: string }) => tool.name ?? tool.type,
    ),
    ["google_search", "code_execution", "get_weather"],
  );
  assert.deepEqual(asked({ messages: hi }, settings).tools, [
    { type: "google_search" },
    { type: "code_execution" },
  ]);
  assert.throws(
    () => params({ messages: hi, settings: { ...options, tools: [{ type: "function", name: "mine" } as never] } }),
    /^Error: gemini: settings.tools holds only tools Google defines; a function of your own "mine" goes in the request's tools$/,
  );
  assert.throws(
    () => params({ messages: hi, settings: { ...options, tools: {} as never } }),
    /^Error: gemini: settings.tools has to be a list$/,
  );
});

test("a request's settings for Google are sent as they are, and cannot replace what the request is", () => {
  const settings = {
    model: "gemini-4-hydrogen",
    store: true,
    previous_interaction_id: "v1_abc",
    generation_config: { max_output_tokens: 40, thinking_level: "high", tool_choice: "any" },
    // None of these is a setting: each is what the request itself says.
    input: "replaced",
    system_instruction: "replaced",
    stream: false,
  } as unknown as GeminiSettings;
  assert.deepEqual(asked({ system: [textPart("Be brief.")], messages: hi }, settings), {
    model: "gemini-4-hydrogen",
    store: true,
    previous_interaction_id: "v1_abc",
    generation_config: { max_output_tokens: 40, thinking_level: "high", tool_choice: "any" },
    input: [{ type: "user_input", content: [{ type: "text", text: "hi" }] }],
    system_instruction: "Be brief.",
    stream: true,
  });
});

test("one of Google's agents is asked as a model is: its settings are sent as they are, with `agent` where a model's have `model`", () => {
  // As Deep Research was asked on 2026-12-06. Google runs an agent only in
  // the background, and has this agent's own settings in v1beta alone.
  const research: GeminiSettings = {
    api_version: "v1beta",
    agent: "deep-research-preview-04-2026",
    store: true,
    background: true,
    agent_config: { type: "deep-research", thinking_summaries: "auto" },
  };
  assert.deepEqual(asked({ system: [textPart("Be brief.")], messages: hi }, research), {
    ...research,
    input: [{ type: "user_input", content: [{ type: "text", text: "hi" }] }],
    system_instruction: "Be brief.",
    stream: true,
  });
});

test("a request with no settings is refused here, and nothing is sent", async () => {
  const sent: any[] = [];
  const flash = gemini(client(sent, says("hi")));
  for (const settings of [undefined, null, "gemini-3.8-flash", ["gemini-3.8-flash"]])
    await assert.rejects(
      collect(flash({ messages: hi, settings } as never)),
      /^Error: gemini: a request needs this provider's settings, in settings: a model or an agent at least$/,
    );
  assert.equal(sent.length, 0);
});

test("a shape is asked for as Google's format: text that is JSON, with the schema as it was written", () => {
  const schema = {
    type: "object",
    properties: { name: { type: "string", maxLength: 40 }, age: { type: "integer", maximum: 150 } },
    required: ["name", "age"],
  };
  const before = structuredClone(schema);
  assert.deepEqual(asked({ messages: hi, shape: { schema } }).response_format, {
    type: "text",
    mime_type: "application/json",
    // Bounds kept and objects left open: Google took both when tried.
    schema: before,
  });
  assert.deepEqual(schema, before);
  // Nothing else of the shape is sent, and it is used in place of a format in the settings.
  const settings = { ...options, response_format: { type: "audio" } } as GeminiSettings;
  assert.deepEqual(
    asked({ messages: hi, shape: { schema, settings: { openai: { name: "person" } } } }, settings).response_format,
    { type: "text", mime_type: "application/json", schema: before },
  );
  // With no shape, a format in the settings goes out as it was given, and with neither nothing is said.
  assert.deepEqual(asked({ messages: hi }, settings).response_format, { type: "audio" });
  assert.equal("response_format" in asked({ messages: hi }), false);
});

// ── How a turn ends ─────────────────────────────────────────────────────────

test("usage: cached tokens are counted within the input, and thinking is added to the output", async () => {
  const counted = {
    total_tokens: 809,
    total_input_tokens: 232,
    total_cached_tokens: 79,
    total_output_tokens: 78,
    total_thought_tokens: 499,
  };
  const [turn] = await collect(
    flashWith(client([], says("Lima", { usage: counted })))({ messages: hi }),
  );
  assert.ok(turn?.from === "model");
  // Google counts thinking apart from the output. The library counts it within.
  assert.deepEqual(turn.usage, { input: 232, output: 577, cacheRead: 79, reasoning: 499 });
  assert.deepEqual(totalUsage([turn]), { input: 232, output: 577, cacheRead: 79, cacheWrite: 0, reasoning: 499 });
  // What Google did not say is not said.
  const [bare] = await collect(
    flashWith(client([], says("Lima", { usage: { total_input_tokens: 3, total_output_tokens: 1 } })))({ messages: hi }),
  );
  assert.deepEqual(bare?.from === "model" && bare.usage, { input: 3, output: 1 });
  const [none] = await collect(
    flashWith(client([], says("Lima", { usage: undefined })))({ messages: hi }),
  );
  assert.equal(none?.from === "model" && "usage" in none, false);
});

test("usage: what Google's tools gave the model to read is added to the input, so input and output added are Google's total", async () => {
  // As Google counted three replies on 2026-12-06: a run of Deep Research,
  // and a reply that ran code, with a key and on Vertex AI.
  const counts = [
    { total_tokens: 120586, total_input_tokens: 81363, total_cached_tokens: 10607, total_output_tokens: 5830, total_tool_use_tokens: 24059, total_thought_tokens: 9334 },
    { total_tokens: 256, total_input_tokens: 61, total_cached_tokens: 0, total_output_tokens: 29, total_tool_use_tokens: 89, total_thought_tokens: 77 },
    { total_tokens: 166, total_input_tokens: 17, total_output_tokens: 46, total_tool_use_tokens: 57, total_thought_tokens: 46 },
  ];
  const turns = [];
  for (const counted of counts) {
    const [turn] = await collect(
      flashWith(client([], says("Lima", { usage: counted })))({ messages: hi }),
    );
    assert.ok(turn?.from === "model" && turn.usage);
    assert.equal(turn.usage.input + turn.usage.output, counted.total_tokens);
    turns.push(turn);
  }
  // The research read 81,363 tokens it was given and 24,059 its searches found.
  assert.deepEqual(turns[0]?.usage, { input: 105422, output: 15164, cacheRead: 10607, reasoning: 9334 });
  // Google's own counts are kept as they came.
  assert.deepEqual((turns[0]?.details as { gemini: { usage: object } }).gemini.usage, counts[0]);
});

test("how a turn ends: each status is given its reason, and one this version does not know is 'unknown'", async () => {
  const ended = async (status: string) => {
    const [turn] = await collect(reading(events(...speaks(0, "1\n"), finish({ status }))));
    return turn?.from === "model" && turn.end;
  };
  assert.equal(await ended("completed"), "stop");
  assert.equal(await ended("requires_action"), "stop");
  assert.equal(await ended("incomplete"), "length");
  assert.equal(await ended("budget_exceeded"), "length");
  assert.equal(await ended("requires_continuation"), "pause");
  assert.equal(await ended("cancelled"), "unknown");
  assert.equal(await ended("something_new"), "unknown");
  // A name every object inherits something under is no status.
  assert.equal(await ended("constructor"), "unknown");
});

test("an interaction that failed, an error in the stream, a step that failed and a stream that stops short all throw: no end is made up", async () => {
  await assert.rejects(
    collect(reading(events(...speaks(0, "So"), finish({ status: "failed" })))),
    /^Error: gemini: the interaction failed$/,
  );
  // On Vertex AI, a request Google refuses arrives this way, once the stream has begun.
  const refused = {
    event_type: "error",
    error: { code: "invalid_request", message: "Function call is missing a thought_signature in functionCall parts." },
  };
  await assert.rejects(
    collect(reading(events(...begun, refused))),
    (error: Error) => {
      assert.equal(error.message, "gemini: Function call is missing a thought_signature in functionCall parts.");
      assert.deepEqual(error.cause, refused);
      return true;
    },
  );
  await assert.rejects(
    collect(reading(events({ event_type: "error" }))),
    /^Error: gemini: the stream gave an error$/,
  );
  await assert.rejects(
    collect(reading(events({ event_type: "step.start", index: 0, step: { type: "model_output", error: { code: 13, message: "Internal." } } }))),
    /^Error: gemini: Internal\.$/,
  );
  await assert.rejects(
    collect(reading(events(...begun, ...speaks(0, "So")))),
    /^Error: gemini: the stream ended before the interaction did$/,
  );
  // Through the SDK, a request refused before the stream is the SDK's own error.
  const failing: GeminiClient = {
    interactions: {
      create: async () => {
        throw Object.assign(new Error("Model 'x' not found."), { status: 404 });
      },
    },
  };
  await assert.rejects(collect(flashWith(failing)({ messages: hi })), /Model 'x' not found\./);
});

test("a stream picked up part way is refused, whatever of a step comes first; joined to the events before it, it is read whole", async () => {
  const refused = (what: string, index: number) =>
    new RegExp(`^Error: gemini: ${what} of step ${index} came, and the step's beginning did not\\. A stream picked up part way has to be joined to the events before it, or asked for from its start$`);
  // As Google sent a call's stream on 2026-12-06, picked up after the piece
  // that held the call's input: the call's end, and the interaction's.
  const [start, piece, stop] = calls(1, "call_1", "get_weather", '{"city":"Lima"}');
  const rest = [stop!, finish({ status: "requires_action" })];
  await assert.rejects(collect(reading(events(...rest))), refused("the end", 1));
  // Picked up in the middle of a thought, of a call and of an answer.
  for (const delta of [
    { type: "thought_summary", content: { type: "text", text: "hmm" } },
    { type: "thought_signature", signature: "sealed" },
    { type: "arguments_delta", arguments: '"Lima"}' },
    { type: "text", text: "Lima." },
    { type: "text_annotation_delta", annotations: [] },
    {},
  ])
    await assert.rejects(
      collect(reading(events({ event_type: "step.delta", index: 0, delta }, finish()))),
      refused("a piece", 0),
    );
  // The events before it and the rest, as one stream: the call is whole.
  const [turn] = await collect(reading(events(...begun, ...thinks(0), start!, piece!, ...rest)));
  assert.deepEqual(pendingToolCalls([turn!]), [
    { type: "tool_call", id: "call_1", name: "get_weather", input: { city: "Lima" } },
  ]);
});

// ── A stream picked up, joined ───────────────────────────────────────────────

// A run Google keeps, as it sent one in the background on 2026-12-06: an id on
// the interaction, and an event id on some pieces of a step and on nothing
// else.
const run: object[] = [
  { event_type: "interaction.created", interaction: { object: "interaction", id: "v1_run", model: "gemini-3.8-flash" } },
  { event_type: "interaction.status_update", status: "in_progress" },
  { event_type: "step.start", index: 0, step: { type: "thought" } },
  { event_type: "step.delta", index: 0, delta: { type: "thought_summary", content: { type: "text", text: "Which city" } } },
  { event_type: "step.delta", index: 0, delta: { type: "thought_summary", content: { type: "text", text: "? Lima." } }, event_id: "e1" },
  { event_type: "step.delta", index: 0, delta: { type: "thought_signature", signature: "sealed" }, event_id: "e2" },
  { event_type: "step.stop", index: 0 },
  { event_type: "step.start", index: 1, step: { type: "model_output" } },
  { event_type: "step.delta", index: 1, delta: { type: "text", text: "Chec" } },
  { event_type: "step.delta", index: 1, delta: { type: "text", text: "king." } },
  { event_type: "step.stop", index: 1 },
  { event_type: "step.start", index: 2, step: { type: "function_call", id: "call_1", name: "get_weather", arguments: {} } },
  { event_type: "step.delta", index: 2, delta: { type: "arguments_delta", arguments: '{"city":' } },
  { event_type: "step.delta", index: 2, delta: { type: "arguments_delta", arguments: '"Lima"}' }, event_id: "e3" },
  { event_type: "step.stop", index: 2 },
  { event_type: "interaction.status_update", status: "requires_action" },
  finish({ id: "v1_run", status: "requires_action" }),
];
const plain = (event: object) => {
  const { event_id, ...rest } = event as { event_id?: string };
  void event_id;
  return rest;
};
const isUpdate = (event: object) => (event as GeminiEvent).event_type === "interaction.status_update";
// What Google sends when the run's stream is picked up after an event: every
// event after it, with a status update where the first stream had none. Once
// the run is over it puts no event ids on them.
const again = (after: string | undefined, ids: boolean): object[] => [
  { event_type: "interaction.status_update", status: "in_progress" },
  ...run
    .slice(after === undefined ? 0 : run.findIndex((event) => (event as { event_id?: string }).event_id === after) + 1)
    .filter((event) => !isUpdate(event))
    .map((event) => (ids ? event : plain(event))),
];
// A stream that breaks after some events: it throws, or ends without a word.
const breaking = async function* (given: object[], after: number, thrown?: Error) {
  for (const event of given.slice(0, after)) yield event as GeminiEvent;
  if (thrown) throw thrown;
};
const all = async <T,>(stream: AsyncIterable<T>): Promise<T[]> => {
  const list: T[] = [];
  for await (const one of stream) list.push(one);
  return list;
};

test("joined: a stream that breaks and the streams it is picked up with are one stream, wherever each breaks and however; read, it is what the whole stream gives", async () => {
  const whole = run.filter((event) => !isUpdate(event)).map(plain);
  const [turn] = await collect(reading(events(...run)));
  assert.deepEqual(pendingToolCalls([turn!]), [
    { type: "tool_call", id: "call_1", name: "get_weather", input: { city: "Lima" } },
  ]);
  const dropped = new Error("the connection dropped");
  let legs = 0;
  for (const ids of [false, true])
    for (const thrown of [dropped, undefined])
      // The first stream breaks after each of its events, and the one picked
      // up breaks once more, after one event more than were sent again, or
      // three more. The last is read to its end.
      for (let first = 1; first < run.length; first++)
        for (const more of [1, 3]) {
          let picked = 0;
          const stream = joined(breaking(run, first, thrown), async ({ id, after }) => {
            assert.equal(id, "v1_run");
            legs++;
            picked++;
            const rest = again(after, ids);
            const sentAgain = run.slice(0, first).filter((event) => !isUpdate(event)).length - (whole.length - (rest.length - 1));
            return picked === 1 ? breaking(rest, 1 + sentAgain + more, thrown) : events(...rest);
          });
          const given = await all(stream);
          // Every event once, in order, and no status update.
          assert.deepEqual(given.map(plain), whole);
          assert.deepEqual(await collect(reading(events(...given))), [turn]);
        }
  assert.ok(legs > 100);
  // A stream that never breaks is given as it is, its status updates aside.
  let asked = 0;
  const unbroken = await all(joined(events(...run), async () => (asked++, events())));
  assert.deepEqual(unbroken, run.filter((event) => !isUpdate(event)));
  assert.equal(asked, 0);
});

test("joined: the function that picks up is told where the stream broke and what it threw, and what it throws ends the stream", async () => {
  const dropped = new Error("the connection dropped");
  const told: GeminiBreak[] = [];
  const picking = (broke: GeminiBreak) => {
    told.push(broke);
    return Promise.resolve(events(...again(broke.after, false)));
  };
  // Before any event had an id, after one that had, and without a word.
  await all(joined(breaking(run, 3, dropped), picking));
  await all(joined(breaking(run, 9, dropped), picking));
  await all(joined(breaking(run, 9), picking));
  assert.deepEqual(told, [
    { id: "v1_run", error: dropped },
    { id: "v1_run", after: "e2", error: dropped },
    { id: "v1_run", after: "e2" },
  ]);
  assert.equal("error" in told[2]!, false);
  // What it will not pick up from, it throws, and that is what the caller
  // meets: here a second break.
  let tries = 0;
  const once = (broke: GeminiBreak) => {
    if (++tries > 1) throw broke.error;
    return Promise.resolve(breaking(again(broke.after, false), 2, new Error("dropped again")));
  };
  await assert.rejects(all(joined(breaking(run, 9, dropped), once)), /^Error: dropped again$/);
  assert.equal(tries, 2);
  // An interaction Google did not keep has no id, so nothing can be picked
  // up: what the stream throws is thrown, and one that ends is left to
  // `read`, which says so.
  const unkept = [...begun, ...speaks(0, "Li", "ma.")];
  let asked = 0;
  const never = async () => (asked++, events());
  await assert.rejects(all(joined(breaking(unkept, 4, dropped), never)), (error) => error === dropped);
  await assert.rejects(
    collect(reading(joined(breaking(unkept, 4), never))),
    /^Error: gemini: the stream ended before the interaction did$/,
  );
  assert.equal(asked, 0);
});

test("joined: what Google sends again is held against what it sent before, and a stream that differs is refused", async () => {
  const differs = /^Error: joined: what Google sent again is not what it sent before, so the stream picked up cannot be joined to the events before it\. Ask for the stream from its start, and read that$/;
  // Broken after "Chec". Picked up, Google sends that text cut otherwise.
  const recut = again("e2", false).map((event) =>
    (event as { delta?: { text?: string } }).delta?.text === "Chec"
      ? { event_type: "step.delta", index: 1, delta: { type: "text", text: "Che" } }
      : event,
  );
  let asked = 0;
  const given: object[] = [];
  await assert.rejects(async () => {
    for await (const event of joined(breaking(run, 9, new Error("dropped")), async () => (asked++, events(...recut))))
      given.push(event);
  }, differs);
  // It gave what the first stream gave and nothing after, and asked once.
  assert.deepEqual(given, run.slice(0, 9).filter((event) => !isUpdate(event)));
  assert.equal(asked, 1);
  // One event fewer sent again, or the end where an event was owed.
  for (const short of [again("e2", false).filter((_, at) => at !== 2), [finish({ id: "v1_run" })]])
    await assert.rejects(all(joined(breaking(run, 10), async () => events(...short))), differs);
  // The same event with its keys in another order, or with an id it did not
  // have before, is the same event.
  const reordered = again("e2", true).map((event) => Object.fromEntries(Object.entries(event).reverse()));
  const whole = await all(joined(breaking(run, 13), async () => events(...reordered)));
  assert.deepEqual(whole.map(plain), run.filter((event) => !isUpdate(event)).map(plain));
});

test("joined: an event sent again with a list in another order is the same event, and the one given first stands; a list with other things in it is not", async () => {
  // As Google wrote them: a piece with citations, and a step's end with the
  // usage by kind, which it listed in another order when it sent a finished
  // run's stream again on 2026-12-06.
  const cite = (url: string) => ({ type: "url_citation", start_index: 0, end_index: 4, url });
  const cited = { event_type: "step.delta", index: 0, delta: { type: "text_annotation_delta", annotations: [cite("https://a.test"), cite("https://b.test"), cite("https://a.test")] } };
  const by = (...kinds: string[]) => kinds.map((modality) => ({ modality, tokens: modality.length }));
  const ended = { event_type: "step.stop", index: 0, usage: { total_tokens: 9, output_tokens_by_modality: by("text", "image"), input_tokens_by_modality: by("text", "image") } };
  const sent = [
    { event_type: "interaction.created", interaction: { object: "interaction", id: "v1_run", model: "gemini-3.8-flash" } },
    { event_type: "step.start", index: 0, step: { type: "model_output" } },
    { event_type: "step.delta", index: 0, delta: { type: "text", text: "Lima." }, event_id: "e1" },
    cited,
    ended,
    finish({ id: "v1_run" }),
  ];
  // Picked up after the text: the two events after it are sent again.
  const picked = (...rest: object[]) => joined(breaking(sent, 5), async () => events(...rest, sent[5]!));
  const turned = [
    { ...cited, delta: { ...cited.delta, annotations: [cite("https://a.test"), cite("https://a.test"), cite("https://b.test")] } },
    { ...ended, usage: { ...ended.usage, output_tokens_by_modality: by("image", "text") } },
  ];
  // Every event once, and each as it was given first.
  assert.deepEqual(await all(picked(...turned)), sent);
  const [turn] = await collect(reading(picked(...turned)));
  assert.deepEqual(
    turn?.content.flatMap((part) => (part.type === "source" ? [part.url] : [])),
    ["https://a.test", "https://b.test", "https://a.test"],
  );
  const differs = /^Error: joined: what Google sent again is not what it sent before/;
  // A thing in the list that was not there, a thing fewer, and the same
  // things with another of them twice.
  for (const annotations of [
    [cite("https://a.test"), cite("https://c.test"), cite("https://a.test")],
    [cite("https://a.test"), cite("https://b.test")],
    [cite("https://a.test"), cite("https://b.test"), cite("https://b.test")],
  ])
    await assert.rejects(all(picked({ ...cited, delta: { ...cited.delta, annotations } }, ended)), differs);
  // A list inside a thing in a list is held the same way.
  const nested = (...lists: string[][]) => ({ event_type: "step.delta", index: 0, delta: { type: "google_search_call", arguments: { queries: lists } } });
  const deep = [sent[0]!, sent[1]!, sent[2]!, nested(["a", "b"], ["c"]), finish({ id: "v1_run" })];
  assert.deepEqual(await all(joined(breaking(deep, 4), async () => events(nested(["c"], ["b", "a"]), deep[4]!))), deep);
  await assert.rejects(all(joined(breaking(deep, 4), async () => events(nested(["c"], ["b", "b"]), deep[4]!))), differs);
});

test("joined: in a client of the caller's own, the provider reads a broken stream as one", async () => {
  const dropped = new Error("the connection dropped");
  const got: unknown[] = [];
  // Google's client, as far as it is used: the stream breaks after the call
  // has begun, and is picked up with `get`.
  const ai = {
    interactions: {
      create: async () => breaking(run, 13, dropped),
      get: async (id: string, query: { stream: true; last_event_id?: string }) => {
        got.push([id, query]);
        return events(...again(query.last_event_id, false));
      },
    },
  };
  const kept: GeminiClient = {
    interactions: {
      create: async () =>
        joined(await ai.interactions.create(), ({ id, after }) =>
          ai.interactions.get(id, { stream: true, last_event_id: after }),
        ),
    },
  };
  const [turn] = await collect(gemini(kept)({ messages: hi, settings: { model: "gemini-3.8-flash", background: true, store: true } }));
  assert.deepEqual(got, [["v1_run", { stream: true, last_event_id: "e2" }]]);
  assert.deepEqual(pendingToolCalls([turn!]), [
    { type: "tool_call", id: "call_1", name: "get_weather", input: { city: "Lima" } },
  ]);
  assert.deepEqual([turn], await collect(reading(events(...run))));
});

test("joined: an `error` event is given on and ends the stream, and is no break; thrown by lines of the caller's own, it is one, and the stream is picked up", async () => {
  // Whether Google ever cuts a stream this way is not known. On Vertex AI a
  // request it refuses comes so.
  const cut = { event_type: "error", error: { code: "deadline_exceeded", message: "The stream timed out." } };
  // The stream gives the answer's first text, and then the event.
  const first = [...run.slice(0, 9), cut];
  const told: GeminiBreak[] = [];
  const picking = (around: (stream: GeminiStream) => GeminiStream) => (broke: GeminiBreak) => {
    told.push(broke);
    return Promise.resolve(around(events(...again(broke.after, false))));
  };
  // As it is: `read` throws for the event, and nothing is picked up.
  await assert.rejects(
    collect(reading(joined(events(...first), picking((stream) => stream)))),
    (error: Error) => {
      assert.equal(error.message, "gemini: The stream timed out.");
      assert.deepEqual(error.cause, cut);
      return true;
    },
  );
  assert.equal(told.length, 0);
  // Read without `read`: the event is the last one given, and the stream
  // ends there with nothing asked for.
  assert.deepEqual(
    await all(joined(events(...first), picking((stream) => stream))),
    first.filter((event) => !isUpdate(event)),
  );
  assert.equal(told.length, 0);
  // The same where it comes in a stream picked up, among the events Google
  // sends again: it is held against none of them.
  let asked = 0;
  assert.deepEqual(
    await all(joined(breaking(run, 9), async ({ after }) => (asked++, events(...again(after, false).slice(0, 3), cut)))),
    first.filter((event) => !isUpdate(event)),
  );
  assert.equal(asked, 1);
  // The README's lines, around each stream: the event is thrown, so the
  // stream breaks there, and the function is told what was thrown.
  const strict = async function* (stream: GeminiStream): GeminiStream {
    for await (const event of stream) {
      if (event.event_type === "error")
        throw new Error(event.error?.message ?? "the stream gave an error", { cause: event });
      yield event;
    }
  };
  const turns = await collect(reading(joined(strict(events(...first)), picking(strict))));
  assert.deepEqual(turns, await collect(reading(events(...run))));
  assert.equal(told.length, 1);
  const { error, ...where } = told[0]!;
  assert.deepEqual(where, { id: "v1_run", after: "e2" });
  assert.equal((error as Error).message, "The stream timed out.");
  assert.deepEqual((error as Error).cause, cut);
  // Where Google kept nothing there is no id to pick up with: what the lines
  // threw is what the caller meets.
  await assert.rejects(
    collect(reading(joined(strict(events(...begun, cut)), picking(strict)))),
    /^Error: The stream timed out\.$/,
  );
  assert.equal(told.length, 1);
});

// ── A reply written across several requests ──────────────────────────────────

// As Google's SDK gave one stream on 2026-12-07: a reply too long for one
// request, written across two. Each request is an interaction of its own. The
// first closes as `requires_continuation`, with a token, and the SDK makes
// the next request by itself: its events follow, with its steps counted from
// the start again and the text carried on in the middle of a line.
const across = (second: object = {}) => {
  const first = {
    id: "v1_first",
    status: "requires_continuation",
    continuation_token: "token-1",
    model: "gemini-4-hydrogen",
    usage: { total_tokens: 65697, total_input_tokens: 161, total_cached_tokens: 0, total_output_tokens: 63291, total_tool_use_tokens: 0, total_thought_tokens: 2245, initial_input_tokens: 161 },
  };
  const last = {
    id: "v1_second",
    status: "completed",
    model: "gemini-4-hydrogen",
    usage: { total_tokens: 130161, total_input_tokens: 65697, total_cached_tokens: 0, total_output_tokens: 64464, total_tool_use_tokens: 0, total_thought_tokens: 0, initial_input_tokens: 161 },
    ...second,
  };
  return {
    first,
    last,
    one: [
      { event_type: "interaction.created", interaction: { id: "v1_first", object: "interaction", model: "gemini-4-hydrogen" } },
      { event_type: "interaction.status_update", status: "in_progress" },
      ...thinks(0, "sealed-1"),
      ...speaks(1, "4314 squared is 18610596\n", "4315 squared is"),
      finish(first),
    ],
    two: [
      { event_type: "interaction.created", interaction: { id: "v1_second", object: "interaction", model: "gemini-4-hydrogen" } },
      { event_type: "interaction.status_update", status: "in_progress" },
      ...thinks(0, "sealed-2"),
      // A status update of a later request holds a token of its own.
      { event_type: "interaction.status_update", status: "in_progress", continuation_token: "token-2" },
      ...speaks(1, " 18619225\n", "4316 squared is 18627856\n"),
      finish(last),
    ],
  };
};

test("a reply written across several requests is a turn for each: the first ends as `pause`, each has its own id, usage and details, and the text is read across them", async () => {
  const { first, last, one, two } = across();
  const turns = await collect(reading(events(...one, ...two)));
  assert.deepEqual(
    turns.map((turn) => turn.from === "model" && [turn.end, turn.id, turn.usage]),
    [
      ["pause", "v1_first", { input: 161, output: 65536, cacheRead: 0, reasoning: 2245 }],
      ["stop", "v1_second", { input: 65697, output: 64464, cacheRead: 0, reasoning: 0 }],
    ],
  );
  // Each turn is what its own request's events give, read by themselves.
  assert.deepEqual(turns, [
    ...(await collect(reading(events(...one)))),
    ...(await collect(reading(events(...two)))),
  ]);
  // Google's own account of each, the token among it, is in the details.
  const details = turns.map((turn) => (turn.details as { gemini: object }).gemini);
  assert.deepEqual(details, [interaction(first), interaction(last)]);
  // The text is one answer, with the line broken between the requests whole.
  assert.equal(
    await text(reading(events(...one, ...two))),
    "4314 squared is 18610596\n4315 squared is 18619225\n4316 squared is 18627856\n",
  );
  // What each request used, added up, is what Google counted for both.
  const total = totalUsage(turns);
  assert.equal(total.input + total.output, first.usage.total_tokens + last.usage.total_tokens);
  // Sent back, each turn is its own thought and its own text, and no token.
  const sent = params({ messages: [...hi, ...turns, ...hi], settings: { model: "gemini-4-hydrogen" } });
  assert.deepEqual(
    (sent.input as { type: string }[]).map((step) => step.type),
    ["user_input", "thought", "model_output", "thought", "model_output", "user_input"],
  );
  assert.equal(JSON.stringify(sent).includes("token-1"), false);
  // The second may run out, or wait on a call, as any turn may.
  const short = await collect(reading(events(...one, ...across({ status: "incomplete", continuation_token: "token-3" }).two)));
  assert.deepEqual(short.map((turn) => turn.from === "model" && turn.end), ["pause", "length"]);
});

test("a reply to be carried on that is not: a stream that ends after the request is one paused turn, and one that ends in the next request throws", async () => {
  const { one, two } = across();
  // The SDK was told not to carry on, or the stream is of that request alone.
  const [turn, ...more] = await collect(reading(events(...one)));
  assert.equal(turn?.from === "model" && turn.end, "pause");
  assert.equal(more.length, 0);
  // The next request began and did not close: no end is made up for it.
  await assert.rejects(
    collect(reading(events(...one, ...two.slice(0, -1)))),
    /^Error: gemini: the stream ended before the interaction did$/,
  );
  // Nothing of the first request's steps is kept for the next: a piece of a
  // step the next has not begun is refused, as in any stream.
  await assert.rejects(
    collect(reading(events(...one, two[0]!, { event_type: "step.delta", index: 1, delta: { type: "text", text: " 18619225\n" } }, two.at(-1)!))),
    /^Error: gemini: a piece of step 1 came, and the step's beginning did not\./,
  );
  // A request that failed is no turn, in the second as in the first.
  await assert.rejects(
    collect(reading(events(...one, ...across({ status: "failed" }).two))),
    /^Error: gemini: the interaction failed$/,
  );
});

test("joined: a reply written across several requests is given on whole, and a stream that ends after a request to be carried on has not broken", async () => {
  const { one, two } = across();
  let asked = 0;
  const never = async () => (asked++, events());
  const whole = [...one, ...two].filter((event) => !isUpdate(event));
  assert.deepEqual(await all(joined(events(...one, ...two), never)), whole);
  assert.deepEqual(
    await collect(reading(joined(events(...one, ...two), never))),
    await collect(reading(events(...one, ...two))),
  );
  // It ends there, and nothing is picked up.
  assert.deepEqual(await all(joined(events(...one), never)), one.filter((event) => !isUpdate(event)));
  assert.equal(asked, 0);
  // What the stream throws between two requests is thrown: the one that
  // closed is over, and the next has no id yet.
  const dropped = new Error("the connection dropped");
  await assert.rejects(all(joined(breaking([...one, ...two], one.length, dropped), never)), (error) => error === dropped);
  assert.equal(asked, 0);
  // A break in the next request is that request's: the function is told its
  // id, and nothing of the request before.
  const told: GeminiBreak[] = [];
  await assert.rejects(
    all(joined(breaking([...one, ...two], one.length + 4, dropped), (broke) => {
      told.push(broke);
      throw broke.error;
    })),
    (error) => error === dropped,
  );
  assert.deepEqual(told, [{ id: "v1_second", error: dropped }]);
});

test("a long reply in the background is one turn: where Google carries on, a second thought and a second text follow in the one interaction", async () => {
  // As Google sent one on 2026-12-07: one interaction, which never says
  // `requires_continuation`. Before the first text ends a status update gives
  // the usage, and the second text comes in one piece.
  const closed = {
    id: "v1_long",
    status: "incomplete",
    continuation_token: "token-1",
    model: "gemini-4-hydrogen",
    usage: { total_tokens: 135834, total_input_tokens: 65834, total_cached_tokens: 0, total_output_tokens: 69804, total_tool_use_tokens: 0, total_thought_tokens: 196 },
  };
  const first = speaks(1, "12740\n", "12741");
  const stream = [
    { event_type: "interaction.created", interaction: { id: "v1_long", status: "in_progress", object: "interaction", model: "gemini-4-hydrogen" } },
    { event_type: "interaction.status_update", status: "in_progress" },
    ...thinks(0, "sealed-1"),
    ...first.slice(0, -1),
    { event_type: "interaction.status_update", status: "in_progress", usage: { total_tokens: 65685, total_input_tokens: 149, total_output_tokens: 65340, total_thought_tokens: 196 } },
    ...first.slice(-1),
    ...thinks(2, "sealed-2"),
    ...speaks(3, "\n12742\n12743"),
    finish(closed),
  ];
  const turns = await collect(reading(events(...stream)));
  assert.equal(turns.length, 1);
  const [turn] = turns;
  assert.ok(turn?.from === "model");
  // One turn, which ends as the interaction did, with Google's one count.
  assert.equal(turn.end, "length");
  assert.equal(turn.id, "v1_long");
  assert.deepEqual(turn.usage, { input: 65834, output: 70000, cacheRead: 0, reasoning: 196 });
  // Its parts are the four steps, in order, each thought told of as it
  // begins, and the text is whole across the join.
  assert.deepEqual(
    turn.content.map((part) => (part.type === "native" ? "thought" : part.type === "text" ? part.text : part.type)),
    ["reasoning", "thought", "12740\n12741", "reasoning", "thought", "\n12742\n12743"],
  );
  assert.equal(turn.content.flatMap((part) => (isText(part) ? [part.text] : [])).join(""), "12740\n12741\n12742\n12743");
  // Nothing is paused, so nothing is resumed, though a token is there.
  const request = { messages: [...hi, turn], settings: { model: "gemini-4-hydrogen" } };
  assert.equal(resumed(request), request);
  // Through `joined` it is the same, and nothing is picked up.
  let asked = 0;
  assert.deepEqual(await collect(reading(joined(events(...stream), async () => (asked++, events())))), turns);
  assert.equal(asked, 0);
  // Sent back, it is the four steps again, between the questions.
  const body = params({ messages: [...hi, turn, user(textPart("And then?"))], settings: { model: "gemini-4-hydrogen" } });
  assert.deepEqual((body.input as { type: string }[]).map((step) => step.type), ["user_input", "thought", "model_output", "thought", "model_output", "user_input"]);
});

test("the SDK's own option goes in the settings: with `automatic_continuation: false` the SDK makes one request for a reply to be carried on, and without it the next one too", async () => {
  const { one, two } = across();
  const long = { model: "gemini-4-hydrogen", generation_config: { max_output_tokens: 130_000 } } satisfies GeminiSettings;
  // The setting is one the type takes, and it goes to the SDK with the rest.
  const once = { ...long, automatic_continuation: false } satisfies GeminiSettings;
  assert.equal(params({ messages: hi, settings: once }).automatic_continuation, false);
  // The real SDK, with `fetch` answering for as long as the stream is read:
  // the SDK makes its further requests then, and not when the call is made.
  const asked = async (messages: readonly GeminiMessage[], settings: GeminiSettings) => {
    const sent: Record<string, unknown>[] = [];
    const replies = [sse(one), sse(two)];
    const warned: unknown[] = [];
    const ai = new GoogleGenAI({ apiKey: "test" });
    const fetched = globalThis.fetch;
    const warn = console.warn;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(input, init);
      sent.push(JSON.parse(await request.clone().text()));
      return new Response(replies[sent.length - 1], { headers: { "content-type": "text/event-stream" } });
    }) as typeof fetch;
    console.warn = (...said: unknown[]) => void warned.push(said);
    try {
      const flash = gemini({
        interactions: { create: (body, options) => ai.interactions.create(body, { ...options, maxRetries: 0 } as never) },
      });
      return { sent, warned, turns: await collect(flash({ messages, settings })) };
    } finally {
      globalThis.fetch = fetched;
      console.warn = warn;
    }
  };

  // Without it the SDK carries on: two requests, and a turn for each.
  const carried = await asked(hi, long);
  assert.equal(carried.sent.length, 2);
  assert.deepEqual(carried.turns.map((turn) => turn.from === "model" && turn.end), ["pause", "stop"]);
  // The SDK's own second request: the token, the first one's id, no input.
  assert.equal(carried.sent[1]?.continuation_token, "token-1");
  assert.equal(carried.sent[1]?.previous_interaction_id, "v1_first");
  assert.equal("input" in (carried.sent[1] ?? {}), false);

  // With it the SDK makes the one request, and the stream ends on the
  // paused turn. Google is sent nothing of the option.
  const stopped = await asked(hi, once);
  assert.equal(stopped.sent.length, 1);
  assert.equal("automatic_continuation" in (stopped.sent[0] ?? {}), false);
  assert.deepEqual(stopped.turns.map((turn) => turn.from === "model" && turn.end), ["pause"]);

  // In the background it is Google that carries on, and the SDK refuses the
  // two together, before anything is sent.
  await assert.rejects(asked(hi, { ...once, background: true }), /automatic_continuation: false cannot be used with background: true/);

  // `resumed` keeps the settings, so the request that carries on is one
  // request as well: what it sends is what the SDK's own second one sent.
  const [paused] = stopped.turns;
  assert.ok(paused);
  const request = resumed({ messages: [...hi, paused], settings: once });
  assert.equal(request.settings.automatic_continuation, false);
  const next = await (async () => {
    const sent: Record<string, unknown>[] = [];
    const ai = new GoogleGenAI({ apiKey: "test" });
    const fetched = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const made = input instanceof Request ? input : new Request(input, init);
      sent.push(JSON.parse(await made.clone().text()));
      return new Response(sse(two), { headers: { "content-type": "text/event-stream" } });
    }) as typeof fetch;
    try {
      const flash = gemini({
        interactions: { create: (body, options) => ai.interactions.create(body, { ...options, maxRetries: 0 } as never) },
      });
      return { sent, turns: await collect(flash(request)) };
    } finally {
      globalThis.fetch = fetched;
    }
  })();
  assert.equal(next.sent.length, 1);
  assert.equal(next.sent[0]?.continuation_token, "token-1");
  assert.equal(next.sent[0]?.previous_interaction_id, "v1_first");
  assert.deepEqual(next.turns.map((turn) => turn.from === "model" && turn.end), ["stop"]);
});

test("resumed: a request that ends on a paused turn is changed so that Google carries it on; any other is given back as it is", async () => {
  const { one, two } = across();
  const long = { model: "gemini-4-hydrogen", generation_config: { max_output_tokens: 130_000 } } satisfies GeminiSettings;
  const asked = [user(textPart("Write the table."))];
  // A stream that ends after the first request: one paused turn.
  const [paused] = await collect(reading(events(...one)));
  assert.ok(paused?.from === "model" && paused.end === "pause");

  // Where Google kept the interaction: the token and the turn's id in the
  // settings, and no message. As it was sent on 2026-12-07, and taken.
  const request = { messages: [...asked, paused], settings: long };
  const kept = resumed(request);
  assert.deepEqual(kept.messages, []);
  assert.deepEqual(kept.settings, { ...long, continuation_token: "token-1", previous_interaction_id: "v1_first" });
  const body = params(kept);
  assert.deepEqual(body.input, []);
  assert.equal(body.continuation_token, "token-1");
  assert.equal(body.previous_interaction_id, "v1_first");
  // The request it was given is as it was, and resumed twice is resumed once.
  assert.deepEqual(request, { messages: [...asked, paused], settings: long });
  assert.equal(resumed(kept), kept);
  // An id the caller's settings held gives way to the paused turn's.
  assert.equal(
    resumed({ messages: [...asked, paused], settings: { ...long, previous_interaction_id: "v1_earlier" } }).settings.previous_interaction_id,
    "v1_first",
  );
  // What else the request holds goes with it.
  const tools = [weather];
  const system = [textPart("Be exact.")];
  const whole = resumed({ system, messages: [...asked, paused], tools, settings: long });
  assert.equal(whole.system, system);
  assert.equal(whole.tools, tools);

  // Where Google did not keep it: the token, and the messages before the
  // paused turns, which are what the first request was given. From the
  // SDK's own notes, and not tried.
  const unkept = { ...long, store: false } satisfies GeminiSettings;
  const stateless = resumed({ messages: [...asked, paused], settings: unkept });
  assert.deepEqual(stateless.messages, asked);
  assert.deepEqual(stateless.settings, { ...unkept, continuation_token: "token-1" });
  // A turn with no id was not kept, whatever the settings say.
  const [unnamed] = await collect(reading(events(...one.slice(0, -1), finish({ status: "requires_continuation", continuation_token: "token-1" }))));
  assert.ok(unnamed?.from === "model" && unnamed.id === undefined);
  assert.deepEqual(resumed({ messages: [...asked, unnamed], settings: long }).messages, asked);
  // Two paused turns at the end are one reply: the last one's token, and
  // the messages before both.
  const [again] = await collect(reading(events(...two.slice(0, -1), finish({ id: "v1_second", status: "requires_continuation", continuation_token: "token-2" }))));
  assert.ok(again?.from === "model" && again.end === "pause");
  const twice = resumed({ messages: [...asked, paused, again], settings: unkept });
  assert.deepEqual(twice.messages, asked);
  assert.deepEqual(twice.settings, { ...unkept, continuation_token: "token-2" });
  assert.deepEqual(resumed({ messages: [...asked, paused, again], settings: long }).settings, {
    ...long,
    continuation_token: "token-2",
    previous_interaction_id: "v1_second",
  });

  // Any other request is given back as it is.
  const [first, last] = await collect(reading(events(...one, ...two)));
  assert.ok(first && last);
  for (const messages of [
    asked,
    // A reply that was carried on: its last turn is not paused.
    [...asked, first, last],
    [...asked, first, last, user(textPart("And then?"))],
    // A paused turn that holds no token, and another provider's.
    [...asked, { from: "model" as const, content: [textPart("so far")], end: "pause" as const }],
    [...asked, { from: "model" as const, content: [textPart("so far")], end: "pause" as const, details: { anthropic: { stop_reason: "pause_turn" } } }],
  ]) {
    const given = { messages, settings: long };
    assert.equal(resumed(given), given);
  }
  // Under another name, a turn is the provider's own by that name.
  const other = named("other");
  const [theirs] = await collect(other.read(events(...one)) as AsyncIterable<GeminiOut<"other"> | End>);
  assert.ok(theirs?.from === "model");
  assert.deepEqual(other.resumed({ messages: [...asked, theirs], settings: long }).messages, []);
  const mine = { messages: [...asked, theirs], settings: long };
  assert.equal(resumed(mine as never), mine);
});

test("resumed, put before the provider: a loop that sends a paused turn back as it is has the reply carried on", async () => {
  const { one, two } = across();
  const long = { model: "gemini-4-hydrogen", generation_config: { max_output_tokens: 130_000 } } satisfies GeminiSettings;
  // A client that makes one request for each call, as the SDK does where it
  // is told not to carry on by itself.
  const sent: Record<string, unknown>[] = [];
  const replies = [one, two];
  const flash = gemini({
    interactions: {
      create: async (body) => {
        sent.push(body as Record<string, unknown>);
        return events(...(replies.shift() ?? []));
      },
    },
  });
  // The README's lines.
  const whole = (request: GeminiRequest) => flash(resumed(request));
  const messages: GeminiMessage[] = [user(textPart("Write the table."))];
  for (;;) {
    messages.push(...(await collect(whole({ messages, settings: long }))));
    const last = messages.at(-1);
    if (last?.from === "model" && last.end === "pause") continue;
    break;
  }
  // Two requests: the first as it was asked, the second with the token and
  // the id, and no input.
  assert.equal(sent.length, 2);
  assert.equal((sent[0]?.input as unknown[]).length, 1);
  assert.equal(sent[0]?.continuation_token, undefined);
  assert.deepEqual(sent[1]?.input, []);
  assert.equal(sent[1]?.continuation_token, "token-1");
  assert.equal(sent[1]?.previous_interaction_id, "v1_first");
  // The history holds the paused turn and the one that carried it on, and
  // the answer is read across them.
  assert.deepEqual(messages.map((message) => (message.from === "model" ? message.end : message.from)), ["user", "pause", "stop"]);
  assert.equal(
    messages.flatMap((message) => (message.from === "model" ? message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])) : [])).join(""),
    "4314 squared is 18610596\n4315 squared is 18619225\n4316 squared is 18627856\n",
  );

  // Without it, the loop's second request sends the paused turn back, and no
  // token: that is not carried on at Google.
  const plain: Record<string, unknown>[] = [];
  const bare = gemini({ interactions: { create: async (body) => (plain.push(body as Record<string, unknown>), events(...across().one)) } });
  const [paused] = await collect(bare({ messages: [user(textPart("Write the table."))], settings: long }));
  assert.ok(paused);
  await collect(bare({ messages: [user(textPart("Write the table.")), paused], settings: long }));
  assert.equal((plain[1]?.input as unknown[]).length, 3);
  assert.equal(plain[1]?.continuation_token, undefined);
});

test("abort: a signal given before the request sends nothing; one given as the reply streams makes the stream throw, though the SDK reads on", async () => {
  const sent: any[] = [];
  const before = new AbortController();
  before.abort();
  await assert.rejects(
    collect(flashWith(client(sent, says("hi")))({ messages: hi, signal: before.signal })),
    { name: "AbortError" },
  );
  assert.equal(sent.length, 0);

  // A client that does not stop for the signal, as Google's did not through
  // Vertex AI on one of the two days it was tried.
  let given: AbortSignal | undefined;
  let read_ = 0;
  const deaf: GeminiClient = {
    interactions: {
      create: async (_body, options) => {
        given = options?.signal;
        return (async function* () {
          for (const event of [...begun, ...speaks(0, "one", "two", "three", "four"), finish()]) {
            read_++;
            yield event as GeminiEvent;
          }
        })();
      },
    },
  };
  const stop = new AbortController();
  const heard: string[] = [];
  await assert.rejects(async () => {
    for await (const part of flashWith(deaf)({ messages: hi, signal: stop.signal })) {
      if (part.type === "text") heard.push(part.text);
      if (heard.length === 2) stop.abort(new Error("enough"));
    }
  }, /^Error: enough$/);
  // A stream that gives no further event once it is told to stop, and never
  // ends: the reader is not left waiting on it.
  const silent: GeminiClient = {
    interactions: {
      create: async () =>
        (async function* () {
          for (const event of [...begun, ...speaks(0, "one").slice(0, 2)]) yield event as GeminiEvent;
          await new Promise(() => {});
        })(),
    },
  };
  const halt = new AbortController();
  await assert.rejects(async () => {
    for await (const part of flashWith(silent)({ messages: hi, signal: halt.signal }))
      if (part.type === "text") setTimeout(() => halt.abort(new Error("enough waiting")), 5);
  }, /^Error: enough waiting$/);
  // The signal is the SDK's to obey too, and nothing more is read once it is given.
  assert.equal(given, stop.signal);
  assert.deepEqual(heard, ["one", "two"]);
  assert.ok(read_ < [...begun, ...speaks(0, "one", "two", "three", "four"), finish()].length);
});

test("a history is plain JSON: stored and loaded, it is equal and sends the same request", async () => {
  const flash = flashWith(client([], thinksThenCalls));
  const messages: GeminiMessage[] = [user(textPart("Weather in Toronto?"))];
  messages.push(...(await collect(flash({ messages, tools: [weather] }))));
  messages.push({ from: "tool", content: pendingToolCalls(messages).map(answered) });
  const loaded = JSON.parse(JSON.stringify(messages));
  assert.deepEqual(loaded, messages);
  assert.deepEqual(asked({ messages: loaded, tools: [weather] }), asked({ messages, tools: [weather] }));
});

// ── Sources, and Google's own tools ─────────────────────────────────────────

test("a source is told when Google tells of it, after the text so far; Google counts bytes, and the span counts as a string does", async () => {
  // As Google sent it on 2026-12-06: two sentences, with an emoji and
  // accents, and the indexes in bytes of UTF-8. A passage stops before its
  // sentence's full stop, and its end is the byte after it.
  const first = "🎉 Ganó en el año 2026.";
  const second = "Fue por su trayectoria en español.";
  const whole = `${first} ${second}`;
  const utf8 = (said: string) => new TextEncoder().encode(said).length;
  const citations = [
    { type: "url_citation", start_index: 0, end_index: utf8(first) - 1, url: "https://a.test", title: "a.test" },
    { type: "url_citation", start_index: 0, end_index: utf8(first) - 1, url: "https://b.test", title: "b.test" },
    { type: "url_citation", start_index: utf8(first) + 1, end_index: utf8(whole) - 1, url: "https://b.test", title: "b.test" },
  ];
  const [turn] = await collect(reading(events(
        ...begun,
        ...step(
          0,
          { type: "model_output" },
          { type: "text", text: `${first} Fue por su ` },
          { type: "text", text: "trayectoria en español." },
          { type: "text_annotation_delta", annotations: citations },
        ),
        finish(),
      ),
    ),
  );
  assert.ok(turn?.from === "model");
  const sources = turn.content.flatMap((part) =>
    part.type === "source" ? [part] : [],
  );
  assert.deepEqual(
    sources.map((source) => [source.title, source.url, source.span, source.inset]),
    [
      // Each passage stops before its sentence's full stop: `span` is the
      // passage's UTF-16 length and `inset` excludes the trailing text.
      ["a.test", "https://a.test", first.length - 1, whole.length - (first.length - 1)],
      ["b.test", "https://b.test", first.length - 1, whole.length - (first.length - 1)],
      // The emoji is four bytes and two of a string's characters, and each
      // accent two bytes and one: both span and inset count as a string counts.
      ["b.test", "https://b.test", second.length - 1, 1],
    ],
  );
  // Google's own account is kept as it came, with where the passage ends.
  assert.deepEqual(sources[2]?.details, { gemini: citations[2] });
  const sourceIndexes = turn.content.flatMap((part, idx) => (isSource(part) ? [idx] : []));
  assert.equal(supported(turn.content, sourceIndexes[0]!), first.slice(0, -1));
  assert.equal(supported(turn.content, sourceIndexes[2]!), second.slice(0, -1));
  // No source is sent back: the text goes as text alone.
  assert.deepEqual(asked({ messages: [...hi, turn] }).input[1], {
    type: "model_output",
    content: [{ type: "text", text: whole }],
  });
});

test("a source told of once other parts have come after its text has no span: its place is in its details", async () => {
  // As Vertex AI sent a search on 2026-12-06: the text, then the search's own
  // steps, and only then the citations, for a step that had already stopped.
  const citation = { type: "url_citation", start_index: 0, end_index: 4, url: "https://a.test", title: "a.test" };
  const [turn] = await collect(
    reading(
      events(
        ...begun,
        ...thinks(0),
        ...speaks(1, "Lima."),
        ...step(2, { type: "google_search_call", id: "s1", signature: "", search_type: "web_search" }, { type: "google_search_call", arguments: { queries: ["peru"] } }),
        { event_type: "step.start", index: 3, step: { type: "google_search_result", call_id: "s1", signature: "" } },
        { event_type: "step.delta", index: 1, delta: { type: "text_annotation_delta", annotations: [citation] } },
        { event_type: "step.stop", index: 3 },
        finish(),
      ),
    ),
  );
  assert.ok(turn?.from === "model");
  assert.deepEqual(
    turn.content.map((part) => (part.type === "native" ? (part.value as { type: string }).type : part.type)),
    ["reasoning", "thought", "text", "google_search_call", "source", "google_search_result"],
  );
  // The text is no longer directly before the source, so no span is counted
  // back over what is not there. Where the passage sits is still said.
  const at = turn.content.findIndex((part) => part.type === "source");
  assert.deepEqual(turn.content[at], { type: "source", title: "a.test", url: "https://a.test", details: { gemini: citation } });
  assert.equal(supported(turn.content, at), "");
  // Told of straight after its step stopped, with nothing between, it keeps its span.
  const [close] = await collect(
    reading(
      events(
        ...speaks(0, "Lima."),
        { event_type: "step.delta", index: 0, delta: { type: "text_annotation_delta", annotations: [citation] } },
        finish(),
      ),
    ),
  );
  assert.deepEqual(close?.content.at(-1), { type: "source", span: 4, inset: 1, title: "a.test", url: "https://a.test", details: { gemini: citation } });
});

test("a citation told of before its text is told where its passage ends, and the text is cut there; an agent's reply, as Google sent one", async () => {
  // As Deep Research answered on 2026-12-06, made short: a thought with
  // pieces that hold nothing, then the first of the answer, every citation at
  // once, a picture, and the rest of the answer. Each citation points at a
  // marker in the text, by its bytes in all of the step's text, on across the
  // picture.
  const first = "Field laid it in 1858 [cite: 1]. It failed — fast [cite: 2].\n\n";
  const second = "Whitehouse's voltage burnt it out [cite: 3].\n";
  const utf8 = (said: string) => new TextEncoder().encode(said).length;
  const whole = first + second;
  const at = (marker: string, url: string) => {
    const start = utf8(whole.slice(0, whole.indexOf(marker)));
    return { type: "url_citation", start_index: start, end_index: start + utf8(marker), url, title: "" };
  };
  const citations = [
    at("[cite: 1]", "https://a.test"),
    at("[cite: 2]", "https://b.test"),
    at("[cite: 3]", "https://c.test"),
    // One that points past all the text there ever is.
    { type: "url_citation", start_index: 900, end_index: 909, url: "https://d.test", title: "" },
  ];
  const [turn] = await collect(
    reading(
      events(
        ...begun,
        ...step(
          0,
          { type: "thought" },
          { type: "thought_summary", content: { type: "text", text: "Planning." } },
          {},
          {},
        ),
        ...step(
          1,
          { type: "model_output" },
          { type: "text", text: first },
          { type: "text_annotation_delta", annotations: citations },
          { type: "image", mime_type: "image/png", data: "iVBORw0KGgo=" },
          {},
          { type: "text", text: second },
        ),
        finish(),
      ),
    ),
  );
  assert.ok(turn?.from === "model");
  assert.deepEqual(
    turn.content.map((part) =>
      part.type === "source"
        ? `${part.url} ${part.span}${part.inset !== undefined ? `+${part.inset}` : ""}`
        : part.type === "text"
          ? part.text
          : part.type,
    ),
    [
      "reasoning",
      "native",
      first,
      // Told of after their text: `span` is the marker and `inset` excludes
      // what came after it in `first`.
      `https://a.test ${"[cite: 1]".length}+${first.length - (first.indexOf("[cite: 1]") + "[cite: 1]".length)}`,
      `https://b.test ${"[cite: 2]".length}+${first.length - (first.indexOf("[cite: 2]") + "[cite: 2]".length)}`,
      "file",
      // Told of before its text: the text is cut where its marker ends, and
      // its span is the marker with no inset.
      "Whitehouse's voltage burnt it out [cite: 3]",
      `https://c.test ${"[cite: 3]".length}`,
      ".\n",
      // Its text never came: told at the step's end, with no span.
      "https://d.test undefined",
    ],
  );
  // Cut or not, the text is what Google sent.
  assert.equal(turn.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join(""), whole);
  // The thought holds its one piece of summary, and nothing of the empty pieces.
  assert.deepEqual(turn.content[1], {
    type: "native",
    provider: "gemini",
    value: { type: "thought", summary: [{ type: "text", text: "Planning." }] },
  });
  // What each is said to support is its exact marker.
  const sources = turn.content.flatMap((part, index) => (part.type === "source" ? [index] : []));
  assert.equal(supported(turn.content, sources[0]!), "[cite: 1]");
  assert.equal(supported(turn.content, sources[1]!), "[cite: 2]");
  assert.equal(supported(turn.content, sources[2]!), "[cite: 3]");
  // Google's own numbers are kept as they came.
  assert.deepEqual((turn.content[sources[2]!] as { details: object }).details, { gemini: citations[2] });
});

test("a citation's end is the byte after its passage: one whose passage closes the text so far is told at once", async () => {
  // As Google sent one on 2026-12-06: a last line of 32 bytes, cited from 44
  // to 76 of the text's 76.
  const citation = { type: "url_citation", start_index: 5, end_index: 8, url: "https://a.test", title: "a.test" };
  const [turn] = await collect(
    reading(
      events(
        ...step(
          0,
          { type: "model_output" },
          { type: "text", text: "Lima [1]" },
          { type: "text_annotation_delta", annotations: [citation] },
          { type: "text", text: " is the capital." },
        ),
        finish(),
      ),
    ),
  );
  assert.deepEqual(turn?.content, [
    { type: "text", text: "Lima [1]" },
    { type: "source", span: 3, title: "a.test", url: "https://a.test", details: { gemini: citation } },
    { type: "text", text: " is the capital." },
  ]);
  // One whose passage is a byte short of whole waits for it.
  const [short] = await collect(
    reading(
      events(
        ...step(
          0,
          { type: "model_output" },
          { type: "text", text: "Lima [1" },
          { type: "text_annotation_delta", annotations: [citation] },
          { type: "text", text: "] is the capital." },
        ),
        finish(),
      ),
    ),
  );
  // The pieces before the source are one text in the turn.
  assert.deepEqual(short?.content, turn?.content);
  // A step that never ends still tells of one whose text never came, before
  // the turn's end.
  const [open] = await collect(
    reading(
      events(
        { event_type: "step.start", index: 0, step: { type: "model_output" } },
        { event_type: "step.delta", index: 0, delta: { type: "text", text: "Lima" } },
        { event_type: "step.delta", index: 0, delta: { type: "text_annotation_delta", annotations: [citation] } },
        finish(),
      ),
    ),
  );
  assert.deepEqual(open?.content, [
    { type: "text", text: "Lima" },
    { type: "source", title: "a.test", url: "https://a.test", details: { gemini: citation } },
  ]);
});

test("a text is cut where a waiting citation's passage ends, counted in bytes, and the span is the passage", async () => {
  const utf8 = (said: string) => new TextEncoder().encode(said).length;
  const whole = "Ñandú 🎉 corre [1]. Año 🎉 [2] y más. Fin 🎉";
  const at = (marker: string, url: string) => {
    const start = utf8(whole.slice(0, whole.indexOf(marker)));
    return { type: "url_citation", start_index: start, end_index: start + utf8(marker), url };
  };
  // The last ends inside the closing emoji, on the second of its four bytes.
  const within = { type: "url_citation", start_index: utf8(whole) - utf8("Fin 🎉"), end_index: utf8(whole) - 2, url: "https://c.test" };
  // Two for the one marker: sources in a row share their text.
  const citations = [at("[1]", "https://a.test"), at("[1]", "https://a2.test"), at("[2]", "https://b.test"), within];
  const [turn] = await collect(
    reading(
      events(
        ...step(
          0,
          { type: "model_output" },
          { type: "text_annotation_delta", annotations: citations },
          // The pieces break inside the first marker. What comes before a
          // source is one text in the turn.
          { type: "text", text: "Ñandú 🎉 corre [" },
          { type: "text", text: "1]. Año 🎉 [2] y más. Fin 🎉" },
        ),
        finish(),
      ),
    ),
  );
  assert.ok(turn?.from === "model");
  assert.deepEqual(
    turn.content.map((part) => (part.type === "source" ? `${part.url} ${part.span}` : part.type === "text" ? part.text : part.type)),
    [
      "Ñandú 🎉 corre [1]",
      "https://a.test 3",
      "https://a2.test 3",
      ". Año 🎉 [2]",
      "https://b.test 3",
      // An end inside a character is taken as the end of that character.
      " y más. Fin 🎉",
      "https://c.test 6",
    ],
  );
  const sources = turn.content.flatMap((part, index) => (part.type === "source" ? [index] : []));
  assert.deepEqual(
    sources.map((index) => supported(turn.content, index)),
    ["[1]", "[1]", "[2]", "Fin 🎉"],
  );
  assert.equal(turn.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join(""), whole);
  // What goes back to Google is the text whole.
  assert.deepEqual(asked({ messages: [...hi, turn] }).input[1], {
    type: "model_output",
    content: [{ type: "text", text: whole }],
  });
});

test("no source is put inside a waiting citation's passage: one that ends there waits for that passage's end, or for a file", async () => {
  const cite = (start_index: number, end_index: number, url: string) => ({ type: "url_citation", start_index, end_index, url });
  const shown = (content: readonly { type: string }[]) =>
    content.map((part) => {
      const one = part as { type: string; text?: string; url?: string; span?: number; inset?: number };
      return one.type === "source"
        ? `${one.url} ${one.span}${one.inset !== undefined ? `+${one.inset}` : ""}`
        : one.type === "text"
          ? one.text
          : one.type;
    });
  // The second passage begins inside the first and ends after it.
  const [turn] = await collect(
    reading(
      events(
        ...step(
          0,
          { type: "model_output" },
          { type: "text_annotation_delta", annotations: [cite(0, 10, "https://a.test"), cite(5, 20, "https://b.test"), cite(20, 26, "https://c.test")] },
          { type: "text", text: "0123456789abc" },
          { type: "text", text: "defghijKLMNOP rest" },
        ),
        finish(),
      ),
    ),
  );
  assert.ok(turn?.from === "model");
  assert.deepEqual(shown(turn.content), [
    // No source at 10, where the first passage ends inside the second, and
    // none at 13, where the first piece stops inside it too. Both are at the
    // second passage's end, and `inset` keeps the first to its own passage.
    "0123456789abcdefghij",
    "https://a.test 10+10",
    "https://b.test 15",
    "KLMNOP",
    "https://c.test 6",
    " rest",
  ]);
  assert.equal(supported(turn.content, 1), "0123456789");
  assert.equal(supported(turn.content, 2), "56789abcdefghij");
  // A citation told of after its text waits as well, while the text so far
  // stops inside a passage that is still to end.
  const [late] = await collect(
    reading(
      events(
        ...step(
          0,
          { type: "model_output" },
          { type: "text", text: "0123456" },
          { type: "text_annotation_delta", annotations: [cite(0, 3, "https://a.test"), cite(5, 10, "https://b.test")] },
          { type: "text", text: "789 rest" },
        ),
        finish(),
      ),
    ),
  );
  assert.deepEqual(shown(late?.content ?? []), ["0123456789", "https://a.test 3+7", "https://b.test 5", " rest"]);
  assert.equal(supported(late?.content ?? [], 1), "012");
  // A file ends the text. A citation whose passage has come is told before
  // it, and one whose passage began before it has no span after it.
  const [filed] = await collect(
    reading(
      events(
        ...step(
          0,
          { type: "model_output" },
          { type: "text_annotation_delta", annotations: [cite(0, 4, "https://a.test"), cite(2, 12, "https://b.test")] },
          { type: "text", text: "abcdef" },
          { type: "image", mime_type: "image/png", data: "iVBORw0KGgo=" },
          { type: "text", text: "ghijkl" },
        ),
        finish(),
      ),
    ),
  );
  assert.deepEqual(shown(filed?.content ?? []), ["abcdef", "https://a.test 4+2", "file", "ghijkl", "https://b.test undefined"]);
});

test("a citation told again as its passage grows is a source each time; a later one supports only the text since the one before, and lines of the caller's own keep the last of each", async () => {
  const cite = (start_index: number, end_index: number, url: string) => ({ type: "url_citation", start_index, end_index, url });
  const shown = (content: readonly Part[]) =>
    content.map((part) => {
      const one = part as { type: string; text?: string; url?: string; span?: number; inset?: number };
      return one.type === "source"
        ? `${one.url} ${one.span}${one.inset !== undefined ? `+${one.inset}` : ""}`
        : one.type === "text"
          ? one.text
          : one.type;
    });
  // As Google sent it once, with no tool asked for: after each piece of
  // text the same citation again, from the same beginning to a later end.
  // Then another, whose passage begins inside the first's.
  const [turn] = await collect(
    reading(
      events(
        ...step(
          0,
          { type: "model_output" },
          { type: "text", text: "0123456789" },
          { type: "text_annotation_delta", annotations: [cite(2, 8, "https://a.test")] },
          { type: "text", text: "abcde" },
          { type: "text_annotation_delta", annotations: [cite(2, 14, "https://a.test")] },
          { type: "text", text: "fghij" },
          { type: "text_annotation_delta", annotations: [cite(12, 19, "https://b.test")] },
          { type: "text", text: " rest" },
        ),
        finish(),
      ),
    ),
  );
  assert.ok(turn?.from === "model");
  // Every telling is a source, as Google keeps every one.
  assert.deepEqual(shown(turn.content), [
    "0123456789",
    "https://a.test 6+2",
    "abcde",
    "https://a.test 12+1",
    "fghij",
    "https://b.test 7+1",
    " rest",
  ]);
  // The first supports its exact passage (excluding the 2 bytes after end=8).
  assert.equal(supported(turn.content, 1), "234567");
  // The second reaches back to the same beginning, and the first stands in
  // its way: it supports the text since up to its inset. The place Google said is kept.
  assert.equal(supported(turn.content, 3), "abcd");
  assert.deepEqual(turn.content[3]?.details, { gemini: cite(2, 14, "https://a.test") });
  assert.equal(supported(turn.content, 5), "fghi");

  // The README's lines: the last telling of each citation, and none before.
  const place = (part: Part) => {
    const said = part.details?.gemini as { url?: string; start_index?: number } | undefined;
    return `${said?.url} ${said?.start_index}`;
  };
  const lastOfEach = (content: readonly Part[]) =>
    content.filter(
      (part, at) =>
        !isSource(part) ||
        !content.slice(at + 1).some((later) => isSource(later) && place(later) === place(part)),
    );
  const kept = lastOfEach(turn.content);
  assert.deepEqual(shown(kept), ["0123456789", "abcde", "https://a.test 12+1", "fghij", "https://b.test 7+1", " rest"]);
  // The one left supports its exact passage [2..14).
  assert.equal(supported(kept, 2), "23456789abcd");
  // Two passages that overlap: the later source still stops at the earlier.
  assert.equal(supported(kept, 4), "fghi");
  // The text is what Google sent, with or without them.
  const words = (content: readonly Part[]) => content.flatMap((part) => (isText(part) ? [part.text] : [])).join("");
  assert.equal(words(turn.content), "0123456789abcdefghij rest");
  assert.equal(words(kept), "0123456789abcdefghij rest");
});

test("a source of a file or a place has its name and link, and one with no place in the text has no span; text that came whole is told whole", async () => {
  const [turn] = await collect(reading(events(
        {
          event_type: "step.start",
          index: 0,
          step: {
            type: "model_output",
            // Content a step begins with is told as its pieces would be.
            content: [
              {
                type: "text",
                text: "Lima.",
                annotations: [
                  { type: "file_citation", file_name: "peru.pdf", document_uri: "gs://b/peru.pdf", page_number: 3, start_index: 0, end_index: 4 },
                  { type: "place_citation", name: "Lima", url: "https://maps.test/lima", place_id: "p1" },
                ],
              },
            ],
          },
        },
        { event_type: "step.stop", index: 0 },
        finish(),
      ),
    ),
  );
  assert.ok(turn?.from === "model");
  assert.deepEqual(turn.content, [
    { type: "text", text: "Lima." },
    {
      type: "source",
      span: 4,
      inset: 1,
      title: "peru.pdf",
      url: "gs://b/peru.pdf",
      details: { gemini: { type: "file_citation", file_name: "peru.pdf", document_uri: "gs://b/peru.pdf", page_number: 3, start_index: 0, end_index: 4 } },
    },
    {
      type: "source",
      title: "Lima",
      url: "https://maps.test/lima",
      details: { gemini: { type: "place_citation", name: "Lima", url: "https://maps.test/lima", place_id: "p1" } },
    },
  ]);
});

test("what Google's tools did arrives as native parts, each joined from its pieces, in order, and goes back as it came", async () => {
  // As Google sent a search and a run of code on 2026-12-06: a step begins
  // with an empty signature, and its pieces bring the rest.
  const searched = sse([
    ...begun,
    ...step(
      0,
      { type: "google_search_call", id: "call_s", signature: "", search_type: "web_search" },
      { type: "google_search_call", signature: "sig-", arguments: { queries: ["premio cervantes"] } },
      { type: "google_search_call", signature: "search" },
    ),
    ...step(
      1,
      { type: "google_search_result", call_id: "call_s", signature: "" },
      { type: "google_search_result", signature: "sig-result", result: [{ search_suggestions: "<a>" }] },
      { type: "google_search_result", result: [{ search_suggestions: "<b>" }] },
    ),
    ...step(
      2,
      { type: "code_execution_call", id: "call_c", signature: "" },
      { type: "code_execution_call", arguments: { language: "python", code: "print(113)" } },
    ),
    ...step(
      3,
      { type: "code_execution_result", call_id: "call_c", signature: "" },
      { type: "code_execution_result", result: "113\n", is_error: false },
    ),
    ...thinks(4),
    ...speaks(5, "113"),
    finish(),
  ]);
  const sent: any[] = [];
  const settings: GeminiSettings = { ...options, tools: [{ type: "google_search" }, { type: "code_execution" }] };
  const flash = flashWith(client(sent, searched, says("127")), settings);
  const messages: GeminiMessage[] = [...hi];
  messages.push(...(await collect(flash({ messages }))));
  const joined = [
    { type: "google_search_call", id: "call_s", signature: "sig-search", search_type: "web_search", arguments: { queries: ["premio cervantes"] } },
    { type: "google_search_result", call_id: "call_s", signature: "sig-result", result: [{ search_suggestions: "<a>" }, { search_suggestions: "<b>" }] },
    { type: "code_execution_call", id: "call_c", signature: "", arguments: { language: "python", code: "print(113)" } },
    { type: "code_execution_result", call_id: "call_c", signature: "", result: "113\n", is_error: false },
    { type: "thought", signature: "sealed" },
  ];
  assert.deepEqual(
    messages[1]?.content.filter((part) => part.type === "native"),
    joined.map((value) => ({ type: "native", provider: "gemini", value })),
  );
  // None of them is a call for the caller to run.
  assert.deepEqual(pendingToolCalls(messages), []);
  messages.push(user(textPart("And the 31st?")));
  await collect(flash({ messages }));
  assert.deepEqual(sent[1].input.slice(1, 7), [
    ...joined,
    { type: "model_output", content: [{ type: "text", text: "113" }] },
  ]);
});

test("a call whose input never became JSON keeps the text the model wrote, and sends it back as it is; one that came with no pieces has the input it began with", async () => {
  const cut = [...calls(0, "call_1", "get_weather", '{"city":"Tor'), finish({ status: "incomplete" })];
  const [turn] = await collect(reading(events(...cut)));
  assert.ok(turn?.from === "model");
  assert.deepEqual(turn.content.at(-1), {
    type: "tool_call",
    id: "call_1",
    name: "get_weather",
    input: '{"city":"Tor',
  });
  assert.equal(turn.end, "length");
  // Google takes an object and refuses this. It is sent as it is, for Google to say so.
  assert.equal(asked({ messages: [...hi, turn] }).input[1].arguments, '{"city":"Tor');
  // A call with no input at all is sent as an empty object.
  assert.deepEqual(
    asked({ messages: [...hi, { from: "model", content: [call("a", { input: undefined })] }] }).input[1].arguments,
    {},
  );
  const whole = step(0, { type: "function_call", id: "call_2", name: "now", arguments: { zone: "UTC" } });
  const [came] = await collect(reading(events(...whole, finish({ status: "requires_action" }))));
  assert.deepEqual(came?.content.at(-1), { type: "tool_call", id: "call_2", name: "now", input: { zone: "UTC" } });
});

test("reasoning, tool input and sources are never sent: with them in a history or taken out, the request is the same", async () => {
  const flash = flashWith(client([], thinksThenCalls));
  const messages: GeminiMessage[] = [...hi];
  messages.push(...(await collect(flash({ messages, tools: [weather] }))));
  const shown = [
    ...messages.slice(0, 1),
    {
      ...messages[1]!,
      content: [
        ...messages[1]!.content,
        { type: "source", title: "x", url: "https://x.test" },
        { type: "tool_input", id: "call_9", name: "get_weather", text: '{"ci' },
      ],
    } as GeminiMessage,
  ];
  const without = shown.map((m) =>
    m.from === "model"
      ? ({ ...m, content: m.content.filter((part) => !["reasoning", "tool_input", "source"].includes(part.type)) } as GeminiMessage)
      : m,
  );
  assert.deepEqual(asked({ messages: shown }), asked({ messages: without }));
  // A model turn with nothing to send is no step at all, and Google takes that.
  assert.deepEqual(
    asked({ messages: [...hi, { from: "model", content: [{ type: "reasoning", text: "hm" }, textPart("")] }, ...hi] }).input.map(
      (sent: { type: string }) => sent.type,
    ),
    ["user_input", "user_input"],
  );
});

test("a thought's summary in several pieces is told as it comes, and kept in the thought piece by piece", async () => {
  const [turn] = await collect(reading(events(...thinks(0, "sealed", "**One**\n\nFirst.\n\n\n", "**Two**\n\nSecond.\n\n\n"), ...speaks(1, "23 and 12."), finish())),
  );
  assert.ok(turn?.from === "model");
  assert.deepEqual(turn.content, [
    { type: "reasoning", text: "**One**\n\nFirst.\n\n\n**Two**\n\nSecond.\n\n\n" },
    thought("sealed", {
      summary: [
        { type: "text", text: "**One**\n\nFirst.\n\n\n" },
        { type: "text", text: "**Two**\n\nSecond.\n\n\n" },
      ],
    }),
    { type: "text", text: "23 and 12." },
  ]);
  // A signature that comes in pieces is joined.
  const [split] = await collect(reading(events(...step(0, { type: "thought" }, { type: "thought_signature", signature: "sea" }, { type: "thought_signature", signature: "led" }), finish())),
  );
  assert.deepEqual(split?.content.at(-1), thought());
});

// ── The provider, whole ─────────────────────────────────────────────────────

test("the provider is its two halves put together: it asks what `params` makes, and yields what `read` reads", async () => {
  const sent: any[] = [];
  const request: GeminiRequest = { system: [textPart("Be brief.")], messages: hi, tools: [weather], settings: options };
  const whole: unknown[] = [];
  for await (const part of gemini(client(sent, thinksThenCalls))(request)) whole.push(part);
  assert.deepEqual(sent[0], JSON.parse(JSON.stringify(params(request))));
  const halves: unknown[] = [];
  for await (const part of read(await client([], thinksThenCalls).interactions.create(params(request)))) halves.push(part);
  assert.deepEqual(whole, halves);
  // `append` puts the parts together as it does for any provider.
  let reply: PortableMessage[] = [];
  for (const part of whole) reply = append(reply as never, part as never) as PortableMessage[];
  assert.equal(reply.length, 1);
});

test("the provider sends nothing until its stream is first read", async () => {
  const sent: any[] = [];
  const stream = flashWith(client(sent, says("hi")))({ messages: hi });
  await Promise.resolve();
  assert.equal(sent.length, 0);
  await collect(stream);
  assert.equal(sent.length, 1);
});

test("Google's client is taken as it is, for the Gemini API and for Vertex AI, and so is a client of your own with the one call", async () => {
  // The SDK's own client is a client, as it is. Neither is asked anything here.
  const withKey: GeminiClient = new GoogleGenAI({ apiKey: "test" });
  const onVertex = (): GeminiClient => new GoogleGenAI({ vertexai: true, project: "p", location: "global" });
  assert.equal(typeof withKey.interactions.create, "function");
  assert.equal(typeof onVertex, "function");
  const asked_: unknown[] = [];
  const mine: GeminiClient = {
    interactions: {
      create: async (body) => {
        asked_.push("model" in body ? body.model : undefined);
        return events(...speaks(0, "Lima"), finish());
      },
    },
  };
  assert.equal(await text(flashWith(mine)({ messages: hi })), "Lima");
  assert.deepEqual(asked_, ["gemini-3.8-flash"]);
});

test("under another name the provider is the same but for the name: in what it yields, and in what it reads", async () => {
  const other = named("other");
  const drawn = [
    ...thinks(0),
    ...step(1, { type: "model_output" }, { type: "text", text: "Lima." }, { type: "text_annotation_delta", annotations: [{ type: "url_citation", url: "https://a.test", start_index: 0, end_index: 4 }] }, { type: "image", mime_type: "image/png", data: "aGk=" }),
    finish(),
  ];
  const [turn] = await collect(readingAs(other)(events(...drawn)));
  assert.ok(turn?.from === "model");
  // Its native parts, and every `details`, are under its name.
  assert.deepEqual(turn.content, [
    { type: "reasoning", text: "" },
    { type: "native", provider: "other", value: { type: "thought", signature: "sealed" } },
    { type: "text", text: "Lima." },
    { type: "source", span: 4, inset: 1, url: "https://a.test", details: { other: { type: "url_citation", url: "https://a.test", start_index: 0, end_index: 4 } } },
    { type: "file", mediaType: "image/png", data: "aGk=", details: { other: { type: "image" } } },
  ]);
  assert.deepEqual(turn.details, { other: interaction() });
  // It reads the entry under its name, and no other.
  const picture = {
    type: "file",
    mediaType: "image/png",
    data: "aGk=",
    settings: { other: { resolution: "low" }, gemini: { resolution: "high" } },
  } as const;
  const tool = { ...weather, settings: { other: { defer_loading: true }, gemini: { defer_loading: false } } };
  const result = {
    ...toolResult(call("a"), [textPart("19°C")]),
    settings: { other: { name: "get_weather" }, gemini: { name: "wrong" } },
  };
  const sent = JSON.parse(
    JSON.stringify(
      other.params({
        messages: [user(picture), { from: "tool", content: [result] }],
        tools: [tool],
        settings: options,
      }),
    ),
  );
  assert.equal(sent.input[0].content[0].resolution, "low");
  assert.equal(sent.input[1].name, "get_weather");
  assert.equal(sent.tools[0].defer_loading, true);
  // An error says whose it is.
  await assert.rejects(
    collect(other.provider(client([], says("hi")))({ messages: hi } as never)),
    /^Error: other: a request needs this provider's settings/,
  );
  // Under Google's own name, `named` gives what the package exports.
  const [same] = await collect(readingAs(named("gemini"))(events(...drawn)));
  const [own] = await collect(reading(events(...drawn)));
  assert.deepEqual(same, own);
  // A name the compiler cannot see takes any history.
  const any = named(String("some-name"));
  const portable: PortableMessage[] = [...hi, turn];
  assert.equal(any.params({ messages: portable, settings: options }).stream, true);
});

test("under a name that every object inherits something under, only an entry of the object's own is read", () => {
  const odd = named("__proto__");
  const picture = { type: "file", mediaType: "image/png", data: "aGk=", settings: { gemini: { resolution: "high" } } } as const;
  const sent = JSON.parse(JSON.stringify(odd.params({ messages: [user(picture)], tools: [weather], settings: options })));
  assert.deepEqual(sent.input[0].content[0], { type: "image", mime_type: "image/png", data: "aGk=" });
  assert.deepEqual(Object.keys(sent.tools[0]).sort(), ["description", "name", "parameters", "type"]);
});

// Collected turns keep GeminiEnd's `details` type directly (#143).
export const collectedTurnDetails = async (sdk: Parameters<typeof gemini>[0]) => {
  const [turn] = await collect(
    gemini(sdk)({ messages: [user(textPart("hi"))], settings: options }),
  );
  if (turn?.from === "model") {
    const status: string | undefined = turn.details?.gemini?.status;
    const totalTokens: number | undefined = turn.details?.gemini?.usage?.total_tokens;
    // @ts-expect-error wrong vendor namespace is unknown
    turn.details?.anthropic?.usage;
    void [status, totalTokens];
  }
};
