// Runnable examples embedded in `composition-roots-and-anti-patterns.md`.

import assert from "node:assert/strict";
import test from "node:test";
import {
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
} from "@ai-patterns/conversation";
import {
  agentWith,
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
