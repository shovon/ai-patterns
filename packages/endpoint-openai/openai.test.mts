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
  type FilePart,
  type NativePart,
  type Part,
  type ReasoningPart,
  type SourcePart,
  type ToolCall,
  type ToolInputPart,
  type ToolResult,
  type ToolSpec,
} from "@ai-patterns/conversation";
import { agentLoop, tool } from "@ai-patterns/agent-loop";
import { openai, type OpenAIMessage } from "@ai-patterns/provider-openai";
import {
  OpenAIEndpointError,
  decode,
  encodeEvents,
  encodeResponse,
  openaiEndpoint,
  sse,
  type OpenAIEndpointRequest,
  type OpenAIStreamEvent,
} from "./openai.ts";

// ── Test helpers ────────────────────────────────────────────────────────────

async function* chunksOf<T>(items: readonly T[]): AsyncIterable<T> {
  for (const item of items) yield item;
}

const collectEvents = async (
  stream: AsyncIterable<OpenAIStreamEvent>,
): Promise<OpenAIStreamEvent[]> => {
  const out: OpenAIStreamEvent[] = [];
  for await (const event of stream) out.push(event);
  return out;
};

const parseSseText = (
  raw: string,
): Array<{ event: string; data: OpenAIStreamEvent }> =>
  raw
    .trim()
    .split("\n\n")
    .filter((block) => block.trim() !== "")
    .map((block) => {
      const lines = block.split("\n");
      const eventLine = lines.find((line) => line.startsWith("event: "));
      const dataLine = lines.find((line) => line.startsWith("data: "));
      assert.ok(eventLine, `missing event line in SSE block:\n${block}`);
      assert.ok(dataLine, `missing data line in SSE block:\n${block}`);
      return {
        event: eventLine.slice("event: ".length),
        data: JSON.parse(dataLine.slice("data: ".length)) as OpenAIStreamEvent,
      };
    });

const postJson = (
  body: unknown,
  headers: Record<string, string> = {},
  signal?: AbortSignal,
): Request =>
  new Request("https://example.test/v1/responses", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
    signal,
  });

const fixedId = () => "resp_fixed_1";
const fixedReqId = () => "req_fixed_1";
const fixedNow = () => 1765380000;

// ── Inbound decode() tests ──────────────────────────────────────────────────

test("decode: string input, instructions, settings, and stream flag", () => {
  const decoded = decode({
    model: "gpt-5",
    instructions: "Be brief.",
    input: "Hello!",
    temperature: 0.3,
    max_output_tokens: 512,
    stream: true,
  });

  assert.equal(decoded.stream, true);
  assert.equal(decoded.model, "gpt-5");
  assert.deepEqual(decoded.request.system, [textPart("Be brief.")]);
  assert.deepEqual(decoded.request.messages, [user(textPart("Hello!"))]);
  assert.deepEqual(decoded.request.settings, {
    model: "gpt-5",
    temperature: 0.3,
    max_output_tokens: 512,
  });
  assert.equal("stream" in decoded.request.settings, false);
});

test("decode: array input with developer message, files, assistant items, and tool outputs", () => {
  const decoded = decode({
    model: "gpt-5",
    input: [
      { role: "developer", content: "Follow strict JSON." },
      {
        type: "message",
        role: "user",
        content: [
          { type: "input_text", text: "Inspect these." },
          {
            type: "input_image",
            image_url: "data:image/png;base64,aW1n",
            detail: "high",
          },
          {
            type: "input_file",
            file_data: "data:application/pdf;base64,cGRm",
            filename: "spec.pdf",
          },
        ],
      },
      {
        type: "reasoning",
        id: "rs_1",
        summary: [{ type: "summary_text", text: "Checking tool" }],
        encrypted_content: "enc_1",
      },
      {
        type: "function_call",
        id: "fc_1",
        call_id: "call_1",
        name: "weather",
        arguments: '{"city":"Calgary"}',
      },
      {
        type: "function_call_output",
        call_id: "call_1",
        output: "Sunny 20C",
      },
    ],
  });

  assert.deepEqual(decoded.request.system, [textPart("Follow strict JSON.")]);
  assert.equal(decoded.request.messages.length, 3);
  assert.deepEqual(decoded.request.messages[0], {
    from: "user",
    content: [
      textPart("Inspect these."),
      {
        type: "file",
        mediaType: "image/png",
        data: "aW1n",
        settings: { openai: { detail: "high" } },
      },
      {
        type: "file",
        mediaType: "application/pdf",
        data: "cGRm",
        settings: { openai: { filename: "spec.pdf" } },
      },
    ],
  });
  assert.deepEqual(decoded.request.messages[1], {
    from: "model",
    content: [
      {
        type: "native",
        provider: "openai",
        value: {
          type: "reasoning",
          id: "rs_1",
          summary: [{ type: "summary_text", text: "Checking tool" }],
          encrypted_content: "enc_1",
        },
      },
      {
        type: "tool_call",
        id: "call_1",
        name: "weather",
        input: { city: "Calgary" },
        details: { openai: { type: "function_call", id: "fc_1" } },
      },
    ],
  });
  assert.deepEqual(decoded.request.messages[2], {
    from: "tool",
    content: [
      {
        type: "tool_result",
        id: "call_1",
        content: [textPart("Sunny 20C")],
      },
    ],
  });
});

test("decode: separates function tools from OpenAI built-in tools and extracts text.format shape", () => {
  const schema = {
    type: "object",
    properties: { city: { type: "string" } },
    required: ["city"],
    additionalProperties: false,
  };
  const decoded = decode({
    model: "gpt-5",
    input: "Where?",
    tools: [
      { type: "web_search" },
      {
        type: "function",
        name: "lookup",
        description: "Look up city",
        parameters: { type: "object", properties: { q: { type: "string" } } },
        strict: true,
      },
    ],
    text: {
      verbosity: "low",
      format: {
        type: "json_schema",
        name: "city_answer",
        strict: true,
        schema,
      },
    },
  });

  assert.deepEqual(decoded.request.tools, [
    {
      name: "lookup",
      description: "Look up city",
      schema: { type: "object", properties: { q: { type: "string" } } },
      settings: { openai: { strict: true } },
    },
  ]);
  assert.deepEqual(decoded.request.settings.tools, [{ type: "web_search" }]);
  assert.deepEqual(decoded.request.shape, {
    schema,
    settings: { openai: { name: "city_answer", strict: true } },
  });
  assert.deepEqual(decoded.request.settings.text, { verbosity: "low" });
});

test("decode: rejects malformed bodies with 400 invalid_request_error", () => {
  const cases: unknown[] = [
    null,
    "nope",
    { input: "hi" },
    { model: "gpt-5" },
    { model: "gpt-5", input: [] },
    { model: "gpt-5", input: "hi", stream: "yes" },
  ];
  for (const bad of cases) {
    assert.throws(
      () => decode(bad),
      (err: unknown) =>
        err instanceof OpenAIEndpointError &&
        err.status === 400 &&
        err.errorType === "invalid_request_error",
    );
  }
});

// ── Outbound encodeResponse() tests ─────────────────────────────────────────

test("encodeResponse: maps text, sources, reasoning, usage, and files cleanly", async () => {
  const res = await encodeResponse(
    chunksOf<Part | End>([
      { type: "reasoning", text: "Think first." } as ReasoningPart,
      textPart("Check docs."),
      {
        type: "source",
        span: 4,
        inset: 1,
        title: "Docs",
        url: "https://example.com/docs",
      } as SourcePart,
      {
        type: "file",
        mediaType: "image/png",
        data: "iVBORw==",
      } as FilePart,
      {
        type: "native",
        provider: "anthropic",
        value: { type: "thinking", thinking: "ignored", signature: "sig" },
      } as NativePart,
      {
        type: "end",
        reason: "stop",
        id: "resp_p1",
        model: "gpt-5",
        usage: { input: 100, output: 30, cacheRead: 40, cacheWrite: 5, reasoning: 12 },
      },
    ]),
    { createdAt: fixedNow },
  );

  assert.equal(res.id, "resp_p1");
  assert.equal(res.object, "response");
  assert.equal(res.status, "completed");
  assert.equal(res.incomplete_details, null);
  assert.equal(res.output.length, 3);
  assert.equal(res.output[0]!.type, "reasoning");
  assert.equal(res.output[1]!.type, "message");
  const msg = res.output[1] as { content: Array<{ annotations?: Array<{ start_index: number; end_index: number }> }> };
  assert.deepEqual(msg.content[0]?.annotations?.[0], {
    type: "url_citation",
    url: "https://example.com/docs",
    title: "Docs",
    start_index: 6,
    end_index: 10,
  });
  assert.equal(res.output[2]!.type, "image_generation_call");
  assert.deepEqual(res.usage, {
    input_tokens: 100,
    input_tokens_details: { cached_tokens: 40, cache_write_tokens: 5 },
    output_tokens: 30,
    output_tokens_details: { reasoning_tokens: 12 },
    total_tokens: 130,
  });
});

test("encodeResponse: maps length and refusal End.reasons properly", async () => {
  const cut = await encodeResponse(
    chunksOf<Part | End>([
      textPart("partial"),
      { type: "end", reason: "length" },
    ]),
    { id: fixedId, createdAt: fixedNow, model: "gpt-5" },
  );
  assert.equal(cut.status, "incomplete");
  assert.deepEqual(cut.incomplete_details, { reason: "max_output_tokens" });

  const refused = await encodeResponse(
    chunksOf<Part | End>([
      textPart("I cannot help with that."),
      { type: "end", reason: "refusal" },
    ]),
    { id: fixedId, createdAt: fixedNow, model: "gpt-5" },
  );
  assert.equal(refused.status, "completed");
  assert.equal(refused.output[0]?.type, "message");
  if (refused.output[0]?.type === "message") {
    assert.deepEqual(refused.output[0].content, [
      { type: "refusal", refusal: "I cannot help with that." },
    ]);
  }
});

test("encodeResponse: deduplicates ReasoningPart followed by OpenAI native reasoning item", async () => {
  const res = await encodeResponse(
    chunksOf<Part | End>([
      { type: "reasoning", text: "Plan" } as ReasoningPart,
      {
        type: "native",
        provider: "openai",
        value: {
          id: "rs_native_1",
          type: "reasoning",
          summary: [{ type: "summary_text", text: "Plan" }],
          encrypted_content: "enc_xyz",
        },
      } as NativePart,
      textPart("Done."),
      { type: "end", reason: "stop" },
    ]),
    { id: fixedId, createdAt: fixedNow, model: "gpt-5" },
  );

  assert.equal(res.output.length, 2);
  assert.deepEqual(res.output[0], {
    id: "rs_native_1",
    type: "reasoning",
    summary: [{ type: "summary_text", text: "Plan" }],
    encrypted_content: "enc_xyz",
  });
  assert.equal(res.output[1]?.type, "message");
});

// ── Outbound encodeEvents() & sse() tests ───────────────────────────────────

test("encodeEvents: emits valid sequence numbers and lifecycle events for reasoning, text, annotations, and tool calls", async () => {
  const events = await collectEvents(
    encodeEvents(
      chunksOf<Part | End>([
        { type: "reasoning", text: "Step 1" } as ReasoningPart,
        textPart("See "),
        textPart("source."),
        {
          type: "source",
          span: 7,
          title: "Example",
          url: "https://example.com",
        } as SourcePart,
        { type: "tool_input", id: "call_1", name: "add", text: '{"a":' } as ToolInputPart,
        { type: "tool_input", id: "call_1", name: "add", text: "1}" } as ToolInputPart,
        { type: "tool_call", id: "call_1", name: "add", input: { a: 1 } } as ToolCall,
        { type: "tool_call", id: "call_2", name: "ping", input: {} } as ToolCall,
        { type: "end", reason: "stop", usage: { input: 20, output: 10 } },
      ]),
      { id: fixedId, createdAt: fixedNow, model: "gpt-5" },
    ),
  );

  // Monotonically increasing sequence numbers starting at 0
  events.forEach((event, idx) => {
    assert.equal(event.sequence_number, idx);
  });
  assert.equal(events[0]?.type, "response.created");
  assert.equal(events[1]?.type, "response.in_progress");
  const last = events.at(-1);
  assert.ok(last && last.type === "response.completed");
  assert.equal(last.response.output.length, 4);
  assert.equal(last.response.output[0]?.type, "reasoning");
  assert.equal(last.response.output[1]?.type, "message");
  assert.equal(last.response.output[2]?.type, "function_call");
  assert.equal(last.response.output[3]?.type, "function_call");
});

test("sse: formats OpenAI Responses events and encodes mid-stream error frames", async () => {
  async function* failing(): AsyncIterable<OpenAIStreamEvent> {
    yield {
      type: "response.created",
      sequence_number: 0,
      response: {
        id: "resp_1",
        object: "response",
        created_at: fixedNow(),
        status: "in_progress",
        error: null,
        incomplete_details: null,
        model: "gpt-5",
        output: [],
        parallel_tool_calls: true,
        tool_choice: "auto",
        tools: [],
        usage: null,
      },
    };
    throw new Error("midstream failure");
  }

  const raw = await new Response(sse(failing())).text();
  const parsed = parseSseText(raw);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0]!.event, "response.created");
  assert.equal(parsed[1]!.event, "error");
  assert.equal(parsed[1]!.data.type, "error");
  if (parsed[1]!.data.type === "error") {
    assert.equal(parsed[1]!.data.message, "midstream failure");
    assert.equal(parsed[1]!.data.sequence_number, 1);
  }
});

// ── Web Fetch handler openaiEndpoint() tests ────────────────────────────────

test("openaiEndpoint: 405 on GET, 400 on bad JSON, 429 on immediate error, and SSE cancellation", async () => {
  const endpoint = openaiEndpoint(
    async function* () {
      yield { type: "end", reason: "stop" };
    },
    { requestId: fixedReqId },
  );

  const getRes = await endpoint(new Request("https://example.test/v1/responses", { method: "GET" }));
  assert.equal(getRes.status, 405);
  assert.equal(getRes.headers.get("allow"), "POST");
  assert.equal(getRes.headers.get("x-request-id"), "req_fixed_1");

  const badJson = await endpoint(
    new Request("https://example.test/v1/responses", { method: "POST", body: "{" }),
  );
  assert.equal(badJson.status, 400);

  const rateLimited = openaiEndpoint(async function* () {
    throw Object.assign(new Error("Slow down"), { status: 429 });
    yield { type: "end", reason: "stop" };
  });
  const res429 = await rateLimited(
    postJson({ model: "gpt-5", input: "hi", stream: true }),
  );
  assert.equal(res429.status, 429);
  assert.deepEqual(await res429.json(), {
    error: {
      message: "Slow down",
      type: "rate_limit_error",
      param: null,
      code: null,
    },
  });

  let aborted = false;
  const cancellable = openaiEndpoint(async function* (req) {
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
    postJson({ model: "gpt-5", input: "hi", stream: true }),
  );
  const reader = streamRes.body!.getReader();
  await reader.read();
  await reader.cancel();
  assert.equal(aborted, true);
});

// ── End-to-end tests with real `openai` SDK, `@ai-patterns/provider-openai`, & `@ai-patterns/agent-loop` ──

test("real openai SDK: responses.create (non-streaming) and responses.stream (streaming)", async () => {
  const endpoint = openaiEndpoint(
    async function* (req) {
      assert.equal(req.system?.[0]?.text, "Be helpful.");
      yield { type: "reasoning", text: "Thinking." } as ReasoningPart;
      yield textPart("Hello ");
      yield textPart("OpenAI SDK!");
      yield {
        type: "end",
        reason: "stop",
        id: "resp_sdk_1",
        model: "gpt-5",
        usage: { input: 30, output: 10, cacheRead: 5, reasoning: 3 },
      };
    },
    { id: () => "resp_sdk_1", createdAt: fixedNow, requestId: fixedReqId },
  );

  const client = new OpenAI({
    apiKey: "test-key",
    maxRetries: 0,
    fetch: (input, init) => endpoint(new Request(input, init)),
  });

  // Non-streaming
  const created = await client.responses.create({
    model: "gpt-5",
    instructions: "Be helpful.",
    input: "Say hi",
  });
  assert.equal(created.id, "resp_sdk_1");
  assert.equal(created.status, "completed");
  assert.equal(created.output_text, "Hello OpenAI SDK!");
  assert.equal(created.usage?.input_tokens, 30);
  assert.equal(created.usage?.output_tokens, 10);

  // Streaming via ResponseStream (validates strict ResponseAccumulator invariants!)
  const stream = client.responses.stream({
    model: "gpt-5",
    instructions: "Be helpful.",
    input: "Say hi",
  });
  const deltas: string[] = [];
  stream.on("response.output_text.delta", (event) => deltas.push(event.delta));
  const final = await stream.finalResponse();

  assert.deepEqual(deltas, ["Hello ", "OpenAI SDK!"]);
  assert.equal(final.id, "resp_sdk_1");
  assert.equal(final.status, "completed");
  assert.equal(final.output_text, "Hello OpenAI SDK!");
  assert.equal(final.usage?.input_tokens, 30);
  assert.equal(final.usage?.output_tokens, 10);
});

test("round-trip: @ai-patterns/provider-openai -> @ai-patterns/endpoint-openai -> backend provider (tools + structured output)", async () => {
  const weatherTool = {
    name: "weather",
    description: "Get weather for a city",
    schema: {
      type: "object",
      properties: { city: { type: "string" } },
      required: ["city"],
      additionalProperties: false,
    },
  } as const satisfies ToolSpec;

  const backend = async function* (
    req: OpenAIEndpointRequest,
  ): AsyncIterable<Part | End> {
    const last = req.messages.at(-1);
    if (last?.from === "user") {
      assert.equal(req.tools?.[0]?.name, "weather");
      yield { type: "tool_input", id: "call_w1", name: "weather", text: '{"city":"Banff"}' } as ToolInputPart;
      yield { type: "tool_call", id: "call_w1", name: "weather", input: { city: "Banff" } } as ToolCall;
      yield { type: "end", reason: "stop", usage: { input: 25, output: 7 } };
      return;
    }
    if (last?.from === "tool") {
      assert.ok(req.shape, "expected shape to survive round-trip");
      const first = last.content[0]?.content[0];
      assert.ok(first && first.type === "text");
      yield textPart(JSON.stringify({ forecast: first.text }));
      yield { type: "end", reason: "stop", usage: { input: 50, output: 11 } };
    }
  };

  const endpoint = openaiEndpoint(backend);
  const client = new OpenAI({
    apiKey: "test-key",
    maxRetries: 0,
    fetch: (input, init) => endpoint(new Request(input, init)),
  });
  const remote = openai(client);

  const messages: OpenAIMessage[] = [user(textPart("Weather in Banff?"))];
  const shape = {
    schema: {
      type: "object",
      properties: { forecast: { type: "string" } },
      required: ["forecast"],
      additionalProperties: false,
    },
    settings: { openai: { name: "weather_forecast", strict: true } },
  };
  const settings = { model: "gpt-5" };

  messages.push(
    ...(await collect(remote({ messages, tools: [weatherTool], shape, settings }))),
  );
  const calls = pendingToolCalls(messages);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.name, "weather");
  assert.deepEqual(calls[0]!.input, { city: "Banff" });

  messages.push({
    from: "tool",
    content: [toolResult(calls[0]!, [textPart("Snowing -2C")])],
  });
  messages.push(
    ...(await collect(remote({ messages, tools: [weatherTool], shape, settings }))),
  );
  const finalTurn = messages.at(-1);
  assert.ok(finalTurn && finalTurn.from === "model");
  assert.equal(finalTurn.end, "stop");
  assert.equal(
    finalTurn.content.filter((p) => p.type === "text").map((p) => (p as { text: string }).text).join(""),
    JSON.stringify({ forecast: "Snowing -2C" }),
  );
  assert.equal(finalTurn.usage?.input, 50);
  assert.equal(finalTurn.usage?.output, 11);
});

test("real openai SDK talking to a multi-turn @ai-patterns/agent-loop via turns: 'final'", async () => {
  const clockTool = tool(
    {
      name: "clock",
      description: "Current time",
      schema: { type: "object", properties: {} },
    },
    async () => [textPart("2026-12-10T18:00:00Z")],
  );

  const fakeModel = async function* (
    req: OpenAIEndpointRequest,
  ): AsyncIterable<Part | End> {
    const last = req.messages.at(-1);
    if (last?.from === "user") {
      yield { type: "tool_call", id: "call_clock", name: "clock", input: {} } as ToolCall;
      yield { type: "end", reason: "stop", usage: { input: 20, output: 5 } };
      return;
    }
    const timePart = last?.from === "tool" ? last.content[0]?.content[0] : undefined;
    const now = timePart?.type === "text" ? timePart.text : "unknown";
    yield textPart(`Now: ${now}`);
    yield { type: "end", reason: "stop", usage: { input: 40, output: 8 } };
  };

  const clockAgent = agentLoop(fakeModel, [clockTool]);
  const endpoint = openaiEndpoint(clockAgent, { turns: "final" });

  const client = new OpenAI({
    apiKey: "test-key",
    maxRetries: 0,
    fetch: (input, init) => endpoint(new Request(input, init)),
  });

  const streamed = await client.responses
    .stream({ model: "clock-agent", input: "What time is it?" })
    .finalResponse();
  assert.equal(streamed.output_text, "Now: 2026-12-10T18:00:00Z");
  assert.equal(streamed.output.length, 1);
  assert.equal(streamed.usage?.input_tokens, 60);
  assert.equal(streamed.usage?.output_tokens, 13);

  const created = await client.responses.create({
    model: "clock-agent",
    input: "What time is it?",
  });
  assert.equal(created.output_text, "Now: 2026-12-10T18:00:00Z");
  assert.equal(created.usage?.input_tokens, 60);
  assert.equal(created.usage?.output_tokens, 13);
});

test("real openai SDK: surfaces HTTP 429 as RateLimitError", async () => {
  const endpoint = openaiEndpoint(async function* () {
    throw Object.assign(new Error("Rate limit exceeded"), { status: 429 });
    yield { type: "end", reason: "stop" };
  });

  const client = new OpenAI({
    apiKey: "test-key",
    maxRetries: 0,
    fetch: (input, init) => endpoint(new Request(input, init)),
  });

  await assert.rejects(
    () => client.responses.create({ model: "gpt-5", input: "hi" }),
    (err: unknown) => err instanceof OpenAI.RateLimitError,
  );
});
