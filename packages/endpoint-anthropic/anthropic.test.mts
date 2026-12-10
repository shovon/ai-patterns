import { test } from "node:test";
import assert from "node:assert/strict";
import Anthropic from "@anthropic-ai/sdk";
import {
  collect,
  pendingToolCalls,
  textPart,
  toolResult,
  user,
  type End,
  type NativePart,
  type Part,
  type PortableMessage,
  type ReasoningPart,
  type SourcePart,
  type ToolCall,
  type ToolInputPart,
  type ToolResult,
  type ToolSpec,
} from "@ai-patterns/conversation";
import { agent, tool } from "@ai-patterns/agent";
import {
  anthropic,
  type AnthropicMessage,
} from "@ai-patterns/provider-anthropic";
import {
  AnthropicEndpointError,
  anthropicEndpoint,
  decode,
  encodeEvents,
  encodeMessage,
  sse,
  type AnthropicEndpointRequest,
  type AnthropicStreamEvent,
} from "./anthropic.ts";

// ── Test helpers ────────────────────────────────────────────────────────────

async function* chunksOf<T>(
  items: readonly T[],
): AsyncIterable<T> {
  for (const item of items) yield item;
}

const collectEvents = async (
  stream: AsyncIterable<AnthropicStreamEvent>,
): Promise<AnthropicStreamEvent[]> => {
  const out: AnthropicStreamEvent[] = [];
  for await (const event of stream) out.push(event);
  return out;
};

const parseSseText = (
  raw: string,
): Array<{ event: string; data: AnthropicStreamEvent }> =>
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
        data: JSON.parse(dataLine.slice("data: ".length)) as AnthropicStreamEvent,
      };
    });

const postJson = (
  body: unknown,
  headers: Record<string, string> = {},
  signal?: AbortSignal,
): Request =>
  new Request("https://example.test/v1/messages", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
    signal,
  });

const fixedId = () => "msg_fixed_1";
const fixedReqId = () => "req_fixed_1";

// ── Inbound decode() tests ──────────────────────────────────────────────────

test("decode: basic text message, string system, settings, and stream flag", () => {
  const decoded = decode({
    model: "claude-sonnet-5-5",
    max_tokens: 1024,
    system: "Be concise.",
    temperature: 0.2,
    stop_sequences: ["DONE"],
    stream: true,
    messages: [{ role: "user", content: "Hello!" }],
  });

  assert.equal(decoded.stream, true);
  assert.equal(decoded.model, "claude-sonnet-5-5");
  assert.deepEqual(decoded.request.system, [{ type: "text", text: "Be concise." }]);
  assert.deepEqual(decoded.request.messages, [
    { from: "user", content: [{ type: "text", text: "Hello!" }] },
  ]);
  assert.deepEqual(decoded.request.settings, {
    model: "claude-sonnet-5-5",
    max_tokens: 1024,
    temperature: 0.2,
    stop_sequences: ["DONE"],
  });
  assert.equal("stream" in decoded.request.settings, false);
});

test("decode: system block array preserves cache_control under providerName", () => {
  const decoded = decode({
    model: "claude-sonnet-5-5",
    max_tokens: 256,
    system: [
      { type: "text", text: "Part 1. " },
      { type: "text", text: "Part 2.", cache_control: { type: "ephemeral" } },
    ],
    messages: [{ role: "user", content: "Hi" }],
  });

  assert.deepEqual(decoded.request.system, [
    { type: "text", text: "Part 1. " },
    {
      type: "text",
      text: "Part 2.",
      settings: { anthropic: { cache_control: { type: "ephemeral" } } },
    },
  ]);
});

test("decode: user images (base64 & url) and documents (base64, url, plain text)", () => {
  const decoded = decode({
    model: "claude-sonnet-5-5",
    max_tokens: 512,
    messages: [
      {
        role: "user",
        content: [
          {
            type: "image",
            source: { type: "base64", media_type: "image/png", data: "aW1n" },
            cache_control: { type: "ephemeral" },
          },
          {
            type: "image",
            source: { type: "url", url: "https://example.com/photo.jpeg?v=1" },
          },
          {
            type: "document",
            title: "Spec",
            citations: { enabled: true },
            source: { type: "base64", media_type: "application/pdf", data: "cGRm" },
          },
          {
            type: "document",
            source: { type: "url", url: "https://example.com/paper.pdf" },
          },
          {
            type: "document",
            context: "Notes",
            source: { type: "text", media_type: "text/plain", data: "Hello world" },
          },
        ],
      },
    ],
  });

  assert.deepEqual(decoded.request.messages, [
    {
      from: "user",
      content: [
        {
          type: "file",
          mediaType: "image/png",
          data: "aW1n",
          settings: { anthropic: { cache_control: { type: "ephemeral" } } },
        },
        {
          type: "file",
          mediaType: "image/jpeg",
          url: "https://example.com/photo.jpeg?v=1",
        },
        {
          type: "file",
          mediaType: "application/pdf",
          data: "cGRm",
          settings: {
            anthropic: { title: "Spec", citations: { enabled: true } },
          },
        },
        {
          type: "file",
          mediaType: "application/pdf",
          url: "https://example.com/paper.pdf",
        },
        {
          type: "file",
          mediaType: "text/plain",
          data: btoa("Hello world"),
          settings: { anthropic: { context: "Notes" } },
        },
      ],
    },
  ]);
});

test("decode: splits user message with tool_result and trailing text into tool + user messages", () => {
  const decoded = decode({
    model: "claude-sonnet-5-5",
    max_tokens: 512,
    messages: [
      { role: "user", content: "Check weather" },
      {
        role: "assistant",
        content: [
          {
            type: "thinking",
            thinking: "Need weather tool",
            signature: "sig_1",
          },
          {
            type: "tool_use",
            id: "toolu_1",
            name: "weather",
            input: { city: "Calgary" },
            toolset_name: "local",
          },
        ],
      },
      {
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: "toolu_1",
            content: [
              { type: "text", text: "Sunny, 20C" },
              {
                type: "image",
                source: { type: "base64", media_type: "image/webp", data: "d2VicA==" },
              },
            ],
            is_error: false,
            cache_control: { type: "ephemeral" },
          },
          { type: "text", text: "Thanks, now summarize." },
        ],
      },
    ],
  });

  assert.equal(decoded.request.messages.length, 4);
  assert.equal(decoded.request.messages[0]!.from, "user");
  assert.deepEqual(decoded.request.messages[1], {
    from: "model",
    content: [
      {
        type: "native",
        provider: "anthropic",
        value: {
          type: "thinking",
          thinking: "Need weather tool",
          signature: "sig_1",
        },
      },
      {
        type: "tool_call",
        id: "toolu_1",
        name: "weather",
        input: { city: "Calgary" },
        details: { anthropic: { toolset_name: "local" } },
      },
    ],
  });
  assert.deepEqual(decoded.request.messages[2], {
    from: "tool",
    content: [
      {
        type: "tool_result",
        id: "toolu_1",
        content: [
          { type: "text", text: "Sunny, 20C" },
          { type: "file", mediaType: "image/webp", data: "d2VicA==" },
        ],
        settings: { anthropic: { cache_control: { type: "ephemeral" } } },
      },
    ],
  });
  assert.deepEqual(decoded.request.messages[3], {
    from: "user",
    content: [{ type: "text", text: "Thanks, now summarize." }],
  });
});

test("decode: tools (custom + Anthropic built-in) and output_config structured output", () => {
  const schema = {
    type: "object",
    properties: { answer: { type: "string" } },
    required: ["answer"],
    additionalProperties: false,
  };
  const decoded = decode({
    model: "claude-sonnet-5-5",
    max_tokens: 512,
    messages: [{ role: "user", content: "Hi" }],
    tools: [
      {
        type: "web_search_20250305",
        name: "web_search",
        max_uses: 3,
      },
      {
        name: "lookup",
        description: "Look up a record",
        input_schema: { type: "object", properties: { id: { type: "string" } } },
        strict: true,
        cache_control: { type: "ephemeral" },
      },
    ],
    output_config: {
      effort: "high",
      format: { type: "json_schema", schema },
    },
  });

  assert.deepEqual(decoded.request.tools, [
    {
      name: "lookup",
      description: "Look up a record",
      schema: { type: "object", properties: { id: { type: "string" } } },
      settings: {
        anthropic: { strict: true, cache_control: { type: "ephemeral" } },
      },
    },
  ]);
  assert.deepEqual(decoded.request.settings.tools, [
    { type: "web_search_20250305", name: "web_search", max_uses: 3 },
  ]);
  assert.deepEqual(decoded.request.shape, { schema });
  assert.deepEqual(decoded.request.settings.output_config, { effort: "high" });
});

test("decode: assistant text with citations produces SourcePart entries", () => {
  const citation = {
    type: "char_location",
    cited_text: "hello",
    document_index: 0,
    document_title: "Doc",
    start_char_index: 0,
    end_char_index: 5,
  };
  const decoded = decode({
    model: "claude-sonnet-5-5",
    max_tokens: 512,
    messages: [
      { role: "user", content: "Quote Doc" },
      {
        role: "assistant",
        content: [{ type: "text", text: "It says hello.", citations: [citation] }],
      },
      { role: "user", content: "More" },
    ],
  });

  assert.deepEqual(decoded.request.messages[1], {
    from: "model",
    content: [
      { type: "text", text: "It says hello." },
      {
        type: "source",
        span: 14,
        quote: "hello",
        title: "Doc",
        details: { anthropic: citation },
      },
    ],
  });
});

test("decode: rejects malformed requests with 400 invalid_request_error", () => {
  const cases: unknown[] = [
    null,
    "not an object",
    { max_tokens: 10, messages: [{ role: "user", content: "hi" }] },
    { model: "m", max_tokens: 0, messages: [{ role: "user", content: "hi" }] },
    { model: "m", max_tokens: 10, messages: [] },
    { model: "m", max_tokens: 10, messages: [{ role: "system", content: "hi" }] },
    { model: "m", max_tokens: 10, stream: "yes", messages: [{ role: "user", content: "hi" }] },
  ];
  for (const bad of cases) {
    assert.throws(
      () => decode(bad),
      (err: unknown) =>
        err instanceof AnthropicEndpointError &&
        err.status === 400 &&
        err.errorType === "invalid_request_error",
    );
  }
});

// ── Outbound encodeMessage() tests (non-streaming) ──────────────────────────

test("encodeMessage: maps text, usage (including cache & reasoning), and stop reasons", async () => {
  const msg = await encodeMessage(
    chunksOf<Part | End>([
      textPart("Hello, "),
      textPart("world!"),
      {
        type: "end",
        reason: "stop",
        id: "msg_from_provider",
        model: "claude-sonnet-5-5",
        usage: {
          input: 100,
          output: 25,
          cacheRead: 60,
          cacheWrite: 15,
          reasoning: 10,
        },
      },
    ]),
    { model: "fallback-model" },
  );

  assert.deepEqual(msg, {
    id: "msg_from_provider",
    type: "message",
    role: "assistant",
    content: [{ type: "text", text: "Hello, world!" }],
    model: "claude-sonnet-5-5",
    stop_reason: "end_turn",
    stop_sequence: null,
    usage: {
      input_tokens: 25, // 100 - 60 - 15
      output_tokens: 25,
      cache_creation_input_tokens: 15,
      cache_read_input_tokens: 60,
      output_tokens_details: { thinking_tokens: 10 },
    },
  });
});

test("encodeMessage: maps every End.reason accurately", async () => {
  const cases: Array<[Part[], End["reason"], string]> = [
    [[textPart("done")], "stop", "end_turn"],
    [
      [{ type: "tool_call", id: "toolu_1", name: "fn", input: { a: 1 } } as ToolCall],
      "stop",
      "tool_use",
    ],
    [[textPart("cut")], "length", "max_tokens"],
    [[textPart("no")], "refusal", "refusal"],
    [[textPart("wait")], "pause", "pause_turn"],
    [[textPart("?")], "unknown", "end_turn"],
  ];

  for (const [parts, reason, expectedStop] of cases) {
    const msg = await encodeMessage(
      chunksOf<Part | End>([...parts, { type: "end", reason }]),
      { id: fixedId, model: "test-model" },
    );
    assert.equal(msg.stop_reason, expectedStop, `reason=${reason}`);
  }
});

test("encodeMessage: preserves Anthropic stop_sequence and thinking native blocks, drops foreign native blocks", async () => {
  const msg = await encodeMessage(
    chunksOf<Part | End>([
      { type: "reasoning", text: "Thinking step" } as ReasoningPart,
      {
        type: "native",
        provider: "anthropic",
        value: { type: "thinking", thinking: "Thinking step", signature: "sig_abc" },
      } as NativePart,
      {
        type: "native",
        provider: "openai",
        value: { type: "reasoning", encrypted_content: "secret" },
      } as NativePart,
      {
        type: "native",
        provider: "anthropic",
        value: { type: "server_tool_use", id: "srv_1", name: "web_search", input: { query: "hi" } },
      } as NativePart,
      textPart("Answer"),
      {
        type: "end",
        reason: "stop",
        details: {
          anthropic: { stop_reason: "stop_sequence", stop_sequence: "STOP" },
        },
      },
    ]),
    { id: fixedId, model: "test-model" },
  );

  assert.equal(msg.stop_reason, "stop_sequence");
  assert.equal(msg.stop_sequence, "STOP");
  assert.deepEqual(msg.content, [
    { type: "thinking", thinking: "Thinking step", signature: "sig_abc" },
    { type: "server_tool_use", id: "srv_1", name: "web_search", input: { query: "hi" } },
    { type: "text", text: "Answer" },
  ]);
});

test("encodeMessage: emits ReasoningPart from non-Anthropic providers as thinking block", async () => {
  const msg = await encodeMessage(
    chunksOf<Part | End>([
      { type: "reasoning", text: "Step 1. " } as ReasoningPart,
      { type: "reasoning", text: "Step 2." } as ReasoningPart,
      textPart("42"),
      { type: "end", reason: "stop" },
    ]),
    { id: fixedId, model: "gpt-5" },
  );

  assert.deepEqual(msg.content, [
    { type: "thinking", thinking: "Step 1. Step 2.", signature: "" },
    { type: "text", text: "42" },
  ]);
});

test("encodeMessage: multi-turn agent stream emits final turn and sums total usage", async () => {
  const msg = await encodeMessage(
    chunksOf<Part | ToolResult | End>([
      { type: "tool_call", id: "call_1", name: "clock", input: {} } as ToolCall,
      { type: "end", reason: "stop", usage: { input: 50, output: 10 } },
      { type: "tool_result", id: "call_1", content: [textPart("12:00")] },
      textPart("It is 12:00."),
      { type: "end", reason: "stop", usage: { input: 80, output: 15 } },
    ]),
    { id: fixedId, model: "agent-1" },
  );

  assert.equal(msg.stop_reason, "end_turn");
  assert.deepEqual(msg.content, [{ type: "text", text: "It is 12:00." }]);
  assert.deepEqual(msg.usage, {
    input_tokens: 130,
    output_tokens: 25,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: 0,
  });
});

// ── Outbound encodeEvents() & sse() tests (streaming) ───────────────────────

test("encodeEvents: streams text, thinking + signature, redacted_thinking, tool_input + tool_call, and direct tool_call", async () => {
  const events = await collectEvents(
    encodeEvents(
      chunksOf<Part | End>([
        { type: "reasoning", text: "" } as ReasoningPart,
        { type: "reasoning", text: "Plan" } as ReasoningPart,
        {
          type: "native",
          provider: "anthropic",
          value: { type: "thinking", thinking: "Plan", signature: "sig_9" },
        } as NativePart,
        { type: "reasoning", text: "" } as ReasoningPart,
        {
          type: "native",
          provider: "anthropic",
          value: { type: "redacted_thinking", data: "opaque_blob" },
        } as NativePart,
        textPart("Calling "),
        textPart("tools"),
        { type: "tool_input", id: "toolu_1", name: "a", text: "" } as ToolInputPart,
        { type: "tool_input", id: "toolu_1", name: "a", text: '{"x":' } as ToolInputPart,
        { type: "tool_input", id: "toolu_1", name: "a", text: "1}" } as ToolInputPart,
        { type: "tool_call", id: "toolu_1", name: "a", input: { x: 1 } } as ToolCall,
        { type: "tool_call", id: "toolu_2", name: "b", input: { y: 2 } } as ToolCall,
        { type: "end", reason: "stop", usage: { input: 20, output: 12 } },
      ]),
      { id: fixedId, model: "claude-sonnet-5-5" },
    ),
  );

  assert.deepEqual(
    events.map((e) => e.type),
    [
      "message_start",
      // block 0: thinking + signature
      "content_block_start",
      "content_block_delta",
      "content_block_delta",
      "content_block_stop",
      // block 1: redacted_thinking (no empty thinking block!)
      "content_block_start",
      "content_block_stop",
      // block 2: text
      "content_block_start",
      "content_block_delta",
      "content_block_delta",
      "content_block_stop",
      // block 3: toolu_1 (streamed via tool_input, closed on tool_call)
      "content_block_start",
      "content_block_delta",
      "content_block_delta",
      "content_block_stop",
      // block 4: toolu_2 (emitted directly without tool_input)
      "content_block_start",
      "content_block_delta",
      "content_block_stop",
      // closing
      "message_delta",
      "message_stop",
    ],
  );

  const delta = events.find((e) => e.type === "message_delta");
  assert.ok(delta && delta.type === "message_delta");
  assert.equal(delta.delta.stop_reason, "tool_use");
  assert.equal(delta.usage.input_tokens, 20);
  assert.equal(delta.usage.output_tokens, 12);
});

test("encodeEvents: starts a new text block after citations_delta so later text is not retroactively cited", async () => {
  const cit1 = { type: "char_location", cited_text: "A", document_index: 0 };
  const cit2 = { type: "char_location", cited_text: "B", document_index: 0 };
  const events = await collectEvents(
    encodeEvents(
      chunksOf<Part | End>([
        textPart("First."),
        { type: "source", span: 6, quote: "A", details: { anthropic: cit1 } } as SourcePart,
        textPart("Second."),
        { type: "source", span: 7, quote: "B", details: { anthropic: cit2 } } as SourcePart,
        { type: "end", reason: "stop" },
      ]),
      { id: fixedId, model: "m" },
    ),
  );

  const starts = events.filter((e) => e.type === "content_block_start");
  assert.equal(starts.length, 2);
  assert.equal(starts[0]!.index, 0);
  assert.equal(starts[1]!.index, 1);
});

test("sse: formats events and converts mid-stream errors into Anthropic error frames", async () => {
  async function* failing(): AsyncIterable<AnthropicStreamEvent> {
    yield {
      type: "message_start",
      message: {
        id: "msg_1",
        type: "message",
        role: "assistant",
        content: [],
        model: "m",
        stop_reason: null,
        stop_sequence: null,
        usage: {
          input_tokens: 0,
          output_tokens: 0,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 0,
        },
      },
    };
    throw new Error("upstream boom");
  }

  const stream = sse(failing());
  const raw = await new Response(stream).text();
  const parsed = parseSseText(raw);

  assert.equal(parsed.length, 2);
  assert.equal(parsed[0]!.event, "message_start");
  assert.equal(parsed[1]!.event, "error");
  assert.deepEqual(parsed[1]!.data, {
    type: "error",
    error: { type: "api_error", message: "upstream boom" },
  });
});

// ── Web Fetch handler anthropicEndpoint() tests ─────────────────────────────

test("anthropicEndpoint: rejects non-POST with 405 and invalid JSON with 400", async () => {
  const endpoint = anthropicEndpoint(
    async function* () {
      yield { type: "end", reason: "stop" };
    },
    { requestId: fixedReqId },
  );

  const getRes = await endpoint(new Request("https://example.test/v1/messages", { method: "GET" }));
  assert.equal(getRes.status, 405);
  assert.equal(getRes.headers.get("allow"), "POST");
  assert.equal(getRes.headers.get("request-id"), "req_fixed_1");
  assert.deepEqual(await getRes.json(), {
    type: "error",
    error: {
      type: "invalid_request_error",
      message: "Method GET not allowed; expected POST",
    },
  });

  const badJsonRes = await endpoint(
    new Request("https://example.test/v1/messages", {
      method: "POST",
      body: "{bad json",
    }),
  );
  assert.equal(badJsonRes.status, 400);
  const badJsonBody = (await badJsonRes.json()) as { type: string; error: { type: string } };
  assert.equal(badJsonBody.type, "error");
  assert.equal(badJsonBody.error.type, "invalid_request_error");
});

test("anthropicEndpoint: forwards anthropic-beta header into request.settings.betas", async () => {
  let seen: AnthropicEndpointRequest | undefined;
  const endpoint = anthropicEndpoint(
    async function* (req) {
      seen = req;
      yield textPart("ok");
      yield { type: "end", reason: "stop" };
    },
    { id: fixedId, requestId: fixedReqId },
  );

  const res = await endpoint(
    postJson(
      { model: "claude-sonnet-5-5", max_tokens: 64, messages: [{ role: "user", content: "hi" }] },
      { "anthropic-beta": "interleaved-thinking-2025-05-14, files-api-2025-04-14" },
    ),
  );
  assert.equal(res.status, 200);
  assert.deepEqual(seen?.settings.betas, [
    "interleaved-thinking-2025-05-14",
    "files-api-2025-04-14",
  ]);
});

test("anthropicEndpoint: immediate provider error returns HTTP error JSON even when stream: true", async () => {
  const endpoint = anthropicEndpoint(
    async function* () {
      const err = Object.assign(new Error("Too many requests"), { status: 429 });
      throw err;
      yield { type: "end", reason: "stop" };
    },
    { requestId: fixedReqId },
  );

  const res = await endpoint(
    postJson({
      model: "claude-sonnet-5-5",
      max_tokens: 64,
      stream: true,
      messages: [{ role: "user", content: "hi" }],
    }),
  );

  assert.equal(res.status, 429);
  assert.equal(res.headers.get("content-type"), "application/json");
  assert.deepEqual(await res.json(), {
    type: "error",
    error: { type: "rate_limit_error", message: "Too many requests" },
  });
});

test("anthropicEndpoint: mid-stream provider error returns SSE error event", async () => {
  const endpoint = anthropicEndpoint(
    async function* () {
      yield textPart("partial");
      throw new Error("stream broke");
    },
    { id: fixedId, requestId: fixedReqId },
  );

  const res = await endpoint(
    postJson({
      model: "claude-sonnet-5-5",
      max_tokens: 64,
      stream: true,
      messages: [{ role: "user", content: "hi" }],
    }),
  );

  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "text/event-stream; charset=utf-8");
  const frames = parseSseText(await res.text());
  const errFrame = frames.at(-1);
  assert.equal(errFrame?.event, "error");
  assert.deepEqual(errFrame?.data, {
    type: "error",
    error: { type: "api_error", message: "stream broke" },
  });
});

test("anthropicEndpoint: cancelling SSE response body aborts the provider AbortSignal", async () => {
  let providerSignal: AbortSignal | undefined;
  let aborted = false;

  const endpoint = anthropicEndpoint(async function* (req) {
    providerSignal = req.signal;
    req.signal?.addEventListener("abort", () => {
      aborted = true;
    });
    yield textPart("first");
    await new Promise<void>((resolve) => {
      req.signal?.addEventListener("abort", () => resolve(), { once: true });
    });
    yield { type: "end", reason: "stop" };
  });

  const res = await endpoint(
    postJson({
      model: "claude-sonnet-5-5",
      max_tokens: 64,
      stream: true,
      messages: [{ role: "user", content: "hi" }],
    }),
  );

  assert.equal(res.status, 200);
  const reader = res.body!.getReader();
  const firstChunk = await reader.read();
  assert.equal(firstChunk.done, false);
  await reader.cancel();

  assert.equal(providerSignal?.aborted, true);
  assert.equal(aborted, true);
});

// ── End-to-end tests with the real `@anthropic-ai/sdk` & `@ai-patterns/provider-anthropic` ──

test("real @anthropic-ai/sdk: non-streaming messages.create and streaming messages.stream", async () => {
  const endpoint = anthropicEndpoint(
    async function* (req) {
      assert.equal(req.system?.[0]?.text, "You are helpful.");
      assert.equal(req.messages[0]?.from, "user");
      yield { type: "reasoning", text: "Let me think." } as ReasoningPart;
      yield {
        type: "native",
        provider: "anthropic",
        value: { type: "thinking", thinking: "Let me think.", signature: "sig_real" },
      } as NativePart;
      yield textPart("Hello ");
      yield textPart("from endpoint!");
      yield {
        type: "end",
        reason: "stop",
        id: "msg_sdk_1",
        model: "claude-sonnet-5-5",
        usage: { input: 40, output: 12, cacheRead: 10, cacheWrite: 5, reasoning: 4 },
      };
    },
    { id: () => "msg_sdk_1", requestId: fixedReqId },
  );

  const client = new Anthropic({
    apiKey: "test-key",
    fetch: (input, init) => endpoint(new Request(input, init)),
  });

  // Non-streaming
  const created = await client.messages.create({
    model: "claude-sonnet-5-5",
    max_tokens: 256,
    system: "You are helpful.",
    messages: [{ role: "user", content: "Say hi" }],
  });
  assert.equal(created.id, "msg_sdk_1");
  assert.equal(created.stop_reason, "end_turn");
  assert.deepEqual(created.content, [
    { type: "thinking", thinking: "Let me think.", signature: "sig_real" },
    { type: "text", text: "Hello from endpoint!" },
  ]);
  assert.equal(created.usage.input_tokens, 25);
  assert.equal(created.usage.cache_read_input_tokens, 10);
  assert.equal(created.usage.cache_creation_input_tokens, 5);
  assert.equal(created.usage.output_tokens, 12);

  // Streaming
  const stream = client.messages.stream({
    model: "claude-sonnet-5-5",
    max_tokens: 256,
    system: "You are helpful.",
    messages: [{ role: "user", content: "Say hi" }],
  });
  const textDeltas: string[] = [];
  stream.on("text", (delta) => textDeltas.push(delta));
  const final = await stream.finalMessage();

  assert.deepEqual(textDeltas, ["Hello ", "from endpoint!"]);
  assert.equal(final.id, "msg_sdk_1");
  assert.equal(final.stop_reason, "end_turn");
  assert.deepEqual(final.content, [
    { type: "thinking", thinking: "Let me think.", signature: "sig_real" },
    { type: "text", text: "Hello from endpoint!" },
  ]);
  assert.equal(final.usage.input_tokens, 25);
  assert.equal(final.usage.output_tokens, 12);
});

test("round-trip: @ai-patterns/provider-anthropic -> @ai-patterns/endpoint-anthropic -> backend provider (tools + structured output)", async () => {
  const weatherTool = {
    name: "weather",
    description: "Get city weather",
    schema: {
      type: "object",
      properties: { city: { type: "string" } },
      required: ["city"],
      additionalProperties: false,
    },
  } as const satisfies ToolSpec;

  const backend = async function* (
    req: AnthropicEndpointRequest,
  ): AsyncIterable<Part | End> {
    const last = req.messages.at(-1);
    if (last?.from === "user") {
      assert.equal(req.tools?.[0]?.name, "weather");
      yield { type: "tool_input", id: "toolu_w1", name: "weather", text: '{"city":' } as ToolInputPart;
      yield { type: "tool_input", id: "toolu_w1", name: "weather", text: '"Calgary"}' } as ToolInputPart;
      yield { type: "tool_call", id: "toolu_w1", name: "weather", input: { city: "Calgary" } } as ToolCall;
      yield { type: "end", reason: "stop", usage: { input: 30, output: 8 } };
      return;
    }
    if (last?.from === "tool") {
      assert.ok(req.shape, "expected shape to survive round-trip");
      const resultText = last.content[0]?.content[0];
      assert.ok(resultText && resultText.type === "text");
      yield textPart(JSON.stringify({ summary: resultText.text }));
      yield { type: "end", reason: "stop", usage: { input: 60, output: 14 } };
    }
  };

  const endpoint = anthropicEndpoint(backend);
  const client = new Anthropic({
    apiKey: "test-key",
    fetch: (input, init) => endpoint(new Request(input, init)),
  });
  const remote = anthropic(client);

  const messages: AnthropicMessage[] = [user(textPart("Weather in Calgary?"))];
  const shape = {
    schema: {
      type: "object",
      properties: { summary: { type: "string" } },
      required: ["summary"],
      additionalProperties: false,
    },
  };
  const settings = { model: "claude-sonnet-5-5", max_tokens: 256 };

  // Turn 1: model calls tool
  messages.push(
    ...(await collect(remote({ messages, tools: [weatherTool], shape, settings }))),
  );
  const calls = pendingToolCalls(messages);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.name, "weather");
  assert.deepEqual(calls[0]!.input, { city: "Calgary" });

  // Turn 2: supply tool result, receive structured answer
  messages.push({
    from: "tool",
    content: [toolResult(calls[0]!, [textPart("Sunny 22C")])],
  });
  messages.push(
    ...(await collect(remote({ messages, tools: [weatherTool], shape, settings }))),
  );
  const finalTurn = messages.at(-1);
  assert.ok(finalTurn && finalTurn.from === "model");
  assert.equal(finalTurn.end, "stop");
  assert.deepEqual(finalTurn.content, [
    { type: "text", text: JSON.stringify({ summary: "Sunny 22C" }) },
  ]);
  assert.deepEqual(finalTurn.usage, {
    input: 60,
    output: 14,
    cacheRead: 0,
    cacheWrite: 0,
  });
});

test("real @anthropic-ai/sdk talking to a multi-turn @ai-patterns/agent via turns: 'final'", async () => {
  const clockTool = tool(
    {
      name: "clock",
      description: "Returns the current time.",
      schema: { type: "object", properties: {} },
    },
    async () => [textPart("2026-12-10T17:00:00Z")],
  );

  const fakeModel = async function* (
    req: AnthropicEndpointRequest,
  ): AsyncIterable<Part | End> {
    const last = req.messages.at(-1);
    if (last?.from === "user") {
      yield { type: "tool_call", id: "call_clock", name: "clock", input: {} } as ToolCall;
      yield { type: "end", reason: "stop", usage: { input: 20, output: 5 } };
      return;
    }
    const timePart = last?.from === "tool" ? last.content[0]?.content[0] : undefined;
    const now = timePart?.type === "text" ? timePart.text : "unknown";
    yield textPart(`The time is ${now}.`);
    yield { type: "end", reason: "stop", usage: { input: 35, output: 9 } };
  };

  const clockAgent = agent(fakeModel, [textPart("Use clock when asked the time.")], [clockTool]);
  const endpoint = anthropicEndpoint(clockAgent, { turns: "final" });

  const client = new Anthropic({
    apiKey: "test-key",
    fetch: (input, init) => endpoint(new Request(input, init)),
  });

  // Streaming through real SDK: internal clock tool_use is hidden, final answer is clean
  const streamed = await client.messages
    .stream({
      model: "clock-agent",
      max_tokens: 128,
      messages: [{ role: "user", content: "What time is it?" }],
    })
    .finalMessage();

  assert.equal(streamed.stop_reason, "end_turn");
  assert.deepEqual(streamed.content, [
    { type: "text", text: "The time is 2026-12-10T17:00:00Z." },
  ]);
  assert.equal(streamed.usage.input_tokens, 55);
  assert.equal(streamed.usage.output_tokens, 14);

  // Non-streaming matches identically
  const created = await client.messages.create({
    model: "clock-agent",
    max_tokens: 128,
    messages: [{ role: "user", content: "What time is it?" }],
  });
  assert.equal(created.stop_reason, "end_turn");
  assert.deepEqual(created.content, [
    { type: "text", text: "The time is 2026-12-10T17:00:00Z." },
  ]);
  assert.equal(created.usage.input_tokens, 55);
  assert.equal(created.usage.output_tokens, 14);
});

test("paused turns merge into a single Anthropic message in both streaming and non-streaming modes", async () => {
  const pausedStream = () =>
    chunksOf<Part | End>([
      textPart("Part 1. "),
      { type: "end", reason: "pause", usage: { input: 20, output: 5 } },
      textPart("Part 2."),
      { type: "end", reason: "stop", usage: { input: 30, output: 7 } },
    ]);

  const msg = await encodeMessage(pausedStream(), { id: fixedId, model: "m" });
  assert.equal(msg.stop_reason, "end_turn");
  assert.deepEqual(msg.content, [
    { type: "text", text: "Part 1. " },
    { type: "text", text: "Part 2." },
  ]);
  assert.equal(msg.usage.input_tokens, 50);
  assert.equal(msg.usage.output_tokens, 12);

  const events = await collectEvents(
    encodeEvents(pausedStream(), { id: fixedId, model: "m" }),
  );
  const starts = events.filter((e) => e.type === "message_start");
  const stops = events.filter((e) => e.type === "message_stop");
  assert.equal(starts.length, 1);
  assert.equal(stops.length, 1);
  const delta = events.find((e) => e.type === "message_delta");
  assert.ok(delta && delta.type === "message_delta");
  assert.equal(delta.delta.stop_reason, "end_turn");
  assert.equal(delta.usage.input_tokens, 50);
  assert.equal(delta.usage.output_tokens, 12);
});

test("decode: preserves tool_result is_error and browser_state", () => {
  const decoded = decode({
    model: "claude-sonnet-5-5",
    max_tokens: 128,
    messages: [
      {
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: "toolu_b1",
            is_error: true,
            content: [
              { type: "text", text: "Failed to click" },
              { type: "browser_state", url: "https://example.com", title: "Example" },
            ],
          },
        ],
      },
    ],
  });

  assert.deepEqual(decoded.request.messages, [
    {
      from: "tool",
      content: [
        {
          type: "tool_result",
          id: "toolu_b1",
          error: true,
          content: [{ type: "text", text: "Failed to click" }],
          settings: {
            anthropic: {
              browser_state: { url: "https://example.com", title: "Example" },
            },
          },
        },
      ],
    },
  ]);
});

test("encodeEvents: handles empty turn and rejects stream without End", async () => {
  const emptyEvents = await collectEvents(
    encodeEvents(
      chunksOf<Part | End>([
        { type: "end", reason: "stop", id: "msg_empty", model: "m" },
      ]),
    ),
  );
  assert.deepEqual(
    emptyEvents.map((e) => e.type),
    ["message_start", "message_delta", "message_stop"],
  );
  assert.ok(emptyEvents[0]?.type === "message_start");
  assert.equal(emptyEvents[0].message.id, "msg_empty");

  await assert.rejects(
    () => collectEvents(encodeEvents(chunksOf<Part | End>([textPart("cut")]))),
    /stream finished without an end chunk/,
  );
});

test("anthropicEndpoint: supports custom providerName and custom onError mapping", async () => {
  const endpoint = anthropicEndpoint(
    async function* (req) {
      if (req.messages[0]?.from === "user") {
        const first = req.messages[0].content[0];
        if (first?.type === "text" && first.text === "fail") {
          throw new Error("secret db password");
        }
      }
      yield {
        type: "native",
        provider: "bedrock",
        value: { type: "thinking", thinking: "bedrock thought", signature: "bsig" },
      } as NativePart;
      yield {
        type: "native",
        provider: "anthropic",
        value: { type: "thinking", thinking: "ignored", signature: "asig" },
      } as NativePart;
      yield textPart("ok");
      yield { type: "end", reason: "stop" };
    },
    {
      providerName: "bedrock",
      id: fixedId,
      requestId: fixedReqId,
      onError: () => ({
        status: 401,
        type: "authentication_error",
        message: "Unauthorized",
      }),
    },
  );

  const okRes = await endpoint(
    postJson({
      model: "claude-sonnet-5-5",
      max_tokens: 64,
      messages: [{ role: "user", content: "hi" }],
    }),
  );
  assert.equal(okRes.status, 200);
  const okBody = (await okRes.json()) as { content: unknown[] };
  assert.deepEqual(okBody.content, [
    { type: "thinking", thinking: "bedrock thought", signature: "bsig" },
    { type: "text", text: "ok" },
  ]);

  const errRes = await endpoint(
    postJson({
      model: "claude-sonnet-5-5",
      max_tokens: 64,
      messages: [{ role: "user", content: "fail" }],
    }),
  );
  assert.equal(errRes.status, 401);
  assert.deepEqual(await errRes.json(), {
    type: "error",
    error: { type: "authentication_error", message: "Unauthorized" },
  });
});

test("real @anthropic-ai/sdk: surfaces HTTP 429 as RateLimitError", async () => {
  const endpoint = anthropicEndpoint(async function* () {
    throw Object.assign(new Error("Rate limited"), { status: 429 });
    yield { type: "end", reason: "stop" };
  });

  const client = new Anthropic({
    apiKey: "test-key",
    maxRetries: 0,
    fetch: (input, init) => endpoint(new Request(input, init)),
  });

  await assert.rejects(
    () =>
      client.messages.create({
        model: "claude-sonnet-5-5",
        max_tokens: 64,
        messages: [{ role: "user", content: "hi" }],
      }),
    (err: unknown) => err instanceof Anthropic.RateLimitError,
  );
});
