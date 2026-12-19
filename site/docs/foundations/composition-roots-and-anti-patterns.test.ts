// Runnable examples embedded in `composition-roots-and-anti-patterns.md`.

import assert from "node:assert/strict";
import test from "node:test";
import {
  append,
  isEnd,
  isText,
  isToolCall,
  pendingToolCalls,
  text,
  textPart,
  toolFailure,
  user,
  type AnyMessage,
  type End,
  type Part,
  type Provider,
  type Takes,
  type ToolCall,
  type ToolResult,
} from "@ai-patterns/conversation";
import {
  agentWith,
  answerWith,
  attachTurn,
  parallel,
  sequential,
  tool,
  type Answer,
  type Execute,
  type Session,
} from "@ai-patterns/agent-loop";
import { calls, standIn, toldSince } from "../patterns/stand-ins.ts";

const memorySession = (): Session => {
  let live: readonly AnyMessage[] = [];
  return {
    messages: () => live,
    set: (next) => {
      live = next;
    },
    commitTurn: (reply, results) => {
      live = attachTurn(live, reply, results);
    },
  };
};

// Reusable minimal combinators used across the composition-root examples below.
const retryEmpty =
  <R, Out extends Part>(model: Takes<R, Out>, maxRetries = 2): Takes<R, Out> =>
  async function* (request) {
    for (let attempt = 0; ; attempt++) {
      const buffered: (Out | End)[] = [];
      let hasContent = false;
      for await (const chunk of model(request)) {
        if ((isText(chunk) && chunk.text.trim() !== "") || isToolCall(chunk)) {
          hasContent = true;
        }
        if (hasContent) {
          if (buffered.length > 0) {
            yield* buffered;
            buffered.length = 0;
          }
          yield chunk;
        } else {
          buffered.push(chunk);
        }
      }
      if (hasContent || attempt >= maxRetries) {
        yield* buffered;
        return;
      }
    }
  };

const withApproval =
  (
    dispatch: (answer: Answer) => Execute,
    approve: (call: ToolCall) => Promise<boolean>,
  ) =>
  (answer: Answer): Execute =>
    dispatch(async (call, signal) =>
      (await approve(call))
        ? answer(call, signal)
        : toolFailure(call, new Error("user denied command")),
    );

// #region sideband-output
type Exec = (
  command: string,
  onChunk: (chunk: string) => void,
  signal?: AbortSignal,
) => Promise<string>;

// Tool stays blind to terminals, queues, or UIs:
// - `onOutput` streams live chunks out-of-band to the caller/UI, tagged with `context.call?.id`.
// - `return [textPart(output)]` returns the final output to the model as a normal ToolResult.
const shellTool = (
  exec: Exec,
  onOutput?: (ev: { callId: string; chunk: string }) => void,
) =>
  tool(
    {
      name: "shell",
      description: "Run a shell command and return its output.",
      schema: {
        type: "object",
        properties: { command: { type: "string" } },
        required: ["command"],
      },
    },
    async ({ command }, { call, signal }) => {
      const output = await exec(
        command,
        (chunk) => onOutput?.({ callId: call?.id ?? "", chunk }),
        signal,
      );
      return [textPart(output)];
    },
  );
// #endregion sideband-output

const exec: Exec = async (command, onChunk) => {
  const chunks = [`$ ${command}\n`, `${command}: 0 errors\n`];
  for (const chunk of chunks) onChunk(chunk);
  return chunks.join("");
};

let flakyHits = 0;
const flakyModel: Provider<AnyMessage, Part> = async function* ({ messages }) {
  flakyHits++;
  if (flakyHits === 1) {
    // Simulate a silent empty reply on the first attempt
    yield { type: "end", reason: "unknown", usage: { input: 20, output: 0 } };
    return;
  }
  const seen = toldSince(messages);
  if (seen.length === 0) {
    yield calls("c1", "shell", { command: "npm run lint" });
    yield { type: "end", reason: "stop", usage: { input: 20, output: 10 } };
    return;
  }
  yield textPart(`Lint finished: ${seen[0]!.trim().split("\n").at(-1)}`);
  yield { type: "end", reason: "stop", usage: { input: 30, output: 10 } };
};

// #region flat-composition-root
// Compose directly at the call site: every concern attaches at its own seam,
// and the resulting `agent` stays a standard `Provider<AnyMessage, Part>`.
const liveOutput: { callId: string; chunk: string }[] = [];
const session = memorySession();
const tools = [shellTool(exec, (ev) => liveOutput.push(ev))];
const dispatch = withApproval(sequential, async () => true);
const model = retryEmpty(flakyModel, 2);

const agent = agentWith(model, tools, session, dispatch);

const reply = await text(
  agent({ messages: [user(textPart("Run the linter."))] }),
);
// `liveOutput` received incremental shell chunks tagged by `callId`;
// `reply` holds the model's final text answer.
// #endregion flat-composition-root

test("flat composition root keeps Provider open and wires sideband output via lexical closure", async () => {
  assert.equal(reply, "Lint finished: npm run lint: 0 errors");
  assert.deepEqual(liveOutput, [
    { callId: "c1", chunk: "$ npm run lint\n" },
    { callId: "c1", chunk: "npm run lint: 0 errors\n" },
  ]);
  // Provider stream stayed pure Part | End; session holds clean user/model/tool/model turns.
  assert.equal((await session.messages()).length, 4);
});

// #region imperative-turn-loop
type HarnessEvent =
  | { type: "turn_start"; turn: number }
  | { type: "retry"; attempt: number; max: number }
  | { type: "text_delta"; text: string }
  | { type: "tool_start"; callId: string; name: string }
  | { type: "tool_output"; callId: string; chunk: string }
  | { type: "tool_end"; callId: string; ok: boolean };

// Plain imperative runner shared across app entrypoints (CLI, TUI, server).
// `model` stays a canonical `Provider<AnyMessage, Part>`, while execution order—
// turn cap, retry, approval, tool lifecycle, and commit—reads top-to-bottom.
async function runHarnessTurn(opts: {
  model: Provider<AnyMessage, Part>;
  exec: Exec;
  session: Session;
  prompt: string;
  maxTurns: number;
  maxEmptyRetries: number;
  approve: (call: ToolCall) => Promise<boolean>;
  onEvent: (ev: HarnessEvent) => void;
  signal?: AbortSignal;
}): Promise<void> {
  const tools = [
    shellTool(opts.exec, ({ callId, chunk }) =>
      opts.onEvent({ type: "tool_output", callId, chunk }),
    ),
  ];
  const answer = answerWith(tools);
  const specs = tools.map((t) => t.spec);

  await opts.session.set([
    ...(await opts.session.messages()),
    user(textPart(opts.prompt)),
  ]);

  for (let turn = 1; ; turn++) {
    if (turn > opts.maxTurns) {
      throw new Error(`maxTurns (${opts.maxTurns}) reached`);
    }
    opts.onEvent({ type: "turn_start", turn });

    // Retry silent empty replies in place—one authoritative `turn` counter.
    let reply: readonly AnyMessage[] = [];
    for (let attempt = 0; ; attempt++) {
      reply = [];
      let hasContent = false;
      for await (const chunk of opts.model({
        messages: await opts.session.messages(),
        tools: specs,
        ...(opts.signal !== undefined && { signal: opts.signal }),
      })) {
        reply = append(reply, chunk);
        if (isText(chunk)) {
          if (chunk.text.trim() !== "") hasContent = true;
          if (hasContent) opts.onEvent({ type: "text_delta", text: chunk.text });
        } else if (isToolCall(chunk)) {
          hasContent = true;
        }
      }
      if (hasContent || attempt >= opts.maxEmptyRetries) break;
      opts.onEvent({
        type: "retry",
        attempt: attempt + 1,
        max: opts.maxEmptyRetries,
      });
    }

    const calls = pendingToolCalls(reply);
    if (calls.length === 0) {
      await opts.session.set([...(await opts.session.messages()), ...reply]);
      return;
    }

    // Explicit approval + lifecycle order: approve first, then emit start/end.
    const results: ToolResult[] = [];
    for (const call of calls) {
      const allowed = await opts.approve(call);
      if (!allowed) {
        results.push(toolFailure(call, new Error("user denied command")));
        continue;
      }
      opts.onEvent({ type: "tool_start", callId: call.id, name: call.name });
      let result: ToolResult | undefined;
      try {
        result =
          (await answer(call, opts.signal)) ??
          toolFailure(call, new Error(`unknown tool: ${call.name}`));
        results.push(result);
      } finally {
        opts.onEvent({
          type: "tool_end",
          callId: call.id,
          ok: Boolean(result && !result.error),
        });
      }
    }

    await opts.session.commitTurn(reply, results);
  }
}
// #endregion imperative-turn-loop

test("imperative harness loop keeps order explicit and emits a single typed app event stream", async () => {
  let hits = 0;
  const scripted: Provider<AnyMessage, Part> = async function* ({ messages }) {
    hits++;
    if (hits === 1) {
      yield { type: "end", reason: "unknown", usage: { input: 10, output: 0 } };
      return;
    }
    const seen = toldSince(messages);
    if (seen.length === 0) {
      yield calls("c1", "shell", { command: "npm test" });
      yield { type: "end", reason: "stop" };
      return;
    }
    yield textPart(`Result: ${seen[0]!.trim().split("\n").at(-1)}`);
    yield { type: "end", reason: "stop" };
  };

  const harnessSession = memorySession();
  const events: HarnessEvent[] = [];

  await runHarnessTurn({
    model: scripted,
    exec,
    session: harnessSession,
    prompt: "Run tests.",
    maxTurns: 5,
    maxEmptyRetries: 2,
    approve: async () => true,
    onEvent: (ev) => events.push(ev),
  });

  assert.deepEqual(events, [
    { type: "turn_start", turn: 1 },
    { type: "retry", attempt: 1, max: 2 },
    { type: "tool_start", callId: "c1", name: "shell" },
    { type: "tool_output", callId: "c1", chunk: "$ npm test\n" },
    { type: "tool_output", callId: "c1", chunk: "npm test: 0 errors\n" },
    { type: "tool_end", callId: "c1", ok: true },
    { type: "turn_start", turn: 2 },
    { type: "text_delta", text: "Result: npm test: 0 errors" },
  ]);
  assert.equal((await harnessSession.messages()).length, 4);
});

// #region contravariant-order
const withLifecycle =
  (
    dispatch: (answer: Answer) => Execute,
    onStart: (call: ToolCall) => void,
  ) =>
  (answer: Answer): Execute =>
    dispatch(async (call, signal) => {
      onStart(call);
      return answer(call, signal);
    });

// Syntactically `withLifecycle` is on the outside, but because both wrappers
// transform the incoming `answer` callback before passing it inward to
// `sequential`, `withApproval` actually executes FIRST at runtime.
const trace: string[] = [];
const wrappedDispatch = withLifecycle(
  withApproval(sequential, async () => {
    trace.push("approve");
    return true;
  }),
  () => trace.push("onStart"),
);
// Runtime trace for one tool call: ["approve", "onStart"] (inside-out!).
// #endregion contravariant-order

test("contravariant Execute decorators execute inside-out relative to syntactic nesting", async () => {
  const execute = wrappedDispatch(async (call) => ({
    type: "tool_result",
    id: call.id,
    name: call.name,
    content: [textPart("ok")],
  }));
  const results: ToolResult[] = [];
  for await (const res of execute([calls("t1", "shell", { command: "ls" })])) {
    results.push(res);
  }
  assert.equal(results.length, 1);
  assert.deepEqual(trace, ["approve", "onStart"]);
});

// #region thread-boundary
// Agent-agnostic interactive runner: knows nothing about tools, approvals, retries, or models.
// Spawn one in a TUI, or N concurrently on a canvas—each bound to its own `(Provider, Session)`.
const createThread = (
  agent: Provider<AnyMessage, Part>,
  session: Session,
) => {
  let activeAbort: AbortController | undefined;

  return {
    async send(prompt: string): Promise<string> {
      const ac = new AbortController();
      activeAbort = ac;
      const before = [...(await session.messages())];
      let out = "";
      try {
        for await (const chunk of agent({
          messages: [...before, user(textPart(prompt))],
          signal: ac.signal,
        })) {
          if (isText(chunk)) out += chunk.text;
        }
        return out;
      } catch (err) {
        const current = await session.messages();
        if (pendingToolCalls(current).length > 0) await session.set(before);
        if (ac.signal.aborted) return "";
        throw err;
      } finally {
        activeAbort = undefined;
      }
    },
    cancel: () => activeAbort?.abort(),
    messages: () => session.messages(),
  };
};
// #endregion thread-boundary

test("concurrent threads isolate independent agents (canvas scenario)", async () => {
  const slowTool = tool(
    {
      name: "wait_job",
      description: "Wait until aborted.",
      schema: { type: "object", properties: {} },
    },
    async (_input, { signal }) =>
      new Promise((_, reject) => {
        signal?.addEventListener(
          "abort",
          () => reject(new DOMException("Aborted", "AbortError")),
          { once: true },
        );
      }),
  );

  // Thread A: tool-equipped agent that gets cancelled mid-tool
  const sessionA = memorySession();
  const modelA = standIn((msgs) =>
    toldSince(msgs).length === 0
      ? [calls("w1", "wait_job", {})]
      : [textPart("done A")],
  );
  const threadA = createThread(
    agentWith(modelA, [slowTool], sessionA, sequential),
    sessionA,
  );

  // Thread B: lightweight tool-free agent running concurrently on another canvas card
  const sessionB = memorySession();
  const modelB: Provider<AnyMessage, Part> = async function* () {
    await new Promise((r) => setTimeout(r, 30));
    yield textPart("Card B summary");
    yield { type: "end", reason: "stop" };
  };
  const threadB = createThread(
    agentWith(modelB, [], sessionB, parallel),
    sessionB,
  );

  const runA = threadA.send("start long job");
  const runB = threadB.send("summarize card B");
  setTimeout(() => threadA.cancel(), 10);

  const [resA, resB] = await Promise.all([runA, runB]);
  assert.equal(resA, "");
  assert.equal(resB, "Card B summary");
  // Thread A left zero dangling tool_calls; Thread B finished untouched.
  assert.equal(pendingToolCalls(await threadA.messages()).length, 0);
  assert.equal((await threadB.messages()).length, 2);
});

// #region dynamic-spawn
// Point-of-creation composition inside a tool runner: the child worker uses a cheaper model,
// a tighter turn cap, no interactive approval, and inherits `signal` for cascading cancellation.
const spawnWorkerIn = (
  fastModel: Provider<AnyMessage, Part>,
  runExec: Exec,
  onLog: (line: string) => void,
) =>
  tool(
    {
      name: "spawn_worker",
      description: "Spawn an isolated worker agent for a subtask.",
      schema: {
        type: "object",
        properties: {
          task: { type: "string" },
          max_turns: { type: "number" },
        },
        required: ["task"],
      },
    },
    async ({ task, max_turns = 8 }, { call, signal }) => {
      const childSession = memorySession();
      let turns = 0;
      const cappedChildModel: Provider<AnyMessage, Part> = async function* (
        request,
      ) {
        for await (const chunk of fastModel(request)) {
          if (isEnd(chunk) && ++turns > max_turns) {
            throw new Error(`worker turn cap (${max_turns}) reached`);
          }
          yield chunk;
        }
      };
      const childTools = [
        shellTool(runExec, ({ chunk }) => onLog(`[${call?.id}] ${chunk.trim()}`)),
      ];
      const childAgent = agentWith(
        retryEmpty(cappedChildModel),
        childTools,
        childSession,
        sequential,
      );

      const summary = await text(
        childAgent({ messages: [user(textPart(task))], signal }),
      );
      return [textPart(summary)];
    },
  );
// #endregion dynamic-spawn

test("dynamic sub-agent spawning composes asymmetric child stacks at the point of creation", async () => {
  const fastModel = standIn((msgs) =>
    toldSince(msgs).length === 0
      ? [calls("sh-1", "shell", { command: "npm run typecheck" })]
      : [
          textPart(
            `worker verified: ${toldSince(msgs)[0]!.trim().split("\n").at(-1)}`,
          ),
        ],
  );
  const leadModel = standIn((msgs) =>
    toldSince(msgs).length === 0
      ? [calls("sp-1", "spawn_worker", { task: "Verify types", max_turns: 4 })]
      : [textPart(`Lead report: ${toldSince(msgs)[0]}`)],
  );

  const workerLogs: string[] = [];
  const spawnWorker = spawnWorkerIn(fastModel, exec, (line) =>
    workerLogs.push(line),
  );
  const leadSession = memorySession();
  const lead = agentWith(leadModel, [spawnWorker], leadSession, parallel);
  const answer = await text(
    lead({ messages: [user(textPart("Check the repo."))] }),
  );

  assert.equal(answer, "Lead report: worker verified: npm run typecheck: 0 errors");
  assert.deepEqual(workerLogs, [
    "[sp-1] $ npm run typecheck",
    "[sp-1] npm run typecheck: 0 errors",
  ]);
});

// #region single-flight-registry
// Multi-session single-flight registry: allows concurrent runs across distinct
// session IDs, rejects overlapping runs on the same ID, supports non-blocking
// `cancel(id)`, and awaits cleanup before `close(id)` or `disposeAll()` returns.
const createRunRegistry = () => {
  const active = new Map<string, { ac: AbortController; done: Promise<void> }>();

  const run = async <T>(
    sessionId: string,
    work: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> => {
    if (active.has(sessionId)) {
      throw new Error(`session "${sessionId}" already has an active run`);
    }
    const ac = new AbortController();
    let release!: () => void;
    const done = new Promise<void>((resolve) => {
      release = resolve;
    });
    active.set(sessionId, { ac, done });
    try {
      return await work(ac.signal);
    } finally {
      active.delete(sessionId);
      release();
    }
  };

  const cancel = (sessionId: string) => {
    active.get(sessionId)?.ac.abort(new DOMException("Cancelled", "AbortError"));
  };

  const close = async (sessionId: string) => {
    const entry = active.get(sessionId);
    if (!entry) return;
    entry.ac.abort(new DOMException("Session closed", "AbortError"));
    await entry.done;
  };

  const disposeAll = async () => {
    await Promise.all([...active.keys()].map((id) => close(id)));
  };

  return {
    run,
    cancel,
    close,
    disposeAll,
    isActive: (id: string) => active.has(id),
  };
};
// #endregion single-flight-registry

test("multi-session single-flight registry isolates concurrent sessions, rejects overlap, and awaits cleanup on close", async () => {
  const registry = createRunRegistry();

  const waitUntilAborted = (signal: AbortSignal, ms: number) =>
    new Promise<string>((resolve) => {
      const timer = setTimeout(() => resolve("completed"), ms);
      signal.addEventListener(
        "abort",
        () => {
          clearTimeout(timer);
          resolve("aborted");
        },
        { once: true },
      );
    });

  // 1. Concurrent runs on distinct session IDs do not block each other.
  const runA = registry.run("session-a", (signal) =>
    waitUntilAborted(signal, 200),
  );
  const runB = registry.run("session-b", (signal) =>
    waitUntilAborted(signal, 25),
  );

  // 2. Overlapping run on the same session ID rejects immediately.
  await assert.rejects(
    () => registry.run("session-a", async () => "overlap"),
    /already has an active run/,
  );

  // 3. Non-blocking cancel aborts only session-a while session-b completes normally.
  registry.cancel("session-a");
  const [resA, resB] = await Promise.all([runA, runB]);
  assert.equal(resA, "aborted");
  assert.equal(resB, "completed");
  assert.equal(registry.isActive("session-a"), false);
  assert.equal(registry.isActive("session-b"), false);

  // 4. close(id) aborts and awaits async finally cleanup before returning.
  let cleanedUp = false;
  const runC = registry.run("session-c", async (signal) => {
    try {
      await waitUntilAborted(signal, 500);
    } finally {
      await new Promise((r) => setTimeout(r, 20));
      cleanedUp = true;
    }
  });
  await registry.close("session-c");
  assert.equal(cleanedUp, true);
  assert.equal(registry.isActive("session-c"), false);
  await runC;

  // 5. disposeAll() cancels and settles all active sessions concurrently.
  const runD = registry.run("session-d", (signal) =>
    waitUntilAborted(signal, 500),
  );
  const runE = registry.run("session-e", (signal) =>
    waitUntilAborted(signal, 500),
  );
  await registry.disposeAll();
  assert.deepEqual(await Promise.all([runD, runE]), ["aborted", "aborted"]);
  assert.equal(registry.isActive("session-d"), false);
  assert.equal(registry.isActive("session-e"), false);
});

// #region piped-handles
// Left-to-right composition keeps multi-layer Provider stacks readable without hiding `agentWith()`.
const pipe = <T>(initial: T, ...fns: ReadonlyArray<(value: T) => T>): T =>
  fns.reduce((acc, fn) => fn(acc), initial);

type CallState =
  | { status: "queued"; output: string }
  | { status: "running"; output: string }
  | { status: "done"; output: string; ok: boolean };

// Minimal keyed handle registry: tools publish live state by `call.id`,
// and clients attach via `scope.watch(call.id, fn)` when `ToolCall` arrives on the stream.
function createCallHandles() {
  const map = new Map<
    string,
    { state: CallState; listeners: Set<(s: CallState, delta?: string) => void> }
  >();
  const entry = (id: string) => {
    let e = map.get(id);
    if (!e) {
      e = { state: { status: "queued", output: "" }, listeners: new Set() };
      map.set(id, e);
    }
    return e;
  };
  return {
    update(id: string, next: CallState, delta?: string) {
      const e = entry(id);
      e.state = next;
      const current = [...e.listeners];
      if (next.status === "done") e.listeners.clear();
      for (const fn of current) fn(next, delta);
    },
    scope() {
      const active = new Map<string, () => void>();
      return {
        watch(id: string, fn: (s: CallState, delta?: string) => void) {
          const e = entry(id);
          fn(e.state);
          if (e.state.status === "done") {
            map.delete(id);
            return;
          }
          const wrapped = (s: CallState, delta?: string) => {
            fn(s, delta);
            if (s.status === "done") {
              active.delete(id);
              map.delete(id);
            }
          };
          e.listeners.add(wrapped);
          active.set(id, () => e.listeners.delete(wrapped));
        },
        close() {
          for (const [id, unsub] of active) {
            unsub();
            map.delete(id);
          }
          active.clear();
        },
      };
    },
    size: () => map.size,
  };
}
// #endregion piped-handles

test("piped Provider combinators with scoped call handles preserve Provider closure and auto-evict on completion", async () => {
  const handles = createCallHandles();
  const handleShell = tool(
    {
      name: "shell",
      description: "Run a shell command.",
      schema: {
        type: "object",
        properties: { command: { type: "string" } },
        required: ["command"],
      },
    },
    async ({ command }, { call }) => {
      const id = call!.id;
      let acc = "";
      handles.update(id, { status: "running", output: "" });
      for (const chunk of [`$ ${command}\n`, "ok\n"]) {
        acc += chunk;
        handles.update(id, { status: "running", output: acc }, chunk);
      }
      handles.update(id, { status: "done", output: acc, ok: true });
      return [textPart(acc)];
    },
  );

  let turn = 0;
  const rawModel: Provider<AnyMessage, Part> = async function* ({ messages }) {
    turn++;
    if (turn === 1) {
      yield { type: "end", reason: "unknown" }; // empty reply retried by `retryEmpty`
      return;
    }
    const seen = toldSince(messages);
    if (seen.length === 0) {
      yield calls("h1", "shell", { command: "pwd" });
      yield { type: "end", reason: "stop" };
      return;
    }
    yield textPart(`done: ${seen[0]!.trim().split("\n").at(-1)}`);
    yield { type: "end", reason: "stop" };
  };

  const notices: string[] = [];
  const withNotice =
    (onNotice: (msg: string) => void) =>
    <R, Out extends Part>(m: Takes<R, Out>): Takes<R, Out> =>
    async function* (req) {
      onNotice("turn_start");
      yield* m(req);
    };

  const handleSession = memorySession();
  const model = pipe(
    rawModel,
    (m) => retryEmpty(m, 2),
    withNotice((msg) => notices.push(msg)),
  );
  // Composed agent stays a pure `Provider<AnyMessage, Part>`:
  const pipedAgent = agentWith(
    model,
    [handleShell],
    handleSession,
    withApproval(sequential, async () => true),
  );

  const observedDeltas: string[] = [];
  const observedStatuses: CallState["status"][] = [];
  let answerText = "";
  const scope = handles.scope();
  try {
    for await (const chunk of pipedAgent({
      messages: [user(textPart("check dir"))],
    })) {
      if (isText(chunk)) answerText += chunk.text;
      if (isToolCall(chunk)) {
        scope.watch(chunk.id, (snap, delta) => {
          observedStatuses.push(snap.status);
          if (delta) observedDeltas.push(delta);
        });
      }
    }
  } finally {
    scope.close();
  }

  assert.equal(answerText, "done: ok");
  assert.deepEqual(observedDeltas, ["$ pwd\n", "ok\n"]);
  assert.deepEqual(observedStatuses, ["queued", "running", "running", "running", "done"]);
  assert.equal(handles.size(), 0);
  assert.deepEqual(notices, ["turn_start", "turn_start"]);
});
