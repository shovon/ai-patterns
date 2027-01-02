# Durable Workflows

`loop()` in `@ai-patterns/agent-loop` is a pure function over plain JSON values (`AnyMessage[]`, `ToolCall`, `ToolResult`), with no hidden I/O, timers, `Date.now()`, or `Math.random()`. Because `Provider` and `Answer` are single-function contracts, any `@ai-patterns` agent plugs into battle-tested durable execution engines—**Temporal**, **Cloudflare Workflows**, **Restate**, **Inngest**, **DBOS**, and **Vercel Workflow DevKit**—in roughly 20 lines with zero extra runtime packages.

All runnable helpers on this page are verified by `site/docs/patterns/durable-workflows.test.ts`.

## Durability Tiers

Not every LLM application needs a durable workflow engine. Match the persistence layer to the failure mode you actually face:

| Tier | Workload | Recommended Primitive |
| --- | --- | --- |
| **1. Interactive chat & local CLIs** | Short turns where a human is present to click Retry if a turn drops. | [`agentWith()`](/packages/agent-loop) + a persisted `Session` storing `AnyMessage[]` between turns. |
| **2. Tab-resilient / multi-device streaming** | Browser refreshes, mobile network drops, or serverless HTTP disconnects while a turn is streaming. | [Resumable Streams (`WorkflowChatTransport` / `x-workflow-run-id`)](/endpoints/vercel-ui/#resumable-streams-workflowchattransport-x-workflow-run-id) using `encodeChunks()` and an indexed `ChunkBuffer` (or in-memory `Map` on a single server). |
| **3. Unattended / multi-day / side-effecting agents** | Background agents that run for 5–30 minutes across container deploys, serverless timeouts, upstream 5xx outages, or weekend human approvals without burning tokens or duplicating side effects. | Wrap `model` (`Provider`) and `answer` (`Answer`) in your durable engine's step/activity primitive (below), or park on [`pendingToolCalls()`](/guide/pending-tool-calls). |

## Universal Step Adapter (`durableModel` & `durableAnswer`)

Every replay-based durable workflow engine exposes one universal operation: run an async function once, persist its JSON return value under a key, and return the cached value on replay (`type Step = <T>(key: string, run: () => Promise<T>) => Promise<T>`).

Wrapping `model` with `durableModel()` compacts each streaming turn into a single JSON `Reply` via `collect()` and replays the compacted parts on recovery. Wrapping `answer` with `durableAnswer()` keys each tool call by `call.id`, so parallel tool batches inside `loop()` execute as independent durable steps:

<<< ./durable-workflows.test.ts#step-adapter

Because `loop()` dispatches parallel tool calls with `Promise.all(calls.map(answer))`, a crash or transient failure on tool #2 of 2 leaves tool #1's result committed in the journal. Re-invoking the workflow replays Turn 1 and tool #1 from storage without calling the LLM or re-running tool #1:

<<< ./durable-workflows.test.ts#crash-recovery

> [!NOTE]
> **Why `collect()` instead of raw delta arrays:** `collect()` folds hundreds of small streaming text deltas into one `TextPart` per turn. That keeps workflow history payloads compact (important for Temporal's payload/history limits and Cloudflare Workflows / Restate state sizes) while preserving `ToolCall`s, `usage`, `end`, `model`, `id`, and `details`.

## Temporal Integration

Temporal splits code into **activities** (normal Node.js with network/SDK access) and **workflows** (a deterministic V8 sandbox). Because `loop()` imports only pure helpers from `@ai-patterns/conversation`, `loop()` runs directly inside `workflows.ts` unchanged.

### `activities.ts` (LLM and Tool Execution)

```ts
import { Context } from "@temporalio/activity";
import {
  collect,
  type AnyMessage,
  type ToolCall,
  type ToolSpec,
} from "@ai-patterns/conversation";
import { answerForWorkflow } from "./workflow-helpers.ts";

export async function askModel(request: {
  messages: readonly AnyMessage[];
  system?: string;
  tools?: readonly ToolSpec[];
}) {
  const signal = Context.current().cancellationSignal;
  // Optional: use `askModelWithSideband()` here to publish live deltas to a ChunkBuffer.
  return collect(claudeModel({ ...request, signal }));
}

const answer = answerForWorkflow([deployTool, readFileTool]);

export async function runTool(call: ToolCall) {
  const signal = Context.current().cancellationSignal;
  return answer(call, signal);
}
```

### `workflows.ts` (Deterministic Sandbox)

`proxyActivities()` intercepts `askModel()` and `runTool()`, persisting each JSON return value in Temporal's event history. On crash recovery or after a multi-day signal wait, Temporal replays `deployAgentWorkflow()` from line 1, feeds cached activity results back into `loop()`, and resumes live execution at the first unrecorded activity:

```ts
import {
  condition,
  defineSignal,
  proxyActivities,
  setHandler,
} from "@temporalio/workflow";
import {
  append,
  pendingToolCalls,
  textPart,
  toolResult,
  type AnyMessage,
} from "@ai-patterns/conversation";
import { loop } from "@ai-patterns/agent-loop";
import { replayReply } from "./workflow-helpers.ts";
import type * as activities from "./activities.ts";

const { askModel, runTool } = proxyActivities<typeof activities>({
  startToCloseTimeout: "5 minutes",
  retry: { maximumAttempts: 5 },
});

export const approveSignal = defineSignal<[string]>("approve");

const ownedTools = new Set(["deploy", "read_file"]);

// Adapt the `askModel` activity back into a standard `Provider`.
const temporalModel = async function* (
  request: Parameters<typeof askModel>[0],
) {
  yield* replayReply(await askModel(request));
};

export async function deployAgentWorkflow(initialMessages: AnyMessage[]) {
  const approvals: string[] = [];
  setHandler(approveSignal, (decision) => {
    approvals.push(decision);
  });

  // `loop()` runs untouched inside Temporal's deterministic sandbox.
  const agent = loop(temporalModel, (call) =>
    ownedTools.has(call.name) ? runTool(call) : null,
  );

  let messages: readonly AnyMessage[] = initialMessages;

  for (;;) {
    for await (const chunk of agent({
      messages,
      tools: [deploySpec, readFileSpec, requestApprovalSpec],
    })) {
      messages = append(messages, chunk);
    }

    // Unowned tool (such as human approval) left pending: sleep until signal arrives.
    const waiting = pendingToolCalls(messages);
    if (waiting.length === 0) return messages;

    await condition(() => approvals.length > 0);
    const decision = approvals.shift()!;
    messages = append(messages, toolResult(waiting[0]!, [textPart(decision)]));
  }
}
```

## Step-Based Engines (Cloudflare Workflows, Restate, Inngest, DBOS & Vercel Workflow DevKit)

Step-based durable engines expose a `step` helper directly inside the workflow handler, so `durableModel()` and `durableAnswer()` drop in with a one-line `Step` adapter:

| Engine | `Step` Adapter | Human Approval Wait |
| --- | --- | --- |
| **Cloudflare Workflows** | `(key, fn) => step.do(key, fn)` | `step.waitForEvent("approval", { type: "approval", timeout: "7 days" })` |
| **Restate** | `(key, fn) => ctx.run(key, fn)` | `ctx.awakeable<string>()` resolved via webhook |
| **Inngest** | `(key, fn) => step.run(key, fn)` | `step.waitForEvent("wait-approval", { event: "app/approved", timeout: "7d" })` |
| **DBOS** | `(key, fn) => DBOS.runStep(fn, { name: key })` | `DBOS.recv<string>("approval")` |
| **Vercel Workflow DevKit** | Wrap `askModel` and `runTool` as `"use step"` functions inside a `"use workflow"` handler | `createHook<string>()` / `defineHook()` paired with [`WorkflowChatTransport`](/endpoints/vercel-ui/#resumable-streams-workflowchattransport-x-workflow-run-id) |

For example, inside a Cloudflare Workflow or Inngest function:

```ts
const stepAdapter: Step = (key, fn) => step.do(key, fn);
const owned = new Set(["deploy", "read_file"]);
const agent = loop(
  durableModel(claudeModel, stepAdapter),
  durableAnswer(answerForWorkflow([deployTool, readFileTool]), stepAdapter, owned),
);

let messages: readonly AnyMessage[] = initialMessages;
for await (const chunk of agent({
  messages,
  tools: [deploySpec, readFileSpec, requestApprovalSpec],
})) {
  messages = append(messages, chunk);
}
```

## Multi-Day Human Approvals Without a Workflow Engine

If you do not need mid-batch crash replay and only need to pause an agent for hours or days waiting on human approval, `agentWith()` + `Session` + `pendingToolCalls()` already supports this with zero orchestrator dependencies.

Pass the approval tool's `ToolSpec` in `request.tools` without registering a local runner for it. When the model calls `request_approval`, `agentWith()` persists the model's `tool_call` turn to `Session` and returns cleanly so the server process can exit. Days later, a webhook handler reloads the JSON history, appends the human's `ToolResult`, and re-invokes `agentWith()`:

<<< ./durable-workflows.test.ts#human-approval-session

See [Pending Tool Calls (`pendingToolCalls`)](/guide/pending-tool-calls) for full rules on partial answers and turn endings, and [Ephemeral Side Questions (`answerToolCalls`)](/guide/pending-tool-calls#ephemeral-side-questions-answertoolcalls) to let a reviewer ask clarifying questions while paused on approval without closing the pending call.

## Plain SQL vs. External Orchestrators

You do not need an external orchestrator on day one just to survive a server restart. On a single VPS, Docker container, or SQLite/Postgres host, replacing `memoryJournal()` with a single 3-column `workflow_steps` table and a small `jobs` recovery loop on boot gives you crash-safe replay in roughly 70 lines:

```sql
CREATE TABLE workflow_steps (
  run_id   TEXT NOT NULL,
  step_key TEXT NOT NULL,
  result   JSONB NOT NULL,
  PRIMARY KEY (run_id, step_key)
);
```

```ts
const pgStep = (sql: Sql, runId: string): Step => async (key, run) => {
  const [hit] = await sql`
    SELECT result FROM workflow_steps
    WHERE run_id = ${runId} AND step_key = ${key}`;
  if (hit) return hit.result;

  const value = await run();
  await sql`
    INSERT INTO workflow_steps (run_id, step_key, result)
    VALUES (${runId}, ${key}, ${value})
    ON CONFLICT (run_id, step_key) DO NOTHING`;
  return value;
};
```

That boundary is deliberate: `@ai-patterns` intentionally stops short of shipping a built-in distributed scheduler, lease reaper, timer wheel, or dead-letter queue. Know when to stay lightweight and when to graduate to a real orchestrator:

| Deployment Shape | Recommended Approach | What You Own |
| --- | --- | --- |
| **Single server / VPS / Docker container** | Plain SQLite or Postgres `Step` adapter | `workflow_steps` table, a `jobs` table (`status`, `attempts`), and a boot loop re-running unfinished rows. |
| **Small multi-worker fleet** | Postgres `Step` + `SKIP LOCKED` queue (or BullMQ / SQS) | `lease_until` claiming, background lease heartbeats, and poison-pill `attempts` caps so two pods do not race on the same tool call. |
| **Production fleet with long timers, retries & dashboards** | Graduate to Temporal, Cloudflare Workflows, Restate, Inngest, DBOS, or Vercel Workflow DevKit | Swap `pgStep` for the engine's `Step` adapter—your `Provider`, `loop()`, and tool code remain unchanged. |

## Production Caveats & Guarantees

### Live Token Streaming During Activities (Tier 2 + Tier 3)

Workflow activities and steps return once finished, so `collect()` does not stream incremental tokens back to a browser by itself. To keep live streaming while preserving durable execution, wrap the model inside `askModel` with `traced()` and publish `encodeChunks()` output out-of-band into a shared `ChunkBuffer` (Redis Streams or Postgres) using the exact `x-workflow-run-id` + `GET ?startIndex=N` protocol documented in [Resumable Streams (`WorkflowChatTransport`)](/endpoints/vercel-ui/#resumable-streams-workflowchattransport-x-workflow-run-id):

<<< ./durable-workflows.test.ts#sideband-streaming

### Transient vs. Model-Readable Tool Errors (`answerWith(tools, rethrow)`)

By default, `answerWith()` in `@ai-patterns/agent-loop` catches non-schema, non-abort errors thrown by tool runners and returns a `toolFailure` `ToolResult` so the model can read the error and recover. Inside a durable workflow, returning `toolFailure` looks like a successful activity return, so the workflow engine will not retry transient outages (such as upstream HTTP `503` or connection resets).

Pass a `rethrow` predicate to `answerWith()` (wrapped below as `answerForWorkflow()`) so transient infrastructure errors propagate for engine-managed exponential backoff while domain errors (such as missing files or rejected inputs) still convert into model-readable `toolFailure` results:

<<< ./durable-workflows.test.ts#transient-errors

### Nested Parallel Sub-Agents

`durableModel()` keys each model turn by `model:${request.messages.length}`. That key is unique within a single linear agent loop, but two parallel sub-agents sharing one workflow `Step` journal both start with `messages.length === 1` and collide on `model:1`.

Scope each child sub-agent's `Step` adapter by its deterministic parent `ToolCall.id` (`ctx.call.id` from `ToolContext`) so parallel and multi-level sub-agents receive disjoint, replay-stable step keys (`call_1:model:1`, `call_2:model:1`):

```ts
const childStep: Step = (key, fn) => step(`${ctx.call!.id}:${key}`, fn);
const childModel = durableModel(claudeModel, childStep);
```

See [Nested Agents, Span Trees & Leaf Invariants](/patterns/nested-agents) for global budget circuit breakers, fatal-error rethrow, and resource locks across nested sub-agents.

## Durable Span Trees & Mid-Tool HITL

Because [`@ai-patterns/spans`](/packages/spans)'s root entry has zero Node-specific imports and `foldSpan()` is pure, you can run `createSpans()`, `toRoseTree()`, `createAskChannel()`, and `askSchema()` directly inside a deterministic workflow sandbox (such as Temporal's V8 isolate). That gives durable agents live queryable Rose Trees and multi-day **mid-tool** human-in-the-loop prompts—not just pre-tool approval gates—across nested parallel sub-agents.

To make span trees replay-safe without `AsyncLocalStorage`, use three small building blocks:

1. **`syncAmbient(fallback)`:** Pins each agent branch to its `scope` span without `node:async_hooks`, while letting each tool runner capture its exact `spanId` synchronously before its first `await`.
2. **Path-derived `makeId` hooks (`makePathSpanId`, `makePathAskId`):** Pass `options.makeId` into `createSpans()` and `createAskChannel()` so every `spanId` and `askId` is derived from `${parentId}/${kind}:${toolCallId ?? name}`—staying identical even if `Promise.all` branches interleave differently on replay or reuse `call_0`.
3. **Workflow-level `ask()` between activities:** Keep read-only I/O (`read_file`), shell execution (`bash`), and deployment calls (`planDeploy`, `applyDeploy`) inside durable activities/steps, while executing `asks.ask()` and `askSchema()` in workflow code between them.

<<< ./durable-workflows.test.ts#durable-spans

### Wiring Queries and Signals in Temporal (`workflows.ts`)

Inside Temporal's `workflows.ts`, map `getTree()` to a Temporal Query, `respond()` to a Temporal Signal, and live sideband publishing to `!workflowInfo().unsafe.isReplaying`:

```ts
import {
  defineQuery,
  defineSignal,
  proxyActivities,
  setHandler,
  workflowInfo,
} from "@temporalio/workflow";
import type * as activities from "./activities.ts";

const act = proxyActivities<typeof activities>({
  startToCloseTimeout: "5 minutes",
  retry: { maximumAttempts: 3 },
});

export const respondAskSignal = defineSignal<[askId: string, res: unknown]>("respondAsk");
export const getTreeQuery = defineQuery("getTree");

export async function codingAgentWorkflow(prompt: string) {
  const signalHistory = new Map<string, unknown>();
  const run = startDurableCodingWorkflow({
    prompt,
    // Inside Temporal, proxyActivities() already persists each activity return value.
    step: async (_key, fn) => fn(),
    activities: {
      model: temporalModel,
      readFile: act.readFile,
      runBash: act.runBash,
      planDeploy: act.planDeploy,
      applyDeploy: act.applyDeploy,
    },
    signalHistory,
    isReplaying: () => workflowInfo().unsafe.isReplaying,
  });

  setHandler(respondAskSignal, (askId, res) => {
    signalHistory.set(askId, res);
    run.respond(askId, res);
  });
  setHandler(getTreeQuery, () => run.getTree());

  return run.done;
}
```

### Durable Span Boundaries & Caveats

| Boundary | Behavior & Rule |
| --- | --- |
| **No `AsyncLocalStorage` in sandboxes** | Do not import `nodeAmbient()` from `@ai-patterns/spans/node` inside Temporal's `workflows.ts`. Use `syncAmbient(scopeId)` + `makePathSpanId()` / `makePathAskId()`, and pass `spanId` explicitly to `asks.ask(..., spanId)`, `askSchema(..., spanId)`, and `spans.emit(..., spanId)`. |
| **Workflow vs. Activity waits** | Activities are non-replayable worker RPCs and cannot sleep for days on a workflow signal. Split mid-tool HITL into `prepareActivity -> workflow asks.ask() -> applyActivity` (as in `deployTool` above). If an opaque external process inside one activity must wait asynchronously across restarts, use Temporal's Async Activity Completion (`Context.current().info.taskToken`). |
| **Live sideband deduplication** | Gate external SSE, WebSocket, or Redis publishing on `!workflowInfo().unsafe.isReplaying` so replay rebuilds `SpanForest` silently without re-broadcasting old events. For live token deltas during `askModel`, publish from inside the activity with `parentSpanId` passed in the activity payload. |
| **Cancellation & eviction safety** | Pass a workflow-scoped `AbortSignal` into `lead({ messages, signal })` so `answerForWorkflow()` rethrows cancellation/eviction errors via `signal.throwIfAborted()` instead of converting them into model-readable `toolFailure` results. |

### Cancellation, Idempotency & Binary Payloads

| Concern | Recommended Practice |
| --- | --- |
| **Cancellation (`AbortSignal`)** | `AbortSignal` is not JSON-serializable across workflow/activity boundaries. Omit `signal` from the activity input payload and wire the host engine's signal inside the activity (for example, `Context.current().cancellationSignal` in Temporal). |
| **At-least-once side effects** | If a worker crashes *after* an external API succeeds and *before* the workflow engine records the step result, the step will execute again. Pass `context.call.id` from `ToolContext` as the deterministic idempotency key to downstream APIs (such as Stripe, deploy endpoints, or email APIs). |
| **Binary attachments (`FilePart`)** | Workflow engines enforce strict payload and history size limits, and `JSON.stringify()` does not preserve raw `Uint8Array` or `URL` instances. Store large images, PDFs, or logs in object storage or disk and pass URL strings rather than inlining raw binary blobs into `AnyMessage[]`. |

## Related Pages

- [Resumable Streams (`WorkflowChatTransport` / `x-workflow-run-id`)](/endpoints/vercel-ui/#resumable-streams-workflowchattransport-x-workflow-run-id) — Tier 2 browser-reconnect streaming using `encodeChunks()` and an indexed `ChunkBuffer`.
- [Pending Tool Calls (`pendingToolCalls`)](/guide/pending-tool-calls) — Inspecting and resuming unanswered tool calls across pauses.
- [Composition Roots & Anti-Patterns](/foundations/composition-roots-and-anti-patterns) — Keeping sideband UI output, approvals, and persistence cleanly separated from `Provider`.
- [`@ai-patterns/spans`](/packages/spans) — Standalone Rose Tree execution spans (`createSpans()`, `foldSpan()`, `toRoseTree()`) and bi-directional `AskChannel` (`createAskChannel()`, `askSchema()`).
- [Nested Agents, Span Trees & Leaf Invariants](/patterns/nested-agents) — Multi-level sub-agent span trees, typed `ask()` prompts, global leaf budgets, and cousin concurrency locks.
- [Custom Agent Loop](/patterns/agent-loop) — Full source code of `loop()` and how to adapt it to custom execution rules.
