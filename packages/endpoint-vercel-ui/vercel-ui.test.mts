import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DefaultChatTransport,
  parseJsonEventStream,
  readUIMessageStream,
  uiMessageChunkSchema,
  type UIMessage,
} from "ai";
import {
  textPart,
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
} from "@ai-patterns/conversation";
import { agent, tool } from "@ai-patterns/agent";
import {
  UI_MESSAGE_STREAM_HEADERS,
  VercelUiEndpointError,
  decode,
  encodeChunks,
  fromUIMessages,
  sse,
  toUIMessageStreamResponse,
  vercelUiEndpoint,
  type UIMessageChunk,
  type VercelUiEndpointRequest,
} from "./vercel-ui.ts";

// ── Test helpers ────────────────────────────────────────────────────────────

async function* chunksOf<T>(items: readonly T[]): AsyncIterable<T> {
  for (const item of items) yield item;
}

const collectChunks = async (
  stream: AsyncIterable<UIMessageChunk>,
): Promise<UIMessageChunk[]> => {
  const out: UIMessageChunk[] = [];
  for await (const chunk of stream) out.push(chunk);
  return out;
};

const readFinalUIMessageFromResponse = async (
  response: Response,
): Promise<{
  chunks: unknown[];
  message: UIMessage;
}> => {
  assert.equal(response.headers.get("x-vercel-ai-ui-message-stream"), "v1");
  assert.ok(response.body, "expected response body");

  const parsedChunks: unknown[] = [];
  const parsedStream = parseJsonEventStream({
    stream: response.body,
    schema: uiMessageChunkSchema,
  }).pipeThrough(
    new TransformStream({
      transform(result, controller) {
        if (!result.success) throw result.error;
        parsedChunks.push(result.value);
        controller.enqueue(result.value);
      },
    }),
  );

  let latest: UIMessage | undefined;
  for await (const msg of readUIMessageStream({ stream: parsedStream })) {
    latest = msg;
  }
  assert.ok(latest, "expected readUIMessageStream to produce at least one UIMessage");
  return { chunks: parsedChunks, message: latest };
};

const postJson = (
  body: unknown,
  headers: Record<string, string> = {},
  signal?: AbortSignal,
): Request =>
  new Request("https://example.test/api/chat", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
    signal,
  });

const fixedId = () => "msg_fixed_1";

// ── Inbound fromUIMessages() & decode() tests ───────────────────────────────

test("fromUIMessages: converts system, user text/files, multi-step assistant tool calls, errors, and data-native", () => {
  const { system, messages } = fromUIMessages([
    { id: "sys_1", role: "system", parts: [{ type: "text", text: "Be helpful." }] },
    {
      id: "u_1",
      role: "user",
      parts: [
        { type: "text", text: "Check weather and file." },
        {
          type: "file",
          mediaType: "image/png",
          url: "data:image/png;base64,aW1n",
        },
        {
          type: "file",
          mediaType: "application/pdf",
          url: "https://example.com/spec.pdf",
        },
      ],
    },
    {
      id: "a_1",
      role: "assistant",
      parts: [
        { type: "step-start" },
        { type: "reasoning", text: "Need weather." },
        {
          type: "data-native",
          data: {
            provider: "anthropic",
            value: { type: "thinking", thinking: "Need weather.", signature: "sig_1" },
          },
        },
        {
          type: "tool-weather",
          toolCallId: "call_1",
          state: "output-available",
          input: { city: "Calgary" },
          output: "Sunny 20C",
        },
        {
          type: "dynamic-tool",
          toolName: "lookup",
          toolCallId: "call_2",
          state: "output-error",
          input: { id: "missing" },
          errorText: "Not found",
        },
        { type: "step-start" },
        { type: "text", text: "It is sunny 20C." },
      ],
    },
  ]);

  assert.deepEqual(system, [textPart("Be helpful.")]);
  assert.equal(messages.length, 4);
  assert.deepEqual(messages[0], {
    from: "user",
    content: [
      textPart("Check weather and file."),
      { type: "file", mediaType: "image/png", data: "aW1n" },
      { type: "file", mediaType: "application/pdf", url: "https://example.com/spec.pdf" },
    ],
  });
  assert.deepEqual(messages[1], {
    from: "model",
    content: [
      { type: "reasoning", text: "Need weather." },
      {
        type: "native",
        provider: "anthropic",
        value: { type: "thinking", thinking: "Need weather.", signature: "sig_1" },
      },
      { type: "tool_call", id: "call_1", name: "weather", input: { city: "Calgary" } },
      { type: "tool_call", id: "call_2", name: "lookup", input: { id: "missing" } },
    ],
  });
  assert.deepEqual(messages[2], {
    from: "tool",
    content: [
      { type: "tool_result", id: "call_1", content: [textPart("Sunny 20C")] },
      {
        type: "tool_result",
        id: "call_2",
        content: [textPart("Not found")],
        error: true,
      },
    ],
  });
  assert.deepEqual(messages[3], {
    from: "model",
    content: [textPart("It is sunny 20C.")],
  });
});

test("decode: preserves extra useChat body fields in request.settings and rejects invalid bodies", () => {
  const decoded = decode({
    id: "chat_1",
    trigger: "submit-message",
    model: "claude-sonnet-5-5",
    temperature: 0.2,
    messages: [{ id: "u1", role: "user", parts: [{ type: "text", text: "Hi" }] }],
  });

  assert.equal(decoded.id, "chat_1");
  assert.equal(decoded.trigger, "submit-message");
  assert.deepEqual(decoded.request.messages, [user(textPart("Hi"))]);
  assert.deepEqual(decoded.request.settings, {
    model: "claude-sonnet-5-5",
    temperature: 0.2,
  });

  for (const bad of [null, {}, { messages: [] }, { messages: [{ role: "system", parts: [] }] }]) {
    assert.throws(
      () => decode(bad),
      (err: unknown) => err instanceof VercelUiEndpointError && err.status === 400,
    );
  }
});

// ── Outbound encodeChunks() & real Vercel `ai` SDK validation ───────────────

test("encodeChunks + real ai SDK: text, reasoning, sources, files, and metadata pass uiMessageChunkSchema & readUIMessageStream", async () => {
  const stream = chunksOf<Part | End>([
    { type: "reasoning", text: "Let me " } as ReasoningPart,
    { type: "reasoning", text: "check." } as ReasoningPart,
    textPart("Here is "),
    textPart("your answer."),
    {
      type: "source",
      title: "Docs",
      url: "https://example.com/docs",
    } as SourcePart,
    {
      type: "source",
      title: "Internal Memo",
    } as SourcePart,
    {
      type: "file",
      mediaType: "image/png",
      data: "iVBORw==",
    } as FilePart,
    {
      type: "end",
      reason: "stop",
      model: "claude-sonnet-5-5",
      usage: { input: 30, output: 12 },
    },
  ]);

  const response = toUIMessageStreamResponse(stream, {
    messageId: fixedId,
    messageMetadata: ({ end, usage }) => ({ model: end.model, usage }),
  });

  const { message } = await readFinalUIMessageFromResponse(response);
  assert.equal(message.id, "msg_fixed_1");
  assert.equal(message.role, "assistant");
  assert.deepEqual(message.metadata, {
    model: "claude-sonnet-5-5",
    usage: { input: 30, output: 12 },
  });

  const types = message.parts.map((p) => p.type);
  assert.deepEqual(types, [
    "step-start",
    "reasoning",
    "text",
    "source-url",
    "source-document",
    "file",
  ]);
  const reasoningPart = message.parts.find((p) => p.type === "reasoning");
  assert.equal(reasoningPart && "text" in reasoningPart ? reasoningPart.text : "", "Let me check.");
  const textUiPart = message.parts.find((p) => p.type === "text");
  assert.equal(textUiPart && "text" in textUiPart ? textUiPart.text : "", "Here is your answer.");
});

test("real ai SDK: unanswered ToolCall leaves tool part in input-available for client-side addToolResult", async () => {
  const response = toUIMessageStreamResponse(
    chunksOf<Part | End>([
      { type: "tool_input", id: "call_client", name: "confirm", text: '{"ok":' } as ToolInputPart,
      { type: "tool_input", id: "call_client", name: "confirm", text: "true}" } as ToolInputPart,
      { type: "tool_call", id: "call_client", name: "confirm", input: { ok: true } } as ToolCall,
      { type: "end", reason: "stop" },
    ]),
    { messageId: fixedId },
  );

  const { chunks, message } = await readFinalUIMessageFromResponse(response);
  const finishChunk = chunks.at(-1) as { type: string; finishReason?: string };
  assert.equal(finishChunk.type, "finish");
  assert.equal(finishChunk.finishReason, "tool-calls");

  const toolPart = message.parts.find((p) => p.type === "tool-confirm") as
    | { toolCallId: string; state: string; input: unknown }
    | undefined;
  assert.ok(toolPart, "expected tool-confirm part");
  assert.equal(toolPart.toolCallId, "call_client");
  assert.equal(toolPart.state, "input-available");
  assert.deepEqual(toolPart.input, { ok: true });
});

test("real ai SDK: multi-turn @ai-patterns/agent streams multiple steps + tool outputs cleanly via DefaultChatTransport", async () => {
  const clockTool = tool(
    {
      name: "clock",
      description: "Returns the current time.",
      schema: { type: "object", properties: {} },
    },
    async () => [textPart("2026-12-10T19:00:00Z")],
  );

  const fakeModel = async function* (
    req: VercelUiEndpointRequest,
  ): AsyncIterable<Part | End> {
    const last = req.messages.at(-1);
    if (last?.from === "user") {
      yield { type: "tool_input", id: "call_clock", name: "clock", text: "{}" } as ToolInputPart;
      yield { type: "tool_call", id: "call_clock", name: "clock", input: {} } as ToolCall;
      yield { type: "end", reason: "stop", usage: { input: 20, output: 5 } };
      return;
    }
    const timePart = last?.from === "tool" ? last.content[0]?.content[0] : undefined;
    const now = timePart?.type === "text" ? timePart.text : "unknown";
    yield textPart(`The time is ${now}.`);
    yield { type: "end", reason: "stop", usage: { input: 35, output: 8 } };
  };

  const clockAgent = agent(fakeModel, [textPart("Use clock.")], [clockTool]);
  const endpoint = vercelUiEndpoint(clockAgent, { messageId: fixedId });

  // Drive the endpoint using Vercel's REAL DefaultChatTransport (what useChat uses!)
  const transport = new DefaultChatTransport({
    api: "https://example.test/api/chat",
    fetch: (input, init) => endpoint(new Request(input, init)),
  });

  const uiStream = await transport.sendMessages({
    trigger: "submit-message",
    chatId: "chat_1",
    messageId: undefined,
    messages: [
      {
        id: "u_1",
        role: "user",
        parts: [{ type: "text", text: "What time is it?" }],
      },
    ],
    abortSignal: undefined,
  });

  let finalMessage: UIMessage | undefined;
  for await (const msg of readUIMessageStream({ stream: uiStream })) {
    finalMessage = msg;
  }

  assert.ok(finalMessage);
  assert.deepEqual(
    finalMessage.parts.map((p) => p.type),
    ["step-start", "tool-clock", "step-start", "text"],
  );
  const toolPart = finalMessage.parts[1] as {
    type: string;
    toolCallId: string;
    state: string;
    output: unknown;
  };
  assert.equal(toolPart.toolCallId, "call_clock");
  assert.equal(toolPart.state, "output-available");
  assert.equal(toolPart.output, "2026-12-10T19:00:00Z");
  const textUiPart = finalMessage.parts[3] as { type: string; text: string };
  assert.equal(textUiPart.text, "The time is 2026-12-10T19:00:00Z.");
});

test("real ai SDK: custom parts emit as data-* parts via mapPart", async () => {
  type ProgressPart = Part & { type: "progress"; label: string };
  const provider = async function* (
    _req: VercelUiEndpointRequest,
  ): AsyncIterable<Part | End> {
    yield { type: "progress", label: "Searching docs..." } as ProgressPart;
    yield textPart("Final synthesis.");
    yield { type: "end", reason: "stop" };
  };

  const response = toUIMessageStreamResponse(
    provider({ messages: [user(textPart("Research"))], settings: {} }),
    {
      messageId: fixedId,
      mapPart: (part) =>
        part.type === "progress"
          ? { type: "data-progress", data: { label: (part as ProgressPart).label } }
          : undefined,
    },
  );

  const { message } = await readFinalUIMessageFromResponse(response);
  const progressPart = message.parts.find((p) => p.type === "data-progress") as
    | { type: string; data: { label: string } }
    | undefined;
  assert.ok(progressPart, "expected data-progress part");
  assert.equal(progressPart.data.label, "Searching docs...");
});

test("encodeChunks: includeNative emits data-native and tool error emits tool-output-error", async () => {
  const chunks = await collectChunks(
    encodeChunks(
      chunksOf<Part | ToolResult | End>([
        {
          type: "native",
          provider: "anthropic",
          value: { type: "thinking", thinking: "hmm", signature: "sig" },
        } as NativePart,
        { type: "tool_call", id: "call_err", name: "boom", input: {} } as ToolCall,
        { type: "end", reason: "stop" },
        {
          type: "tool_result",
          id: "call_err",
          content: [textPart("disk full")],
          error: true,
        },
        textPart("Sorry, the disk is full."),
        { type: "end", reason: "stop" },
      ]),
      { messageId: fixedId, includeNative: true },
    ),
  );

  assert.ok(chunks.some((c) => c.type === "data-native"));
  const errChunk = chunks.find((c) => c.type === "tool-output-error");
  assert.deepEqual(errChunk, {
    type: "tool-output-error",
    toolCallId: "call_err",
    errorText: "disk full",
  });
});

// ── Web Fetch handler HTTP semantics, errors, and cancellation ──────────────

test("vercelUiEndpoint: 405 on GET, 400 on bad JSON, 429 on immediate error, mid-stream error chunk, and cancellation", async () => {
  const okEndpoint = vercelUiEndpoint(async function* () {
    yield textPart("ok");
    yield { type: "end", reason: "stop" };
  });

  const getRes = await okEndpoint(
    new Request("https://example.test/api/chat", { method: "GET" }),
  );
  assert.equal(getRes.status, 405);
  assert.equal(getRes.headers.get("allow"), "POST");

  const badJson = await okEndpoint(
    new Request("https://example.test/api/chat", { method: "POST", body: "{" }),
  );
  assert.equal(badJson.status, 400);

  // Immediate provider error returns HTTP 429 before SSE starts
  const rateLimited = vercelUiEndpoint(async function* () {
    throw Object.assign(new Error("Rate limited"), { status: 429 });
    yield { type: "end", reason: "stop" };
  });
  const res429 = await rateLimited(
    postJson({ messages: [{ id: "u1", role: "user", parts: [{ type: "text", text: "hi" }] }] }),
  );
  assert.equal(res429.status, 429);
  assert.deepEqual(await res429.json(), { error: "Rate limited" });

  // Mid-stream error emits a valid `{ type: "error", errorText }` SSE chunk
  const midFail = vercelUiEndpoint(async function* () {
    yield textPart("partial");
    throw new Error("midstream boom");
  });
  const midRes = await midFail(
    postJson({ messages: [{ id: "u1", role: "user", parts: [{ type: "text", text: "hi" }] }] }),
  );
  assert.equal(midRes.status, 200);
  assert.equal(
    midRes.headers.get("x-vercel-ai-ui-message-stream"),
    UI_MESSAGE_STREAM_HEADERS["x-vercel-ai-ui-message-stream"],
  );
  const rawMid = await midRes.text();
  assert.match(rawMid, /"type":"error","errorText":"midstream boom"/);

  // Cancelling SSE reader aborts the provider's AbortSignal
  let aborted = false;
  const cancellable = vercelUiEndpoint(async function* (req) {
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
    postJson({ messages: [{ id: "u1", role: "user", parts: [{ type: "text", text: "hi" }] }] }),
  );
  const reader = streamRes.body!.getReader();
  await reader.read();
  await reader.cancel();
  assert.equal(aborted, true);

  // Confirm `sse` ends with `data: [DONE]`
  const doneText = await new Response(
    sse(chunksOf<UIMessageChunk>([{ type: "start", messageId: "m1" }])),
  ).text();
  assert.ok(doneText.endsWith("data: [DONE]\n\n"));
});

test("real ai SDK: full client-side tool round-trip through DefaultChatTransport (addToolResult flow)", async () => {
  const endpoint = vercelUiEndpoint(async function* (req) {
    const last = req.messages.at(-1);
    if (last?.from === "user") {
      yield {
        type: "tool_call",
        id: "call_confirm",
        name: "confirm",
        input: { action: "deploy" },
      } as ToolCall;
      yield { type: "end", reason: "stop" };
      return;
    }
    if (last?.from === "tool") {
      const answer = last.content[0]?.content[0];
      assert.ok(answer && answer.type === "text");
      yield textPart(`Deployment ${answer.text}.`);
      yield { type: "end", reason: "stop" };
    }
  });

  const transport = new DefaultChatTransport({
    api: "https://example.test/api/chat",
    fetch: (input, init) => endpoint(new Request(input, init)),
  });

  const userMsg: UIMessage = {
    id: "u_1",
    role: "user",
    parts: [{ type: "text", text: "Deploy now" }],
  };

  // Turn 1: server asks for client tool `confirm`
  const stream1 = await transport.sendMessages({
    trigger: "submit-message",
    chatId: "chat_1",
    messageId: undefined,
    messages: [userMsg],
    abortSignal: undefined,
  });
  let assistantMsg1: UIMessage | undefined;
  for await (const msg of readUIMessageStream({ stream: stream1 })) {
    assistantMsg1 = msg;
  }
  assert.ok(assistantMsg1);

  // Client resolves `confirm` tool (simulating `addToolResult`) and sends history back
  const resolvedAssistant: UIMessage = {
    ...assistantMsg1,
    parts: assistantMsg1.parts.map((part) =>
      part.type === "tool-confirm"
        ? { ...part, state: "output-available", output: "approved" }
        : part,
    ) as UIMessage["parts"],
  };

  const stream2 = await transport.sendMessages({
    trigger: "submit-message",
    chatId: "chat_1",
    messageId: undefined,
    messages: [userMsg, resolvedAssistant],
    abortSignal: undefined,
  });
  let assistantMsg2: UIMessage | undefined;
  for await (const msg of readUIMessageStream({ stream: stream2 })) {
    assistantMsg2 = msg;
  }
  assert.ok(assistantMsg2);
  const finalText = assistantMsg2.parts.find((p) => p.type === "text");
  assert.equal(finalText && "text" in finalText ? finalText.text : "", "Deployment approved.");
});

test("encodeChunks: supports mapPart, formatToolOutput, and rejects stream without End", async () => {
  const chunks = await collectChunks(
    encodeChunks(
      chunksOf<Part | ToolResult | End>([
        { type: "status", label: "indexing" } as Part,
        { type: "tool_call", id: "call_1", name: "fetch", input: {} } as ToolCall,
        { type: "end", reason: "stop" },
        { type: "tool_result", id: "call_1", content: [textPart("raw")] },
        textPart("done"),
        { type: "end", reason: "stop" },
      ]),
      {
        messageId: fixedId,
        mapPart: (part) =>
          part.type === "status"
            ? { type: "data-status", data: part, transient: true }
            : undefined,
        formatToolOutput: (result) => ({ wrapped: result.id }),
      },
    ),
  );

  assert.deepEqual(
    chunks.find((c) => c.type === "data-status"),
    {
      type: "data-status",
      data: { type: "status", label: "indexing" },
      transient: true,
    },
  );
  assert.deepEqual(
    chunks.find((c) => c.type === "tool-output-available"),
    {
      type: "tool-output-available",
      toolCallId: "call_1",
      output: { wrapped: "call_1" },
    },
  );

  await assert.rejects(
    () => collectChunks(encodeChunks(chunksOf<Part | End>([textPart("cut")]))),
    /stream finished without an end chunk/,
  );
});
