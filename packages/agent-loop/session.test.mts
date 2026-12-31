import { test } from "node:test";
import assert from "node:assert/strict";
import {
  append,
  isEnd,
  isText,
  isToolResult,
  pendingToolCalls,
  text,
  textPart,
  toolFailure,
  toolResult,
  user,
  type AnyMessage,
  type End,
  type Part,
  type Provider,
  type Takes,
  type TextPart,
  type ToolCall,
  type ToolResult,
  type ToolSpec,
} from "@ai-patterns/conversation";
import type {
  AnthropicOut,
  AnthropicRequest,
} from "@ai-patterns/provider-anthropic";
import {
  agentLoop,
  agentWith,
  answerWith,
  attachTurn,
  capped,
  loopWith,
  memorySession,
  parallel,
  withPromptGuard,
  sequential,
  tool,
  type Answer,
  type Execute,
  type Session,
} from "./agent-loop.ts";

// ── Test helpers ─────────────────────────────────────────────────────────────

type Model = Provider<AnyMessage, Part>;
type Asked = Parameters<Model>[0];
type Chunk = Part | End;

const stop: End = { type: "end", reason: "stop" };
const pause: End = { type: "end", reason: "pause" };

const call = (id: string, name: string, input: unknown = {}): ToolCall => ({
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

const sinceUser = (messages: readonly AnyMessage[]) =>
  messages.slice(messages.findLastIndex((m) => m.from === "user") + 1);

const toldSince = (messages: readonly AnyMessage[]): string[] =>
  sinceUser(messages).flatMap((m) =>
    m.from === "tool" ? m.content.map((r) => textIn(r.content)) : [],
  );

const speaking = (
  turn: (messages: readonly AnyMessage[]) => readonly Chunk[],
  log: Asked[] = [],
): Model =>
  async function* (request) {
    log.push(request);
    const said = turn(request.messages);
    yield* said;
    if (!said.some(isEnd)) yield stop;
  };

const calling = (turn: readonly ToolCall[], log: Asked[] = []): Model =>
  speaking((messages) => {
    const told = toldSince(messages);
    return told.length === 0
      ? turn
      : [textPart([...told].sort().join(" and "))];
  }, log);

const asyncSession = (initial: readonly AnyMessage[] = []): Session => {
  let live: readonly AnyMessage[] = initial;
  const tick = () => new Promise<void>((r) => setTimeout(r, 1));
  return {
    messages: async () => {
      await tick();
      return live;
    },
    set: async (next) => {
      await tick();
      live = next;
    },
    commitTurn: async (reply, results) => {
      await tick();
      live = attachTurn(live, reply, results);
    },
  };
};

const none = { type: "object", properties: {} } as const;
const named = (name: string, says = `${name} ran`) =>
  tool({ name, description: name, schema: none }, async () => [textPart(says)]);

const [x, y, z] = [call("1", "x"), call("2", "y"), call("3", "z")];
const question = [user(textPart("Go."))];

// ── attachTurn ───────────────────────────────────────────────────────────────

test("attachTurn handles both fresh turns and partial-resume merges", () => {
  const modelTurn: AnyMessage = { from: "model", content: [x, y], end: "stop" };
  const r1 = toolResult(x, [textPart("one")]);
  const r2 = toolResult(y, [textPart("two")]);

  const partial = attachTurn(question, [modelTurn], [r1]);
  assert.equal(partial.length, 3);
  assert.equal(partial[2]!.from, "tool");
  assert.equal(partial[2]!.content.length, 1);

  // Resuming with reply=[] merges r2 into the existing trailing ToolMessage.
  const complete = attachTurn(partial, [], [r2]);
  assert.equal(complete.length, 3);
  assert.equal(complete[2]!.from, "tool");
  assert.deepEqual(
    complete[2]!.content.map((r) => r.id),
    ["1", "2"],
  );
  assert.deepEqual(pendingToolCalls(complete), []);
});

// ── parallel vs. sequential execution ────────────────────────────────────────

test("parallel executes calls concurrently and yields once batch settles", async () => {
  const events: string[] = [];
  let releaseFirst!: () => void;
  const firstGate = new Promise<void>((r) => {
    releaseFirst = r;
  });

  const t1 = tool({ name: "x", description: "x", schema: none }, async () => {
    events.push("start-x");
    await firstGate;
    events.push("end-x");
    return [textPart("x done")];
  });
  const t2 = tool({ name: "y", description: "y", schema: none }, async () => {
    events.push("start-y");
    releaseFirst();
    events.push("end-y");
    return [textPart("y done")];
  });

  const session = memorySession();
  const agent = agentWith(calling([x, y]), [t1, t2], session, parallel);
  const answer = await text(agent({ messages: question }));

  assert.equal(answer, "x done and y done");
  // Both started before x finished (proving concurrency).
  assert.deepEqual(events.slice(0, 2), ["start-x", "start-y"]);
});

test("sequential executes calls one by one and yields each ToolResult immediately", async () => {
  const events: string[] = [];
  const t1 = tool({ name: "x", description: "x", schema: none }, async () => {
    events.push("start-x");
    await new Promise((r) => setTimeout(r, 15));
    events.push("end-x");
    return [textPart("x done")];
  });
  const t2 = tool({ name: "y", description: "y", schema: none }, async () => {
    events.push("start-y");
    events.push("end-y");
    return [textPart("y done")];
  });

  const session = memorySession();
  const agent = agentWith(calling([x, y]), [t1, t2], session, sequential);
  for await (const chunk of agent({ messages: question })) {
    if (isToolResult(chunk)) events.push(`yielded-${chunk.id}`);
  }

  assert.deepEqual(events, [
    "start-x",
    "end-x",
    "yielded-1",
    "start-y",
    "end-y",
    "yielded-2",
  ]);
});

test("async Session works end-to-end", async () => {
  const session = asyncSession();
  const agent = agentWith(calling([x]), [named("x")], session, sequential);
  assert.equal(await text(agent({ messages: question })), "x ran");
  assert.deepEqual(
    (await session.messages()).map((m) => m.from),
    ["user", "model", "tool", "model"],
  );
});

// ── Entry resume & approval pauses ───────────────────────────────────────────

test("resumes from already-pending tool calls on entry, merging partial ToolMessage", async () => {
  const log: Asked[] = [];
  const session = memorySession();
  const agent = agentWith(calling([x, y], log), [named("y")], session, sequential);

  // History already has model(x, y) and tool(x); y is still pending.
  const preExisting: readonly AnyMessage[] = [
    ...question,
    { from: "model", content: [x, y], end: "stop" },
    { from: "tool", content: [toolResult(x, [textPart("x ran")])] },
  ];

  const answer = await text(agent({ messages: preExisting }));
  assert.equal(answer, "x ran and y ran");
  // Model was called once, AFTER y was executed and merged into the trailing ToolMessage.
  assert.equal(log.length, 1);
  assert.equal(log[0]!.messages.length, 3);
  const toolMsg = log[0]!.messages[2]!;
  assert.equal(toolMsg.from, "tool");
  assert.deepEqual(
    toolMsg.content.map((r) => r.id),
    ["1", "2"],
  );
});

test("pauses cleanly on partial approval and persists both model turn and answered results", async () => {
  const session = memorySession();
  const outside: ToolSpec = { name: "z", description: "z", schema: none };
  const agent = agentWith(calling([x, z]), [named("x")], session, sequential);

  const chunks: Chunk[] = [];
  for await (const chunk of agent({ messages: question, tools: [outside] })) {
    chunks.push(chunk);
  }

  // Only x ran; z stays pending in session.
  const saved = await session.messages();
  assert.deepEqual(
    pendingToolCalls(saved).map((c) => c.name),
    ["z"],
  );
  assert.ok(chunks.some((c) => isToolResult(c) && c.id === "1"));

  // Caller supplies z's approval result and resumes.
  const resumed = append(saved, toolResult(z, [textPart("z approved")]));
  const final = await text(agent({ messages: resumed, tools: [outside] }));
  assert.equal(final, "x ran and z approved");
});

test("pauses cleanly when zero calls are answered and persists the model tool_call turn", async () => {
  const session = memorySession();
  const outside: ToolSpec = { name: "z", description: "z", schema: none };
  const agent = agentWith(calling([z]), [], session, sequential);

  for await (const _chunk of agent({ messages: question, tools: [outside] })) {
    // consume
  }

  const saved = await session.messages();
  assert.deepEqual(
    saved.map((m) => m.from),
    ["user", "model"],
  );
  assert.deepEqual(
    pendingToolCalls(saved).map((c) => c.name),
    ["z"],
  );
});

test("detects duplicate or mismatched ToolResult IDs via pendingToolCalls and pauses safely", async () => {
  const log: Asked[] = [];
  const session = memorySession();
  // Buggy executor answers call "1" twice and never answers call "2".
  const buggyExecute: Execute = async function* () {
    yield toolResult(x, [textPart("first")]);
    yield toolResult(x, [textPart("duplicate")]);
  };

  const looped = loopWith(calling([x, y], log), buggyExecute, session);
  for await (const _chunk of looped({ messages: question })) {
    // consume
  }

  // Loop must NOT invoke model a second time with unanswered call "2".
  assert.equal(log.length, 1);
  assert.deepEqual(
    pendingToolCalls(await session.messages()).map((c) => c.id),
    ["2"],
  );
});

// ── Pause continuation & nested loops ────────────────────────────────────────

test("continues automatically on end === 'pause' and persists each paused segment once", async () => {
  let hits = 0;
  const pausingModel: Model = async function* () {
    hits++;
    if (hits === 1) {
      yield textPart("part 1 ");
      yield pause;
      return;
    }
    yield textPart("part 2");
    yield stop;
  };

  const session = memorySession();
  const agent = agentWith(pausingModel, [], session);
  assert.equal(await text(agent({ messages: question })), "part 1 part 2");
  assert.equal(hits, 2);
  assert.deepEqual(
    (await session.messages()).map((m) => m.from),
    ["user", "model", "model"],
  );
});

test("handles nested inner agentLoop emitting pause followed by an outer tool call without duplicating messages", async () => {
  let hits = 0;
  const innerModel: Model = async function* (req) {
    hits++;
    if (hits === 1) {
      yield textPart("thinking...");
      yield pause;
      return;
    }
    if (toldSince(req.messages).length === 0) {
      yield x;
      yield stop;
      return;
    }
    yield textPart(`got ${toldSince(req.messages).join(",")}`);
    yield stop;
  };

  const inner = agentLoop(innerModel, []);
  const session = memorySession();
  const outer = agentWith(inner, [named("x")], session, sequential);

  const answer = await text(outer({ messages: question }));
  assert.equal(answer, "got x ran");
  // Expected exact sequence: user -> model(pause) -> model(call x) -> tool(x) -> model(final)
  assert.deepEqual(
    (await session.messages()).map((m) => m.from),
    ["user", "model", "model", "tool", "model"],
  );
});

// ── Pre-End persistence & malformed stream fallback ──────────────────────────

test("persists final reply before yielding End so an early consumer break never drops it", async () => {
  const session = memorySession();
  const agent = agentWith(
    speaking(() => [textPart("final answer"), stop]),
    [],
    session,
  );

  for await (const chunk of agent({ messages: question })) {
    if (isEnd(chunk)) break;
  }

  const saved = await session.messages();
  assert.equal(saved.length, 2);
  assert.equal(textIn(saved[1]!.content), "final answer");
});

test("persists non-tool reply even if a custom provider closes without emitting End", async () => {
  const noEndModel: Model = async function* () {
    yield textPart("no end chunk");
  };
  const session = memorySession();
  const agent = agentWith(noEndModel, [], session);

  for await (const _chunk of agent({ messages: question })) {
    // consume
  }

  const saved = await session.messages();
  assert.equal(saved.length, 2);
  assert.equal(textIn(saved[1]!.content), "no end chunk");
});

// ── agentWith validation & generic preservation ──────────────────────────────

test("agentWith rejects duplicate tool names at creation and request.tools collisions on first read", async () => {
  const session = memorySession();
  assert.throws(
    () => agentWith(calling([]), [named("x"), named("x")], session),
    /two tools are named x/,
  );

  const log: Asked[] = [];
  const agent = agentWith(calling([], log), [named("x")], session);
  const colliding: ToolSpec = { name: "x", description: "x", schema: none };
  const stream = agent({ messages: question, tools: [colliding] });
  await assert.rejects(text(stream), /a tool named x/);
  assert.equal(log.length, 0);
});

test("agentWith merges specs before request.tools and preserves generic provider request types", async () => {
  const log: Asked[] = [];
  const outside: ToolSpec = { name: "z", description: "z", schema: none };
  const session = memorySession();
  const agent = agentWith(calling([], log), [named("x"), named("y")], session);

  await text(
    agent({
      system: [textPart("SYS")],
      messages: question,
      tools: [outside],
    }),
  );

  assert.equal(textIn(log[0]!.system ?? []), "SYS");
  assert.deepEqual(
    (log[0]!.tools ?? []).map((t) => t.name),
    ["x", "y", "z"],
  );

  // Compile-time check: generic AnthropicRequest & AnthropicOut stay preserved.
  const typedModel: Takes<AnthropicRequest, AnthropicOut | ToolResult> =
    async function* () {
      yield textPart("ok");
      yield stop;
    };
  const typedAgent = agentWith(typedModel, [named("x")], memorySession());
  const _check: Takes<AnthropicRequest, AnthropicOut | ToolResult> = typedAgent;
  assert.ok(_check);
});

// ── Concurrency guard (WeakSet<Session>) ─────────────────────────────────────

test("rejects concurrent calls sharing the same Session (same or distinct loopWith) and allows sequential reuse", async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => {
    release = r;
  });
  const slowModel: Model = async function* () {
    await gate;
    yield textPart("done");
    yield stop;
  };

  const session = memorySession();
  const a1 = agentWith(slowModel, [], session);
  const a2 = agentWith(slowModel, [], session);

  const p1 = text(a1({ messages: question }));
  await assert.rejects(text(a1({ messages: question })), /concurrent call/);
  await assert.rejects(text(a2({ messages: question })), /concurrent call/);

  release();
  assert.equal(await p1, "done");

  // Sequential reuse after completion succeeds cleanly.
  const fast = agentWith(
    speaking(() => [textPart("second")]),
    [],
    session,
  );
  assert.equal(
    await text(fast({ messages: [...(await session.messages()), user(textPart("Next."))] })),
    "second",
  );
});

// ── Freehand-style editable Session + withRollback + Channel 2/3 separation ──

test("supports Freehand-style editable session, Channel 2/3 separation, and HTTP 400 rollback", async () => {
  // Simulated editable transcript.json on disk.
  let diskJson = "[]";
  let live: readonly AnyMessage[] = [];
  let fallback: readonly AnyMessage[] | undefined;

  const project = (next: readonly AnyMessage[]) => {
    live = next;
    diskJson = JSON.stringify(next);
  };

  const freehandSession = {
    messages: () => live,
    set: (next: readonly AnyMessage[]) => {
      fallback = undefined;
      project(next);
    },
    commitTurn: (
      reply: readonly AnyMessage[],
      results: readonly ToolResult[],
    ) => {
      const edited = JSON.parse(diskJson) as AnyMessage[];
      // Attach Channel 3 [harness] footer onto a new copy (never mutating yielded results).
      const withFooter = results.map((r, i) =>
        i === results.length - 1
          ? { ...r, content: [...r.content, textPart("\n[harness] turn 1")] }
          : r,
      );
      const changed = JSON.stringify(edited) !== JSON.stringify(live);
      fallback = changed ? attachTurn(live, reply, withFooter) : undefined;
      project(attachTurn(edited, reply, withFooter));
    },
    accept: () => {
      fallback = undefined;
    },
    rollback: (err: unknown) => {
      if (!fallback) return undefined;
      const last = fallback.at(-1)!;
      assert.equal(last.from, "tool");
      const lastRes = last.content.at(-1)!;
      const reverted: AnyMessage[] = [
        ...fallback.slice(0, -1),
        {
          from: "tool",
          content: [
            ...last.content.slice(0, -1),
            {
              ...lastRes,
              content: [
                ...lastRes.content,
                textPart(`\n[harness] reverted: ${(err as Error).message}`),
              ],
            },
          ],
        },
      ];
      fallback = undefined;
      project(reverted);
      return live;
    },
  };

  // Tool mutates diskJson into an edit the API will reject with 400.
  const bash = tool(
    { name: "bash", description: "bash", schema: none },
    async () => {
      // In-flight tool_call turn must NOT be on disk yet.
      assert.equal((JSON.parse(diskJson) as AnyMessage[]).length, 1);
      diskJson = JSON.stringify([user(textPart("BAD EDIT"))]);
      return [textPart("edited transcript")];
    },
  );

  let apiCalls = 0;
  const flakyModel: Model = async function* (req) {
    apiCalls++;
    if (apiCalls === 1) {
      yield call("c1", "bash", {});
      yield stop;
      return;
    }
    if (
      req.messages[0]?.from === "user" &&
      textIn(req.messages[0].content) === "BAD EDIT"
    ) {
      const err = Object.assign(new Error("invalid_request_error"), {
        status: 400,
      });
      throw err;
    }
    yield textPart(`recovered:${toldSince(req.messages).join("|")}`);
    yield stop;
  };

  const withRollback =
    (
      model: Model,
      onAccept: () => void,
      onReject: (err: unknown) => readonly AnyMessage[] | undefined,
    ): Model =>
    async function* (req) {
      let accepted = false;
      try {
        for await (const chunk of model(req)) {
          if (!accepted) {
            accepted = true;
            onAccept();
          }
          yield chunk;
        }
      } catch (err) {
        if (accepted) throw err;
        const recovered = onReject(err);
        if (!recovered) throw err;
        yield* model({ ...req, messages: recovered });
      }
    };

  const backedModel = withRollback(
    flakyModel,
    freehandSession.accept,
    freehandSession.rollback,
  );
  const agent = agentWith(backedModel, [bash], freehandSession, sequential);

  const yieldedResults: ToolResult[] = [];
  let finalText = "";
  for await (const chunk of agent({ messages: question })) {
    if (isToolResult(chunk)) yieldedResults.push(chunk);
    if (isText(chunk)) finalText += chunk.text;
  }

  // Channel 2 UI received pure tool output without [harness] footer!
  assert.equal(textIn(yieldedResults[0]!.content), "edited transcript");
  // Channel 3 history received both [harness] footer AND revert notice after 400 recovery!
  assert.match(finalText, /recovered:edited transcript/);
  assert.match(finalText, /\[harness\] turn 1/);
  assert.match(finalText, /\[harness\] reverted: invalid_request_error/);
  assert.equal(apiCalls, 3);
  // Final answer is persisted on top of the rolled-back history (not the BAD EDIT).
  assert.equal(textIn(freehandSession.messages()[0]!.content), "Go.");
});

// ── Mid-run user steering via Session ────────────────────────────────────────

test("supports mid-run user steering queued on Session and drained in commitTurn", async () => {
  let live: readonly AnyMessage[] = [];
  const pendingSteers: AnyMessage[] = [];

  const steerableSession = {
    messages: () => live,
    set: (next: readonly AnyMessage[]) => {
      live = next;
    },
    steer: (msg: AnyMessage) => {
      pendingSteers.push(msg);
    },
    commitTurn: (
      reply: readonly AnyMessage[],
      results: readonly ToolResult[],
    ) => {
      live = [...attachTurn(live, reply, results), ...pendingSteers.splice(0)];
    },
  };

  const longTool = tool(
    { name: "x", description: "x", schema: none },
    async () => {
      // Simulate user injecting a steering message while tool is running.
      steerableSession.steer(user(textPart("Switch to plan B")));
      return [textPart("x ran")];
    },
  );

  const seenOnTurn2: AnyMessage[][] = [];
  const model: Model = async function* (req) {
    if (req.messages.length === 1) {
      yield x;
      yield stop;
      return;
    }
    seenOnTurn2.push([...req.messages]);
    const last = req.messages.at(-1)!;
    yield textPart(`ack:${textIn(last.content)}`);
    yield stop;
  };

  const agent = agentWith(model, [longTool], steerableSession, sequential);
  const answer = await text(agent({ messages: question }));

  assert.equal(answer, "ack:Switch to plan B");
  assert.deepEqual(
    seenOnTurn2[0]!.map((m) => m.from),
    ["user", "model", "tool", "user"],
  );
});

// ── Custom fail-fast Execute dispatcher ──────────────────────────────────────

test("supports custom fail-fast Execute dispatcher without changing loopWith", async () => {
  const base = answerWith([
    tool({ name: "x", description: "x", schema: none }, async () => {
      throw new Error("boom");
    }),
    named("y"),
  ]);

  const failFast = (answer: Answer): Execute =>
    async function* (calls, signal) {
      let failed = false;
      for (const c of calls) {
        if (failed) {
          yield toolFailure(c, new Error("skipped"));
          continue;
        }
        const res = await answer(c, signal);
        if (!res) continue;
        if (res.error) failed = true;
        yield res;
      }
    };

  const session = memorySession();
  const looped = loopWith(calling([x, y]), failFast(base), session);
  const answer = await text(looped({ messages: question }));
  assert.equal(answer, "boom and skipped");
});

test("memorySession clones initial/set arrays defensively and persists turns via attachTurn", async () => {
  const seed: AnyMessage[] = [user(textPart("first"))];
  const session = memorySession(seed);
  seed.push(user(textPart("mutated")));
  assert.equal((await session.messages()).length, 1);

  const next: AnyMessage[] = [user(textPart("replaced"))];
  await session.set(next);
  next.push(user(textPart("mutated-after-set")));
  assert.equal((await session.messages()).length, 1);

  const agent = agentWith(calling([x]), [named("x", "done")], session);
  assert.equal(await text(agent({ messages: question })), "done");
  assert.deepEqual(
    (await session.messages()).map((m) => m.from),
    ["user", "model", "tool", "model"],
  );
});

test("capped enforces turn budget before continuing and allows a final answer on the last turn", async () => {
  // 2 turns: turn 1 calls x, turn 2 returns final answer -> succeeds with max 2
  const sessionOk = memorySession();
  const agentOk = capped((turn) => {
    if (turn >= 2) throw new Error(`limit ${turn}`);
  })(agentWith(calling([x]), [named("x", "done")], sessionOk));
  assert.equal(await text(agentOk({ messages: question })), "done");

  // Same 2-turn flow with max 1 -> throws after turn 1 requests tool call
  const sessionFail = memorySession();
  const agentFail = capped((turn) => {
    if (turn >= 1) throw new Error(`limit ${turn}`);
  })(agentWith(calling([x]), [named("x", "done")], sessionFail));
  await assert.rejects(
    () => text(agentFail({ messages: question })),
    /limit 1/,
  );
});

test("withPromptGuard rolls back trailing user message or orphaned tool_call on error", async () => {
  const seed: AnyMessage[] = [
    user(textPart("earlier")),
    { from: "model", content: [textPart("ok")], end: "stop" },
  ];
  const session = memorySession(seed);

  const failingModel: Model = async function* () {
    yield textPart("partial");
    yield x;
    yield stop;
  };
  const crashingTool = tool(
    { name: "x", description: "x", schema: none },
    async () => {
      throw new Error("boom");
    },
  );
  // Aborted mid-tool: tool throws synchronously out of Execute
  const abortingExec = (): Execute =>
    async function* () {
      throw new Error("aborted");
    };

  const guarded = withPromptGuard(session)(
    agentWith(failingModel, [crashingTool], session, abortingExec),
  );
  await assert.rejects(
    () => text(guarded({ messages: [...seed, user(textPart("next"))] })),
    /aborted/,
  );
  assert.deepEqual(await session.messages(), seed);
});

// ── Issue #393: loopWith({ checkpoint: "tool" }) ─────────────────────────────

test("issue #393: loopWith({ checkpoint: 'tool' }) WAL-flushes reply pre-tool_1, commits each result before yielding, and never double-commits", async () => {
  const ops: string[] = [];
  let history: AnyMessage[] = [];
  const spySession: Session = {
    messages: () => history,
    set: (next) => {
      ops.push(`set:${next.map((m) => m.from).join(",")}`);
      history = [...next];
    },
    commitTurn: (reply, results) => {
      ops.push(
        `commit:reply=${reply.length}:ids=${results.map((r) => r.id).join(",")}`,
      );
      history = attachTurn(history, reply, results);
    },
  };

  let seenPendingInTool1 = -1;
  let seenTool1CommittedInTool2 = false;
  const t1 = tool(
    { name: "x", description: "x", schema: none },
    async () => {
      seenPendingInTool1 = pendingToolCalls(history).length;
      return [textPart("r1")];
    },
  );
  const t2 = tool(
    { name: "y", description: "y", schema: none },
    async () => {
      const last = history.at(-1);
      seenTool1CommittedInTool2 =
        last?.from === "tool" &&
        last.content.length === 1 &&
        last.content[0]!.id === x.id;
      return [textPart("r2")];
    },
  );

  const looped = loopWith(
    calling([x, y]),
    sequential(answerWith([t1, t2])),
    spySession,
    { checkpoint: "tool" },
  );

  const seenInSessionOnYield: number[] = [];
  for await (const chunk of looped({ messages: question })) {
    if (isToolResult(chunk)) {
      const last = history.at(-1);
      seenInSessionOnYield.push(
        last?.from === "tool" ? last.content.length : 0,
      );
    }
  }

  // 1. WAL pre-tool_1 flush persisted model([x, y]) before t1 ran
  assert.equal(seenPendingInTool1, 2);
  // 2. t1 result was flushed strictly before t2 began
  assert.equal(seenTool1CommittedInTool2, true);
  // 3. Commit happened BEFORE yield result for both tools
  assert.deepEqual(seenInSessionOnYield, [1, 2]);
  // 4. Each tool committed once with reply=[], no double commit in finally
  assert.deepEqual(ops, [
    "set:user",
    "set:user,model",
    `commit:reply=0:ids=${x.id}`,
    `commit:reply=0:ids=${y.id}`,
    "set:user,model,tool,model",
  ]);
  assert.deepEqual(
    history.map((m) => m.from),
    ["user", "model", "tool", "model"],
  );
});

test("issue #393: loopWith({ checkpoint: 'tool' }) handles mid-batch abort, approval pauses, and resumed partial batches cleanly", async () => {
  // 1. Mid-batch throw after tool_1 preserves tool_1 without double-committing
  let commitCalls = 0;
  let history: AnyMessage[] = [];
  const abortSession: Session = {
    messages: () => history,
    set: (next) => {
      history = [...next];
    },
    commitTurn: (reply, results) => {
      commitCalls++;
      history = attachTurn(history, reply, results);
    },
  };
  const abortAfterFirst: Execute = async function* (calls) {
    yield toolResult(calls[0]!, [textPart("first-ok")]);
    throw new Error("mid-batch-crash");
  };
  const abortLooped = loopWith(
    calling([x, y]),
    abortAfterFirst,
    abortSession,
    { checkpoint: "tool" },
  );
  await assert.rejects(
    async () => {
      for await (const _ of abortLooped({ messages: question })) {
        // drain
      }
    },
    /mid-batch-crash/,
  );
  assert.equal(commitCalls, 1, "tool_1 must be committed once, not re-committed in finally");
  assert.deepEqual(
    pendingToolCalls(history).map((c) => c.id),
    [y.id],
  );

  // 2. Resuming from the persisted partial batch executes only y and does not duplicate model reply
  const resumeLooped = loopWith(
    calling([x, y]),
    sequential(answerWith([named("x", "should-not-run"), named("y", "second-ok")])),
    abortSession,
    { checkpoint: "tool" },
  );
  const finalAnswer = await text(resumeLooped({ messages: history }));
  assert.equal(finalAnswer, "first-ok and second-ok");
  assert.deepEqual(
    history.map((m) => m.from),
    ["user", "model", "tool", "model"],
  );

  // 3. Approval pause on tool_1 (0 results) persists model reply once and returns cleanly
  let setCalls = 0;
  let pauseHist: AnyMessage[] = [];
  const pauseSession: Session = {
    messages: () => pauseHist,
    set: (next) => {
      setCalls++;
      pauseHist = [...next];
    },
    commitTurn: (reply, results) => {
      pauseHist = attachTurn(pauseHist, reply, results);
    },
  };
  const deferAll: Execute = async function* () {
    // Pause before running any tool
  };
  const pauseLooped = loopWith(calling([x, y]), deferAll, pauseSession, {
    checkpoint: "tool",
  });
  for await (const _ of pauseLooped({ messages: question })) {
    // drain
  }
  assert.equal(setCalls, 2, "entry user set + single pre-tool_1 WAL set");
  assert.deepEqual(
    pendingToolCalls(pauseHist).map((c) => c.id),
    [x.id, y.id],
  );
});
