# Interactive Harness Shapes (`@ai-patterns/*`)

Choose the harness shape that matches whether you need outer `Provider` closure:

| Shape | Choose When | Outer Value | Tool Progress & Approvals |
|---|---|---|---|
| **1. Flat / piped `Provider` combinators + keyed `call.id` handles** | You want outer `Provider` closure (`createThread()`, `traced()`, `fallback()`, `endpoint-*`). | `Provider<AnyMessage, Part>` | Keyed handle registry (`scope.watch(call.id, fn)`) + one `NoticeSink`. |
| **2. Plain imperative `for` / `for await` runner** | You do not need outer `Provider` closure and want linear top-to-bottom control flow. | `async function` emitting `HarnessEvent` | Emitted directly on one discriminated `HarnessEvent` union. |
| **3. Declarative graph / DSL compiled to `Provider`** | Workflows must be authored visually, stored in a DB, or hot-reloaded as data. | `Provider<AnyMessage, Part>` | `@ai-patterns/spans` or keyed handles; never leak DSL types past `Provider`. |

## 1. Piped `Provider` Combinators + Scoped `call.id` Handles

Group cohesive `Provider -> Provider` layers (retries, rollback, caps, notices) with a tiny `pipe()` helper, keep `agentWith()` flat at the entrypoint, and attach live tool output/approvals via a handle registry keyed by `context.call?.id`:

```ts
import {
  isText,
  textPart,
  user,
  type AnyMessage,
  type Part,
  type Provider,
  type Takes,
} from "@ai-patterns/conversation";
import {
  agentWith,
  attachTurn,
  sequential,
  tool,
  type Session,
} from "@ai-patterns/agent-loop";

const pipe = <T>(initial: T, ...fns: ReadonlyArray<(value: T) => T>): T =>
  fns.reduce((acc, fn) => fn(acc), initial);

type CallState =
  | { status: "queued"; output: string }
  | { status: "running"; output: string }
  | { status: "done"; output: string; ok: boolean };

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
  };
}

// Keep `Execute` decorators to at most one wrapper (e.g. `withApproval(sequential, approve)`).
// Compose flat at the entrypoint:
let history: AnyMessage[] = [];
const session: Session = {
  messages: () => history,
  set: (next) => { history = [...next]; },
  commitTurn: (reply, results) => {
    history = attachTurn(history, reply, results);
  },
};

const model = pipe(baseModel, withRetries, withNotices);
const agent = agentWith(model, [shellTool], session, sequential);
```

## 2. Agent-Agnostic `createThread(agent, session)`

When `agent` remains a `Provider<AnyMessage, Part>`, a single-session interactive runner owns `AbortController`, rollback of dangling pending calls on abort, and prompt submission without knowing anything about tools or approvals:

```ts
import {
  isText,
  pendingToolCalls,
  textPart,
  user,
  type AnyMessage,
  type Part,
  type Provider,
} from "@ai-patterns/conversation";
import type { Session } from "@ai-patterns/agent-loop";

export const createThread = (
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
        if (pendingToolCalls(await session.messages()).length > 0) {
          await session.set(before);
        }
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
```

## 3. Plain Imperative `for` / `for await` Runner

When you prefer reading turn caps, retries, approvals, and tool lifecycle in one top-to-bottom function, keep `model` as a canonical `Provider<AnyMessage, Part>` and drive `answerWith(tools)`, `append()`, and `pendingToolCalls()` directly:

```ts
import {
  append,
  isText,
  pendingToolCalls,
  textPart,
  toolFailure,
  user,
  type AnyMessage,
  type Part,
  type Provider,
  type ToolCall,
  type ToolResult,
} from "@ai-patterns/conversation";
import { answerWith, type AnyTool, type Session } from "@ai-patterns/agent-loop";

type HarnessEvent =
  | { type: "turn_start"; turn: number }
  | { type: "text_delta"; text: string }
  | { type: "tool_start"; callId: string; name: string }
  | { type: "tool_end"; callId: string; ok: boolean };

export async function runTurn(opts: {
  model: Provider<AnyMessage, Part>;
  tools: readonly AnyTool[];
  session: Session;
  prompt: string;
  maxTurns: number;
  approve: (call: ToolCall) => Promise<boolean>;
  onEvent: (ev: HarnessEvent) => void;
  signal?: AbortSignal;
}): Promise<void> {
  const answer = answerWith(opts.tools);
  const specs = opts.tools.map((t) => t.spec);
  await opts.session.set([
    ...(await opts.session.messages()),
    user(textPart(opts.prompt)),
  ]);

  for (let turn = 1; turn <= opts.maxTurns; turn++) {
    opts.onEvent({ type: "turn_start", turn });
    let reply: readonly AnyMessage[] = [];
    for await (const chunk of opts.model({
      messages: await opts.session.messages(),
      tools: specs,
      ...(opts.signal && { signal: opts.signal }),
    })) {
      reply = append(reply, chunk);
      if (isText(chunk)) opts.onEvent({ type: "text_delta", text: chunk.text });
    }

    const calls = pendingToolCalls(reply);
    if (calls.length === 0) {
      await opts.session.set([...(await opts.session.messages()), ...reply]);
      return;
    }

    const results: ToolResult[] = [];
    for (const call of calls) {
      if (!(await opts.approve(call))) {
        results.push(toolFailure(call, new Error("user denied tool call")));
        continue;
      }
      opts.onEvent({ type: "tool_start", callId: call.id, name: call.name });
      const res =
        (await answer(call, opts.signal)) ??
        toolFailure(call, new Error(`unknown tool: ${call.name}`));
      results.push(res);
      opts.onEvent({ type: "tool_end", callId: call.id, ok: !res.error });
    }
    await opts.session.commitTurn(reply, results);
  }
  throw new Error(`maxTurns (${opts.maxTurns}) reached`);
}
```

## 4. Multi-Session Single-Flight Registry (Servers / Desktop / ACP)

For multi-session processes (HTTP servers, Electron IPC, WebSockets, ACP stdio), allow concurrent runs on distinct `sessionId`s, reject overlapping runs on the same `sessionId`, and abort + await cleanup on `close(sessionId)` / `disposeAll()`:

```ts
export function createRunRegistry() {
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
    const done = new Promise<void>((resolve) => { release = resolve; });
    active.set(sessionId, { ac, done });
    try {
      return await work(ac.signal);
    } finally {
      active.delete(sessionId);
      release();
    }
  };

  const cancel = (sessionId: string) => active.get(sessionId)?.ac.abort();
  const close = async (sessionId: string) => {
    const entry = active.get(sessionId);
    if (!entry) return;
    entry.ac.abort();
    await entry.done;
  };
  const disposeAll = () => Promise.all([...active.keys()].map(close));

  return { run, cancel, close, disposeAll, isActive: (id: string) => active.has(id) };
}
```

> **Session concurrency invariant:** `loopWith()` / `agentWith()` throws synchronously if two concurrent runs share the same `Session` instance. Always create one `Session` per concurrent run or guard per-session access with a single-flight registry.
