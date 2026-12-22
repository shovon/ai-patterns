// Runnable examples embedded in `site/docs/patterns/durable-workflows.md`.

import assert from "node:assert/strict";
import test from "node:test";
import { resultTool } from "@ai-patterns/agent-loop";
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
 * unowned calls such as deferred human approvals return `null` directly
 * without scheduling an unnecessary workflow step.
 */
export const durableAnswer =
  (answer: Answer, step: Step, owned?: ReadonlySet<string>): Answer =>
  async (call, signal) => {
    if (owned && !owned.has(call.name)) return null;
    return step(`tool:${call.id}`, async () => answer(call, signal));
  };
// #endregion step-adapter

// #region transient-errors
import {
  isSchemaError,
  parse,
  toolFailure,
  toolResult,
  type Infer,
  type ToolSpec,
} from "@ai-patterns/conversation";
import {
  tool,
  type AnyTool,
  type Tool,
  type ToolContext,
} from "@ai-patterns/agent-loop";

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
    if (!found) return null;
    try {
      const input = parse(found.spec.schema, call.input) as never;
      const context: ToolContext = signal ? { call, signal } : { call };
      if ("answer" in found) {
        const outcome = await found.answer(input, context);
        if (outcome === null) return null;
        return {
          ...toolResult(call, outcome.content, { error: outcome.error }),
          ...(outcome.settings !== undefined && { settings: outcome.settings }),
        };
      }
      return toolResult(call, await found.run(input, context));
    } catch (error) {
      if (isSchemaError(error) || isTransient(error)) throw error;
      signal?.throwIfAborted();
      return toolFailure(call, error);
    }
  };
// #endregion transient-errors

// #region sideband-streaming
import type { LoopRequest } from "@ai-patterns/agent-loop";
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
  R extends LoopRequest,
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
  isText,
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

  // Also supports `resultTool()` outcomes, `settings`, `null` deferral, and transient throws.
  const richDeploy = resultTool(deploySpec, async ({ version }) => {
    if (version === "503") throw new RetryableToolError("upstream 503");
    if (version === "approve") return null;
    return {
      content: [textPart(`deployed ${version}`)],
      settings: { anthropic: { cache_control: { type: "ephemeral" } } },
    };
  });
  const richAnswer = answerForWorkflow([richDeploy]);
  await assert.rejects(
    async () => richAnswer(calls("c-3", "deploy", { version: "503" })),
    RetryableToolError,
  );
  assert.equal(
    await richAnswer(calls("c-4", "deploy", { version: "approve" })),
    null,
  );
  const ok = await richAnswer(calls("c-5", "deploy", { version: "2.0.0" }));
  assert.equal(ok?.type, "tool_result");
  assert.deepEqual(ok?.settings, {
    anthropic: { cache_control: { type: "ephemeral" } },
  });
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
  // Verify that when an approval call is omitted (returns null), the workflow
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

// #region durable-spans
import {
  askSchema,
  breadcrumb,
  createAskChannel,
  createSpans,
  foldSpan,
  spanResult,
  toRoseTree,
  type Ambient,
  type FormInteraction,
  type OpenAsk,
  type RoseNode,
  type SpanEvent,
  type SpanForest,
} from "@ai-patterns/spans";

/**
 * Deterministic, zero-`node:async_hooks` Ambient for workflow sandboxes
 * (such as Temporal's V8 isolate). `fallback` pins an agent branch to its
 * scope span, while `stack` lets each tool capture its exact `spanId`
 * synchronously on entry before its first `await`.
 */
export const syncAmbient = (fallback?: string): Ambient<string> => {
  const stack: string[] = [];
  return {
    current: () => stack[stack.length - 1] ?? fallback,
    run: (value, fn) => {
      stack.push(value);
      try {
        return fn();
      } finally {
        stack.pop();
      }
    },
  };
};

/**
 * Path-derived span ID generator that stays invariant to `Promise.all`
 * interleaving order across replays and code deployments.
 */
export const makePathSpanId = () => {
  const counts = new Map<string, number>();
  return (info: {
    readonly kind: string;
    readonly name: string;
    readonly parentId?: string;
    readonly toolCallId?: string;
  }) => {
    const base = `${info.parentId ?? "root"}/${info.kind}:${info.toolCallId ?? info.name}`;
    const n = (counts.get(base) ?? 0) + 1;
    counts.set(base, n);
    return n === 1 ? base : `${base}#${n}`;
  };
};

/** Path-derived ask ID generator keyed by `(spanId, kind)` for replay-stable signals. */
export const makePathAskId = () => {
  const counts = new Map<string, number>();
  return (info: { readonly spanId?: string; readonly kind: string }) => {
    const base = `${info.spanId ?? "root"}:${info.kind}`;
    const n = (counts.get(base) ?? 0) + 1;
    counts.set(base, n);
    return n === 1 ? base : `${base}#${n}`;
  };
};

export type CodingInteractions = FormInteraction & {
  approve_bash: {
    req: { readonly command: string };
    res: { readonly allow: boolean; readonly reason?: string };
  };
};

export type DurableCodingActivities = {
  readonly model: Model;
  readonly readFile: (path: string) => Promise<string>;
  readonly runBash: (command: string) => Promise<{ readonly output: string; readonly exitCode: number }>;
  readonly planDeploy: (env: string) => Promise<string>;
  readonly applyDeploy: (env: string, releaseTag: string) => Promise<string>;
};

const readFileSpec = {
  name: "read_file",
  description: "Read a workspace file.",
  schema: {
    type: "object",
    properties: { path: { type: "string" } },
    required: ["path"],
  },
} as const;

const bashSpec = {
  name: "bash",
  description: "Execute a shell command after human approval.",
  schema: {
    type: "object",
    properties: { command: { type: "string" } },
    required: ["command"],
  },
} as const;

const deployEnvSpec = {
  name: "deploy",
  description: "Preview a deployment, ask the human for a release tag, and apply.",
  schema: {
    type: "object",
    properties: { env: { type: "string" } },
    required: ["env"],
  },
} as const;

const delegateSpec = {
  name: "delegate",
  description: "Delegate a sub-task to a nested sub-agent.",
  schema: {
    type: "object",
    properties: {
      name: { type: "string" },
      task: { type: "string" },
    },
    required: ["name", "task"],
  },
} as const;

const deployConfirmSchema = {
  type: "object",
  properties: {
    confirm: { type: "boolean" },
    releaseTag: { type: "string" },
  },
  required: ["confirm", "releaseTag"],
} as const;

/**
 * Deterministic workflow body combining `@ai-patterns/spans` with a durable `Step`
 * journal and durable signal delivery (the exact structure that runs inside
 * Temporal's `workflows.ts` with `defineQuery` + `defineSignal`).
 */
export function startDurableCodingWorkflow(opts: {
  readonly prompt: string;
  readonly step: Step;
  readonly activities: DurableCodingActivities;
  /** Recorded signal replies keyed by `askId` (simulating Temporal's signal event history). */
  readonly signalHistory: ReadonlyMap<string, unknown>;
  /** True while replaying prior history; suppresses duplicate live sideband emits. */
  readonly isReplaying: () => boolean;
  readonly onLiveEvent?: (event: SpanEvent<string>) => void;
  readonly now?: () => number;
}) {
  let forest: SpanForest<string> = new Map();
  const nextSpanId = makePathSpanId();
  const nextAskId = makePathAskId();
  const now = opts.now ?? Date.now;

  const onSpanEvent = (ev: SpanEvent<string>) => {
    forest = foldSpan(forest, ev);
    if (!opts.isReplaying()) opts.onLiveEvent?.(ev);
  };

  const asks = createAskChannel<CodingInteractions>(
    () => undefined,
    (ev) => {
      // On replay, immediately satisfy any ask whose signal is already in history.
      if (ev.type === "ask_open" && opts.signalHistory.has(ev.askId)) {
        queueMicrotask(() => {
          asks.respond(ev.askId, opts.signalHistory.get(ev.askId) as never);
        });
      }
    },
    { makeId: nextAskId },
  );

  const branchSpans = (parentSpanId?: string) =>
    createSpans<string>(
      syncAmbient(parentSpanId),
      onSpanEvent,
      (spanId) => asks.cancelBySpan(spanId),
      { makeId: nextSpanId, now },
    );

  const buildAgent = (
    name: string,
    branchKey: string,
    parentSpanId: string | undefined,
    allowDelegate: boolean,
  ): Model => {
    const outer = branchSpans(parentSpanId);
    return outer.scope(name, async function* (request) {
      const scopeId = outer.currentId();
      const inner = branchSpans(scopeId);
      const scopedStep: Step = (key, fn) => opts.step(`${branchKey}:${key}`, fn);

      // 1. Plain read-only activity (zero HITL).
      const readFileTool = tool(readFileSpec, async ({ path }, { call }) => {
        const content = await scopedStep(`read:${call!.id}`, () =>
          opts.activities.readFile(path),
        );
        return [textPart(content)];
      });

      // 2. Pre-gated bash: durable approval in workflow code -> memoized bash activity.
      const bashTool = tool(bashSpec, async ({ command }, { call, signal }) => {
        const spanId = inner.currentId();
        inner.emit(`awaiting approval: ${command}`, spanId);
        const decision = await asks.ask("approve_bash", { command }, signal, spanId);
        if (!decision.allow) {
          throw new Error(`Denied by user: ${decision.reason ?? "no reason"}`);
        }
        inner.emit(`running: ${command}`, spanId);
        const res = await scopedStep(`bash:${call!.id}`, () =>
          opts.activities.runBash(command),
        );
        if (res.exitCode !== 0) {
          throw new Error(`exit ${res.exitCode}: ${res.output}`);
        }
        return [textPart(res.output)];
      });

      // 3. Mid-tool HITL wizard: preview activity -> durable schema form -> apply activity.
      const deployTool = tool(deployEnvSpec, async ({ env }, { call, signal }) => {
        const spanId = inner.currentId();
        const preview = await scopedStep(`plan:${call!.id}`, () =>
          opts.activities.planDeploy(env),
        );
        inner.emit("preview ready; waiting for release tag", spanId);
        const form = await askSchema(
          asks,
          deployConfirmSchema,
          preview,
          signal,
          spanId,
        );
        if (!form.confirm) return [textPart(`Cancelled deploy to ${env}.`)];
        const summary = await scopedStep(`apply:${call!.id}`, () =>
          opts.activities.applyDeploy(env, form.releaseTag),
        );
        return [textPart(summary)];
      });

      // 4. Nested parallel sub-agent attached under this tool span.
      const delegateTool = tool(delegateSpec, async ({ name: subName, task }, { call, signal }) => {
        const spanId = inner.currentId();
        const child = buildAgent(`sub:${subName}`, `${branchKey}:${call!.id}`, spanId, false);
        let childHistory: readonly AnyMessage[] = [user(textPart(task))];
        for await (const chunk of child({ messages: childHistory, signal })) {
          childHistory = append(childHistory, chunk);
        }
        const reply = childHistory.at(-1);
        const replyText =
          reply?.from === "model"
            ? reply.content.filter(isText).map((p) => p.text).join("")
            : "";
        return [textPart(replyText)];
      });

      const tools = allowDelegate
        ? [readFileTool, bashTool, deployTool, delegateTool]
        : [readFileTool, bashTool];

      const specs = tools.map((t) => t.spec);
      const agent = loop(
        inner.provider("chat", durableModel(opts.activities.model, scopedStep)),
        inner.answer(answerForWorkflow(tools)),
      );

      yield* agent({ ...request, tools: specs });
    });
  };

  const lead = buildAgent("lead", "lead", undefined, true);
  const controller = new AbortController();
  const done = (async () => {
    let history: readonly AnyMessage[] = [user(textPart(opts.prompt))];
    for await (const chunk of lead({ messages: history, signal: controller.signal })) {
      history = append(history, chunk);
    }
    return history;
  })();

  return {
    done,
    /** Temporal Query shape: live Rose Tree + every parked HITL prompt. */
    getTree: (): {
      readonly forest: SpanForest<string>;
      readonly tree: readonly RoseNode<string>[];
      readonly pendingAsks: readonly OpenAsk<CodingInteractions>[];
    } => ({
      forest,
      tree: toRoseTree(forest, {
        onCycle: (ids) => {
          throw new Error(`Unexpected cycle in workflow span tree: ${ids.join(" -> ")}`);
        },
      }),
      pendingAsks: asks.pending(),
    }),
    /** Temporal Signal handler shape: resolves a parked prompt by `askId`. */
    respond: (askId: string, res: unknown) => asks.respond(askId, res as never),
    /** Simulates worker eviction / cancellation by aborting the workflow scope. */
    evict: (reason?: unknown) => {
      controller.abort(reason ?? new DOMException("worker evicted", "AbortError"));
      asks.cancelAll(controller.signal.reason);
    },
  };
}
// #endregion durable-spans

test("durable spans + AskChannel survive worker eviction, out-of-order signals, and deterministic replay across nested sub-agents", async () => {
  const { step } = memoryJournal();
  const signalHistory = new Map<string, unknown>();

  const counts = { model: 0, readFile: 0, bash: 0, planDeploy: 0, applyDeploy: 0 };
  const bashCommands: string[] = [];

  const model: Model = standIn((messages) => {
    counts.model++;
    const firstPart = messages[0]?.from === "user" ? messages[0].content[0] : undefined;
    const prompt = firstPart && isText(firstPart) ? firstPart.text : "";
    const results = toldSince(messages);

    if (prompt === "Ship staging") {
      if (results.length === 0) {
        return [
          calls("del-tests", "delegate", { name: "tests", task: "run-tests" }),
          calls("del-mig", "delegate", { name: "migration", task: "run-mig" }),
          calls("dep-1", "deploy", { env: "staging" }),
        ];
      }
      return [textPart(`Lead done: ${results.join(" | ")}`)];
    }

    if (prompt === "run-tests") {
      if (results.length === 0) {
        // Deliberately reuse `call_0` in both parallel sub-agents to prove path-derived ID isolation.
        return [calls("call_0", "bash", { command: "npm test" })];
      }
      return [textPart(`tests=${results[0]}`)];
    }

    if (prompt === "run-mig") {
      if (results.length === 0) {
        return [calls("read-1", "read_file", { path: "migrations/001.sql" })];
      }
      if (results.length === 1) {
        return [calls("call_0", "bash", { command: "npm run migrate:dry" })];
      }
      return [textPart(`mig=${results[1]}`)];
    }

    return [textPart("ok")];
  });

  const activities: DurableCodingActivities = {
    model,
    readFile: async (path) => {
      counts.readFile++;
      return `-- sql from ${path}`;
    },
    runBash: async (command) => {
      counts.bash++;
      bashCommands.push(command);
      return { output: `ok:${command}`, exitCode: 0 };
    },
    planDeploy: async (env) => {
      counts.planDeploy++;
      return `Preview for ${env}: 2 services`;
    },
    applyDeploy: async (env, releaseTag) => {
      counts.applyDeploy++;
      return `deployed ${env}@${releaseTag}`;
    },
  };

  const fixedNow = () => 1_700_000_000_000;

  // ── Run 1 (Friday): runs until all 3 parallel HITL prompts are parked ──────
  const liveEventsRun1: SpanEvent<string>[] = [];
  const run1 = startDurableCodingWorkflow({
    prompt: "Ship staging",
    step,
    activities,
    signalHistory,
    isReplaying: () => false,
    onLiveEvent: (ev) => liveEventsRun1.push(ev),
    now: fixedNow,
  });

  // Wait until all 3 parallel branches have parked their durable asks.
  for (let i = 0; i < 50 && run1.getTree().pendingAsks.length < 3; i++) {
    await new Promise((r) => setTimeout(r, 5));
  }

  const parked = run1.getTree();
  assert.equal(parked.pendingAsks.length, 3);
  assert.equal(counts.readFile, 1);
  assert.equal(counts.planDeploy, 1);
  assert.equal(counts.bash, 0);
  assert.equal(counts.applyDeploy, 0);
  assert.ok(liveEventsRun1.length > 0);

  const byKindAndPath = new Map(
    parked.pendingAsks.map((a) => [
      `${a.kind}:${breadcrumb(parked.forest, a.spanId).join(">")}`,
      a,
    ]),
  );
  const testsAsk = byKindAndPath.get("approve_bash:lead>delegate>sub:tests>bash")!;
  const migAsk = byKindAndPath.get("approve_bash:lead>delegate>sub:migration>bash")!;
  const deployAsk = byKindAndPath.get("form:lead>deploy")!;
  assert.ok(testsAsk && migAsk && deployAsk);
  assert.notEqual(testsAsk.askId, migAsk.askId);

  // Simulate worker crash / eviction overnight (abort scope & discard all in-memory promises).
  run1.evict(new Error("worker evicted"));
  await assert.rejects(run1.done, /worker evicted/);

  // ── Run 2 (Monday): signals arrive out-of-order on a brand-new worker ──────
  // User answers deploy form first, denies migration bash, and approves tests bash.
  signalHistory.set(deployAsk.askId, { confirm: true, releaseTag: "v2.1.0" });
  signalHistory.set(migAsk.askId, { allow: false, reason: "run manually" });
  signalHistory.set(testsAsk.askId, { allow: true });

  const replayedLiveEvents: SpanEvent<string>[] = [];
  let replaying = true;
  const run2 = startDurableCodingWorkflow({
    prompt: "Ship staging",
    step,
    activities,
    signalHistory,
    isReplaying: () => replaying,
    onLiveEvent: (ev) => replayedLiveEvents.push(ev),
    now: fixedNow,
  });

  const finalHistory = await run2.done;
  replaying = false;

  // Previously completed activities were NOT re-executed on replay.
  assert.equal(counts.readFile, 1);
  assert.equal(counts.planDeploy, 1);
  // Only the approved bash command executed; the denied one never hit runBash.
  assert.equal(counts.bash, 1);
  assert.deepEqual(bashCommands, ["npm test"]);
  assert.equal(counts.applyDeploy, 1);
  // Sideband suppressed duplicate live emits during replay.
  assert.equal(replayedLiveEvents.length, 0);

  const finalReply = finalHistory.at(-1);
  assert.equal(finalReply?.from, "model");
  const finalFirst = finalReply?.from === "model" ? finalReply.content[0] : undefined;
  const finalText = finalFirst && isText(finalFirst) ? finalFirst.text : "";
  assert.match(finalText, /tests=ok:npm test/);
  assert.match(finalText, /Denied by user: run manually/);
  assert.match(finalText, /deployed staging@v2\.1\.0/);

  const finalSnapshot = run2.getTree();
  assert.equal(finalSnapshot.pendingAsks.length, 0);
  // Denied bash node closed with status "error" + soft ToolResult (`node.error` stays undefined).
  const migBashNode = finalSnapshot.forest.get(migAsk.spanId!)!;
  assert.equal(migBashNode.status, "error");
  assert.equal(migBashNode.error, undefined);
  assert.equal(spanResult(migBashNode)?.error, true);

  // ── Run 3: pure replay from scratch reproduces the exact same Rose Tree ────
  const modelCountBeforeRun3 = counts.model;
  const run3 = startDurableCodingWorkflow({
    prompt: "Ship staging",
    step,
    activities,
    signalHistory,
    isReplaying: () => true,
    now: fixedNow,
  });
  await run3.done;
  assert.equal(counts.model, modelCountBeforeRun3);
  assert.equal(counts.readFile, 1);
  assert.equal(counts.bash, 1);
  assert.equal(counts.planDeploy, 1);
  assert.equal(counts.applyDeploy, 1);
  assert.deepEqual(run3.getTree().tree, finalSnapshot.tree);
});
