import assert from "node:assert/strict";
import { test } from "node:test";
import {
  collect,
  text,
  textPart,
  user,
  type AnyMessage,
  type End,
  type Part,
  type Provider,
  type TextPart,
  type ToolCall,
} from "@ai-patterns/conversation";
import { agentWith, memorySession, parallel, tool } from "@ai-patterns/agent-loop";
import {
  agentDepth,
  askSchema,
  breadcrumb,
  createAskChannel,
  createSpans,
  foldSpan,
  spanEnd,
  spanResult,
  toRoseTree,
  type AskCancelCause,
  type AskChannel,
  type AskEvent,
  type FormInteraction,
  type OpenAsk,
  type SpanEvent,
  type SpanForest,
} from "./spans.ts";
import { nodeAmbient } from "./node.ts";

type Model = Provider<AnyMessage, Part>;

const delay = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

const callPart = (id: string, name: string, input: unknown): ToolCall => ({
  type: "tool_call",
  id,
  name,
  input,
});

const textIn = (parts: readonly Part[]): string =>
  parts
    .filter((p): p is TextPart => p.type === "text")
    .map((p) => p.text)
    .join("");

const lastAsked = (messages: readonly AnyMessage[]): string =>
  textIn(messages.findLast((m) => m.from === "user")?.content ?? []);

const toldSince = (messages: readonly AnyMessage[]): string[] =>
  messages
    .slice(messages.findLastIndex((m) => m.from === "user") + 1)
    .flatMap((m) =>
      m.from === "tool" ? m.content.map((r) => textIn(r.content)) : [],
    );

const standIn = (
  turn: (messages: readonly AnyMessage[]) => readonly Part[],
): Model =>
  async function* ({ messages }) {
    yield* turn(messages);
    const stop: End = { type: "end", reason: "stop", usage: { input: 10, output: 5 } };
    yield stop;
  };

test("multi-level parallel scope/provider/answer builds Rose Tree with zero scope chunk echo and survives JSON round-trip", async () => {
  const wireEvents: SpanEvent<string>[] = [];
  let forest: SpanForest<string> = new Map();

  const spans = createSpans<string>(nodeAmbient(), (ev) => {
    wireEvents.push(ev);
    forest = foldSpan(forest, ev);
  });

  const lookup = tool(
    {
      name: "lookup",
      description: "Look up a value.",
      schema: { type: "object", properties: { key: { type: "string" } }, required: ["key"] },
    },
    async ({ key }) => {
      spans.emit(`hit:${key}`);
      return [textPart(`val:${key}`)];
    },
  );

  const workerModel = spans.provider(
    "chat",
    standIn((messages) => {
      const [res] = toldSince(messages);
      const q = lastAsked(messages);
      return res === undefined
        ? [callPart("call_0", "lookup", { key: q })]
        : [textPart(`worker(${res})`)];
    }),
  );

  const spawnWorker = (label: string) =>
    spans.scope(
      `worker:${label}`,
      agentWith(workerModel, [lookup], memorySession(), (a) =>
        parallel(spans.answer(a)),
      ),
    );

  const delegate = tool(
    {
      name: "delegate",
      description: "Delegate work.",
      schema: { type: "object", properties: { key: { type: "string" } }, required: ["key"] },
    },
    async ({ key }, { signal }) => {
      assert.equal(agentDepth(forest, spans.currentId()), 1);
      const reply = await text(
        spawnWorker(key)({ messages: [user(textPart(key))], signal }),
      );
      return [textPart(reply)];
    },
  );

  const leadModel = spans.provider(
    "chat",
    standIn((messages) => {
      const results = toldSince(messages);
      return results.length === 0
        ? [
            callPart("call_0", "delegate", { key: "alpha" }),
            callPart("call_1", "delegate", { key: "beta" }),
          ]
        : [textPart(results.join(" | "))];
    }),
  );

  const lead = spans.scope(
    "lead",
    agentWith(leadModel, [delegate], memorySession(), (a) =>
      parallel(spans.answer(a)),
    ),
  );

  const out = await text(lead({ messages: [user(textPart("run"))] }));
  assert.equal(out, "worker(val:alpha) | worker(val:beta)");

  // Exact Rose Tree structure via `toRoseTree()`.
  const roots = toRoseTree(forest);
  assert.equal(roots.length, 1);
  const root = roots[0]!;
  assert.equal(root.node.name, "lead");
  assert.equal(root.node.kind, "scope");
  assert.equal(root.node.status, "done");
  assert.equal(root.node.chunks.length, 0); // scope spans do NOT echo leaf chat chunks

  // Leaf `chat` spans DO record chunks (including terminal `End`).
  const leadChats = root.children.filter((c) => c.node.kind === "provider");
  assert.equal(leadChats.length, 2);
  assert.ok(leadChats[0]!.node.chunks.length > 0);
  assert.equal(spanEnd(leadChats[0]!.node)?.reason, "stop");
  assert.equal(spanEnd(leadChats[0]!.node)?.usage?.output, 5);
  assert.equal(spanEnd(root.node), undefined);

  // Duplicate `call_0` IDs across lead (`delegate`) and workers (`lookup`) got distinct spanIds.
  const call0Nodes = [...forest.values()].filter((n) => n.toolCallId === "call_0");
  assert.equal(call0Nodes.length, 3);
  assert.equal(new Set(call0Nodes.map((n) => n.id)).size, 3);

  const lookupAlpha = call0Nodes.find(
    (n) => n.name === "lookup" && (n.input as { key?: string })?.key === "alpha",
  )!;
  assert.deepEqual(breadcrumb(forest, lookupAlpha.id), [
    "lead",
    "delegate",
    "worker:alpha",
    "lookup",
  ]);
  assert.equal(agentDepth(forest, lookupAlpha.id), 2);
  assert.deepEqual(lookupAlpha.details, ["hit:alpha"]);
  const lookupRes = spanResult(lookupAlpha);
  assert.equal(lookupRes?.type, "tool_result");
  assert.equal(lookupRes?.id, "call_0");
  assert.equal(lookupRes?.error, undefined);
  assert.equal(textIn(lookupRes?.content ?? []), "val:alpha");

  // JSON round-trip over wire events reconstructs an identical Rose Tree.
  const roundTripped = JSON.parse(JSON.stringify(wireEvents)) as SpanEvent<string>[];
  let replayed: SpanForest<string> = new Map();
  for (const ev of roundTripped) replayed = foldSpan(replayed, ev);
  assert.deepEqual(toRoseTree(replayed), roots);
});

test("unowned tool calls emit span_discard and leave no phantom nodes", async () => {
  let forest: SpanForest<string> = new Map();
  const spans = createSpans<string>(nodeAmbient(), (ev) => {
    forest = foldSpan(forest, ev);
  });

  const wrapped = spans.answer(async () => null);
  const res = await wrapped(callPart("ext-1", "external_approval", { ok: true }));
  assert.equal(res, null);
  assert.equal(forest.size, 0);
  assert.deepEqual(toRoseTree(forest), []);
});

test("spans.answer records full ToolResult via span_chunk (preserving FilePart and soft error) while keeping node.error for throws", async () => {
  let forest: SpanForest<string> = new Map();
  const spans = createSpans<string>(nodeAmbient(), (ev) => {
    forest = foldSpan(forest, ev);
  });

  const softFail = spans.answer(async (call) => ({
    type: "tool_result",
    id: call.id,
    error: true,
    content: [
      textPart("element not found"),
      { type: "file", mediaType: "image/png", data: "iVBORw0KGgo=" },
    ],
  }));
  await softFail(callPart("c-soft", "click", { selector: "#missing" }));

  const hardThrow = spans.answer(async () => {
    throw new Error("socket reset");
  });
  await assert.rejects(
    async () => hardThrow(callPart("c-throw", "fetch", { url: "https://example.test" })),
    /socket reset/,
  );

  const [softNode, throwNode] = [...forest.values()];
  assert.equal(softNode!.status, "error");
  assert.equal(softNode!.error, undefined);
  const res = spanResult(softNode!);
  assert.equal(res?.error, true);
  assert.equal(res?.content.length, 2);
  assert.equal(res?.content[1]?.type, "file");

  assert.equal(throwNode!.status, "error");
  assert.equal(throwNode!.error, "socket reset");
  assert.equal(spanResult(throwNode!), undefined);
});

test("early consumer break closes span as cancelled and cancels parked asks via onSpanClose", async () => {
  type I = { confirm: { req: string; res: boolean } };
  let forest: SpanForest<string> = new Map();
  let asks!: ReturnType<typeof createAskChannel<I>>;

  const spans = createSpans<string>(
    nodeAmbient(),
    (ev) => {
      forest = foldSpan(forest, ev);
    },
    (spanId) => asks.cancelBySpan(spanId),
  );
  asks = createAskChannel<I>(() => spans.currentId());

  let askRejected = false;
  let innerFinallyRan = false;
  const slowProvider: Model = async function* () {
    const p = asks.ask("confirm", "proceed?").catch(() => {
      askRejected = true;
    });
    try {
      yield textPart("chunk-1");
      await p;
      yield textPart("chunk-2");
    } finally {
      innerFinallyRan = true;
    }
  };

  const wrapped = spans.provider("slow", slowProvider);
  for await (const chunk of wrapped({ messages: [user(textPart("hi"))] })) {
    assert.equal(chunk.type, "text");
    break;
  }

  await delay(5);
  assert.equal(innerFinallyRan, true);
  assert.equal(askRejected, true);
  assert.equal(asks.pending().length, 0);
  const node = [...forest.values()][0]!;
  assert.equal(node.status, "cancelled");
});

test("AskChannel supports multiple concurrent asks on one span, out-of-order respond(), AbortSignal, and JSON events", async () => {
  type I = { q: { req: string; res: string } };
  const askLog: AskEvent<I>[] = [];
  const opens: OpenAsk<I>[] = [];
  let forest: SpanForest<string> = new Map();

  const spans = createSpans<string>(nodeAmbient(), (ev) => {
    forest = foldSpan(forest, ev);
  });
  const asks = createAskChannel<I>(
    () => spans.currentId(),
    (ev) => {
      askLog.push(ev);
      if (ev.type === "ask_open") opens.push(ev);
    },
  );

  const dualTool = tool(
    { name: "dual", description: "Concurrent asks.", schema: { type: "object", properties: {} } },
    async (_input, { signal }) => {
      const spanId = spans.currentId();
      const [a, b] = await Promise.all([
        asks.ask("q", "first?", signal, spanId),
        asks.ask("q", "second?", signal, spanId),
      ]);
      return [textPart(`${a}+${b}`)];
    },
  );

  const model = standIn((messages) => {
    const [res] = toldSince(messages);
    return res === undefined
      ? [callPart("c-dual", "dual", {})]
      : [textPart(res)];
  });

  const agent = spans.scope(
    "root",
    agentWith(model, [dualTool], memorySession(), (a) =>
      parallel(spans.answer(a)),
    ),
  );

  const run = text(agent({ messages: [user(textPart("go"))] }));
  while (opens.length < 2) await delay(5);

  assert.equal(opens[0]!.spanId, opens[1]!.spanId);
  assert.notEqual(opens[0]!.askId, opens[1]!.askId);

  // Answer second before first; duplicate respond returns false.
  assert.equal(asks.respond(opens[1]!.askId, "B"), true);
  assert.equal(asks.respond(opens[1]!.askId, "B2"), false);
  assert.equal(asks.respond(opens[0]!.askId, "A"), true);

  assert.equal(await run, "A+B");
  assert.equal(asks.pending().length, 0);

  // AskEvents are plain JSON-serializable.
  const cloned = JSON.parse(JSON.stringify(askLog)) as AskEvent<I>[];
  assert.equal(cloned.length, 4);
  assert.equal(cloned.filter((e) => e.type === "ask_closed" && !e.cancelled).length, 2);

  // AbortSignal rejects both pre-aborted and in-flight asks cleanly.
  const preAborted = new AbortController();
  preAborted.abort(new DOMException("already gone", "AbortError"));
  await assert.rejects(
    asks.ask("q", "nope", preAborted.signal),
    /already gone/,
  );

  const liveAc = new AbortController();
  const inflight = asks.ask("q", "wait", liveAc.signal);
  assert.equal(asks.pending().length, 1);
  liveAc.abort(new DOMException("stop now", "AbortError"));
  await assert.rejects(inflight, /stop now/);
  assert.equal(asks.pending().length, 0);

  // cancelAll rejects remaining asks.
  const p = asks.ask("q", "hang");
  asks.cancelAll(new Error("shutdown"));
  await assert.rejects(p, /shutdown/);
  assert.ok(forest.size > 0);
});

test("askSchema infers typed reply and validates user input with parse()", async () => {
  const asks = createAskChannel<FormInteraction>(
    () => "span-1",
    (ev) => {
      if (ev.type === "ask_open") {
        queueMicrotask(() => {
          if (ev.req.message === "valid") {
            asks.respond(ev.askId, { env: "prod", retries: 3 });
          } else {
            asks.respond(ev.askId, { env: "invalid-env", retries: "bad" });
          }
        });
      }
    },
  );

  const schema = {
    type: "object",
    properties: {
      env: { enum: ["staging", "prod"] },
      retries: { type: "number" },
    },
    required: ["env", "retries"],
  } as const;

  const valid = await askSchema(asks, schema, "valid");
  const env: "staging" | "prod" = valid.env;
  const retries: number = valid.retries;
  assert.equal(env, "prod");
  assert.equal(retries, 3);

  await assert.rejects(askSchema(asks, schema, "invalid"));
});

test("toRoseTree preserves orphans, self-cycles, and disconnected multi-node cycles and reports cycles via onCycle", () => {
  let forest: SpanForest<string> = new Map();
  forest = foldSpan(forest, {
    type: "span_open",
    id: "orphan",
    parentId: "missing-parent",
    kind: "tool",
    name: "orphan-tool",
    startedAt: 1,
  });
  forest = foldSpan(forest, {
    type: "span_open",
    id: "self",
    parentId: "self",
    kind: "scope",
    name: "self-scope",
    startedAt: 2,
  });
  // Disconnected 2-node cycle (`cyc-a <-> cyc-b`) with a descendant (`cyc-child -> cyc-b`)
  // inserted before the cycle nodes to verify the upward walk lands on the cycle itself.
  forest = foldSpan(forest, {
    type: "span_open",
    id: "cyc-child",
    parentId: "cyc-b",
    kind: "tool",
    name: "hanging-tool",
    startedAt: 3,
  });
  forest = foldSpan(forest, {
    type: "span_open",
    id: "cyc-a",
    parentId: "cyc-b",
    kind: "scope",
    name: "cycle-a",
    startedAt: 4,
  });
  forest = foldSpan(forest, {
    type: "span_open",
    id: "cyc-b",
    parentId: "cyc-a",
    kind: "scope",
    name: "cycle-b",
    startedAt: 5,
  });

  const cycles: (readonly string[])[] = [];
  const roots = toRoseTree(forest, { onCycle: (ids) => cycles.push(ids) });

  // Orphan is promoted without firing `onCycle`; self-cycle and disconnected cycle
  // each become one cohesive root, preserving all 5 nodes without dropping any.
  assert.deepEqual(
    roots.map((r) => r.node.id),
    ["orphan", "self", "cyc-b"],
  );
  const cycRoot = roots[2]!;
  assert.deepEqual(
    cycRoot.children.map((c) => c.node.id),
    ["cyc-child", "cyc-a"],
  );
  assert.deepEqual(cycles, [["self"], ["cyc-b", "cyc-a"]]);
  assert.deepEqual(breadcrumb(forest, "self"), ["self-scope"]);
  assert.deepEqual(breadcrumb(forest, "cyc-child"), ["cycle-a", "cycle-b", "hanging-tool"]);

  // Strict callers can turn `onCycle` into a hard assertion error.
  assert.throws(
    () =>
      toRoseTree(forest, {
        onCycle: (ids) => {
          throw new Error(`Cycle detected: ${ids.join(" -> ")}`);
        },
      }),
    /Cycle detected: self/,
  );
});

test("createSpans and createAskChannel support deterministic makeId and now hooks", async () => {
  type I = { approve: { req: string; res: boolean } };
  let tick = 1000;
  let forest: SpanForest<string> = new Map();
  const seenAsks: AskEvent<I>[] = [];

  const spans = createSpans<string>(
    nodeAmbient(),
    (ev) => {
      forest = foldSpan(forest, ev);
    },
    undefined,
    {
      makeId: ({ kind, name, parentId, toolCallId }) =>
        `${parentId ?? "root"}/${kind}:${toolCallId ?? name}`,
      now: () => (tick += 10),
    },
  );

  const asks = createAskChannel<I>(
    () => spans.currentId(),
    (ev) => {
      seenAsks.push(ev);
      if (ev.type === "ask_open") {
        queueMicrotask(() => asks.respond(ev.askId, true));
      }
    },
    {
      makeId: ({ spanId, kind }) => `${spanId ?? "root"}:${kind}`,
      now: () => (tick += 10),
    },
  );

  const wrappedAnswer = spans.answer(async (call) => {
    const ok = await asks.ask("approve", call.name);
    return { type: "tool_result", id: call.id, content: [textPart(String(ok))] };
  });

  const wrappedScope = spans.scope("lead", async function* () {
    const res = await wrappedAnswer(callPart("call_7", "bash", { cmd: "ls" }));
    yield res!;
    yield { type: "end", reason: "stop" };
  });

  for await (const _ of wrappedScope({ messages: [user(textPart("go"))] })) {
    // consume
  }

  const roots = toRoseTree(forest);
  assert.equal(roots.length, 1);
  assert.equal(roots[0]!.node.id, "root/scope:lead");
  assert.equal(roots[0]!.node.startedAt, 1010);
  assert.equal(roots[0]!.node.endedAt, 1060);
  assert.equal(roots[0]!.children[0]!.node.id, "root/scope:lead/tool:call_7");
  assert.equal(roots[0]!.children[0]!.node.startedAt, 1020);
  assert.equal(roots[0]!.children[0]!.node.endedAt, 1050);
  assert.deepEqual(seenAsks, [
    {
      type: "ask_open",
      askId: "root/scope:lead/tool:call_7:approve",
      spanId: "root/scope:lead/tool:call_7",
      kind: "approve",
      req: "bash",
      openedAt: 1030,
    },
    {
      type: "ask_closed",
      askId: "root/scope:lead/tool:call_7:approve",
      spanId: "root/scope:lead/tool:call_7",
      kind: "approve",
      openedAt: 1030,
      closedAt: 1040,
      cancelled: false,
    },
  ]);
});

test("AskEvent captures timing, cancelCause, and non-secret Meta with JSON round-trip and edge-case invariants", async () => {
  type Interactions = FormInteraction & {
    approve: { req: { readonly cmd: string }; res: { readonly token: string } };
  };
  // Interface without index signature verifies `Meta = unknown` acceptably types interfaces.
  interface AuditMeta {
    readonly actor: string;
    readonly surface?: string;
    readonly note?: string;
  }

  let clock = 5000;
  let nowCalls = 0;
  let makeIdCalls = 0;
  const events: AskEvent<Interactions, AuditMeta>[] = [];

  const asks: AskChannel<Interactions, AuditMeta> = createAskChannel<
    Interactions,
    AuditMeta
  >(
    () => undefined,
    (ev) => {
      events.push(ev);
    },
    {
      makeId: ({ kind }) => `a-${++makeIdCalls}-${kind}`,
      now: () => {
        nowCalls++;
        return (clock += 100);
      },
    },
  );

  // 1. Pre-aborted AbortSignal rejects immediately with zero events, makeId, or now calls.
  const preAborted = new AbortController();
  preAborted.abort(new DOMException("already aborted", "AbortError"));
  await assert.rejects(
    asks.ask("approve", { cmd: "rm -rf /" }, preAborted.signal),
    /already aborted/,
  );
  assert.equal(events.length, 0);
  assert.equal(makeIdCalls, 0);
  assert.equal(nowCalls, 0);

  // 2. respond() with Meta records openedAt/closedAt/kind/meta without leaking raw `res`.
  const pRespond = asks.ask("approve", { cmd: "npm test" }, undefined, "span-1");
  const pendingSnap = asks.pending();
  assert.equal(pendingSnap.length, 1);
  assert.equal(pendingSnap[0]!.openedAt, 5100);

  const secretReply = { token: "super-secret-token-123" };
  assert.equal(
    asks.respond("a-1-approve", secretReply, {
      actor: "alice",
      surface: "tui",
    }),
    true,
  );
  assert.deepEqual(await pRespond, secretReply);

  const closedRespond = events.at(-1)!;
  assert.equal(closedRespond.type, "ask_closed");
  assert.equal(closedRespond.cancelled, false);
  assert.equal("cancelCause" in closedRespond, false);
  assert.equal(closedRespond.kind, "approve");
  assert.equal(closedRespond.openedAt, 5100);
  assert.equal(closedRespond.closedAt, 5200);
  assert.deepEqual(closedRespond.meta, { actor: "alice", surface: "tui" });
  assert.equal(JSON.stringify(closedRespond).includes("super-secret-token-123"), false);

  // 3. Duplicate or unknown respond()/cancel() with meta returns false, emits no event, and does not invoke now().
  const nowBeforeDup = nowCalls;
  const eventsBeforeDup = events.length;
  assert.equal(
    asks.respond("a-1-approve", secretReply, { actor: "dup" }),
    false,
  );
  assert.equal(
    asks.cancel("a-1-approve", new Error("late"), { actor: "dup" }),
    false,
  );
  assert.equal(
    asks.respond("does-not-exist", secretReply, { actor: "ghost" }),
    false,
  );
  assert.equal(
    asks.cancel("does-not-exist", undefined, { actor: "ghost" }),
    false,
  );
  assert.equal(nowCalls, nowBeforeDup);
  assert.equal(events.length, eventsBeforeDup);

  // 4. Explicit cancel() with non-Error / Symbol reason and meta.
  const symReason = Symbol("internal-cancel-secret");
  const pCancel = asks.ask("approve", { cmd: "git push" }, undefined, "span-2");
  assert.equal(
    asks.cancel("a-2-approve", symReason, { actor: "bob", note: "denied" }),
    true,
  );
  await assert.rejects(pCancel, (err) => err === symReason);
  const closedCancel = events.at(-1)!;
  assert.equal(closedCancel.type, "ask_closed");
  assert.equal(closedCancel.cancelled, true);
  if (closedCancel.type === "ask_closed" && closedCancel.cancelled) {
    const cause: AskCancelCause = closedCancel.cancelCause;
    assert.equal(cause, "cancel");
  }
  assert.deepEqual(closedCancel.meta, { actor: "bob", note: "denied" });

  // 5. cancelBySpan() with plain-object reason and meta.
  const objReason = { secret: "db-password-leak" };
  const pSpan = asks.ask("approve", { cmd: "migrate" }, undefined, "span-3");
  asks.cancelBySpan("span-3", objReason, { actor: "system" });
  await assert.rejects(pSpan, (err) => err === objReason);
  const closedSpan = events.at(-1)!;
  assert.equal(closedSpan.type, "ask_closed");
  assert.equal(closedSpan.cancelCause, "span_closed");
  assert.deepEqual(closedSpan.meta, { actor: "system" });
  assert.equal(JSON.stringify(closedSpan).includes("db-password-leak"), false);

  // 6. cancelAll() with Error message (must not leak internal message) and undefined reason + meta.
  const pAll1 = asks.ask("approve", { cmd: "a" });
  const pAll2 = asks.ask("approve", { cmd: "b" });
  asks.cancelAll(new Error("internal-stack-secret"), { actor: "shutdown" });
  await assert.rejects(pAll1, /internal-stack-secret/);
  await assert.rejects(pAll2, /internal-stack-secret/);
  const closedAll = events.slice(-2);
  for (const ev of closedAll) {
    assert.equal(ev.type, "ask_closed");
    assert.equal(ev.cancelCause, "cancel_all");
    assert.equal("spanId" in ev, false);
    assert.deepEqual(ev.meta, { actor: "shutdown" });
    assert.equal(JSON.stringify(ev).includes("internal-stack-secret"), false);
  }

  const pAllDefault = asks.ask("approve", { cmd: "c" });
  asks.cancelAll(undefined, { actor: "default-shutdown" });
  await assert.rejects(
    pAllDefault,
    (err) => err instanceof DOMException && err.name === "AbortError",
  );
  const closedAllDefault = events.at(-1)!;
  assert.equal(closedAllDefault.type, "ask_closed");
  assert.equal(closedAllDefault.cancelCause, "cancel_all");
  assert.deepEqual(closedAllDefault.meta, { actor: "default-shutdown" });

  // 7. In-flight AbortController.abort() (including Symbol reason) -> cancelCause: "abort", no meta key.
  const ac = new AbortController();
  const symAbort = Symbol("abort-sym");
  const pAbort = asks.ask("approve", { cmd: "wait" }, ac.signal);
  ac.abort(symAbort);
  await assert.rejects(pAbort, (err) => err === symAbort);
  const closedAbort = events.at(-1)!;
  assert.equal(closedAbort.type, "ask_closed");
  assert.equal(closedAbort.cancelCause, "abort");
  assert.equal("meta" in closedAbort, false);

  // 8. In-flight AbortSignal.timeout() -> portable cancelCause: "timeout".
  const pTimeout = asks.ask(
    "approve",
    { cmd: "slow" },
    AbortSignal.timeout(10),
  );
  await assert.rejects(pTimeout, (err) =>
    typeof err === "object" &&
    err !== null &&
    "name" in err &&
    (err as { name?: unknown }).name === "TimeoutError",
  );
  const closedTimeout = events.at(-1)!;
  assert.equal(closedTimeout.type, "ask_closed");
  assert.equal(closedTimeout.cancelCause, "timeout");
  assert.equal("meta" in closedTimeout, false);

  // 9. Every emitted AskEvent round-trips cleanly through JSON with exact key fidelity.
  assert.deepEqual(JSON.parse(JSON.stringify(events)), events);
});

test("synchronous respond() inside ask_open callback captures openedAt before closedAt", async () => {
  type I = { confirm: { req: string; res: boolean } };
  let tick = 100;
  const log: AskEvent<I>[] = [];

  const asks = createAskChannel<I>(
    () => "span-sync",
    (ev) => {
      log.push(ev);
      if (ev.type === "ask_open") {
        asks.respond(ev.askId, true);
      }
    },
    { now: () => ++tick },
  );

  const ok = await asks.ask("confirm", "proceed?");
  assert.equal(ok, true);
  assert.equal(log.length, 2);
  const [openEv, closeEv] = log;
  assert.equal(openEv!.type, "ask_open");
  assert.equal(closeEv!.type, "ask_closed");
  if (openEv!.type === "ask_open" && closeEv!.type === "ask_closed") {
    assert.equal(openEv.openedAt, 101);
    assert.equal(closeEv.openedAt, 101);
    assert.equal(closeEv.closedAt, 102);
    assert.ok(closeEv.openedAt < closeEv.closedAt);
  }
});

// Typed Ends flow through `spans.provider` and `spans.scope` into `collect()` (#143).
void (async (spans: ReturnType<typeof createSpans>) => {
  type CustomEnd = import("@ai-patterns/conversation").End<{
    vendor: { traceId: string };
  }>;
  const model: import("@ai-patterns/conversation").Takes<
    { messages: readonly import("@ai-patterns/conversation").AnyMessage[] },
    import("@ai-patterns/conversation").TextPart,
    CustomEnd
  > = async function* () {
    yield textPart("ok");
    yield { type: "end", reason: "stop", details: { vendor: { traceId: "t_1" } } };
  };
  const wrapped = spans.scope("agent", spans.provider("model", model));
  const [turn] = await collect(wrapped({ messages: [user(textPart("hi"))] }));
  if (turn?.from === "model") {
    const traceId: string | undefined = turn.details?.vendor?.traceId;
    void traceId;
  }

  // @ts-expect-error SpanAnswer uses `null` (not `undefined`) for unowned calls (#275)
  spans.answer(async () => undefined);
});
