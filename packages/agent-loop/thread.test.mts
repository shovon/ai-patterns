import assert from "node:assert/strict";
import test from "node:test";
import {
  isText,
  isToolResult,
  pendingToolCalls,
  textPart,
  toolFailure,
  toolResult,
  user,
  type AnyMessage,
  type End,
  type FilePart,
  type Part,
  type Provider,
  type Request,
  type ToolCall,
  type ToolResult,
} from "@ai-patterns/conversation";
import {
  agentWith,
  createThread,
  loop,
  loopWith,
  memorySession,
  sequential,
  tool,
  type Answer,
  type Execute,
  type LoopRequest,
} from "./agent-loop.ts";

const stopEnd: End = { type: "end", reason: "stop" };

const toolCall = (id: string, name: string, input: unknown = {}): ToolCall => ({
  type: "tool_call",
  id,
  name,
  input,
});

const drain = async <T,>(stream: AsyncIterable<T>): Promise<T[]> => {
  const out: T[] = [];
  for await (const item of stream) out.push(item);
  return out;
};

test("Execute receives request as optional 3rd argument in both loop() and agentWith()", async () => {
  type Req = LoopRequest & { readonly approved?: readonly string[] };
  const seenInStateless: (readonly string[] | undefined)[] = [];

  const model = async function* ({ messages }: Req): AsyncIterable<Part | End> {
    if (messages.at(-1)?.from === "tool") {
      yield textPart("done");
      yield stopEnd;
      return;
    }
    yield toolCall("c1", "act");
    yield stopEnd;
  };

  const answer: Answer = async (call) => toolResult(call, [textPart("ok")]);
  const stateless = loop(
    model,
    answer,
    (ans): Execute<Req> =>
      async function* (calls, signal, req) {
        seenInStateless.push(req?.approved);
        for (const call of calls) {
          const res = await ans(call, signal);
          if (res) yield res;
        }
      },
  );

  const chunks = await drain(
    stateless({ messages: [user(textPart("go"))], approved: ["c1"] }),
  );
  assert.deepEqual(seenInStateless, [["c1"]]);
  assert.ok(chunks.some((c) => isText(c) && c.text === "done"));

  // In stateful agentWith()/loopWith(), execute's request.messages must also include the in-flight model tool_call turn.
  const seenInStateful: (readonly AnyMessage[] | undefined)[] = [];
  const actTool = tool(
    { name: "act", description: "Act.", schema: { type: "object", properties: {} } },
    async () => [textPart("ok")],
  );
  const session = memorySession();
  const stateful = agentWith(
    model,
    [actTool],
    session,
    (ans): Execute<Req> =>
      async function* (calls, signal, req) {
        seenInStateful.push(req?.messages);
        for (const call of calls) {
          const res = await ans(call, signal);
          if (res) yield res;
        }
      },
  );
  await drain(stateful({ messages: [user(textPart("go"))], approved: ["c1"] }));
  assert.equal(seenInStateful.length, 1);
  assert.equal(seenInStateful[0]?.at(-1)?.from, "model");
  assert.equal(pendingToolCalls(seenInStateful[0] ?? [])[0]?.id, "c1");
});

test("createThread handles multi-turn send(), multimodal parts, and read-only messages()", async () => {
  let turns = 0;
  const model: Provider<AnyMessage, Part> = async function* ({ messages }) {
    turns++;
    const last = messages.at(-1);
    const txt =
      last?.from === "user"
        ? last.content
            .filter(isText)
            .map((p) => p.text)
            .join("")
        : "";
    yield textPart(`reply-${turns}:${txt}`);
    yield stopEnd;
  };

  const session = memorySession();
  const agent = agentWith(model, [], session);
  const thread = createThread(agent, session);

  const c1 = await drain(thread.send("hello"));
  assert.ok(c1.some((c) => isText(c) && c.text === "reply-1:hello"));

  const img: FilePart = {
    type: "file",
    mediaType: "image/png",
    data: "aGVsbG8=",
  };
  const c2 = await drain(thread.send([textPart("look"), img]));
  assert.ok(c2.some((c) => isText(c) && c.text === "reply-2:look"));

  const history = await thread.messages();
  assert.equal(history.length, 4);
  assert.equal(history[2]!.from, "user");
  assert.deepEqual(history[2]!.content[1], {
    type: "file",
    mediaType: "image/png",
    data: "aGVsbG8=",
  });
});

test("createThread supports durable stop-and-resume via Extra approval, denial ToolResult, and client-executed ToolResult", async () => {
  type ApprovalRequest = Request<AnyMessage> & {
    readonly approved?: readonly string[];
  };

  const executed: string[] = [];
  const mutating = tool(
    {
      name: "mutate",
      description: "Mutate state.",
      schema: {
        type: "object",
        properties: { target: { type: "string" } },
        required: ["target"],
      },
    },
    async ({ target }) => {
      executed.push(target);
      return [textPart(`mutated:${target}`)];
    },
  );

  let step = 0;
  const seenToolOutputs: string[] = [];
  const model = async function* ({
    messages,
  }: ApprovalRequest): AsyncIterable<Part | End> {
    const last = messages.at(-1);
    if (last?.from === "tool") {
      seenToolOutputs.push(
        last.content
          .flatMap((r) => r.content)
          .filter(isText)
          .map((p) => p.text)
          .join("\n"),
      );
      yield textPart(`finished-${step}`);
      yield stopEnd;
      return;
    }
    step++;
    if (step === 1) {
      yield toolCall("c_approve", "mutate", { target: "a" });
    } else if (step === 2) {
      yield toolCall("c_deny", "mutate", { target: "b" });
    } else {
      // Unowned client tool
      yield toolCall("c_client", "client_ask", { q: "name?" });
    }
    yield stopEnd;
  };

  const session = memorySession();
  const agent = agentWith(
    model,
    [mutating],
    session,
    (answer): Execute<ApprovalRequest> =>
      async function* (calls, signal, req) {
        const approved = new Set(req?.approved ?? []);
        for (const call of calls) {
          if (call.name === "mutate" && !approved.has(call.id)) return;
          const res = await answer(call, signal);
          if (res !== null) yield res;
        }
      },
  );
  const thread = createThread(agent, session);

  // 1. Pause -> approve via Extra (zero mutable closure slots)
  await drain(thread.send("do a"));
  const p1 = pendingToolCalls(await thread.messages());
  assert.equal(p1.length, 1);
  assert.equal(p1[0]!.id, "c_approve");

  // Cannot send() while paused
  await assert.rejects(() => drain(thread.send("blocked")), /pending/i);

  const r1 = await drain(thread.resume([], { approved: ["c_approve"] }));
  assert.ok(r1.some((c) => isText(c) && c.text === "finished-1"));
  assert.deepEqual(executed, ["a"]);
  assert.equal(seenToolOutputs[0], "mutated:a");

  // 2. Pause -> deny via ToolResult[]
  await drain(thread.send("do b"));
  const [p2] = pendingToolCalls(await thread.messages());
  assert.equal(p2?.id, "c_deny");
  const r2 = await drain(
    thread.resume([toolFailure(p2!, new Error("user declined b"))]),
  );
  assert.ok(r2.some((c) => isText(c) && c.text === "finished-2"));
  assert.deepEqual(executed, ["a"]); // b never executed
  assert.match(seenToolOutputs[1]!, /user declined b/);

  // 3. Unowned client tool -> client supplies ToolResult
  await drain(thread.send("ask client"));
  const [p3] = pendingToolCalls(await thread.messages());
  assert.equal(p3?.id, "c_client");
  const r3 = await drain(
    thread.resume([toolResult(p3!, [textPart("Alice")])]),
  );
  assert.ok(r3.some((c) => isText(c) && c.text === "finished-3"));
  assert.equal(seenToolOutputs[2], "Alice");

  // Cannot resume() when nothing is pending
  await assert.rejects(() => drain(thread.resume()), /No pending tool calls/);
});

test("createThread enforces single-flight, cancels in-flight tool with full teardown, and rolls back incomplete turn", async () => {
  let toolStarted!: () => void;
  const started = new Promise<void>((r) => {
    toolStarted = r;
  });
  let teardownFinished = false;

  const slowTool = tool(
    {
      name: "slow",
      description: "Waits until aborted, then performs async teardown.",
      schema: { type: "object", properties: {} },
    },
    async (_input, { signal }) => {
      toolStarted();
      await new Promise<void>((resolve, reject) => {
        const onAbort = () => {
          setTimeout(() => {
            teardownFinished = true;
            reject(signal?.reason ?? new DOMException("Aborted", "AbortError"));
          }, 40);
        };
        if (signal?.aborted) onAbort();
        else signal?.addEventListener("abort", onAbort, { once: true });
        void resolve;
      });
      return [textPart("unreachable")];
    },
  );

  const model: Provider<AnyMessage, Part> = async function* () {
    yield textPart("starting...");
    yield { type: "tool_call", id: "c_slow", name: "slow", input: {} };
    yield stopEnd;
  };

  const session = memorySession([
    user(textPart("prior")),
    { from: "model", content: [textPart("kept")], end: "stop" },
  ]);
  const agent = agentWith(model, [slowTool], session);
  const thread = createThread(agent, session);

  const runPromise = drain(thread.send("hang"));
  await started;

  // Overlapping send() rejects immediately
  await assert.rejects(() => drain(thread.send("overlap")), /active run/i);

  // cancel() awaits full async teardown and rollback before resolving
  const cancelPromise = thread.cancel("stop now");
  // Duplicate cancel() is idempotent
  await Promise.all([cancelPromise, thread.cancel("stop now")]);
  assert.equal(teardownFinished, true);

  await assert.rejects(() => runPromise, /AbortError|stop now/i);

  // Transcript rolled back cleanly to prior messages (no dangling user or orphaned tool_call)
  const after = await thread.messages();
  assert.equal(after.length, 2);
  assert.equal(pendingToolCalls(after).length, 0);
});

test("createThread cancel() inside for-await body does not deadlock and rolls back cleanly", async () => {
  let iteratorReturned = false;
  const model: Provider<AnyMessage, Part> = async function* () {
    try {
      yield textPart("chunk-1");
      yield textPart("chunk-2");
      yield stopEnd;
    } finally {
      iteratorReturned = true;
    }
  };

  const session = memorySession();
  const thread = createThread(agentWith(model, [], session), session);

  for await (const chunk of thread.send("stream")) {
    if (isText(chunk) && chunk.text === "chunk-1") {
      await thread.cancel("stop inside loop");
      break;
    }
  }

  assert.equal(iteratorReturned, true);
  assert.deepEqual(await thread.messages(), []);
});

test("createThread cancel() rolls back turn-1 pause and preserves turn-1 work on turn-2 pause", async () => {
  let turn = 0;
  const safeTool = tool(
    { name: "safe", description: "Safe.", schema: { type: "object", properties: {} } },
    async () => [textPart("safe-ok")],
  );
  const mutTool = tool(
    { name: "mut", description: "Mutating.", schema: { type: "object", properties: {} } },
    async () => [textPart("mut-ok")],
  );

  const model: Provider<AnyMessage, Part> = async function* () {
    turn++;
    if (turn === 1) {
      yield { type: "tool_call", id: "c_t1", name: "mut", input: {} };
    } else if (turn === 2) {
      yield { type: "tool_call", id: "c_t2_safe", name: "safe", input: {} };
    } else {
      yield { type: "tool_call", id: "c_t2_mut", name: "mut", input: {} };
    }
    yield stopEnd;
  };

  const session = memorySession();
  const agent = agentWith(
    model,
    [safeTool, mutTool],
    session,
    (answer) =>
      async function* (calls, signal) {
        for (const call of calls) {
          if (call.name === "mut") return;
          const res = await answer(call, signal);
          if (res !== null) yield res;
        }
      },
  );
  const thread = createThread(agent, session);

  // Idle cancel is a no-op
  await thread.cancel();

  // Turn-1 pause -> cancel rolls back cleanly to empty transcript
  await drain(thread.send("first"));
  assert.equal(pendingToolCalls(await thread.messages()).length, 1);
  await thread.cancel("nevermind");
  assert.deepEqual(await thread.messages(), []);

  // Turn 2: safe tool completes, then turn 3 pauses on mut -> cancel preserves safe work + attaches toolFailure
  await drain(thread.send("second"));
  assert.equal(pendingToolCalls(await thread.messages())[0]?.id, "c_t2_mut");
  await thread.cancel("abort step 2");
  const after = await thread.messages();
  assert.equal(pendingToolCalls(after).length, 0);
  assert.ok(after.length >= 4);
  const lastTool = after.at(-1);
  assert.equal(lastTool?.from, "tool");
  const failed = lastTool?.content[0] as ToolResult;
  assert.equal(failed.error, true);
  assert.match(
    failed.content
      .filter(isText)
      .map((p) => p.text)
      .join(""),
    /abort step 2/,
  );
});

test("createThread supports cross-restart resume and cancel on pre-persisted pendingToolCalls", async () => {
  type Req = LoopRequest & { readonly approved?: readonly string[] };
  const persisted: AnyMessage[] = [
    user(textPart("before restart")),
    {
      from: "model",
      content: [toolCall("c_persisted", "act")],
      end: "stop",
    },
  ];

  const act = tool(
    { name: "act", description: "Act.", schema: { type: "object", properties: {} } },
    async () => [textPart("ran-after-restart")],
  );
  const model = async function* ({ messages }: Req): AsyncIterable<Part | End> {
    if (messages.at(-1)?.from === "tool") {
      yield textPart("recovered");
      yield stopEnd;
      return;
    }
    yield textPart("unexpected");
    yield stopEnd;
  };

  // 1. Fresh Thread on persisted Session -> resume() works across restart
  const sessionA = memorySession(persisted);
  const agentA = agentWith(
    model,
    [act],
    sessionA,
    (answer): Execute<Req> =>
      async function* (calls, signal, req) {
        const ok = new Set(req?.approved ?? []);
        for (const c of calls) {
          if (!ok.has(c.id)) return;
          const res = await answer(c, signal);
          if (res) yield res;
        }
      },
  );
  const threadA = createThread(agentA, sessionA);
  const chunks = await drain(threadA.resume([], { approved: ["c_persisted"] }));
  assert.ok(chunks.some((c) => isText(c) && c.text === "recovered"));
  assert.equal(pendingToolCalls(await threadA.messages()).length, 0);

  // 2. Fresh Thread on persisted Session -> cancel() fails pending call cleanly without losing prior turn
  const sessionB = memorySession(persisted);
  const threadB = createThread(agentWith(model, [act], sessionB), sessionB);
  await threadB.cancel("stale after restart");
  const afterCancel = await threadB.messages();
  assert.equal(pendingToolCalls(afterCancel).length, 0);
  assert.equal(afterCancel.length, 3);
  assert.equal(afterCancel[2]?.from, "tool");
});

test("createThread enforces required Extra request fields and forwards them to model and execute", async () => {
  type TenantRequest = LoopRequest & { readonly tenantId: string };
  const seen: string[] = [];

  const ping = tool(
    { name: "ping", description: "Ping.", schema: { type: "object", properties: {} } },
    async () => [textPart("pong")],
  );

  const model = async function* (req: TenantRequest): AsyncIterable<Part | End> {
    seen.push(`model:${req.tenantId}`);
    if (req.messages.at(-1)?.from === "tool") {
      yield textPart("ok");
      yield stopEnd;
      return;
    }
    yield toolCall("c1", "ping");
    yield stopEnd;
  };

  const session = memorySession();
  const agent = agentWith(
    model,
    [ping],
    session,
    (answer): Execute<TenantRequest> =>
      async function* (calls, signal, req) {
        seen.push(`exec:${req?.tenantId}`);
        for (const c of calls) {
          const res = await answer(c, signal);
          if (res) yield res;
        }
      },
  );

  const thread = createThread(agent, session);
  await drain(thread.send("hi", { tenantId: "acme" }));
  assert.deepEqual(seen, ["model:acme", "exec:acme", "model:acme"]);
});

test("createThread preserves already-yielded ToolResult on cancellation and attaches toolFailure for remaining batch calls", async () => {
  const ran: string[] = [];
  const step1 = tool(
    { name: "step1", description: "Side effect 1.", schema: { type: "object", properties: {} } },
    async () => {
      ran.push("step1");
      return [textPart("effect-1-done")];
    },
  );
  const step2 = tool(
    { name: "step2", description: "Side effect 2.", schema: { type: "object", properties: {} } },
    async () => {
      ran.push("step2");
      return [textPart("effect-2-done")];
    },
  );

  const model: Provider<AnyMessage, Part> = async function* ({ messages }) {
    if (messages.at(-1)?.from === "tool") {
      yield textPart("continued");
      yield stopEnd;
      return;
    }
    yield toolCall("c1", "step1");
    yield toolCall("c2", "step2");
    yield stopEnd;
  };

  const session = memorySession();
  const thread = createThread(
    agentWith(model, [step1, step2], session, sequential),
    session,
  );

  // Cancel immediately after receiving ToolResult for c1 (before c2 executes or loopWith finishes batch).
  for await (const chunk of thread.send("run both")) {
    if (isToolResult(chunk) && chunk.id === "c1") {
      await thread.cancel("stop after c1");
      break;
    }
  }

  assert.deepEqual(ran, ["step1"]);
  const history = await thread.messages();
  assert.equal(pendingToolCalls(history).length, 0);
  assert.equal(history.length, 3);
  assert.equal(history[2]?.from, "tool");
  const results = history[2]?.content as readonly ToolResult[];
  assert.equal(results.length, 2);
  assert.equal(results[0]?.id, "c1");
  assert.equal(results[0]?.error, undefined);
  assert.equal(
    results[0]?.content
      .filter(isText)
      .map((p) => p.text)
      .join(""),
    "effect-1-done",
  );
  assert.equal(results[1]?.id, "c2");
  assert.equal(results[1]?.error, true);
  assert.match(
    results[1]?.content
      .filter(isText)
      .map((p) => p.text)
      .join("") ?? "",
    /stop after c1/,
  );
});

test("createThread releases activeRun on external in-yield cancel() even if the old iterator is never resumed", async () => {
  let turn = 0;
  const model: Provider<AnyMessage, Part> = async function* () {
    turn++;
    yield textPart(`chunk-${turn}-a`);
    yield textPart(`chunk-${turn}-b`);
    yield stopEnd;
  };

  const session = memorySession();
  const thread = createThread(agentWith(model, [], session), session);

  // Pull one chunk manually and leave the iterator suspended at `yield` (inYield = true).
  const abandonedIter = thread.send("first")[Symbol.asyncIterator]();
  const first = await abandonedIter.next();
  assert.equal(first.done, false);

  // External caller cancels while the consumer never resumes or closes `abandonedIter`.
  await thread.cancel("external stop");

  // Thread must be immediately idle for a new send().
  const nextChunks = await drain(thread.send("second"));
  assert.ok(nextChunks.some((c) => isText(c) && c.text === "chunk-2-a"));
  assert.ok(nextChunks.some((c) => isText(c) && c.text === "chunk-2-b"));
  const history = await thread.messages();
  assert.equal(history.length, 2);
  assert.equal(history[0]?.from, "user");

  // If the abandoned iterator is eventually resumed later, it rejects cleanly without disturbing the thread.
  await assert.rejects(() => abandonedIter.next(), /AbortError|external stop/i);
});

test("createThread preserves caller-supplied resume results when cancelled before resumed model emits text or End", async () => {
  let resumedModelStarted!: () => void;
  const resumedStarted = new Promise<void>((r) => {
    resumedModelStarted = r;
  });

  const model: Provider<AnyMessage, Part> = async function* ({
    messages,
    signal,
  }) {
    if (messages.at(-1)?.from === "tool") {
      resumedModelStarted();
      await new Promise<void>((_resolve, reject) => {
        if (signal?.aborted) {
          reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
          return;
        }
        signal?.addEventListener(
          "abort",
          () =>
            reject(signal.reason ?? new DOMException("Aborted", "AbortError")),
          { once: true },
        );
      });
      return;
    }
    yield toolCall("c1", "side_effect");
    yield stopEnd;
  };

  // Defer all tool calls for caller execution.
  const deferAll: Execute = async function* () {};

  const session = memorySession();
  const baseAgent = loopWith(model, deferAll, session);
  // Strip End from stream (e.g. a custom provider wrapper) so promptProgressed stays false after send().
  const agent: Provider<AnyMessage, Part> = async function* (request) {
    for await (const chunk of baseAgent(request)) {
      if (chunk.type === "end") continue;
      yield chunk;
    }
  };
  const thread = createThread(agent, session);

  // Initial send pauses with c1 pending without yielding text or End.
  await drain(thread.send("perform side effect"));
  const [pending] = pendingToolCalls(await thread.messages());
  assert.equal(pending?.id, "c1");

  // Caller executes c1 externally and resumes with its ToolResult, then cancels before model responds.
  const supplied = toolResult(pending!, [textPart("already-ran")]);
  const resumePromise = drain(thread.resume([supplied]));
  await resumedStarted;
  await thread.cancel("cancelled during resumed model turn");
  await assert.rejects(() => resumePromise, /AbortError|cancelled/i);

  const history = await thread.messages();
  assert.equal(pendingToolCalls(history).length, 0);
  assert.equal(history.length, 3);
  assert.equal(history[2]?.from, "tool");
  const results = history[2]?.content as readonly ToolResult[];
  assert.equal(results.length, 1);
  assert.equal(results[0]?.id, "c1");
  assert.equal(results[0]?.error, undefined);
  assert.equal(
    results[0]?.content
      .filter(isText)
      .map((p) => p.text)
      .join(""),
    "already-ran",
  );
});

test("createThread preserves caller-supplied partial resume results when remaining tool call is cancelled", async () => {
  let secondToolStarted!: () => void;
  const started = new Promise<void>((r) => {
    secondToolStarted = r;
  });

  const model: Provider<AnyMessage, Part> = async function* ({ messages }) {
    if (messages.at(-1)?.from === "tool") {
      yield textPart("done");
      yield stopEnd;
      return;
    }
    yield toolCall("c1", "side_effect_1");
    yield toolCall("c2", "side_effect_2");
    yield stopEnd;
  };

  let firstCall = true;
  const execute: Execute = async function* (calls, signal) {
    if (firstCall) {
      firstCall = false;
      return; // Pause all calls on initial send.
    }
    assert.deepEqual(
      calls.map((c) => c.id),
      ["c2"],
    );
    secondToolStarted();
    await new Promise<void>((_resolve, reject) => {
      if (signal?.aborted) {
        reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
        return;
      }
      signal?.addEventListener(
        "abort",
        () =>
          reject(signal.reason ?? new DOMException("Aborted", "AbortError")),
        { once: true },
      );
    });
  };

  const session = memorySession();
  const thread = createThread(loopWith(model, execute, session), session);

  await drain(thread.send("run both"));
  const pending = pendingToolCalls(await thread.messages());
  assert.equal(pending.length, 2);

  // Supply result for c1 only; c2 begins running in execute and is cancelled.
  const supplied = toolResult(pending[0]!, [textPart("c1-ok")]);
  const resumePromise = drain(thread.resume([supplied]));
  await started;
  await thread.cancel("cancelled on c2");
  await assert.rejects(() => resumePromise, /AbortError|cancelled/i);

  const history = await thread.messages();
  assert.equal(pendingToolCalls(history).length, 0);
  assert.equal(history.length, 3);
  assert.equal(history[2]?.from, "tool");
  const results = history[2]?.content as readonly ToolResult[];
  assert.equal(results.length, 2);
  assert.equal(results[0]?.id, "c1");
  assert.equal(results[0]?.error, undefined);
  assert.equal(results[1]?.id, "c2");
  assert.equal(results[1]?.error, true);
  assert.match(
    results[1]?.content
      .filter(isText)
      .map((p) => p.text)
      .join("") ?? "",
    /cancelled on c2/,
  );
});
