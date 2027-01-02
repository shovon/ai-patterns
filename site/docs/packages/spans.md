# @ai-patterns/spans

## Overview & Install

`@ai-patterns/spans` provides a common Rose Tree execution-visibility contract (`createSpans`, `foldSpan`, `toRoseTree`) and a bi-directional interactive prompt channel (`createAskChannel`, `askSchema`) for [`@ai-patterns/conversation`](/guide/).

```sh
npm install @ai-patterns/conversation @ai-patterns/spans
```

Core design properties:

- **Zero changes to `Provider` or `Request`:** Every wrapped `Provider` still emits strictly canonical `Part | End` chunks; execution hierarchy and interactive prompts travel out-of-band as plain JSON events.
- **Browser-safe root entry:** `@ai-patterns/spans` depends only on `@ai-patterns/conversation` and contains zero Node-specific imports. Import `nodeAmbient()` from `@ai-patterns/spans/node` in Node, Bun, Deno, or Cloudflare Workers (`nodejs_compat`).
- **Dual tree views:** Store and stream flat JSON `SpanEvent`s folded into an O(1) `SpanForest` (`ReadonlyMap<string, SpanNode>`), or project any forest into a recursive Rose Tree (`toRoseTree(forest)` → `readonly RoseNode[]`).
- **Scope vs. leaf separation:** Wrap composite agents (`lead`, `planner`, `worker`) with `spans.scope()` (lifecycle and grouping only, zero chunk echo) and leaf model calls (`chat`) with `spans.provider()` (records streamed chunks and usage).
- **Bi-directional prompts keyed by `(spanId, askId)`:** `createAskChannel()` suspends only the calling async branch on a typed `ask()`, supports multiple concurrent prompts on the same span, and resolves across in-process or cross-process boundaries (TUI, Electron IPC, SSE, WebSockets, ACP).

## Instrumenting Nested Agents (`createSpans` & `nodeAmbient`)

`createSpans(ambient, onEvent, onSpanClose?)` returns a `SpanScope` with `scope()`, `provider()`, `answer()`, `emit()`, and `currentId()`.

```ts
import { text, textPart, user } from "@ai-patterns/conversation";
import { agentWith, parallel, tool } from "@ai-patterns/agent-loop";
import {
  agentDepth,
  breadcrumb,
  createAskChannel,
  createSpans,
  foldSpan,
  toRoseTree,
  type SpanForest,
} from "@ai-patterns/spans";
import { nodeAmbient } from "@ai-patterns/spans/node";

type Interactions = {
  approve: { req: { readonly path: string }; res: boolean };
};

let forest: SpanForest<string> = new Map();
let asks!: ReturnType<typeof createAskChannel<Interactions>>;

const spans = createSpans<string>(
  nodeAmbient(),
  (event) => {
    forest = foldSpan(forest, event);
  },
  (spanId) => asks.cancelBySpan(spanId),
);

asks = createAskChannel<Interactions>(
  () => spans.currentId(),
  (event) => {
    if (event.type === "ask_open") {
      // Forward `{ askId, spanId, kind, req }` to TUI, SSE, IPC, or ACP
      asks.respond(event.askId, true);
    }
  },
);

const leafModel = spans.provider("chat", baseModel);
const agent = spans.scope(
  "lead",
  agentWith(leafModel, tools, session, (a) => parallel(spans.answer(a))),
);

const reply = await text(agent({ messages: [user(textPart("Inspect repo"))] }));
const tree = toRoseTree(forest);
```

## Public API & Event Shapes

### Pure Rose Tree Types & Helpers (`@ai-patterns/spans`)

```ts
import type { End, Part, ToolResult } from "@ai-patterns/conversation";

export type SpanKind = "scope" | "provider" | "tool";
export type SpanStatus = "running" | "done" | "error" | "cancelled";

export type SpanEvent<Detail = unknown> =
  | {
      readonly type: "span_open";
      readonly id: string;
      readonly parentId?: string;
      readonly kind: SpanKind;
      readonly name: string;
      readonly toolCallId?: string;
      readonly input?: unknown;
      readonly startedAt: number;
    }
  | { readonly type: "span_chunk"; readonly id: string; readonly chunk: Part | End }
  | { readonly type: "span_detail"; readonly id: string; readonly detail: Detail }
  | {
      readonly type: "span_close";
      readonly id: string;
      readonly status: Exclude<SpanStatus, "running">;
      readonly endedAt: number;
      readonly error?: string;
    }
  | { readonly type: "span_discard"; readonly id: string };

export type SpanForest<Detail = unknown> = ReadonlyMap<string, SpanNode<Detail>>;
export type RoseNode<Detail = unknown> = {
  readonly node: SpanNode<Detail>;
  readonly children: readonly RoseNode<Detail>[];
};

export const foldSpan: <Detail = unknown>(
  forest: SpanForest<Detail>,
  event: SpanEvent<Detail>,
) => SpanForest<Detail>;

export type ToRoseTreeOptions = {
  readonly onCycle?: (cycleIds: readonly string[]) => void;
};

export const toRoseTree: <Detail = unknown>(
  forest: SpanForest<Detail>,
  options?: ToRoseTreeOptions,
) => readonly RoseNode<Detail>[];

export const breadcrumb: <Detail = unknown>(
  forest: SpanForest<Detail>,
  spanId: string | undefined,
) => string[];

export const agentDepth: <Detail = unknown>(
  forest: SpanForest<Detail>,
  spanId: string | undefined,
) => number;

export const spanResult: <Detail = unknown>(
  node: Pick<SpanNode<Detail>, "chunks">,
) => ToolResult | undefined;

export const spanEnd: <Detail = unknown>(
  node: Pick<SpanNode<Detail>, "chunks">,
) => End | undefined;
```

### Ambient Instrumentor & Node Adapter

```ts
export type Ambient<T> = {
  readonly current: () => T | undefined;
  readonly run: <R>(value: T, fn: () => R) => R;
};

export type CreateSpansOptions = {
  readonly makeId?: (info: {
    readonly kind: SpanKind;
    readonly name: string;
    readonly parentId?: string;
    readonly toolCallId?: string;
  }) => string;
  readonly now?: () => number;
};

export function createSpans<Detail = unknown>(
  ambient: Ambient<string>,
  onEvent: (event: SpanEvent<Detail>) => void,
  onSpanClose?: (spanId: string, status: Exclude<SpanStatus, "running">) => void,
  options?: CreateSpansOptions,
): SpanScope<Detail>;

// From "@ai-patterns/spans/node":
export const nodeAmbient: <T>() => Ambient<T>;
```

### Bi-Directional Prompt Channel (`createAskChannel` & `askSchema`)

```ts
export type InteractionMap = Record<string, { req: unknown; res: unknown }>;

export type AskCancelCause =
  | "timeout"
  | "abort"
  | "cancel"
  | "span_closed"
  | "cancel_all";

export type OpenAsk<I extends InteractionMap> = {
  [K in keyof I]: {
    readonly askId: string;
    readonly spanId?: string;
    readonly kind: K;
    readonly req: I[K]["req"];
    readonly openedAt: number;
  };
}[keyof I];

export type AskEvent<I extends InteractionMap, Meta = unknown> =
  | ({ readonly type: "ask_open" } & OpenAsk<I>)
  | ({
      readonly type: "ask_closed";
      readonly askId: string;
      readonly spanId?: string;
      readonly kind: keyof I;
      readonly openedAt: number;
      readonly closedAt: number;
      readonly meta?: Meta;
    } & (
      | { readonly cancelled: false; readonly cancelCause?: never }
      | { readonly cancelled: true; readonly cancelCause: AskCancelCause }
    ));

export type CreateAskChannelOptions = {
  readonly makeId?: (info: {
    readonly spanId?: string;
    readonly kind: string;
  }) => string;
  readonly now?: () => number;
};

export type AskChannel<I extends InteractionMap, Meta = unknown> = {
  readonly ask: <K extends keyof I>(
    kind: K,
    req: I[K]["req"],
    signal?: AbortSignal,
    explicitSpanId?: string,
  ) => Promise<I[K]["res"]>;
  readonly respond: <K extends keyof I>(
    askId: string,
    res: I[K]["res"],
    meta?: Meta,
  ) => boolean;
  readonly cancel: (askId: string, reason?: unknown, meta?: Meta) => boolean;
  readonly cancelBySpan: (
    spanId: string,
    reason?: unknown,
    meta?: Meta,
  ) => void;
  readonly cancelAll: (reason?: unknown, meta?: Meta) => void;
  readonly pending: () => readonly OpenAsk<I>[];
};

export function createAskChannel<I extends InteractionMap, Meta = unknown>(
  getSpanId: () => string | undefined,
  onEvent?: (event: AskEvent<I, Meta>) => void,
  options?: CreateAskChannelOptions,
): AskChannel<I, Meta>;

export function askSchema<const S extends object>(
  channel: { readonly ask: ... },
  schema: S,
  message: string,
  signal?: AbortSignal,
  explicitSpanId?: string,
): Promise<Infer<S>>;
```

## Behavioral Rules & Invariants

| Behavior | Guarantee |
|---|---|
| **Unique `spanId` vs. `toolCallId`** | `createSpans()` always mints a globally unique `spanId` (`span-1`, `span-2`, …) and stores `call.id` in `toolCallId`, preventing overwrites or `parentId` cycles when nested providers reuse per-request IDs such as `call_0`. |
| **Uniform `span_chunk` pipe** | Both leaf `provider` outputs (`Part \| End`) and `tool` outputs (`ToolResult`) flow through `span_chunk` so wire redaction has a single choke point and soft tool failures preserve rich `FilePart`/`details` content. Read them directly with `spanResult(node)` and `spanEnd(node)`; `node.error` is reserved strictly for uncaught thrown exceptions. |
| **Unowned tool calls** | When `answer()` returns `null` (deferred tool call), `createSpans()` emits `span_discard` so `foldSpan()` deletes the tentative node instead of leaving an orphaned span. |
| **Lazy `AsyncGenerator` binding** | `scope()` and `provider()` wrap iterator creation, `.next()`, and `.return()` inside `ambient.run()`, keeping `parentId` bound across `yield` boundaries and early consumer `break`. |
| **Multiple concurrent asks** | `createAskChannel()` keys every parked prompt by unique `askId`, allowing a single tool span or parallel sub-agents to open multiple prompts concurrently and resolve them in any order. |
| **JSON wire portability** | Every `SpanEvent` and `AskEvent` is plain JSON (`JSON.parse(JSON.stringify(ev))` preserves full tree and prompt reconstruction across IPC, SSE, WebSockets, and ACP). Keep custom `Detail` and `Meta` payloads plain JSON. |
| **Cycle-safe total projection** | `toRoseTree(forest, { onCycle }?)` never drops nodes or crashes UIs on malformed forests: orphans promote to roots, and self-cycles or disconnected multi-node cycles are broken deterministically and reported to `onCycle` (which tests or strict pipelines can throw from). |
| **Timing & non-secret settlement metadata** | `ask_open` stamps `openedAt: now()` before invoking `onEvent`, and `ask_closed` copies `kind` and `openedAt` alongside `closedAt: now()` so stateless exporters can compute human wait latency (`closedAt - openedAt`) without a side map. Optional settlement `meta?: Meta` on `respond()`, `cancel()`, `cancelBySpan()`, and `cancelAll()` is forwarded onto `ask_closed`, while raw `res` values and rejection `reason` messages are kept off `ask_closed` by default. |
| **Cancellation & cleanup** | Pre-aborted `AbortSignal`s reject `ask()` immediately without calling `makeId()` or `now()` and emit no events. In-flight `AbortSignal`s emit `ask_closed` with `cancelled: true` and `cancelCause: "timeout"` (when `signal.reason?.name === "TimeoutError"`) or `"abort"`. `cancel()`, `cancelBySpan()`, and `cancelAll()` emit `cancelCause: "cancel"`, `"span_closed"`, and `"cancel_all"` respectively; wiring `onSpanClose` to `asks.cancelBySpan` cleans up parked prompts if a span exits early. |

## Related Pages

- [Nested Agents, Span Trees & Leaf Invariants](/patterns/nested-agents) — Complete runnable harness combining span trees with leaf global budgets (`withGlobalBudget`), `answerFatalAware()`, fail-fast `parallel()`, and cousin resource locks (`createRWLock()`).
- [Mathematical Model & Architecture](/foundations/mathematical-model) — Formal two-plane model (Kleisli endomorphisms, Rose Trees, Interaction Trees, and polynomial functors).
- [Durable Workflows — Durable Span Trees & Mid-Tool HITL](/patterns/durable-workflows#durable-span-trees-mid-tool-hitl) — Running `@ai-patterns/spans` inside Temporal's deterministic workflow sandbox with `syncAmbient`, path-derived `makeId` hooks, Temporal Queries/Signals, and multi-day mid-tool `askSchema()` resumption.
- [`@ai-patterns/observer`](/packages/observer) — Minimal flat one-way `traced()` wrapper when you do not need hierarchical spans or bi-directional prompts.
