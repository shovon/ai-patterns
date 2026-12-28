import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { test } from "node:test";
import {
  context,
  createContextKey,
  SpanStatusCode,
  trace,
  type Attributes,
  type Context,
  type ContextManager,
  type Span,
  type SpanContext,
  type SpanOptions,
  type SpanStatus,
  type Tracer,
  type TracerProvider,
} from "@opentelemetry/api";
import {
  agentWith,
  memorySession,
  parallel,
  sequential,
  tool,
  type Answer,
  type Execute,
} from "@ai-patterns/agent-loop";
import {
  isEnd,
  parseMessages,
  stripped,
  text,
  textPart,
  user,
  type AnyMessage,
  type End,
  type NativePart,
  type Part,
  type Provider,
  type Request,
  type Takes,
} from "@ai-patterns/conversation";
import { calls, standIn, toldSince } from "./stand-ins.ts";

// ── Minimal AsyncLocalStorage-backed OTel test harness (zero extra SDK deps) ──

type RecordedSpan = {
  id: string;
  parentId: string | undefined;
  name: string;
  attributes: Record<string, unknown>;
  status?: SpanStatus;
  exceptions: unknown[];
  ended: boolean;
};

const createTestContextManager = (): ContextManager => {
  const storage = new AsyncLocalStorage<Context>();
  const root: Context = {
    getValue: () => undefined,
    setValue(key, value) {
      return makeCtx(new Map([[key, value]]));
    },
    deleteValue: () => root,
  };
  const makeCtx = (map: ReadonlyMap<symbol, unknown>): Context => ({
    getValue: (key) => map.get(key),
    setValue(key, value) {
      const next = new Map(map);
      next.set(key, value);
      return makeCtx(next);
    },
    deleteValue(key) {
      const next = new Map(map);
      next.delete(key);
      return makeCtx(next);
    },
  });
  return {
    active: () => storage.getStore() ?? root,
    with: (ctx, fn, thisArg, ...args) => storage.run(ctx, () => fn.apply(thisArg, args)),
    bind: (_ctx, target) => target,
    enable() {
      return this;
    },
    disable() {
      return this;
    },
  };
};

const SPAN_KEY = createContextKey("test-span");

const createTestTracerProvider = (recorded: RecordedSpan[]): TracerProvider => {
  let nextId = 1;
  const makeSpan = (name: string, options: SpanOptions | undefined, parentCtx: Context): Span => {
    const parent =
      (trace.getSpan(parentCtx) as (Span & { _rec?: RecordedSpan }) | undefined) ??
      (parentCtx.getValue(SPAN_KEY) as (Span & { _rec?: RecordedSpan }) | undefined);
    const id = `span-${nextId++}`;
    const rec: RecordedSpan = {
      id,
      parentId: parent?._rec?.id,
      name,
      attributes: { ...(options?.attributes ?? {}) },
      exceptions: [],
      ended: false,
    };
    recorded.push(rec);
    const spanContext: SpanContext = { traceId: "trace-1", spanId: id, traceFlags: 1 };
    const span: Span & { _rec: RecordedSpan } = {
      _rec: rec,
      spanContext: () => spanContext,
      setAttribute(k, v) {
        rec.attributes[k] = v;
        return this;
      },
      setAttributes(attrs) {
        Object.assign(rec.attributes, attrs);
        return this;
      },
      addEvent() {
        return this;
      },
      addLink() {
        return this;
      },
      addLinks() {
        return this;
      },
      setStatus(status) {
        rec.status = status;
        return this;
      },
      updateName(next) {
        rec.name = next;
        return this;
      },
      end() {
        rec.ended = true;
      },
      isRecording: () => !rec.ended,
      recordException(err) {
        rec.exceptions.push(err);
      },
    };
    return span;
  };

  const tracer: Tracer = {
    startSpan: (name, options, ctx) => makeSpan(name, options, ctx ?? context.active()),
    startActiveSpan(name: string, ...rest: unknown[]) {
      const fn = rest.at(-1) as (span: Span) => unknown;
      const options = typeof rest[0] === "object" && rest[0] !== null && !("getValue" in rest[0])
        ? (rest[0] as SpanOptions)
        : undefined;
      const parent = (typeof rest[1] === "object" && rest[1] !== null && "getValue" in rest[1]
        ? rest[1]
        : context.active()) as Context;
      const span = makeSpan(name, options, parent);
      const childCtx = trace.setSpan(parent, span).setValue(SPAN_KEY, span);
      return context.with(childCtx, () => fn(span));
    },
  } as Tracer;

  return { getTracer: () => tracer };
};

const recordedSpans: RecordedSpan[] = [];
context.setGlobalContextManager(createTestContextManager());
trace.setGlobalTracerProvider(createTestTracerProvider(recordedSpans));

// #region with-otel-span
export const withOtelSpan = <R, Out extends Part>(
  name: string,
  provider: Takes<R, Out>,
  attributes?: Attributes,
  tracer: Tracer = trace.getTracer("ai-patterns"),
): Takes<R, Out> =>
  async function* (request) {
    const span = tracer.startSpan(name, { attributes });
    const ctx = trace.setSpan(context.active(), span);
    const iter = context.with(ctx, () =>
      provider(request)[Symbol.asyncIterator](),
    );
    const startedAt = Date.now();
    let sawFirstChunk = false;
    try {
      for (;;) {
        const step = await context.with(ctx, () => iter.next());
        if (step.done) break;
        if (!sawFirstChunk) {
          sawFirstChunk = true;
          span.setAttribute("gen_ai.client.ttft_ms", Date.now() - startedAt);
        }
        if (isEnd(step.value)) {
          const end = step.value;
          span.setAttribute("gen_ai.response.finish_reasons", [end.reason]);
          if (end.model) span.setAttribute("gen_ai.response.model", end.model);
          if (end.id) span.setAttribute("gen_ai.response.id", end.id);
          if (end.usage) {
            span.setAttributes({
              "gen_ai.usage.input_tokens": end.usage.input,
              "gen_ai.usage.output_tokens": end.usage.output,
              ...(end.usage.cacheRead
                ? { "gen_ai.usage.cache_read.input_tokens": end.usage.cacheRead }
                : {}),
              ...(end.usage.cacheWrite
                ? { "gen_ai.usage.cache_creation.input_tokens": end.usage.cacheWrite }
                : {}),
              ...(end.usage.reasoning
                ? { "gen_ai.usage.reasoning.output_tokens": end.usage.reasoning }
                : {}),
            });
          }
        }
        yield step.value;
      }
    } catch (err) {
      span.recordException(err instanceof Error ? err : new Error(String(err)));
      span.setStatus({ code: SpanStatusCode.ERROR });
      throw err;
    } finally {
      try {
        await context.with(ctx, () => iter.return?.());
      } finally {
        span.end();
      }
    }
  };
// #endregion with-otel-span

// #region with-otel-tools
export const withOtelTools =
  (
    dispatch: (answer: Answer) => Execute,
    tracer: Tracer = trace.getTracer("ai-patterns"),
  ) =>
  (answer: Answer): Execute =>
    dispatch(async (call, signal) =>
      tracer.startActiveSpan(
        `execute_tool ${call.name}`,
        {
          attributes: {
            "gen_ai.operation.name": "execute_tool",
            "gen_ai.tool.name": call.name,
            "gen_ai.tool.call.id": call.id,
          },
        },
        async (span) => {
          try {
            const res = await answer(call, signal);
            if (res?.error) span.setStatus({ code: SpanStatusCode.ERROR });
            return res;
          } catch (err) {
            span.recordException(err instanceof Error ? err : new Error(String(err)));
            span.setStatus({ code: SpanStatusCode.ERROR });
            throw err;
          } finally {
            span.end();
          }
        },
      ),
    );
// #endregion with-otel-tools

// #region wiring
const runTracedHierarchy = async (
  baseModel: Provider<AnyMessage, Part>,
  childBaseModel: Provider<AnyMessage, Part>,
) => {
  const lookup = tool(
    {
      name: "lookup",
      description: "Look up a fact.",
      schema: { type: "object", properties: { q: { type: "string" } }, required: ["q"] },
    },
    async ({ q }) => [textPart(`fact(${q})`)],
  );

  // Child sub-agent: wrapped with the exact same helpers
  const childSession = memorySession();
  const childChat = withOtelSpan("chat", childBaseModel, {
    "gen_ai.operation.name": "chat",
    "gen_ai.provider.name": "anthropic",
  });
  const childAgent = withOtelSpan(
    "invoke_agent researcher",
    agentWith(childChat, [lookup], childSession, withOtelTools(sequential)),
    { "gen_ai.operation.name": "invoke_agent", "gen_ai.agent.name": "researcher" },
  );

  // Parent agent delegating to childAgent inside a tool runner
  const delegate = tool(
    {
      name: "delegate",
      description: "Delegate research to a child agent.",
      schema: { type: "object", properties: { task: { type: "string" } }, required: ["task"] },
    },
    async ({ task }, { signal }) => [
      textPart(await text(childAgent({ messages: [user(textPart(task))], signal }))),
    ],
  );

  const session = memorySession();
  const chat = withOtelSpan("chat", baseModel, {
    "gen_ai.operation.name": "chat",
    "gen_ai.provider.name": "anthropic",
  });
  const agent = withOtelSpan(
    "invoke_agent lead",
    agentWith(chat, [delegate], session, withOtelTools(sequential)),
    { "gen_ai.operation.name": "invoke_agent", "gen_ai.agent.name": "lead" },
  );

  return text(agent({ messages: [user(textPart("Research Peru."))] }));
};
// #endregion wiring

test("withOtelSpan + withOtelTools nest invoke_agent -> chat / execute_tool -> child invoke_agent -> chat / execute_tool", async () => {
  recordedSpans.length = 0;

  const childModel: Provider<AnyMessage, Part> = async function* ({ messages }) {
    const out = toldSince(messages);
    if (out.length === 0) {
      yield calls("c-child", "lookup", { q: "capital" });
      yield {
        type: "end",
        reason: "stop",
        model: "claude-opus-5-5",
        id: "msg_c1",
        usage: { input: 200, output: 30, cacheRead: 100, cacheWrite: 50, reasoning: 12 },
      } satisfies End;
      return;
    }
    yield textPart(`Lima (${out[0]})`);
    yield {
      type: "end",
      reason: "stop",
      model: "claude-opus-5-5",
      id: "msg_c2",
      usage: { input: 350, output: 20, cacheRead: 200 },
    } satisfies End;
  };

  const leadModel = standIn((messages) => {
    const out = toldSince(messages);
    return out.length === 0
      ? [calls("c-lead", "delegate", { task: "Find capital of Peru" })]
      : [textPart(`Answer: ${out[0]}`)];
  });

  const answer = await runTracedHierarchy(leadModel, childModel);
  assert.equal(answer, "Answer: Lima (fact(capital))");

  // Every span closed cleanly
  assert.ok(recordedSpans.every((s) => s.ended));

  const byName = (name: string) => recordedSpans.filter((s) => s.name === name);
  const leadRoot = byName("invoke_agent lead")[0]!;
  const delegateTool = byName("execute_tool delegate")[0]!;
  const childRoot = byName("invoke_agent researcher")[0]!;
  const lookupTool = byName("execute_tool lookup")[0]!;
  const chats = byName("chat");

  assert.equal(leadRoot.parentId, undefined);
  assert.equal(delegateTool.parentId, leadRoot.id);
  assert.equal(childRoot.parentId, delegateTool.id);
  assert.equal(lookupTool.parentId, childRoot.id);

  // 2 lead chats parented under leadRoot, 2 child chats parented under childRoot
  assert.equal(chats.filter((c) => c.parentId === leadRoot.id).length, 2);
  assert.equal(chats.filter((c) => c.parentId === childRoot.id).length, 2);

  // Check OTel GenAI Semantic Convention attributes on child chat spans
  const childChats = chats.filter((c) => c.parentId === childRoot.id);
  const childChat1 = childChats[0]!;
  const childChat2 = childChats[1]!;
  assert.equal(childChat1.attributes["gen_ai.response.model"], "claude-opus-5-5");
  assert.equal(childChat1.attributes["gen_ai.response.id"], "msg_c1");
  assert.equal(childChat1.attributes["gen_ai.usage.input_tokens"], 200);
  assert.equal(childChat1.attributes["gen_ai.usage.output_tokens"], 30);
  assert.equal(childChat1.attributes["gen_ai.usage.cache_read.input_tokens"], 100);
  assert.equal(childChat1.attributes["gen_ai.usage.cache_creation.input_tokens"], 50);
  assert.equal(childChat1.attributes["gen_ai.usage.reasoning.output_tokens"], 12);
  assert.deepEqual(childChat1.attributes["gen_ai.response.finish_reasons"], ["stop"]);
  assert.equal(typeof childChat1.attributes["gen_ai.client.ttft_ms"], "number");
  assert.equal(childChat2.attributes["gen_ai.usage.reasoning.output_tokens"], undefined);
});

test("parallel swarm branches keep independent AsyncLocalStorage parent spans and early break closes spans", async () => {
  recordedSpans.length = 0;

  const makeWorker = (label: string) => {
    const session = memorySession();
    const m: Provider<AnyMessage, Part> = withOtelSpan(
      `chat ${label}`,
      async function* () {
        await new Promise((r) => setTimeout(r, label === "w1" ? 15 : 5));
        yield textPart(`done-${label}`);
        yield { type: "end", reason: "stop" } satisfies End;
      },
    );
    return withOtelSpan(`invoke_agent ${label}`, agentWith(m, [], session, parallel));
  };

  const w1 = makeWorker("w1");
  const w2 = makeWorker("w2");
  const results = await Promise.all([
    text(w1({ messages: [user(textPart("task 1"))] })),
    text(w2({ messages: [user(textPart("task 2"))] })),
  ]);
  assert.deepEqual(results, ["done-w1", "done-w2"]);

  const root1 = recordedSpans.find((s) => s.name === "invoke_agent w1")!;
  const root2 = recordedSpans.find((s) => s.name === "invoke_agent w2")!;
  const chat1 = recordedSpans.find((s) => s.name === "chat w1")!;
  const chat2 = recordedSpans.find((s) => s.name === "chat w2")!;
  assert.equal(chat1.parentId, root1.id);
  assert.equal(chat2.parentId, root2.id);

  // Early consumer break still closes the span and runs inner cleanup
  recordedSpans.length = 0;
  let cleanedUp = false;
  const streaming: Provider<AnyMessage, Part> = async function* () {
    try {
      yield textPart("chunk-1");
      yield textPart("chunk-2");
      yield { type: "end", reason: "stop" } satisfies End;
    } finally {
      cleanedUp = true;
    }
  };
  const spanned = withOtelSpan("chat early-break", streaming);
  for await (const _chunk of spanned({ messages: [user(textPart("hi"))] })) {
    break;
  }
  assert.equal(cleanedUp, true);
  assert.equal(recordedSpans.length, 1);
  assert.equal(recordedSpans[0]!.ended, true);
});

// #region braintrust-otel
export const braintrustSpanAttributes = (
  kind: "llm" | "task" | "tool",
): Attributes => ({
  "braintrust.span_attributes": JSON.stringify({ type: kind }),
});

/**
 * Wraps an outer agent `Provider` to record a redacted, vendor-neutral
 * `AnyMessage[]` snapshot (`stripped(request.messages)`) on the root OTel span.
 * Traces promoted to a Braintrust Dataset replay directly through `parseMessages()`
 * and `cleaned()` without format translation.
 */
export const withBraintrustRootInput = <
  R extends Pick<Request<AnyMessage>, "messages">,
  Out extends Part,
>(
  name: string,
  provider: Takes<R, Out>,
  redact: (raw: string) => string = (raw) => raw,
  tracer: Tracer = trace.getTracer("ai-patterns"),
): Takes<R, Out> =>
  async function* (request) {
    const wrapped = withOtelSpan(
      name,
      provider,
      {
        "gen_ai.operation.name": "invoke_agent",
        ...braintrustSpanAttributes("task"),
        "braintrust.input_json": redact(
          JSON.stringify({ messages: stripped(request.messages) }),
        ),
      },
      tracer,
    );
    yield* wrapped(request);
  };
// #endregion braintrust-otel

test("withBraintrustRootInput records redacted stripped AnyMessage[] that round-trips through parseMessages", async () => {
  recordedSpans.length = 0;

  const foreignNative: NativePart = {
    type: "native",
    provider: "openai",
    value: { encrypted_content: "opaque" },
  };
  const redactSecrets = (raw: string) => raw.replaceAll("sk-secret-123", "[REDACTED]");

  const agent = withBraintrustRootInput(
    "invoke_agent support",
    standIn(() => [textPart("Handled.")]),
    redactSecrets,
  );

  const history: AnyMessage[] = [
    user(textPart("Check token sk-secret-123")),
    { from: "model", content: [foreignNative, textPart("Checking.")], end: "stop" },
    user(textPart("Status?")),
  ];

  const reply = await text(agent({ messages: history }));
  assert.equal(reply, "Handled.");

  const root = recordedSpans.find((s) => s.name === "invoke_agent support");
  assert.ok(root);
  assert.equal(root.ended, true);
  assert.equal(root.attributes["braintrust.span_attributes"], JSON.stringify({ type: "task" }));

  const rawInput = root.attributes["braintrust.input_json"];
  assert.equal(typeof rawInput, "string");
  assert.equal((rawInput as string).includes("sk-secret-123"), false);
  assert.equal((rawInput as string).includes("[REDACTED]"), true);

  const parsedPayload = JSON.parse(rawInput as string) as { messages: unknown };
  const replayedHistory = parseMessages(parsedPayload.messages);
  assert.equal(replayedHistory.length, 3);
  assert.equal(
    replayedHistory[1]!.from === "model" &&
      replayedHistory[1]!.content.some((p) => p.type === "native"),
    false,
  );
});
