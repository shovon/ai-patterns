import assert from "node:assert/strict";
import { test } from "node:test";
import {
  collect,
  textPart,
  toolResult,
  user,
  type End,
  type Message,
  type NativePart,
  type Reason,
  type ReasoningPart,
  type Request,
  type SourcePart,
  type Takes,
  type TextPart,
  type ToolCall,
  type ToolInputPart,
  type Usage,
} from "@ai-patterns/conversation";

// #region skeleton
type AcmeBody = {
  model: string;
  max_tokens?: number;
  messages: Array<Record<string, unknown>>;
  tools?: Array<Record<string, unknown>>;
  stream: true;
};

type AcmeChunk = {
  id?: string;
  model?: string;
  text?: string;
  toolCall?: { id?: string; name?: string; argumentsDelta?: string };
  finishReason?: "stop" | "tool_calls" | "length" | "content_filter" | "error";
  usage?: { input: number; output: number; cacheRead?: number; reasoning?: number };
};

type AcmeClient = {
  stream(body: AcmeBody, options?: { signal?: AbortSignal }): Promise<AsyncIterable<AcmeChunk>>;
};

export type AcmeSettings = Omit<AcmeBody, "messages" | "stream">;
export type AcmeIn = Message<
  TextPart,
  TextPart | ReasoningPart | ToolCall | ToolInputPart | SourcePart | NativePart
>;
export type AcmeOut = TextPart | ToolInputPart | ToolCall;
export type AcmeEnd = End<{ readonly acme: { readonly finishReason: string } }>;
export type AcmeRequest = Omit<Request<AcmeIn>, "settings"> & { settings: AcmeSettings };
export type AcmeProvider = Takes<AcmeRequest, AcmeOut, AcmeEnd>;

const NAME = "acme";
function fail(msg: string): never {
  throw new Error(`${NAME}: ${msg}`);
}
const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const own = (obj: unknown, key: string): unknown =>
  isRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined;

export const params = (request: AcmeRequest): AcmeBody => {
  if (!isRecord(request.settings) || typeof request.settings.model !== "string") {
    fail("request.settings.model is required");
  }
  if (!Array.isArray(request.messages)) fail("request.messages must be an array");

  const messages: Array<Record<string, unknown>> = [];
  if (request.system && request.system.length > 0) {
    messages.push({ role: "system", content: request.system.map((p) => p.text).join("") });
  }

  let callNames = new Map<string, string>();
  for (const msg of request.messages) {
    if (!isRecord(msg) || !Array.isArray(msg.content)) fail("invalid message");
    if (msg.from === "user") {
      callNames = new Map();
      messages.push({
        role: "user",
        content: msg.content.map((p) => (p.type === "text" ? p.text : fail(`unsupported user part "${p.type}"`))).join(""),
      });
    } else if (msg.from === "model") {
      callNames = new Map();
      const texts: string[] = [];
      const calls: Array<Record<string, unknown>> = [];
      for (const p of msg.content) {
        if (p.type === "text") texts.push(p.text);
        else if (p.type === "tool_call") {
          callNames.set(p.id, p.name);
          calls.push({
            id: p.id,
            name: p.name,
            arguments: typeof p.input === "string" ? p.input : JSON.stringify(p.input ?? {}),
          });
        } else if (p.type === "reasoning" || p.type === "tool_input" || p.type === "source") {
          continue;
        } else if (p.type === "native") {
          if (p.provider === NAME) calls.push(p.value as Record<string, unknown>);
        }
      }
      messages.push({ role: "assistant", content: texts.join(""), ...(calls.length > 0 ? { calls } : {}) });
    } else if (msg.from === "tool") {
      for (const entry of msg.content) {
        if (!isRecord(entry) || entry.type !== "tool_result" || typeof entry.id !== "string" || !Array.isArray(entry.content)) {
          fail("tool messages must contain tool_result parts with a string id and content array");
        }
        const name = callNames.get(entry.id);
        messages.push({
          role: "tool",
          tool_call_id: entry.id,
          ...(name !== undefined ? { name } : {}),
          content: entry.content.map((p) => (p.type === "text" ? p.text : fail(`unsupported tool part "${p.type}"`))).join(""),
        });
      }
    } else {
      fail(`unknown sender "${String((msg as { from?: unknown }).from)}"`);
    }
  }

  const vendorTools = Array.isArray(request.settings.tools) ? request.settings.tools : [];
  const userTools = (request.tools ?? []).map((t) => {
    const extra = own(t.settings, NAME);
    return { ...(isRecord(extra) ? extra : {}), name: t.name, description: t.description, schema: t.schema };
  });
  const tools = [...vendorTools, ...userTools];
  return { ...request.settings, messages, ...(tools.length > 0 ? { tools } : {}), stream: true };
};

const mapReason = (r: string): Reason =>
  r === "stop" || r === "tool_calls" ? "stop" :
  r === "length" ? "length" :
  r === "content_filter" ? "refusal" : "unknown";

const finishCall = (c: { id: string; name: string; raw: string }): ToolCall => {
  try {
    return { type: "tool_call", id: c.id, name: c.name, input: JSON.parse(c.raw) };
  } catch {
    return { type: "tool_call", id: c.id, name: c.name, input: c.raw };
  }
};

export async function* read(
  stream: AsyncIterable<AcmeChunk>,
  signal?: AbortSignal,
): AsyncGenerator<AcmeOut | AcmeEnd> {
  let id: string | undefined;
  let model: string | undefined;
  let finishReason: string | undefined;
  let usage: Usage | undefined;
  let active: { id: string; name: string; raw: string } | null = null;

  for await (const chunk of stream) {
    if (signal?.aborted) throw signal.reason;
    if (chunk.id) id = chunk.id;
    if (chunk.model) model = chunk.model;
    if (chunk.usage) usage = chunk.usage;
    if (chunk.text) yield { type: "text", text: chunk.text }; // Skip empty "" deltas

    if (chunk.toolCall) {
      const tc = chunk.toolCall;
      const delta = tc.argumentsDelta ?? "";
      if (active && (!tc.id || tc.id === active.id)) {
        active.raw += delta;
        if (delta) yield { type: "tool_input", id: active.id, name: active.name, text: delta };
      } else {
        if (!tc.id || !tc.name) fail("tool call delta missing id or name");
        if (active) yield finishCall(active);
        active = { id: tc.id, name: tc.name, raw: delta };
        yield { type: "tool_input", id: active.id, name: active.name, text: delta };
      }
    }

    if (chunk.finishReason) {
      finishReason = chunk.finishReason;
      if (active) {
        yield finishCall(active);
        active = null;
      }
    }
  }

  if (signal?.aborted) throw signal.reason;
  if (!finishReason) return; // Truncated stream: never synthesize End
  if (finishReason === "error") fail("stream ended with error");

  yield {
    type: "end",
    reason: mapReason(finishReason),
    ...(id !== undefined ? { id } : {}),
    ...(model !== undefined ? { model } : {}),
    ...(usage !== undefined ? { usage } : {}),
    details: { acme: { finishReason } },
  };
}

export const acme = (client: AcmeClient): AcmeProvider =>
  async function* (request) {
    const body = params(request);
    if (request.signal?.aborted) throw request.signal.reason;
    const abort = new AbortController();
    const signal = request.signal ? AbortSignal.any([request.signal, abort.signal]) : abort.signal;
    try {
      yield* read(await client.stream(body, { signal }), request.signal);
    } finally {
      abort.abort();
    }
  };
// #endregion skeleton

test("custom provider skeleton serializes params and streams text + tool calls", async () => {
  const seenBodies: AcmeBody[] = [];
  const fakeClient: AcmeClient = {
    async stream(body) {
      seenBodies.push(body);
      return (async function* () {
        yield { id: "resp_1", model: body.model, text: "" };
        yield { text: "Checking..." };
        yield { toolCall: { id: "c1", name: "lookup", argumentsDelta: '{"q":' } };
        yield { toolCall: { argumentsDelta: '"paris"}' } };
        yield { finishReason: "tool_calls" };
        yield { usage: { input: 20, output: 10, cacheRead: 5 } };
      })();
    },
  };

  const provider = acme(fakeClient);
  const reply = await collect(
    provider({
      system: [textPart("Be "), textPart("brief.")],
      messages: [user(textPart("Paris?"))],
      tools: [{ name: "lookup", description: "Look up a city", schema: { type: "object" } }],
      settings: { model: "acme-1" },
    }),
  );

  assert.equal(seenBodies[0]?.messages[0]?.content, "Be brief.");
  assert.equal(reply.length, 1);
  const turn = reply[0]!;
  assert.equal(turn.from, "model");
  assert.deepEqual(turn.content, [
    { type: "text", text: "Checking..." },
    { type: "tool_call", id: "c1", name: "lookup", input: { q: "paris" } },
  ]);
  assert.equal(turn.end, "stop");
  assert.deepEqual(turn.usage, { input: 20, output: 10, cacheRead: 5 });
  assert.equal(turn.details?.acme.finishReason, "tool_calls");

  // Verify tool_result name lookup on follow-up params()
  const call = turn.content[1] as ToolCall;
  const nextBody = params({
    messages: [
      user(textPart("Paris?")),
      turn,
      { from: "tool", content: [toolResult(call, [textPart("ok")])] },
    ],
    settings: { model: "acme-1" },
  });
  assert.deepEqual(nextBody.messages[2], {
    role: "tool",
    tool_call_id: "c1",
    name: "lookup",
    content: "ok",
  });
});
