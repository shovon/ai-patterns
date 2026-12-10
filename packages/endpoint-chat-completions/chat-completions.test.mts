import { test } from "node:test";
import assert from "node:assert/strict";
import OpenAI from "openai";
import {
  collect,
  pendingToolCalls,
  textPart,
  toolResult,
  user,
  type End,
  type Part,
  type ReasoningPart,
  type ToolCall,
  type ToolInputPart,
  type ToolSpec,
} from "@ai-patterns/conversation";
import { agent, tool } from "@ai-patterns/agent";
import {
  named as chatCompletionsNamed,
  type ChatCompletionsMessage,
} from "@ai-patterns/provider-chat-completions";
import {
  ChatCompletionsEndpointError,
  chatCompletionsEndpoint,
  decode,
  encodeChunks,
  encodeCompletion,
  sse,
  type ChatCompletionChunk,
  type ChatCompletionsEndpointRequest,
} from "./chat-completions.ts";

// ── Test helpers ────────────────────────────────────────────────────────────

async function* chunksOf<T>(items: readonly T[]): AsyncIterable<T> {
  for (const item of items) yield item;
}

const collectChunks = async (
  stream: AsyncIterable<ChatCompletionChunk>,
): Promise<ChatCompletionChunk[]> => {
  const out: ChatCompletionChunk[] = [];
  for await (const chunk of stream) out.push(chunk);
  return out;
};

const parseSseLines = (raw: string): string[] =>
  raw
    .trim()
    .split("\n\n")
    .filter((block) => block.trim() !== "")
    .map((block) => {
      assert.ok(block.startsWith("data: "), `unexpected SSE frame: ${block}`);
      return block.slice("data: ".length);
    });

const postJson = (
  body: unknown,
  headers: Record<string, string> = {},
  signal?: AbortSignal,
): Request =>
  new Request("https://example.test/v1/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
    signal,
  });

const fixedId = () => "chatcmpl-fixed1";
const fixedReqId = () => "req_fixed_1";
const fixedNow = () => 1765380000;

// ── Inbound decode() tests ──────────────────────────────────────────────────

test("decode: system/developer messages, user images/files, assistant tool calls, and grouped tool messages", () => {
  const decoded = decode({
    model: "gpt-5",
    temperature: 0.4,
    stream: true,
    stream_options: { include_usage: true },
    messages: [
      { role: "system", content: "Be concise." },
      {
        role: "user",
        content: [
          { type: "text", text: "Check this." },
          {
            type: "image_url",
            image_url: { url: "data:image/png;base64,aW1n", detail: "low" },
          },
          {
            type: "file",
            file: {
              file_data: "data:application/pdf;base64,cGRm",
              filename: "doc.pdf",
            },
          },
        ],
      },
      {
        role: "assistant",
        content: null,
        tool_calls: [
          {
            id: "call_1",
            type: "function",
            function: { name: "a", arguments: '{"x":1}' },
          },
          {
            id: "call_2",
            type: "function",
            function: { name: "b", arguments: "{}" },
          },
        ],
      },
      { role: "tool", tool_call_id: "call_1", content: "res 1" },
      { role: "tool", tool_call_id: "call_2", content: "res 2" },
    ],
  });

  assert.equal(decoded.stream, true);
  assert.equal(decoded.includeUsage, true);
  assert.deepEqual(decoded.request.system, [textPart("Be concise.")]);
  assert.equal(decoded.request.messages.length, 3);
  assert.deepEqual(decoded.request.messages[0], {
    from: "user",
    content: [
      textPart("Check this."),
      {
        type: "file",
        mediaType: "image/png",
        data: "aW1n",
        settings: { "chat-completions": { detail: "low" } },
      },
      {
        type: "file",
        mediaType: "application/pdf",
        data: "cGRm",
        settings: { "chat-completions": { filename: "doc.pdf" } },
      },
    ],
  });
  assert.deepEqual(decoded.request.messages[1], {
    from: "model",
    content: [
      { type: "tool_call", id: "call_1", name: "a", input: { x: 1 } },
      { type: "tool_call", id: "call_2", name: "b", input: {} },
    ],
  });
  assert.deepEqual(decoded.request.messages[2], {
    from: "tool",
    content: [
      { type: "tool_result", id: "call_1", content: [textPart("res 1")] },
      { type: "tool_result", id: "call_2", content: [textPart("res 2")] },
    ],
  });
});

test("decode: function tools and response_format json_schema map to tools and shape", () => {
  const schema = {
    type: "object",
    properties: { ok: { type: "boolean" } },
    required: ["ok"],
    additionalProperties: false,
  };
  const decoded = decode({
    model: "gpt-5",
    messages: [{ role: "user", content: "Hi" }],
    tools: [
      {
        type: "function",
        function: {
          name: "ping",
          description: "Ping service",
          parameters: { type: "object", properties: {} },
          strict: true,
        },
      },
    ],
    response_format: {
      type: "json_schema",
      json_schema: {
        name: "status_check",
        strict: true,
        schema,
      },
    },
  });

  assert.deepEqual(decoded.request.tools, [
    {
      name: "ping",
      description: "Ping service",
      schema: { type: "object", properties: {} },
      settings: { "chat-completions": { strict: true } },
    },
  ]);
  assert.deepEqual(decoded.request.shape, {
    schema,
    settings: { "chat-completions": { name: "status_check", strict: true } },
  });
});

test("decode: rejects malformed bodies and n > 1 with 400 invalid_request_error", () => {
  const cases: unknown[] = [
    null,
    {},
    { model: "m", messages: [] },
    { model: "m", messages: [{ role: "system", content: "only system" }] },
    { model: "m", n: 2, messages: [{ role: "user", content: "hi" }] },
    { model: "m", stream: "yes", messages: [{ role: "user", content: "hi" }] },
  ];
  for (const bad of cases) {
    assert.throws(
      () => decode(bad),
      (err: unknown) =>
        err instanceof ChatCompletionsEndpointError &&
        err.status === 400 &&
        err.errorType === "invalid_request_error",
    );
  }
});

// ── Outbound encodeCompletion() tests ───────────────────────────────────────

test("encodeCompletion: maps text, reasoning_content, usage, and finish_reason", async () => {
  const completion = await encodeCompletion(
    chunksOf<Part | End>([
      { type: "reasoning", text: "Thinking." } as ReasoningPart,
      textPart("Hello, "),
      textPart("world!"),
      {
        type: "end",
        reason: "stop",
        id: "chatcmpl-from-provider",
        model: "gpt-5",
        usage: { input: 80, output: 20, cacheRead: 30, cacheWrite: 5, reasoning: 6 },
      },
    ]),
    { created: fixedNow },
  );

  assert.deepEqual(completion, {
    id: "chatcmpl-from-provider",
    object: "chat.completion",
    created: fixedNow(),
    model: "gpt-5",
    choices: [
      {
        index: 0,
        message: {
          role: "assistant",
          content: "Hello, world!",
          refusal: null,
          reasoning_content: "Thinking.",
        },
        logprobs: null,
        finish_reason: "stop",
      },
    ],
    usage: {
      prompt_tokens: 80,
      completion_tokens: 20,
      total_tokens: 100,
      prompt_tokens_details: { cached_tokens: 30, cache_write_tokens: 5 },
      completion_tokens_details: { reasoning_tokens: 6 },
    },
  });
});

test("encodeCompletion: maps tool_calls, length, and refusal finish reasons", async () => {
  const toolComp = await encodeCompletion(
    chunksOf<Part | End>([
      { type: "tool_call", id: "call_1", name: "fn", input: { a: 1 } } as ToolCall,
      { type: "end", reason: "stop" },
    ]),
    { id: fixedId, created: fixedNow, model: "m" },
  );
  assert.equal(toolComp.choices[0].finish_reason, "tool_calls");
  assert.equal(toolComp.choices[0].message.content, null);
  assert.deepEqual(toolComp.choices[0].message.tool_calls, [
    {
      id: "call_1",
      type: "function",
      function: { name: "fn", arguments: '{"a":1}' },
    },
  ]);

  const lenComp = await encodeCompletion(
    chunksOf<Part | End>([textPart("cut"), { type: "end", reason: "length" }]),
    { id: fixedId, created: fixedNow, model: "m" },
  );
  assert.equal(lenComp.choices[0].finish_reason, "length");

  const refComp = await encodeCompletion(
    chunksOf<Part | End>([
      textPart("Cannot comply."),
      { type: "end", reason: "refusal" },
    ]),
    { id: fixedId, created: fixedNow, model: "m" },
  );
  assert.equal(refComp.choices[0].message.content, null);
  assert.equal(refComp.choices[0].message.refusal, "Cannot comply.");
  assert.equal(refComp.choices[0].finish_reason, "stop");

  const emptyRefComp = await encodeCompletion(
    chunksOf<Part | End>([{ type: "end", reason: "refusal" }]),
    { id: fixedId, created: fixedNow, model: "m" },
  );
  assert.equal(emptyRefComp.choices[0].finish_reason, "content_filter");
});

// ── Outbound encodeChunks() & sse() tests ───────────────────────────────────

test("encodeChunks + sse: streams text, tool_input/tool_call, finish_reason, usage, and [DONE]", async () => {
  const chunks = await collectChunks(
    encodeChunks(
      chunksOf<Part | End>([
        textPart("Hi"),
        { type: "tool_input", id: "call_1", name: "add", text: '{"a":' } as ToolInputPart,
        { type: "tool_input", id: "call_1", name: "add", text: "1}" } as ToolInputPart,
        { type: "tool_call", id: "call_1", name: "add", input: { a: 1 } } as ToolCall,
        { type: "end", reason: "stop", usage: { input: 15, output: 5 } },
      ]),
      { id: fixedId, created: fixedNow, model: "gpt-5" },
    ),
  );

  assert.equal(chunks[0]?.choices[0]?.delta.role, "assistant");
  assert.equal(chunks[0]?.choices[0]?.delta.content, "Hi");
  assert.equal(chunks.at(-2)?.choices[0]?.finish_reason, "tool_calls");
  assert.deepEqual(chunks.at(-1)?.choices, []);
  assert.equal(chunks.at(-1)?.usage?.prompt_tokens, 15);
  assert.equal(chunks.at(-1)?.usage?.completion_tokens, 5);

  const raw = await new Response(sse(chunksOf(chunks))).text();
  const frames = parseSseLines(raw);
  assert.equal(frames.at(-1), "[DONE]");
  assert.equal(frames.length, chunks.length + 1);
});

test("sse: encodes mid-stream error as OpenAI JSON error frame", async () => {
  async function* failing(): AsyncIterable<ChatCompletionChunk> {
    yield {
      id: "chatcmpl-1",
      object: "chat.completion.chunk",
      created: fixedNow(),
      model: "m",
      choices: [{ index: 0, delta: { role: "assistant", content: "ok" }, logprobs: null, finish_reason: null }],
    };
    throw new Error("stream exploded");
  }

  const frames = parseSseLines(await new Response(sse(failing())).text());
  assert.equal(frames.length, 2);
  assert.deepEqual(JSON.parse(frames[1]!), {
    error: {
      message: "stream exploded",
      type: "server_error",
      param: null,
      code: null,
    },
  });
});

// ── Web Fetch handler chatCompletionsEndpoint() tests ───────────────────────

test("chatCompletionsEndpoint: 405 on GET, 400 on bad JSON, 429 on immediate error, and SSE cancellation", async () => {
  const endpoint = chatCompletionsEndpoint(
    async function* () {
      yield { type: "end", reason: "stop" };
    },
    { requestId: fixedReqId },
  );

  const getRes = await endpoint(
    new Request("https://example.test/v1/chat/completions", { method: "GET" }),
  );
  assert.equal(getRes.status, 405);
  assert.equal(getRes.headers.get("allow"), "POST");
  assert.equal(getRes.headers.get("x-request-id"), "req_fixed_1");

  const badJson = await endpoint(
    new Request("https://example.test/v1/chat/completions", {
      method: "POST",
      body: "{bad",
    }),
  );
  assert.equal(badJson.status, 400);

  const rateLimited = chatCompletionsEndpoint(async function* () {
    throw Object.assign(new Error("Too fast"), { status: 429 });
    yield { type: "end", reason: "stop" };
  });
  const res429 = await rateLimited(
    postJson({ model: "gpt-5", stream: true, messages: [{ role: "user", content: "hi" }] }),
  );
  assert.equal(res429.status, 429);

  let aborted = false;
  const cancellable = chatCompletionsEndpoint(async function* (req) {
    req.signal?.addEventListener("abort", () => {
      aborted = true;
    });
    yield textPart("first");
    await new Promise<void>((resolve) => {
      req.signal?.addEventListener("abort", () => resolve(), { once: true });
    });
    yield { type: "end", reason: "stop" };
  });
  const streamRes = await cancellable(
    postJson({ model: "gpt-5", stream: true, messages: [{ role: "user", content: "hi" }] }),
  );
  const reader = streamRes.body!.getReader();
  await reader.read();
  await reader.cancel();
  assert.equal(aborted, true);
});

// ── End-to-end tests with real `openai` SDK, `@ai-patterns/provider-chat-completions`, & `@ai-patterns/agent` ──

test("real openai SDK: chat.completions.create (non-streaming) and chat.completions.stream (streaming)", async () => {
  const endpoint = chatCompletionsEndpoint(
    async function* (req) {
      assert.equal(req.system?.[0]?.text, "You are concise.");
      yield { type: "reasoning", text: "Brief thought." } as ReasoningPart;
      yield textPart("Hello ");
      yield textPart("Chat Completions!");
      yield {
        type: "end",
        reason: "stop",
        id: "chatcmpl-sdk-1",
        model: "gpt-5",
        usage: { input: 24, output: 8, cacheRead: 4 },
      };
    },
    { id: () => "chatcmpl-sdk-1", created: fixedNow, requestId: fixedReqId },
  );

  const client = new OpenAI({
    apiKey: "test-key",
    maxRetries: 0,
    fetch: (input, init) => endpoint(new Request(input, init)),
  });

  // Non-streaming
  const created = await client.chat.completions.create({
    model: "gpt-5",
    messages: [
      { role: "system", content: "You are concise." },
      { role: "user", content: "Say hi" },
    ],
  });
  assert.equal(created.id, "chatcmpl-sdk-1");
  assert.equal(created.choices[0]?.message.content, "Hello Chat Completions!");
  assert.equal(created.choices[0]?.finish_reason, "stop");
  assert.equal(created.usage?.prompt_tokens, 24);
  assert.equal(created.usage?.completion_tokens, 8);

  // Streaming
  const stream = client.chat.completions.stream({
    model: "gpt-5",
    stream_options: { include_usage: true },
    messages: [
      { role: "system", content: "You are concise." },
      { role: "user", content: "Say hi" },
    ],
  });
  const deltas: string[] = [];
  stream.on("content", (delta) => deltas.push(delta));
  const final = await stream.finalChatCompletion();

  assert.deepEqual(deltas, ["Hello ", "Chat Completions!"]);
  assert.equal(final.choices[0]?.message.content, "Hello Chat Completions!");
  assert.equal(final.choices[0]?.finish_reason, "stop");
  assert.equal(final.usage?.prompt_tokens, 24);
  assert.equal(final.usage?.completion_tokens, 8);
});

test("round-trip: @ai-patterns/provider-chat-completions -> @ai-patterns/endpoint-chat-completions -> backend provider", async () => {
  const weatherTool = {
    name: "weather",
    description: "Get weather",
    schema: {
      type: "object",
      properties: { city: { type: "string" } },
      required: ["city"],
      additionalProperties: false,
    },
  } as const satisfies ToolSpec;

  const backend = async function* (
    req: ChatCompletionsEndpointRequest,
  ): AsyncIterable<Part | End> {
    const last = req.messages.at(-1);
    if (last?.from === "user") {
      assert.equal(req.tools?.[0]?.name, "weather");
      yield { type: "tool_input", id: "call_w1", name: "weather", text: '{"city":"Edmonton"}' } as ToolInputPart;
      yield { type: "tool_call", id: "call_w1", name: "weather", input: { city: "Edmonton" } } as ToolCall;
      yield { type: "end", reason: "stop", usage: { input: 22, output: 6 } };
      return;
    }
    if (last?.from === "tool") {
      assert.ok(req.shape, "expected shape to survive round-trip");
      const first = last.content[0]?.content[0];
      assert.ok(first && first.type === "text");
      yield textPart(JSON.stringify({ weather: first.text }));
      yield { type: "end", reason: "stop", usage: { input: 44, output: 10 } };
    }
  };

  const endpoint = chatCompletionsEndpoint(backend);
  const client = new OpenAI({
    apiKey: "test-key",
    maxRetries: 0,
    fetch: (input, init) => endpoint(new Request(input, init)),
  });
  const remote = chatCompletionsNamed("local").provider(client);

  const messages: ChatCompletionsMessage<"local">[] = [
    user(textPart("Weather in Edmonton?")),
  ];
  const shape = {
    schema: {
      type: "object",
      properties: { weather: { type: "string" } },
      required: ["weather"],
      additionalProperties: false,
    },
    settings: { local: { name: "weather_out", strict: true } },
  };
  const settings = {
    model: "gpt-5",
    stream_options: { include_usage: true },
  };

  messages.push(
    ...(await collect(remote({ messages, tools: [weatherTool], shape, settings }))),
  );
  const calls = pendingToolCalls(messages);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.name, "weather");
  assert.deepEqual(calls[0]!.input, { city: "Edmonton" });

  messages.push({
    from: "tool",
    content: [toolResult(calls[0]!, [textPart("Clear -5C")])],
  });
  messages.push(
    ...(await collect(remote({ messages, tools: [weatherTool], shape, settings }))),
  );
  const finalTurn = messages.at(-1);
  assert.ok(finalTurn && finalTurn.from === "model");
  assert.equal(finalTurn.end, "stop");
  assert.deepEqual(finalTurn.content, [
    textPart(JSON.stringify({ weather: "Clear -5C" })),
  ]);
  assert.equal(finalTurn.usage?.input, 44);
  assert.equal(finalTurn.usage?.output, 10);
});

test("real openai SDK talking to a multi-turn @ai-patterns/agent via turns: 'final'", async () => {
  const clockTool = tool(
    {
      name: "clock",
      description: "Current time",
      schema: { type: "object", properties: {} },
    },
    async () => [textPart("2026-12-10T18:30:00Z")],
  );

  const fakeModel = async function* (
    req: ChatCompletionsEndpointRequest,
  ): AsyncIterable<Part | End> {
    const last = req.messages.at(-1);
    if (last?.from === "user") {
      yield { type: "tool_call", id: "call_clock", name: "clock", input: {} } as ToolCall;
      yield { type: "end", reason: "stop", usage: { input: 15, output: 4 } };
      return;
    }
    const timePart = last?.from === "tool" ? last.content[0]?.content[0] : undefined;
    const now = timePart?.type === "text" ? timePart.text : "unknown";
    yield textPart(`Time is ${now}`);
    yield { type: "end", reason: "stop", usage: { input: 35, output: 7 } };
  };

  const clockAgent = agent(fakeModel, [textPart("Use clock.")], [clockTool]);
  const endpoint = chatCompletionsEndpoint(clockAgent, { turns: "final" });

  const client = new OpenAI({
    apiKey: "test-key",
    maxRetries: 0,
    fetch: (input, init) => endpoint(new Request(input, init)),
  });

  const streamed = await client.chat.completions
    .stream({
      model: "clock-agent",
      stream_options: { include_usage: true },
      messages: [{ role: "user", content: "What time is it?" }],
    })
    .finalChatCompletion();
  assert.equal(streamed.choices[0]?.message.content, "Time is 2026-12-10T18:30:00Z");
  assert.equal(streamed.choices[0]?.finish_reason, "stop");
  assert.equal(streamed.usage?.prompt_tokens, 50);
  assert.equal(streamed.usage?.completion_tokens, 11);

  const created = await client.chat.completions.create({
    model: "clock-agent",
    messages: [{ role: "user", content: "What time is it?" }],
  });
  assert.equal(created.choices[0]?.message.content, "Time is 2026-12-10T18:30:00Z");
  assert.equal(created.usage?.prompt_tokens, 50);
  assert.equal(created.usage?.completion_tokens, 11);
});

test("real openai SDK: surfaces HTTP 429 as RateLimitError", async () => {
  const endpoint = chatCompletionsEndpoint(async function* () {
    throw Object.assign(new Error("Rate limit exceeded"), { status: 429 });
    yield { type: "end", reason: "stop" };
  });

  const client = new OpenAI({
    apiKey: "test-key",
    maxRetries: 0,
    fetch: (input, init) => endpoint(new Request(input, init)),
  });

  await assert.rejects(
    () =>
      client.chat.completions.create({
        model: "gpt-5",
        messages: [{ role: "user", content: "hi" }],
      }),
    (err: unknown) => err instanceof OpenAI.RateLimitError,
  );
});
