import assert from "node:assert/strict";
import test from "node:test";
import type { Cohere } from "cohere-ai";
import {
  collect,
  file,
  isNative,
  isReasoning,
  isSource,
  isText,
  pendingToolCalls,
  supported,
  text,
  textPart,
  toolResult,
  user,
  type NativePart,
  type PortableMessage,
  type ReasoningPart,
  type ToolCall,
  type ToolSpec,
} from "@ai-patterns/conversation";
import {
  cleaned,
  cohere,
  named,
  notRun,
  params,
  read,
  type CohereBody,
  type CohereClient,
  type CohereEvent,
  type CohereMessage,
  type CohereSettings,
} from "./cohere.ts";

const eventsOf = (...events: CohereEvent[]): AsyncIterable<CohereEvent> => ({
  async *[Symbol.asyncIterator]() {
    for (const event of events) yield event;
  },
});

const fakeClient = (
  events: CohereEvent[],
  capture?: { body?: CohereBody; signal?: AbortSignal },
): CohereClient => ({
  chatStream(body, opts) {
    if (capture) {
      capture.body = body;
      capture.signal = opts?.abortSignal;
    }
    return eventsOf(...events);
  },
});

const MODEL = "command-a-plus-05-2026";

const weatherTool = {
  name: "get_weather",
  description: "Look up current weather.",
  schema: {
    type: "object",
    properties: { city: { type: "string" } },
    required: ["city"],
  },
} as const satisfies ToolSpec;

test("params() serializes system, user text + images, model turns, tool results, tools, documents, and shape", () => {
  const pngBytes = new Uint8Array([137, 80, 78, 71]);
  const call: ToolCall = {
    type: "tool_call",
    id: "get_weather_1234567890ab",
    name: "get_weather",
    input: { city: "Zurich" },
  };
  const body = params({
    system: [textPart("Be "), textPart("concise.")],
    messages: [
      user(textPart("Check this"), {
        ...file("image/png", pngBytes),
        settings: { cohere: { detail: "low" } },
      }),
      {
        from: "model",
        content: [
          { type: "reasoning", text: "display only" },
          { type: "native", provider: "cohere", value: { type: "thinking", thinking: "Step 1." } },
          { type: "native", provider: "anthropic", value: { type: "thinking", thinking: "ignored" } },
          textPart("Calling tool."),
          { type: "source", span: 5, title: "ignored" },
          call,
        ],
        end: "stop",
      },
      {
        from: "tool",
        content: [toolResult(call, [textPart('{"temp_c":4}')])],
      },
    ],
    tools: [weatherTool],
    shape: {
      schema: {
        type: "object",
        properties: { summary: { type: "string" } },
        required: ["summary"],
      },
    },
    settings: {
      model: MODEL,
      documents: [{ id: "doc-1", data: { title: "Guide", snippet: "Opens at 07:30." } }],
      thinking: { type: "enabled", tokenBudget: 256 },
    },
  });

  assert.equal(body.model, MODEL);
  assert.deepEqual(body.documents, [
    { id: "doc-1", data: { title: "Guide", snippet: "Opens at 07:30." } },
  ]);
  assert.deepEqual(body.thinking, { type: "enabled", tokenBudget: 256 });
  assert.deepEqual(body.responseFormat, {
    type: "json_object",
    jsonSchema: {
      type: "object",
      properties: { summary: { type: "string" } },
      required: ["summary"],
    },
  });
  assert.deepEqual(body.tools, [
    {
      type: "function",
      function: {
        name: "get_weather",
        description: "Look up current weather.",
        parameters: {
          type: "object",
          properties: { city: { type: "string" } },
          required: ["city"],
        },
      },
    },
  ]);
  assert.deepEqual(body.messages, [
    { role: "system", content: "Be concise." },
    {
      role: "user",
      content: [
        { type: "text", text: "Check this" },
        {
          type: "image_url",
          imageUrl: { url: "data:image/png;base64,iVBORw==", detail: "low" },
        },
      ],
    },
    {
      role: "assistant",
      content: [
        { type: "thinking", thinking: "Step 1." },
        { type: "text", text: "Calling tool." },
      ],
      toolCalls: [
        {
          id: "get_weather_1234567890ab",
          type: "function",
          function: { name: "get_weather", arguments: '{"city":"Zurich"}' },
        },
      ],
    },
    {
      role: "tool",
      toolCallId: "get_weather_1234567890ab",
      content: '{"temp_c":4}',
    },
  ]);
});

test("params() supports images inside tool results and rejects non-image files or missing settings", () => {
  const call: ToolCall = { type: "tool_call", id: "shot_1", name: "shot", input: {} };
  const body = params({
    messages: [
      user(textPart("Take a screenshot.")),
      { from: "model", content: [call], end: "stop" },
      {
        from: "tool",
        content: [
          toolResult(call, [
            textPart("Captured:"),
            file("image/png", new Uint8Array([1, 2, 3])),
          ]),
        ],
      },
    ],
    settings: { model: MODEL },
  });

  assert.deepEqual(body.messages[2], {
    role: "tool",
    toolCallId: "shot_1",
    content: [
      { type: "text", text: "Captured:" },
      { type: "image_url", image_url: { url: "data:image/png;base64,AQID" } },
    ],
  });

  assert.throws(
    () =>
      params({
        messages: [user(file("application/pdf", new Uint8Array([37, 80, 68, 70])))],
        settings: { model: MODEL },
      }),
    /unsupported file mediaType "application\/pdf"/,
  );

  assert.throws(
    () =>
      params({
        messages: [user(textPart("hi"))],
        settings: undefined as unknown as CohereSettings,
      }),
    /request\.settings is required/,
  );
});

test("read() translates thinking, text, inline document citations (code points + trailing inset), and usage", async () => {
  const docSource: Cohere.Source.Document = {
    type: "document",
    id: "doc-alpine",
    document: {
      id: "doc-alpine",
      title: "Rocket Café 🚀 Menu",
      url: "https://example.com/rocket",
      snippet: "Opens at 07:30 daily.",
    },
  };
  const secondDocSource: Cohere.Source.Document = {
    type: "document",
    id: "doc-jura",
    document: {
      id: "doc-jura",
      title: "Jura Roasters",
    },
  };

  // Text has non-BMP emoji 🚀 (1 code point, 2 UTF-16 units) and a trailing comma
  // streamed BEFORE citation-start, matching Cohere v2 live behavior from #61.
  // Code points: "Rocket Café 🚀 opens at 07:30 daily," -> len=36 UTF-16, cp=35.
  // "07:30 daily" is code points [23..34] -> UTF-16 [24..35], inset=1.
  const events: CohereEvent[] = [
    { type: "message-start", id: "msg-cohere-1" },
    { type: "content-start", index: 0, delta: { message: { content: { type: "thinking", thinking: "" } } } },
    { type: "content-delta", index: 0, delta: { message: { content: { thinking: "Checking " } } } },
    { type: "content-delta", index: 0, delta: { message: { content: { thinking: "docs." } } } },
    { type: "content-end", index: 0 },
    { type: "content-start", index: 1, delta: { message: { content: { type: "text", text: "" } } } },
    { type: "content-delta", index: 1, delta: { message: { content: { text: "Rocket Café 🚀 opens at " } } } },
    { type: "content-delta", index: 1, delta: { message: { content: { text: "07:30 daily" } } } },
    { type: "content-delta", index: 1, delta: { message: { content: { text: "," } } } },
    {
      type: "citation-start",
      index: 0,
      delta: {
        message: {
          citations: {
            contentIndex: 1,
            type: "TEXT_CONTENT",
            start: 23,
            end: 34,
            text: "07:30 daily",
            sources: [docSource, secondDocSource],
          },
        },
      },
    },
    { type: "citation-end", index: 0 },
    { type: "content-delta", index: 1, delta: { message: { content: { text: " serving espresso." } } } },
    { type: "content-end", index: 1 },
    {
      type: "message-end",
      delta: {
        finishReason: "COMPLETE",
        usage: {
          billedUnits: { inputTokens: 100, outputTokens: 50 },
          tokens: { inputTokens: 200, outputTokens: 80, reasoning_tokens: 20 } as Cohere.UsageTokens,
          cachedTokens: 160,
        },
      },
    },
  ];

  const [turn] = await collect(read(eventsOf(...events), MODEL));
  assert.ok(turn?.from === "model");
  assert.equal(turn.id, "msg-cohere-1");
  assert.equal(turn.model, MODEL);
  assert.equal(turn.end, "stop");
  assert.deepEqual(turn.usage, {
    input: 200,
    output: 80,
    cacheRead: 160,
    reasoning: 20,
  });
  assert.equal(turn.details?.cohere?.finishReason, "COMPLETE");

  // Reasoning + native thinking block + text + 2 consecutive sources + trailing text.
  const reasoning = turn.content.filter(isReasoning);
  const natives = turn.content.filter(isNative);
  const sources = turn.content.flatMap((p, idx) => (isSource(p) ? [{ part: p, idx }] : []));
  assert.equal(reasoning.length, 1);
  assert.equal(reasoning[0]!.text, "Checking docs.");
  assert.deepEqual(natives, [
    { type: "native", provider: "cohere", value: { type: "thinking", thinking: "Checking docs." } },
  ]);
  assert.equal(sources.length, 2);

  // Both sources share exact span=11, inset=1 -> supported() excludes trailing ","!
  assert.equal(sources[0]!.part.span, 11);
  assert.equal(sources[0]!.part.inset, 1);
  assert.equal(sources[0]!.part.title, "Rocket Café 🚀 Menu");
  assert.equal(sources[0]!.part.url, "https://example.com/rocket");
  assert.equal(sources[0]!.part.quote, "07:30 daily");
  assert.equal(supported(turn.content, sources[0]!.idx), "07:30 daily");

  assert.equal(sources[1]!.part.span, 11);
  assert.equal(sources[1]!.part.inset, 1);
  assert.equal(sources[1]!.part.title, "Jura Roasters");
  assert.equal(sources[1]!.part.url, undefined);
  assert.equal(supported(turn.content, sources[1]!.idx), "07:30 daily");

  // Full answer text preserved intact.
  const fullText = turn.content.filter(isText).map((p) => p.text).join("");
  assert.equal(fullText, "Rocket Café 🚀 opens at 07:30 daily, serving espresso.");
});

test("read() translates tool-plan-delta, streamed tool calls, and tool-result citations", async () => {
  const toolEvents: CohereEvent[] = [
    { type: "message-start", id: "msg-tool-1" },
    { type: "tool-plan-delta", delta: { message: { toolPlan: "I will check " } } },
    { type: "tool-plan-delta", delta: { message: { toolPlan: "Zurich weather." } } },
    {
      type: "tool-call-start",
      index: 0,
      delta: {
        message: {
          toolCalls: { id: "get_weather_abc123", type: "function", function: { name: "get_weather", arguments: "" } },
        },
      },
    },
    {
      type: "tool-call-delta",
      index: 0,
      delta: { message: { toolCalls: { function: { arguments: '{"city":' } } } },
    },
    {
      type: "tool-call-delta",
      index: 0,
      delta: { message: { toolCalls: { function: { arguments: '"Zurich"}' } } } },
    },
    { type: "tool-call-end", index: 0 },
    { type: "message-end", delta: { finishReason: "TOOL_CALL" } },
  ];

  const inputChunks: string[] = [];
  const [turn1] = await collect(
    (async function* () {
      for await (const chunk of read(eventsOf(...toolEvents), "command-a-03-2025")) {
        if (chunk.type === "tool_input") inputChunks.push(chunk.text);
        yield chunk;
      }
    })(),
  );
  assert.deepEqual(inputChunks, ["", '{"city":', '"Zurich"}']);
  assert.equal(turn1?.from, "model");
  assert.equal(turn1.end, "stop");
  assert.equal(turn1.content.filter(isReasoning)[0]?.text, "I will check Zurich weather.");
  // tool-plan-delta is display-only reasoning, never a native block (command-a-plus rejects toolPlan).
  assert.equal(turn1.content.filter(isNative).length, 0);
  const calls = pendingToolCalls([turn1]);
  assert.deepEqual(calls, [
    { type: "tool_call", id: "get_weather_abc123", name: "get_weather", input: { city: "Zurich" } },
  ]);

  // Turn 2 with tool-result citation
  const toolSource: Cohere.Source.Tool = {
    type: "tool",
    id: "get_weather_abc123:0",
    toolOutput: { city: "Zurich", temp_c: "4" },
  };
  const turn2Events: CohereEvent[] = [
    { type: "message-start", id: "msg-tool-2" },
    { type: "content-start", index: 0, delta: { message: { content: { type: "text", text: "" } } } },
    { type: "content-delta", index: 0, delta: { message: { content: { text: "It is 4°C." } } } },
    {
      type: "citation-start",
      index: 0,
      delta: {
        message: {
          citations: {
            contentIndex: 0,
            type: "TEXT_CONTENT",
            start: 6,
            end: 9,
            text: "4°C",
            sources: [toolSource],
          },
        },
      },
    },
    { type: "citation-end", index: 0 },
    { type: "content-end", index: 0 },
    { type: "message-end", delta: { finishReason: "COMPLETE" } },
  ];
  const [turn2] = await collect(read(eventsOf(...turn2Events), MODEL));
  assert.ok(turn2?.from === "model");
  const srcIdx = turn2.content.findIndex(isSource);
  assert.equal(supported(turn2.content, srcIdx), "4°C");
  const src = turn2.content[srcIdx]!;
  assert.ok(isSource(src));
  assert.equal(src.title, "get_weather_abc123:0");
  assert.deepEqual((src.details?.cohere as { source?: unknown })?.source, toolSource);
});

test("read() maps MAX_TOKENS to length, throws on ERROR finishReason and truncated streams", async () => {
  const [cut] = await collect(
    read(
      eventsOf(
        { type: "message-start", id: "m-cut" },
        { type: "content-start", index: 0, delta: { message: { content: { type: "text", text: "" } } } },
        { type: "content-delta", index: 0, delta: { message: { content: { text: "Partial" } } } },
        { type: "content-end", index: 0 },
        { type: "message-end", delta: { finishReason: "MAX_TOKENS" } },
      ),
    ),
  );
  assert.ok(cut?.from === "model");
  assert.equal(cut.end, "length");

  await assert.rejects(
    () =>
      collect(
        read(
          eventsOf(
            { type: "message-start", id: "m-err" },
            { type: "message-end", delta: { finishReason: "ERROR", error: "upstream failure" } },
          ),
        ),
      ),
    /cohere: upstream failure/,
  );

  await assert.rejects(
    () =>
      collect(
        read(
          eventsOf(
            { type: "message-start", id: "m-eof" },
            { type: "content-delta", index: 0, delta: { message: { content: { text: "cut off" } } } },
          ),
        ),
      ),
    /cohere: stream ended before message-end/,
  );
});

test("provider() is lazy, forwards AbortSignal, and supports custom namespaces via named()", async () => {
  const capture: { body?: CohereBody; signal?: AbortSignal } = {};
  const ac = new AbortController();
  const kit = named("cohere-eu");
  const model = kit.provider(
    fakeClient(
      [
        { type: "message-start", id: "eu-1" },
        { type: "content-start", index: 0, delta: { message: { content: { type: "text", text: "" } } } },
        { type: "content-delta", index: 0, delta: { message: { content: { text: "Hello!" } } } },
        { type: "content-end", index: 0 },
        { type: "message-end", delta: { finishReason: "COMPLETE" } },
      ],
      capture,
    ),
  );

  const stream = model({
    messages: [user(textPart("Hi"))],
    settings: { model: MODEL },
    signal: ac.signal,
  });
  // Lazy: nothing sent until iterated.
  assert.equal(capture.body, undefined);

  const [turn] = await collect(stream);
  const sentBody = capture.body as CohereBody | undefined;
  assert.ok(sentBody !== undefined);
  assert.equal(sentBody.model, MODEL);
  assert.equal(capture.signal, ac.signal);
  assert.ok(turn?.from === "model");
  assert.equal(turn.details?.["cohere-eu"]?.finishReason, "COMPLETE");

  // Default cohere() helper
  const reply = await text(
    cohere(
      fakeClient([
        { type: "content-delta", index: 0, delta: { message: { content: { text: "OK" } } } },
        { type: "message-end", delta: { finishReason: "COMPLETE" } },
      ]),
    )({ messages: [user(textPart("Ping"))], settings: { model: MODEL } }),
  );
  assert.equal(reply, "OK");
});

test("cleaned() answers unanswered tool_calls, strips foreign natives, drops empty model turns, and is idempotent", () => {
  const call: ToolCall = { type: "tool_call", id: "call_1", name: "lookup", input: {} };
  const raw: PortableMessage[] = [
    user(textPart("Start")),
    // Model turn with only foreign native + reasoning -> becomes empty and is dropped.
    {
      from: "model",
      content: [
        { type: "reasoning", text: "hmm" } satisfies ReasoningPart,
        { type: "native", provider: "anthropic", value: { type: "thinking", thinking: "secret", signature: "sig" } } satisfies NativePart,
      ],
      end: "stop",
    },
    // Model turn with own native + foreign native + unanswered tool call.
    {
      from: "model",
      content: [
        { type: "native", provider: "cohere", value: { type: "thinking", thinking: "keep me" } } satisfies NativePart,
        { type: "native", provider: "openai", value: { type: "reasoning" } } satisfies NativePart,
        call,
      ],
      end: "stop",
    },
    user(textPart("Continue")),
  ];

  const clean = cleaned(raw);
  assert.equal(clean.length, 4);
  assert.equal(clean[0]?.from, "user");
  assert.equal(clean[1]?.from, "model");
  assert.deepEqual(clean[1]?.content, [
    { type: "native", provider: "cohere", value: { type: "thinking", thinking: "keep me" } },
    call,
  ]);
  assert.equal(clean[2]?.from, "tool");
  assert.deepEqual(clean[2]?.content, [notRun(call)]);
  assert.equal(clean[3]?.from, "user");

  // Idempotent & reference-preserving when already clean.
  assert.equal(cleaned(clean), clean);

  // Scoped named().cleaned strips "cohere" natives and preserves its own.
  const custom = named("cohere-eu");
  const scoped: CohereMessage<"cohere-eu">[] = [
    user(textPart("Hi")),
    {
      from: "model",
      content: [
        { type: "native", provider: "cohere", value: { type: "thinking", thinking: "drop" } },
        { type: "native", provider: "cohere-eu", value: { type: "thinking", thinking: "keep" } },
        textPart("Done."),
      ],
      end: "stop",
    },
  ];
  const scopedClean = custom.cleaned(scoped);
  assert.deepEqual(scopedClean[1]?.content, [
    { type: "native", provider: "cohere-eu", value: { type: "thinking", thinking: "keep" } },
    textPart("Done."),
  ]);
});
