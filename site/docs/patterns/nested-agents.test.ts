// Runnable examples embedded in `site/docs/patterns/nested-agents.md`.
// Verified by `cd site && npm test` and `cd site && npm run typecheck`.

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  append,
  isEnd,
  isSchemaError,
  parse,
  text,
  textPart,
  toolFailure,
  toolResult,
  user,
  type AnyMessage,
  type End,
  type Infer,
  type Part,
  type Takes,
} from "@ai-patterns/conversation";
import {
  agentWith,
  attachTurn,
  parallel,
  resultTool,
  tool,
  type Answer,
  type AnyTool,
  type Execute,
  type Session,
  type ToolContext,
} from "@ai-patterns/agent-loop";
import { calls, lastAsked, standIn, textIn, toldSince, type Model } from "./stand-ins.ts";

// #region span-tree
import { AsyncLocalStorage } from "node:async_hooks";

export type SpanStatus = "running" | "done" | "error" | "cancelled";
export type SpanKind = "scope" | "provider" | "tool";

export type SpanEvent =
  | { readonly kind: "chunk"; readonly chunk: Part | End }
  | { readonly kind: "log"; readonly text: string };

export type InteractionMap = Record<string, { req: unknown; res: unknown }>;

export type PendingAsk<I extends InteractionMap> = {
  [K in keyof I]: {
    readonly kind: K;
    readonly req: I[K]["req"];
    readonly respond: (res: I[K]["res"]) => void;
  };
}[keyof I];

export type SpanNode<I extends InteractionMap> = {
  readonly id: string;
  readonly parentId: string | undefined;
  readonly kind: SpanKind;
  readonly name: string;
  readonly toolCallId?: string;
  readonly input?: unknown;
  status: SpanStatus;
  readonly events: SpanEvent[];
  pendingAsk?: PendingAsk<I>;
  error?: unknown;
};

export type ActiveSpan<I extends InteractionMap> = {
  readonly id: string;
  readonly emit: (event: SpanEvent) => void;
  readonly ask: <K extends keyof I>(
    kind: K,
    req: I[K]["req"],
    signal?: AbortSignal,
  ) => Promise<I[K]["res"]>;
};

const abortedError = (signal?: AbortSignal): unknown =>
  signal?.reason ?? new DOMException("Aborted", "AbortError");

/**
 * Ambient execution tree backed by `AsyncLocalStorage` and a flat `Map`
 * linked via `parentId`. Wraps `Provider` and `Answer`/`Execute` seams
 * without modifying `Request` or `Part` types.
 */
export function createSpanTree<I extends InteractionMap>(
  onChange?: (node: SpanNode<I>) => void,
) {
  const als = new AsyncLocalStorage<ActiveSpan<I>>();
  const nodes = new Map<string, SpanNode<I>>();
  let seq = 0;

  const open = (
    kind: SpanKind,
    name: string,
    meta?: { toolCallId?: string; input?: unknown },
  ) => {
    const id = `span-${++seq}`;
    const node: SpanNode<I> = {
      id,
      parentId: als.getStore()?.id,
      kind,
      name,
      ...(meta?.toolCallId !== undefined && { toolCallId: meta.toolCallId }),
      ...(meta?.input !== undefined && { input: meta.input }),
      status: "running",
      events: [],
    };
    nodes.set(id, node);
    onChange?.(node);

    let cancelAsk: ((err: unknown) => void) | undefined;

    const handle: ActiveSpan<I> = {
      id,
      emit(event) {
        node.events.push(event);
        onChange?.(node);
      },
      ask<K extends keyof I>(
        askKind: K,
        req: I[K]["req"],
        signal?: AbortSignal,
      ): Promise<I[K]["res"]> {
        return new Promise<I[K]["res"]>((resolve, reject) => {
          const cleanup = () => {
            node.pendingAsk = undefined;
            cancelAsk = undefined;
            signal?.removeEventListener("abort", onAbort);
            onChange?.(node);
          };
          const onAbort = () => {
            cleanup();
            reject(abortedError(signal));
          };
          if (signal?.aborted) {
            onAbort();
            return;
          }
          signal?.addEventListener("abort", onAbort, { once: true });
          cancelAsk = (err) => {
            cleanup();
            reject(err);
          };
          node.pendingAsk = {
            kind: askKind,
            req,
            respond(res: I[K]["res"]) {
              cleanup();
              resolve(res);
            },
          } as PendingAsk<I>;
          onChange?.(node);
        });
      },
    };

    const end = (status: Exclude<SpanStatus, "running">, error?: unknown) => {
      if (node.status !== "running") return;
      node.status = status;
      if (error !== undefined) node.error = error;
      cancelAsk?.(error ?? new DOMException("Span ended", "AbortError"));
      onChange?.(node);
    };

    return { node, handle, end };
  };

  const wrapStream = <R, Out extends Part>(
    kind: "scope" | "provider",
    name: string,
    inner: Takes<R, Out>,
    recordChunks: boolean,
  ): Takes<R, Out> =>
    async function* (request) {
      const { handle, end } = open(kind, name);
      // Wrap iterator creation, `.next()`, and `.return()` so `AsyncLocalStorage`
      // stays bound across every lazy `AsyncGenerator` yield.
      const iter = als.run(handle, () => inner(request)[Symbol.asyncIterator]());
      try {
        for (;;) {
          const step = await als.run(handle, () => iter.next());
          if (step.done) break;
          if (recordChunks) handle.emit({ kind: "chunk", chunk: step.value });
          yield step.value;
        }
        end("done");
      } catch (err) {
        end("error", err);
        throw err;
      } finally {
        try {
          await als.run(handle, () => iter.return?.());
        } finally {
          end("cancelled");
        }
      }
    };

  /** Wraps a composite agent `Provider` for grouping/lifecycle without duplicating child chunks. */
  const scope = <R, Out extends Part>(
    name: string,
    inner: Takes<R, Out>,
  ): Takes<R, Out> => wrapStream("scope", name, inner, false);

  /** Wraps a leaf model `Provider` so every streamed chunk and nested call runs under its span. */
  const provider = <R, Out extends Part>(
    name: string,
    inner: Takes<R, Out>,
  ): Takes<R, Out> => wrapStream("provider", name, inner, true);

  /** Wraps an `Answer` callback so each owned `ToolCall` opens a uniquely keyed child span. */
  const answer =
    (inner: Answer): Answer =>
    async (call, signal) => {
      const { node, handle, end } = open("tool", call.name, {
        toolCallId: call.id,
        input: call.input,
      });
      try {
        const res = await als.run(handle, () => inner(call, signal));
        if (res === null) {
          nodes.delete(node.id);
          return null;
        }
        end(res.error ? "error" : "done");
        return res;
      } catch (err) {
        end(signal?.aborted ? "cancelled" : "error", err);
        throw err;
      }
    };

  /** Wraps a batch dispatcher (`parallel` / `sequential` / `failFastParallel`) for `agentWith()`. */
  const dispatch =
    (base: (a: Answer) => Execute = parallel) =>
    (inner: Answer): Execute =>
      base(answer(inner));

  /** Counts ancestor spans of the active branch (or a specific span ID). */
  const depth = (spanId: string | undefined = als.getStore()?.id): number => {
    let count = 0;
    let cur = spanId ? nodes.get(spanId) : undefined;
    while (cur?.parentId) {
      count++;
      cur = nodes.get(cur.parentId);
    }
    return count;
  };

  /** Counts enclosing agent scopes (or providers when scopes are not used) for recursion bounds. */
  const agentDepth = (spanId: string | undefined = als.getStore()?.id): number => {
    let scopes = 0;
    let providers = 0;
    let cur = spanId ? nodes.get(spanId) : undefined;
    while (cur) {
      if (cur.kind === "scope") scopes++;
      else if (cur.kind === "provider") providers++;
      cur = cur.parentId ? nodes.get(cur.parentId) : undefined;
    }
    return scopes > 0 ? scopes : providers;
  };

  return {
    scope,
    provider,
    answer,
    dispatch,
    depth,
    agentDepth,
    current: () => als.getStore(),
    nodes: () => nodes as ReadonlyMap<string, SpanNode<I>>,
    clear: () => nodes.clear(),
  };
}
// #endregion span-tree

// #region schema-ask
export type SchemaInteraction = {
  form: {
    req: { readonly message: string; readonly schema: object };
    res: unknown;
  };
};

/**
 * Schema-driven `ask()` helper for plugin/MCP tools and ACP `elicitation`:
 * infers the reply type with `Infer<S>` and validates the user response via `parse()`.
 */
export async function askSchema<const S extends object>(
  span: ActiveSpan<SchemaInteraction>,
  schema: S,
  message: string,
  signal?: AbortSignal,
): Promise<Infer<S>> {
  const raw = await span.ask("form", { message, schema }, signal);
  return parse(schema, raw);
}
// #endregion schema-ask

// #region leaf-invariants
export class BudgetExceededError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BudgetExceededError";
  }
}

export type GlobalBudget = {
  calls: number;
  outputTokens: number;
  readonly maxCalls: number;
  readonly maxOutputTokens: number;
};

/**
 * Enforces a global call/token cap on the shared leaf `model` `Provider`.
 * Every nested sub-agent sharing this leaf inherits the circuit breaker
 * automatically, even if the child agent has no outer `capped()` wrapper.
 */
export const withGlobalBudget =
  (budget: GlobalBudget) =>
  <R, Out extends Part>(model: Takes<R, Out>): Takes<R, Out> =>
    async function* (request) {
      if (budget.calls >= budget.maxCalls) {
        throw new BudgetExceededError(`maxCalls (${budget.maxCalls}) reached`);
      }
      if (budget.outputTokens >= budget.maxOutputTokens) {
        throw new BudgetExceededError(
          `maxOutputTokens (${budget.maxOutputTokens}) reached`,
        );
      }
      budget.calls++;
      for await (const chunk of model(request)) {
        if (isEnd(chunk) && chunk.usage) {
          budget.outputTokens += chunk.usage.output;
        }
        yield chunk;
      }
    };

/**
 * Like `answerWith()`, but rethrows fatal harness errors (`BudgetExceededError`,
 * cancelled `AbortSignal`, or custom `isFatal` matches) instead of converting
 * them into model-readable `toolFailure` results.
 */
export const answerFatalAware =
  (
    tools: readonly AnyTool[],
    isFatal: (err: unknown) => boolean = (err) =>
      err instanceof BudgetExceededError,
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
      if (isSchemaError(error) || isFatal(error)) throw error;
      signal?.throwIfAborted();
      return toolFailure(call, error);
    }
  };

/**
 * Structured-concurrency parallel dispatcher: if any call in a batch throws a
 * fatal error (such as `BudgetExceededError`), aborts all sibling calls via a
 * per-batch `AbortController` and awaits their teardown before rethrowing.
 */
export const failFastParallel =
  (answer: Answer): Execute =>
  async function* (calls, signal) {
    const batchAc = new AbortController();
    const combined = signal
      ? AbortSignal.any([signal, batchAc.signal])
      : batchAc.signal;
    const promises = calls.map((call) =>
      Promise.resolve().then(() => answer(call, combined)),
    );
    try {
      const results = await Promise.all(promises);
      for (const res of results) {
        if (res !== null) yield res;
      }
    } catch (err) {
      batchAc.abort(err);
      await Promise.allSettled(promises);
      throw err;
    }
  };
// #endregion leaf-invariants

// #region rw-lock
type Waiter = {
  readonly mode: "read" | "write";
  readonly grant: () => void;
  readonly cancel: (err: unknown) => void;
};

/**
 * Resource-level read/write lock for cousin concurrency across parallel
 * sub-agents: concurrent readers run in parallel, while writers acquire
 * exclusive access across siblings and cousins alike.
 */
export function createRWLock() {
  let activeReaders = 0;
  let writerActive = false;
  const queue: Waiter[] = [];

  const pump = () => {
    while (queue.length > 0) {
      const next = queue[0]!;
      if (next.mode === "read") {
        if (writerActive) return;
        queue.shift();
        activeReaders++;
        next.grant();
      } else {
        if (writerActive || activeReaders > 0) return;
        queue.shift();
        writerActive = true;
        next.grant();
        return;
      }
    }
  };

  const acquire = (mode: "read" | "write", signal?: AbortSignal) =>
    new Promise<() => void>((resolve, reject) => {
      if (signal?.aborted) {
        reject(abortedError(signal));
        return;
      }
      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        if (mode === "read") activeReaders--;
        else writerActive = false;
        pump();
      };
      const onAbort = () => {
        const idx = queue.indexOf(waiter);
        if (idx >= 0) queue.splice(idx, 1);
        waiter.cancel(abortedError(signal));
        pump();
      };
      const waiter: Waiter = {
        mode,
        grant: () => {
          signal?.removeEventListener("abort", onAbort);
          resolve(release);
        },
        cancel: (err) => {
          signal?.removeEventListener("abort", onAbort);
          reject(err);
        },
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      queue.push(waiter);
      pump();
    });

  const withLock = async <T>(
    mode: "read" | "write",
    signal: AbortSignal | undefined,
    fn: () => Promise<T>,
  ): Promise<T> => {
    const release = await acquire(mode, signal);
    try {
      return await fn();
    } finally {
      release();
    }
  };

  return {
    withRead: <T>(signal: AbortSignal | undefined, fn: () => Promise<T>) =>
      withLock("read", signal, fn),
    withWrite: <T>(signal: AbortSignal | undefined, fn: () => Promise<T>) =>
      withLock("write", signal, fn),
  };
}
// #endregion rw-lock

// #region prompt-queue
/**
 * Serializes interactive prompts on a single-cursor CLI/TUI (`stdin`) while
 * allowing non-interactive tools to continue running in parallel.
 */
export function createPromptQueue() {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(runPrompt: () => Promise<T>): Promise<T> => {
    const next = tail.then(runPrompt, runPrompt);
    tail = next.then(
      () => {},
      () => {},
    );
    return next;
  };
}
// #endregion prompt-queue

// ── Shared test helpers ─────────────────────────────────────────────────────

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

const delay = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

// ── Tests ───────────────────────────────────────────────────────────────────

// #region wiring
async function runNestedAgents() {
  type AppInteractions = {
    approve: { req: { readonly note: string }; readonly res: boolean };
  };

  const pendingApprovals = new Map<string, PendingAsk<AppInteractions>>();
  const tree = createSpanTree<AppInteractions>((node) => {
    const key = node.toolCallId ?? node.id;
    if (node.pendingAsk) pendingApprovals.set(key, node.pendingAsk);
    else pendingApprovals.delete(key);
  });

  const workspaceLock = createRWLock();
  const budget: GlobalBudget = {
    calls: 0,
    outputTokens: 0,
    maxCalls: 20,
    maxOutputTokens: 1000,
  };

  // Track write exclusivity across parallel cousin sub-agents.
  let concurrentWrites = 0;
  let maxConcurrentWrites = 0;
  const notes: string[] = [];

  const editNote = tool(
    {
      name: "edit_note",
      description: "Append a line to the shared notebook (requires approval).",
      schema: {
        type: "object",
        properties: { line: { type: "string" } },
        required: ["line"],
      },
    },
    async ({ line }, { signal }) => {
      const span = tree.current();
      // Rule: ask for approval BEFORE acquiring the write lock so waiting on a
      // human never blocks sibling or cousin mutations.
      const ok = span
        ? await span.ask("approve", { note: line }, signal)
        : true;
      if (!ok) return [textPart(`denied: ${line}`)];

      return workspaceLock.withWrite(signal, async () => {
        concurrentWrites++;
        maxConcurrentWrites = Math.max(maxConcurrentWrites, concurrentWrites);
        span?.emit({ kind: "log", text: `writing ${line}` });
        await delay(15);
        notes.push(line);
        concurrentWrites--;
        return [textPart(`saved: ${line}`)];
      });
    },
  );

  // Child worker model calls `edit_note`, then confirms the result.
  const workerBase: Model = standIn((messages) => {
    const [result] = toldSince(messages);
    const task = lastAsked(messages);
    return result === undefined
      ? [calls(`edit-${task}`, "edit_note", { line: task })]
      : [textPart(`worker done: ${result}`)];
  });

  const workerModel = tree.provider(
    "worker-chat",
    withGlobalBudget(budget)(workerBase),
  );

  // Each concurrent sub-agent run gets its own fresh `Session` (`loopWith` rejects
  // overlapping runs on a shared `Session` instance). Composite agents use `scope()`
  // so chunks are recorded once on leaf `provider()` spans without duplicating upward.
  const spawnWorker = () =>
    tree.scope(
      "worker",
      agentWith(
        workerModel,
        [editNote],
        memorySession(),
        tree.dispatch(failFastParallel),
      ),
    );

  const delegate = tool(
    {
      name: "delegate",
      description: "Delegate a note edit to a sub-agent.",
      schema: {
        type: "object",
        properties: { task: { type: "string" } },
        required: ["task"],
      },
    },
    async ({ task }, { signal }) => {
      if (tree.agentDepth() >= 3) {
        throw new Error("maxDepth reached");
      }
      const reply = await text(
        spawnWorker()({ messages: [user(textPart(task))], signal }),
      );
      return [textPart(reply)];
    },
  );

  // Lead spawns two parallel workers via `Promise.all`.
  const leadBase: Model = standIn((messages) => {
    const results = toldSince(messages);
    return results.length === 0
      ? [
          calls("del-alpha", "delegate", { task: "alpha" }),
          calls("del-beta", "delegate", { task: "beta" }),
        ]
      : [textPart(results.join(" | "))];
  });

  const leadModel = tree.provider(
    "lead-chat",
    withGlobalBudget(budget)(leadBase),
  );

  const lead = tree.scope(
    "lead",
    agentWith(
      leadModel,
      [delegate],
      memorySession(),
      tree.dispatch(failFastParallel),
    ),
  );

  // Run `lead` while answering the two parallel depth-2 approvals out of order.
  const runPromise = (async () => {
    let history: readonly AnyMessage[] = [user(textPart("Save alpha and beta"))];
    for await (const chunk of lead({ messages: history })) {
      history = append(history, chunk);
    }
    return history;
  })();

  // Wait until both parallel cousins park on `pendingAsk`.
  while (pendingApprovals.size < 2) await delay(5);

  // Answer beta first, then alpha (independent parallel branches).
  pendingApprovals.get("edit-beta")!.respond(true);
  pendingApprovals.get("edit-alpha")!.respond(true);

  const history = await runPromise;
  return { history, tree, budget, maxConcurrentWrites, notes };
}
// #endregion wiring

test("nested parallel sub-agents preserve pure Provider stream, SpanTree topology, out-of-order ask(), and cousin write lock", async () => {
  const { history, tree, budget, maxConcurrentWrites, notes } =
    await runNestedAgents();

  // 1. Lead's stream stays pure canonical `Part | End` (only lead's turns).
  assert.deepEqual(
    history.map((m) => m.from),
    ["user", "model", "tool", "model"],
  );
  const last = history.at(-1)!;
  assert.equal(last.from, "model");
  assert.equal(
    textIn(last.content),
    "worker done: saved: alpha | worker done: saved: beta",
  );

  // 2. Write lock prevented cousin overlap across the two parallel workers.
  assert.equal(maxConcurrentWrites, 1);
  assert.deepEqual(notes.toSorted(), ["alpha", "beta"]);

  // 3. Full parent -> child tree recorded without any observer params on tools.
  const all = [...tree.nodes().values()];
  const leadSpan = all.find((n) => n.name === "lead")!;
  const delAlpha = all.find((n) => n.toolCallId === "del-alpha")!;
  const editAlpha = all.find((n) => n.toolCallId === "edit-alpha")!;
  const workerAlpha = tree.nodes().get(editAlpha.parentId!)!;

  assert.equal(leadSpan.parentId, undefined);
  assert.equal(leadSpan.kind, "scope");
  assert.equal(leadSpan.events.length, 0); // scope spans do not echo leaf chat chunks
  assert.equal(delAlpha.parentId, leadSpan.id);
  assert.equal(workerAlpha.name, "worker");
  assert.equal(workerAlpha.parentId, delAlpha.id);
  assert.equal(editAlpha.parentId, workerAlpha.id);
  assert.equal(editAlpha.status, "done");
  assert.equal(budget.calls, 6); // 2 lead turns + 2 turns per worker
});

test("aborting root AbortController unwinds parked nested ask() without leaks", async () => {
  type Interactions = { approve: { req: string; res: boolean } };
  let parkedNodeId: string | undefined;
  const tree = createSpanTree<Interactions>((node) => {
    if (node.pendingAsk) parkedNodeId = node.id;
  });

  const slowTool = tool(
    {
      name: "dangerous",
      description: "Waits for approval.",
      schema: { type: "object", properties: {} },
    },
    async (_input, { signal }) => {
      const ok = await tree.current()!.ask("approve", "rm -rf /tmp/demo", signal);
      return [textPart(ok ? "ok" : "denied")];
    },
  );

  const childModel = standIn((messages) =>
    toldSince(messages).length === 0
      ? [calls("c-danger", "dangerous", {})]
      : [textPart("done")],
  );
  const child = tree.scope(
    "child",
    agentWith(childModel, [slowTool], memorySession(), tree.dispatch(failFastParallel)),
  );
  const delegate = tool(
    {
      name: "delegate",
      description: "Run child.",
      schema: { type: "object", properties: {} },
    },
    async (_input, { signal }) => [
      textPart(await text(child({ messages: [user(textPart("go"))], signal }))),
    ],
  );
  const parentModel = standIn((messages) =>
    toldSince(messages).length === 0
      ? [calls("c-del", "delegate", {})]
      : [textPart("done")],
  );
  const parent = tree.scope(
    "parent",
    agentWith(parentModel, [delegate], memorySession(), tree.dispatch(failFastParallel)),
  );

  const ac = new AbortController();
  const running = text(
    parent({ messages: [user(textPart("start"))], signal: ac.signal }),
  );

  while (!parkedNodeId) await delay(5);
  const dangerNode = tree.nodes().get(parkedNodeId)!;
  assert.equal(dangerNode.toolCallId, "c-danger");
  assert.ok(dangerNode.pendingAsk);

  ac.abort(new DOMException("User cancelled", "AbortError"));
  await assert.rejects(running, /User cancelled|Aborted/);

  // Parked ask cleared and spans marked error/cancelled.
  assert.equal(dangerNode.pendingAsk, undefined);
  assert.notEqual(dangerNode.status, "running");
  const parentNode = [...tree.nodes().values()].find((n) => n.name === "parent")!;
  assert.notEqual(parentNode.status, "running");
});

test("global leaf budget + answerFatalAware halts entire tree instead of swallowing into toolFailure", async () => {
  const budget: GlobalBudget = {
    calls: 0,
    outputTokens: 0,
    maxCalls: 2, // lead turn 1 + child turn 1 = 2; child turn 2 blows budget
    maxOutputTokens: 1000,
  };

  const leafModel = withGlobalBudget(budget)(
    standIn((messages) => {
      const [res] = toldSince(messages);
      return res === undefined
        ? [calls("noop-1", "noop", {})]
        : [textPart(`child finished: ${res}`)];
    }),
  );

  const noop = tool(
    { name: "noop", description: "No-op.", schema: { type: "object", properties: {} } },
    async () => [textPart("ok")],
  );

  // Child uses bare `agentWith` with no `capped()` wrapper, yet inherits `budget` via `leafModel`.
  const child = agentWith(leafModel, [noop], memorySession(), () =>
    parallel(answerFatalAware([noop])),
  );

  const delegate = tool(
    {
      name: "delegate",
      description: "Run child.",
      schema: { type: "object", properties: {} },
    },
    async (_input, { signal }) => [
      textPart(await text(child({ messages: [user(textPart("go"))], signal }))),
    ],
  );

  const leadModel = withGlobalBudget(budget)(
    standIn((messages) =>
      toldSince(messages).length === 0
        ? [calls("del-1", "delegate", {})]
        : [textPart("parent should never reach turn 2")],
    ),
  );

  // Parent uses `answerFatalAware` directly via `loopWith`-style dispatch (`parallel(answerFatalAware(...))`).
  const lead = agentWith(
    leadModel,
    [delegate],
    memorySession(),
    () => parallel(answerFatalAware([delegate])),
  );

  await assert.rejects(
    text(lead({ messages: [user(textPart("start"))] })),
    BudgetExceededError,
  );
  assert.equal(budget.calls, 2);
});

test("askSchema infers typed reply and validates user input with parse()", async () => {
  const tree = createSpanTree<SchemaInteraction>((node) => {
    if (node.pendingAsk?.kind === "form") {
      queueMicrotask(() =>
        node.pendingAsk?.respond({ env: "staging", dryRun: true }),
      );
    }
  });

  const deploy = tool(
    {
      name: "deploy",
      description: "Deploy after confirming parameters.",
      schema: { type: "object", properties: {} },
    },
    async (_input, { signal }) => {
      const form = await askSchema(
        tree.current()!,
        {
          type: "object",
          properties: {
            env: { enum: ["staging", "prod"] },
            dryRun: { type: "boolean" },
          },
          required: ["env", "dryRun"],
        },
        "Confirm deployment parameters",
        signal,
      );
      // Compile-time check: `form.env` is `"staging" | "prod"`, `form.dryRun` is `boolean`.
      const env: "staging" | "prod" = form.env;
      const dryRun: boolean = form.dryRun;
      return [textPart(`deployed:${env}:${dryRun}`)];
    },
  );

  const model = standIn((messages) => {
    const [res] = toldSince(messages);
    return res === undefined
      ? [calls("dep-1", "deploy", {})]
      : [textPart(res)];
  });

  const agent = tree.provider(
    "deployer",
    agentWith(model, [deploy], memorySession(), tree.dispatch(parallel)),
  );

  assert.equal(
    await text(agent({ messages: [user(textPart("ship it"))] })),
    "deployed:staging:true",
  );
});

test("RWLock allows parallel readers, serializes writers, and aborts queued waiters cleanly", async () => {
  const lock = createRWLock();
  let activeReads = 0;
  let maxReads = 0;

  // Parallel readers run concurrently.
  await Promise.all([
    lock.withRead(undefined, async () => {
      activeReads++;
      maxReads = Math.max(maxReads, activeReads);
      await delay(20);
      activeReads--;
    }),
    lock.withRead(undefined, async () => {
      activeReads++;
      maxReads = Math.max(maxReads, activeReads);
      await delay(20);
      activeReads--;
    }),
  ]);
  assert.equal(maxReads, 2);

  // Aborting a queued writer cancels it without blocking subsequent writers.
  const order: string[] = [];
  const ac = new AbortController();
  const first = lock.withWrite(undefined, async () => {
    order.push("w1:start");
    await delay(25);
    order.push("w1:end");
  });
  const cancelled = lock.withWrite(ac.signal, async () => {
    order.push("w2:should-not-run");
  });
  const third = lock.withWrite(undefined, async () => {
    order.push("w3");
  });

  ac.abort(new DOMException("cancelled waiter", "AbortError"));
  await assert.rejects(cancelled, /cancelled waiter/);
  await Promise.all([first, third]);
  assert.deepEqual(order, ["w1:start", "w1:end", "w3"]);
});

test("createPromptQueue serializes concurrent CLI/TUI prompts in FIFO order", async () => {
  const enqueue = createPromptQueue();
  const events: string[] = [];

  const p1 = enqueue(async () => {
    events.push("ask1:open");
    await delay(20);
    events.push("ask1:close");
    return "first";
  });
  const p2 = enqueue(async () => {
    events.push("ask2:open");
    await delay(5);
    events.push("ask2:close");
    return "second";
  });

  assert.deepEqual(await Promise.all([p1, p2]), ["first", "second"]);
  assert.deepEqual(events, [
    "ask1:open",
    "ask1:close",
    "ask2:open",
    "ask2:close",
  ]);
});

test("agentDepth bounds recursive delegation and unowned tool calls clean up spans", async () => {
  const tree = createSpanTree<Record<string, never>>();
  let seenMaxDepth = 0;

  // Recursive self-delegating agent bounded by `tree.agentDepth() >= 2`.
  // Each recursive call gets a fresh `Session` so nested runs never collide.
  let spawnRecursive!: () => Model;
  const recurse = tool(
    {
      name: "recurse",
      description: "Delegate to self.",
      schema: { type: "object", properties: {} },
    },
    async (_input, { signal }) => {
      seenMaxDepth = Math.max(seenMaxDepth, tree.agentDepth());
      if (tree.agentDepth() >= 2) {
        return [textPart("depth-limit-hit")];
      }
      return [
        textPart(
          await text(
            spawnRecursive()({ messages: [user(textPart("deeper"))], signal }),
          ),
        ),
      ];
    },
  );

  const model = standIn((messages) => {
    const [res] = toldSince(messages);
    return res === undefined
      ? [calls(`rec-${tree.agentDepth()}`, "recurse", {})]
      : [textPart(`got:${res}`)];
  });

  spawnRecursive = () =>
    tree.provider(
      "recursive",
      agentWith(model, [recurse], memorySession(), tree.dispatch(parallel)),
    );

  const out = await text(spawnRecursive()({ messages: [user(textPart("go"))] }));
  assert.equal(out, "got:got:depth-limit-hit");
  assert.equal(seenMaxDepth, 2);

  // Unowned tool calls return `null` and do not leave dangling tool spans.
  const unownedAnswer = tree.answer(async () => null);
  const res = await unownedAnswer(calls("unowned-1", "external_tool", {}));
  assert.equal(res, null);
  assert.equal(
    [...tree.nodes().values()].some((n) => n.toolCallId === "unowned-1"),
    false,
  );
});

test("duplicate call_0 toolCallIds across nested levels get distinct spanIds without cycles", async () => {
  const tree = createSpanTree<Record<string, never>>();
  const leafTool = tool(
    { name: "leaf", description: "Leaf.", schema: { type: "object", properties: {} } },
    async () => [textPart("leaf-ok")],
  );
  const childModel = standIn((messages) =>
    toldSince(messages).length === 0
      ? [calls("call_0", "leaf", {})]
      : [textPart(toldSince(messages)[0]!)],
  );
  const spawnChild = () =>
    tree.scope(
      "child",
      agentWith(childModel, [leafTool], memorySession(), tree.dispatch(failFastParallel)),
    );
  const delegate = tool(
    { name: "delegate", description: "Delegate.", schema: { type: "object", properties: {} } },
    async (_input, { signal }) => [
      textPart(await text(spawnChild()({ messages: [user(textPart("go"))], signal }))),
    ],
  );
  const parentModel = standIn((messages) =>
    toldSince(messages).length === 0
      ? [calls("call_0", "delegate", {})]
      : [textPart(`done:${toldSince(messages)[0]}`)],
  );
  const parent = tree.scope(
    "parent",
    agentWith(parentModel, [delegate], memorySession(), tree.dispatch(failFastParallel)),
  );

  assert.equal(await text(parent({ messages: [user(textPart("start"))] })), "done:leaf-ok");
  const call0Nodes = [...tree.nodes().values()].filter((n) => n.toolCallId === "call_0");
  assert.equal(call0Nodes.length, 2);
  assert.notEqual(call0Nodes[0]!.id, call0Nodes[1]!.id);
  const leafNode = call0Nodes.find((n) => n.name === "leaf")!;
  assert.equal(tree.depth(leafNode.id), 3); // parent -> delegate -> child -> leaf
});

test("failFastParallel aborts sibling branches when one branch hits global BudgetExceededError", async () => {
  const tree = createSpanTree<Record<string, never>>();
  const budget: GlobalBudget = {
    calls: 0,
    outputTokens: 0,
    maxCalls: 2, // lead turn 1 + branch A turn 1 = 2; branch B turn 1 blows budget
    maxOutputTokens: 1000,
  };

  let siblingAborted = false;
  const slowTool = tool(
    { name: "slow", description: "Waits until aborted.", schema: { type: "object", properties: {} } },
    async (_input, { signal }) =>
      new Promise((resolve, reject) => {
        if (signal?.aborted) {
          siblingAborted = true;
          reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
          return;
        }
        const timer = setTimeout(() => resolve([textPart("should-not-finish")]), 5000);
        signal?.addEventListener(
          "abort",
          () => {
            clearTimeout(timer);
            siblingAborted = true;
            reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
          },
          { once: true },
        );
      }),
  );

  const workerModel = withGlobalBudget(budget)(
    standIn((messages) =>
      toldSince(messages).length === 0
        ? [calls("c-slow", "slow", {})]
        : [textPart("done")],
    ),
  );
  const spawnWorker = () =>
    tree.scope(
      "worker",
      agentWith(workerModel, [slowTool], memorySession(), () =>
        failFastParallel(tree.answer(answerFatalAware([slowTool]))),
      ),
    );

  const delegate = tool(
    {
      name: "delegate",
      description: "Run worker.",
      schema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
    },
    async ({ id }, { signal }) => [
      textPart(await text(spawnWorker()({ messages: [user(textPart(id))], signal }))),
    ],
  );

  const leadModel = withGlobalBudget(budget)(
    standIn(() => [
      calls("d1", "delegate", { id: "a" }),
      calls("d2", "delegate", { id: "b" }),
    ]),
  );

  const lead = tree.scope(
    "lead",
    agentWith(leadModel, [delegate], memorySession(), () =>
      failFastParallel(tree.answer(answerFatalAware([delegate]))),
    ),
  );

  await assert.rejects(
    text(lead({ messages: [user(textPart("go"))] })),
    BudgetExceededError,
  );
  assert.equal(siblingAborted, true);
  assert.deepEqual(
    [...tree.nodes().values()].filter((n) => n.status === "running"),
    [],
  );
});

test("answerFatalAware supports resultTool outcomes, null deferral, and fatal rethrows", async () => {
  const probe = resultTool(
    {
      name: "probe",
      description: "Inspect status.",
      schema: {
        type: "object",
        properties: { mode: { type: "string" } },
        required: ["mode"],
      },
    },
    async ({ mode }) => {
      if (mode === "fatal") throw new BudgetExceededError("over budget");
      if (mode === "defer") return null;
      return {
        content: [textPart(`ok:${mode}`)],
        settings: { anthropic: { cache_control: { type: "ephemeral" } } },
      };
    },
  );

  const answer = answerFatalAware([probe]);
  await assert.rejects(
    async () => answer(calls("p1", "probe", { mode: "fatal" })),
    BudgetExceededError,
  );
  assert.equal(await answer(calls("p2", "probe", { mode: "defer" })), null);
  const ok = await answer(calls("p3", "probe", { mode: "live" }));
  assert.equal(ok?.type, "tool_result");
  assert.deepEqual(ok?.settings, {
    anthropic: { cache_control: { type: "ephemeral" } },
  });
});
