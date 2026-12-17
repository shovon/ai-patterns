// Runnable examples embedded in `site/docs/patterns/durable-workflows.md`.

import assert from "node:assert/strict";
import test from "node:test";
import { calls, standIn, toldSince, type Model } from "./stand-ins.ts";

// #region step-adapter
import {
  collect,
  type AnyMessage,
  type End,
  type Part,
  type Reply,
  type Takes,
  type ToolResult,
} from "@ai-patterns/conversation";
import type { Answer } from "@ai-patterns/agent-loop";

/** Universal memoized step contract shared by Temporal, Cloudflare Workflows, Restate, and Inngest. */
export type Step = <T>(key: string, run: () => Promise<T>) => Promise<T>;

/** Replays a compacted JSON `Reply` (`collect()` output) back onto a `Provider` stream. */
export async function* replayReply<Out extends Part>(
  reply: Reply<Out>,
): AsyncIterable<Out | ToolResult | End> {
  for (const message of reply) {
    if (message.from === "tool") {
      for (const result of message.content) yield result;
      continue;
    }
    for (const part of message.content) yield part;
    const end: End = {
      type: "end",
      reason: message.end ?? "stop",
      ...(message.usage ? { usage: message.usage } : {}),
      ...(message.id ? { id: message.id } : {}),
      ...(message.model ? { model: message.model } : {}),
      ...(message.details ? { details: message.details } : {}),
    };
    yield end;
  }
}

/**
 * Wraps a `Provider` so each model turn runs inside `step()` and returns a
 * compact JSON `Reply` (via `collect()`). On replay, `model` is not called again.
 */
export const durableModel = <
  R extends { messages: readonly AnyMessage[] },
  Out extends Part,
>(
  model: Takes<R, Out | ToolResult>,
  step: Step,
): Takes<R, Out | ToolResult> =>
  async function* (request) {
    const key = `model:${request.messages.length}`;
    const reply = await step(key, () => collect(model(request)));
    yield* replayReply(reply);
  };

/**
 * Wraps an `Answer` callback so each handled `ToolCall` runs inside `step()`
 * keyed by `call.id`. Pass `owned` (the set of tool names handled locally) so
 * unowned calls such as deferred human approvals return `undefined` directly
 * without scheduling an unnecessary workflow step.
 */
export const durableAnswer =
  (answer: Answer, step: Step, owned?: ReadonlySet<string>): Answer =>
  async (call, signal) => {
    if (owned && !owned.has(call.name)) return undefined;
    const result = await step(`tool:${call.id}`, async () => {
      const answered = await answer(call, signal);
      return answered ?? null;
    });
    return result ?? undefined;
  };
// #endregion step-adapter

// #region transient-errors
import {
  isSchemaError,
  parse,
  toolFailure,
  toolResult,
  type Infer,
  type Output,
  type ToolSpec,
} from "@ai-patterns/conversation";
import { tool, type Tool, type ToolContext } from "@ai-patterns/agent-loop";

type AnyTool = {
  spec: ToolSpec;
  run: (input: never, context?: ToolContext) => Promise<Output>;
};

export class RetryableToolError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "RetryableToolError";
  }
}

/**
 * Like `answerWith()`, but rethrows transient infrastructure errors so a
 * durable workflow engine retries the activity with backoff, while converting
 * domain errors into `toolFailure` results for the model to read.
 */
export const answerForWorkflow =
  (
    tools: readonly AnyTool[],
    isTransient: (error: unknown) => boolean = (err) =>
      err instanceof RetryableToolError,
  ): Answer =>
  async (call, signal) => {
    const found = tools.find((known) => known.spec.name === call.name);
    if (!found) return undefined;
    try {
      const context = signal ? { call, signal } : { call };
      return toolResult(
        call,
        await found.run(parse(found.spec.schema, call.input) as never, context),
      );
    } catch (error) {
      if (isSchemaError(error) || isTransient(error)) throw error;
      signal?.throwIfAborted();
      return toolFailure(call, error);
    }
  };
// #endregion transient-errors

// #region sideband-streaming
import { traced } from "@ai-patterns/observer";
import {
  encodeChunks,
  type UIMessageChunk,
} from "@ai-patterns/endpoint-vercel-ui";

/**
 * Collects a compact `Reply` for the workflow engine while tapping live chunks
 * through `encodeChunks()` into an out-of-band sink (such as a Redis Streams
 * `ChunkBuffer` backing `WorkflowChatTransport`).
 */
export async function askModelWithSideband<
  R extends { messages: readonly AnyMessage[]; signal?: AbortSignal },
  Out extends Part,
>(
  model: Takes<R, Out | ToolResult>,
  request: R,
  publish: (chunk: UIMessageChunk) => void,
): Promise<Reply<Out>> {
  const streamed: (Out | ToolResult | End)[] = [];
  const tapped = traced(model, (seen) => {
    if (seen.type === "chunk") streamed.push(seen.chunk);
  });

  // Collect compacts text deltas into one JSON ModelMessage for workflow history,
  // while `encodeChunks()` pushes incremental UI chunks to subscribers.
  const encoded = encodeChunks(
    (async function* () {
      for await (const chunk of tapped(request)) {
        yield chunk;
      }
    })(),
  );
  for await (const uiChunk of encoded) {
    publish(uiChunk);
  }

  return collect(
    (async function* () {
      yield* streamed;
    })(),
  );
}
// #endregion sideband-streaming

// #region human-approval-session
import {
  append,
  pendingToolCalls,
  textPart,
  user,
} from "@ai-patterns/conversation";
import {
  agentWith,
  attachTurn,
  type Session,
} from "@ai-patterns/agent-loop";

/** Minimal JSON-backed `Session` that survives process restarts (swap for Postgres/SQLite/disk). */
const jsonSession = (
  readJson: () => string | undefined,
  writeJson: (json: string) => void,
): Session => {
  const load = (): AnyMessage[] => {
    const raw = readJson();
    return raw ? (JSON.parse(raw) as AnyMessage[]) : [];
  };
  return {
    messages: () => load(),
    set: (next) => {
      writeJson(JSON.stringify(next));
    },
    commitTurn: (reply, results) => {
      writeJson(JSON.stringify(attachTurn(load(), reply, results)));
    },
  };
};

/**
 * Resumes a persisted `Session` after a human approves or rejects a pending
 * tool call (for example, inside a webhook handler days later).
 */
async function resumeAfterApproval(
  model: Model,
  tools: readonly AnyTool[],
  session: Session,
  approvalSpec: ToolSpec,
  decision: string,
): Promise<readonly AnyMessage[]> {
  const saved = await session.messages();
  const [waiting] = pendingToolCalls(saved);
  if (!waiting) return saved;

  const agent = agentWith(model, tools, session);
  const resumed = append(saved, toolResult(waiting, [textPart(decision)]));
  for await (const _ of agent({ messages: resumed, tools: [approvalSpec] })) {
    // Runs remaining owned tools and produces the final reply without re-running Turn 1.
  }
  return session.messages();
}
// #endregion human-approval-session

// #region crash-recovery
import { loop } from "@ai-patterns/agent-loop";

/** Minimal in-memory step journal for testing replay without a workflow server. */
const memoryJournal = () => {
  const entries = new Map<string, string>();
  const step: Step = async <T,>(key: string, run: () => Promise<T>) => {
    if (entries.has(key)) return JSON.parse(entries.get(key)!) as T;
    const value = await run();
    entries.set(key, JSON.stringify(value));
    return value;
  };
  return { step, entries };
};
// #endregion crash-recovery

const releaseSchema = {
  type: "object",
  properties: { version: { type: "string" } },
  required: ["version"],
} as const;

const approvalSpec: ToolSpec = {
  name: "request_approval",
  description: "Ask a human to approve a production deployment.",
  schema: releaseSchema,
};

// ── Tests ────────────────────────────────────────────────────────────────────

test("durableModel + durableAnswer survive a mid-tool-batch crash without re-running completed LLM or tool steps", async () => {
  const { step } = memoryJournal();

  let modelCalls = 0;
  let deployRuns = 0;
  let notifyRuns = 0;
  const idempotencyKeys: string[] = [];

  const model: Model = standIn((messages) => {
    modelCalls++;
    const results = toldSince(messages);
    if (results.length === 0) {
      return [
        calls("call-deploy-1", "deploy", { version: "2.4.0" }),
        calls("call-notify-1", "notify", { version: "2.4.0" }),
      ];
    }
    return [textPart(`Shipped: ${results.join(" | ")}`)];
  });

  const deployTool: Tool<typeof deploySpec> = tool(deploySpec, async ({ version }, { call }) => {
    deployRuns++;
    idempotencyKeys.push(call!.id);
    return [textPart(`deployed ${version}`)];
  });

  const notifyTool: Tool<typeof notifySpec> = tool(notifySpec, async ({ version }) => {
    notifyRuns++;
    if (notifyRuns === 1) {
      throw new RetryableToolError("Slack webhook 503");
    }
    return [textPart(`notified ${version}`)];
  });

  const runWorkflow = async (initial: readonly AnyMessage[]) => {
    const answer = answerForWorkflow([deployTool, notifyTool]);
    const agent = loop(
      durableModel(model, step),
      durableAnswer(answer, step),
    );
    let history: readonly AnyMessage[] = initial;
    for await (const chunk of agent({
      messages: history,
      tools: [deploySpec, notifySpec],
    })) {
      history = append(history, chunk);
    }
    return history;
  };

  const initial = [user(textPart("Deploy 2.4.0 and notify Slack"))];

  // Attempt 1: Turn 1 runs, deploy succeeds and is journaled, notify fails with transient 503.
  await assert.rejects(() => runWorkflow(initial), RetryableToolError);
  assert.equal(modelCalls, 1);
  assert.equal(deployRuns, 1);
  assert.equal(notifyRuns, 1);

  // Attempt 2 (replay on a fresh worker): Turn 1 and deploy replay from journal; only notify + Turn 2 run live.
  const finalHistory = await runWorkflow(initial);
  assert.equal(modelCalls, 2); // Turn 1 replayed, Turn 2 executed live
  assert.equal(deployRuns, 1); // NOT re-executed!
  assert.equal(notifyRuns, 2); // Retried and succeeded
  assert.deepEqual(idempotencyKeys, ["call-deploy-1"]);

  const last = finalHistory.at(-1);
  assert.equal(last?.from, "model");
  assert.deepEqual(last?.content, [
    textPart("Shipped: deployed 2.4.0 | notified 2.4.0"),
  ]);
});

const deploySpec = {
  name: "deploy",
  description: "Deploy a release version.",
  schema: releaseSchema,
} as const;

const notifySpec = {
  name: "notify",
  description: "Notify Slack about a release.",
  schema: releaseSchema,
} as const;

test("answerForWorkflow converts domain errors to toolFailure while rethrowing transient errors", async () => {
  const flaky = tool(deploySpec, async ({ version }: Infer<typeof releaseSchema>) => {
    if (version === "503") throw new RetryableToolError("upstream 503");
    throw new Error(`unknown release ${version}`);
  });

  const answer = answerForWorkflow([flaky]);

  // Transient error rethrows for workflow engine backoff retry.
  await assert.rejects(
    async () => answer(calls("c-1", "deploy", { version: "503" })),
    RetryableToolError,
  );

  // Domain error returns a model-readable toolFailure.
  const failure = await answer(calls("c-2", "deploy", { version: "9.9.9" }));
  assert.equal(failure?.type, "tool_result");
  assert.equal(failure?.error, true);
  assert.match(
    failure?.content[0]?.type === "text" ? failure.content[0].text : "",
    /unknown release 9\.9\.9/,
  );
});

test("askModelWithSideband publishes incremental UIMessageChunks while returning a compact Reply", async () => {
  const streamingModel: Model = async function* () {
    yield textPart("Hello, ");
    yield textPart("durable ");
    yield textPart("world!");
    yield { type: "end", reason: "stop", usage: { input: 12, output: 6 } };
  };

  const uiChunks: UIMessageChunk[] = [];
  const reply = await askModelWithSideband(
    streamingModel,
    { messages: [user(textPart("Say hi"))] },
    (chunk) => uiChunks.push(chunk),
  );

  // Live UI received incremental text-delta chunks.
  const deltas = uiChunks.filter((c) => c.type === "text-delta");
  assert.equal(deltas.length, 3);

  // Workflow history received one compacted JSON ModelMessage (not 3 deltas).
  assert.equal(reply.length, 1);
  assert.equal(reply[0]?.from, "model");
  assert.deepEqual(reply[0]?.content, [textPart("Hello, durable world!")]);
  assert.deepEqual(reply[0]?.usage, { input: 12, output: 6 });
});

test("agentWith + jsonSession + pendingToolCalls parks for multi-day human approval and resumes across restarts", async () => {
  let persistedRow: string | undefined;
  let modelCalls = 0;
  let deployRuns = 0;

  const model: Model = standIn((messages) => {
    modelCalls++;
    const results = toldSince(messages);
    if (results.length === 0) {
      return [calls("approve-1", "request_approval", { version: "3.0.0" })];
    }
    if (results.length === 1 && results[0] === "approved by @alice") {
      return [calls("deploy-1", "deploy", { version: "3.0.0" })];
    }
    return [textPart(`Done: ${results.at(-1)}`)];
  });

  const deployTool = tool(deploySpec, async ({ version }) => {
    deployRuns++;
    return [textPart(`deployed ${version}`)];
  });

  // ── Process 1 (Friday): parks cleanly on unowned `request_approval` tool ──
  const session1 = jsonSession(
    () => persistedRow,
    (json) => {
      persistedRow = json;
    },
  );
  const agent1 = agentWith(model, [deployTool], session1);
  for await (const _ of agent1({
    messages: [user(textPart("Deploy 3.0.0 after human approval"))],
    tools: [approvalSpec],
  })) {
    // Stream to caller; process can now exit cleanly.
  }

  assert.equal(modelCalls, 1);
  assert.equal(deployRuns, 0);
  assert.ok(persistedRow);
  const parked = JSON.parse(persistedRow) as AnyMessage[];
  const waiting = pendingToolCalls(parked);
  assert.equal(waiting.length, 1);
  assert.equal(waiting[0]?.id, "approve-1");

  // ── Process 2 (Monday): reload JSON, append approval ToolResult, resume ──
  const session2 = jsonSession(
    () => persistedRow,
    (json) => {
      persistedRow = json;
    },
  );
  const finished = await resumeAfterApproval(
    model,
    [deployTool],
    session2,
    approvalSpec,
    "approved by @alice",
  );

  assert.equal(modelCalls, 3); // Turn 1 (Friday) + Turn 2 (deploy call) + Turn 3 (final answer)
  assert.equal(deployRuns, 1);
  assert.equal(pendingToolCalls(finished).length, 0);
  const last = finished.at(-1);
  assert.equal(last?.from, "model");
  assert.deepEqual(last?.content, [textPart("Done: deployed 3.0.0")]);
});

test("durableAnswer does not permanently lock out deferred unowned approval calls across workflow replays", async () => {
  // Verify that when an approval call is omitted (returns undefined), the workflow
  // pauses, records the approval externally, and resumes cleanly without replaying Turn 1.
  const { step } = memoryJournal();
  let modelCalls = 0;

  const model: Model = standIn((messages) => {
    modelCalls++;
    const results = toldSince(messages);
    if (results.length === 0) {
      return [calls("approve-2", "request_approval", { version: "4.0.0" })];
    }
    return [textPart(`Approved result: ${results[0]}`)];
  });

  const owned = new Set<string>(); // request_approval is unowned
  const answer = answerForWorkflow([]);

  const runUntilSignalOrDone = async (
    initial: readonly AnyMessage[],
    approvalDecision?: string,
  ) => {
    const agent = loop(
      durableModel(model, step),
      durableAnswer(answer, step, owned),
    );
    let messages: readonly AnyMessage[] = initial;

    for (;;) {
      for await (const chunk of agent({ messages, tools: [approvalSpec] })) {
        messages = append(messages, chunk);
      }
      const waiting = pendingToolCalls(messages);
      if (waiting.length === 0) return messages;
      if (approvalDecision === undefined) return messages; // parked waiting for signal

      messages = append(
        messages,
        toolResult(waiting[0]!, [textPart(approvalDecision)]),
      );
      approvalDecision = undefined;
    }
  };

  const initial = [user(textPart("Release 4.0.0"))];

  // Run 1: Turn 1 executes and parks waiting on approval signal.
  const parked = await runUntilSignalOrDone(initial);
  assert.equal(modelCalls, 1);
  assert.equal(pendingToolCalls(parked).length, 1);

  // Run 2 (replay after signal arrives): Turn 1 replays from journal (modelCalls stays 1 -> 2 for Turn 2).
  const done = await runUntilSignalOrDone(initial, "approved by @bob");
  assert.equal(modelCalls, 2);
  const last = done.at(-1);
  assert.equal(last?.from, "model");
  assert.deepEqual(last?.content, [
    textPart("Approved result: approved by @bob"),
  ]);
});
