// Pure Rose Tree data types, folder, and projections.
// Depends only on `@ai-patterns/conversation` (zero Node-specific imports; safe in browsers, workers, and Node).

import {
  isEnd,
  isToolResult,
  type End,
  type Part,
  type ToolResult,
} from "@ai-patterns/conversation";

/** Role of a span in an execution tree. */
export type SpanKind = "scope" | "provider" | "tool";

/** Lifecycle state of a span node. */
export type SpanStatus = "running" | "done" | "error" | "cancelled";

/**
 * Plain JSON-serializable execution-tree event.
 * Stream directly over SSE, WebSockets, Electron IPC, or SQLite and fold with `foldSpan()`.
 */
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
  | {
      readonly type: "span_chunk";
      readonly id: string;
      readonly chunk: Part | End;
    }
  | {
      readonly type: "span_detail";
      readonly id: string;
      readonly detail: Detail;
    }
  | {
      readonly type: "span_close";
      readonly id: string;
      readonly status: Exclude<SpanStatus, "running">;
      readonly endedAt: number;
      readonly error?: string;
    }
  | {
      readonly type: "span_discard";
      readonly id: string;
    };

/** Immutable snapshot of a single execution span. */
export type SpanNode<Detail = unknown> = {
  readonly id: string;
  readonly parentId?: string;
  readonly kind: SpanKind;
  readonly name: string;
  readonly toolCallId?: string;
  readonly input?: unknown;
  readonly status: SpanStatus;
  readonly startedAt: number;
  readonly endedAt?: number;
  readonly chunks: readonly (Part | End)[];
  readonly details: readonly Detail[];
  readonly error?: string;
};

/** Normalized flat map of span nodes linked upward via `parentId` (O(1) lookup by `id`). */
export type SpanForest<Detail = unknown> = ReadonlyMap<string, SpanNode<Detail>>;

/** Literal recursive Rose Tree view projected from a `SpanForest` via `toRoseTree()`. */
export type RoseNode<Detail = unknown> = {
  readonly node: SpanNode<Detail>;
  readonly children: readonly RoseNode<Detail>[];
};

/**
 * Pure folder that applies one `SpanEvent` to a `SpanForest` and returns the
 * updated forest (the `append()` equivalent for execution trees).
 */
export const foldSpan = <Detail = unknown>(
  forest: SpanForest<Detail>,
  event: SpanEvent<Detail>,
): SpanForest<Detail> => {
  switch (event.type) {
    case "span_open": {
      const next = new Map(forest);
      next.set(event.id, {
        id: event.id,
        ...(event.parentId !== undefined && { parentId: event.parentId }),
        kind: event.kind,
        name: event.name,
        ...(event.toolCallId !== undefined && { toolCallId: event.toolCallId }),
        ...(event.input !== undefined && { input: event.input }),
        status: "running",
        startedAt: event.startedAt,
        chunks: [],
        details: [],
      });
      return next;
    }
    case "span_chunk": {
      const cur = forest.get(event.id);
      if (!cur) return forest;
      const next = new Map(forest);
      next.set(event.id, { ...cur, chunks: [...cur.chunks, event.chunk] });
      return next;
    }
    case "span_detail": {
      const cur = forest.get(event.id);
      if (!cur) return forest;
      const next = new Map(forest);
      next.set(event.id, { ...cur, details: [...cur.details, event.detail] });
      return next;
    }
    case "span_close": {
      const cur = forest.get(event.id);
      if (!cur || cur.status !== "running") return forest;
      const next = new Map(forest);
      next.set(event.id, {
        ...cur,
        status: event.status,
        endedAt: event.endedAt,
        ...(event.error !== undefined && { error: event.error }),
      });
      return next;
    }
    case "span_discard": {
      if (!forest.has(event.id)) return forest;
      const next = new Map(forest);
      next.delete(event.id);
      return next;
    }
  }
};

/** Options for `toRoseTree()`. */
export type ToRoseTreeOptions = {
  /**
   * Invoked whenever a cycle edge is broken while projecting a malformed `SpanForest`
   * (e.g. a self-cycle or disconnected multi-node cycle). Useful for logging in UIs or
   * throwing in strict tests: `toRoseTree(forest, { onCycle: (ids) => { throw new Error(...); } })`.
   */
  readonly onCycle?: (cycleIds: readonly string[]) => void;
};

/**
 * Projects a flat `SpanForest` into a recursive Rose Tree forest (`RoseNode[]`),
 * preserving insertion order among siblings and guaranteeing every node in `forest`
 * appears in the output. Orphans (missing `parentId`) are promoted to roots; cycles
 * (self-cycles or disconnected multi-node cycles) are broken deterministically and
 * reported via `options.onCycle`.
 */
export const toRoseTree = <Detail = unknown>(
  forest: SpanForest<Detail>,
  options?: ToRoseTreeOptions,
): readonly RoseNode<Detail>[] => {
  const childrenByParent = new Map<string | undefined, SpanNode<Detail>[]>();
  for (const node of forest.values()) {
    const parentKey =
      node.parentId !== undefined && forest.has(node.parentId)
        ? node.parentId
        : undefined;
    const list = childrenByParent.get(parentKey);
    if (list) list.push(node);
    else childrenByParent.set(parentKey, [node]);
  }

  const visited = new Set<string>();

  const build = (
    node: SpanNode<Detail>,
    path: string[],
  ): RoseNode<Detail> => {
    visited.add(node.id);
    path.push(node.id);
    const rawChildren = childrenByParent.get(node.id) ?? [];
    const children: RoseNode<Detail>[] = [];
    for (const child of rawChildren) {
      const cycleIdx = path.indexOf(child.id);
      if (cycleIdx !== -1) {
        options?.onCycle?.(path.slice(cycleIdx));
        continue;
      }
      if (visited.has(child.id)) continue;
      children.push(build(child, path));
    }
    path.pop();
    return { node, children };
  };

  const roots: RoseNode<Detail>[] = [];
  for (const root of childrenByParent.get(undefined) ?? []) {
    if (!visited.has(root.id)) {
      roots.push(build(root, []));
    }
  }

  // Sweep any remaining unvisited nodes (disconnected cycles and trees hanging off them).
  for (const node of forest.values()) {
    if (visited.has(node.id)) continue;
    // Walk up `parentId` links to land on a node actually on the cycle so any
    // non-cycle descendants hanging off the cycle attach beneath it cleanly.
    const seen = new Set<string>();
    let cur: SpanNode<Detail> | undefined = node;
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id);
      cur = cur.parentId !== undefined ? forest.get(cur.parentId) : undefined;
    }
    const cycleRoot = cur ?? node;
    if (!visited.has(cycleRoot.id)) {
      roots.push(build(cycleRoot, []));
    }
  }

  return roots;
};

/** Returns the ancestor span names from root to `spanId` (cycle-safe). */
export const breadcrumb = <Detail = unknown>(
  forest: SpanForest<Detail>,
  spanId: string | undefined,
): string[] => {
  const chain: string[] = [];
  const seen = new Set<string>();
  let cur = spanId ? forest.get(spanId) : undefined;
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    chain.push(cur.name);
    cur = cur.parentId ? forest.get(cur.parentId) : undefined;
  }
  return chain.reverse();
};

/**
 * Counts enclosing `"scope"` spans (or `"provider"` spans if no scopes are present)
 * along `spanId`'s ancestor chain—useful for enforcing recursion depth bounds.
 */
export const agentDepth = <Detail = unknown>(
  forest: SpanForest<Detail>,
  spanId: string | undefined,
): number => {
  let scopes = 0;
  let providers = 0;
  const seen = new Set<string>();
  let cur = spanId ? forest.get(spanId) : undefined;
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    if (cur.kind === "scope") scopes++;
    else if (cur.kind === "provider") providers++;
    cur = cur.parentId ? forest.get(cur.parentId) : undefined;
  }
  return scopes > 0 ? scopes : providers;
};

const findLastMatch = <T, S extends T>(
  items: readonly T[],
  predicate: (item: T) => item is S,
): S | undefined => {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]!;
    if (predicate(item)) return item;
  }
  return undefined;
};

/** Extracts the canonical `ToolResult` recorded on a tool span, if any. */
export const spanResult = <Detail = unknown>(
  node: Pick<SpanNode<Detail>, "chunks">,
): ToolResult | undefined => findLastMatch(node.chunks, isToolResult);

/** Extracts the terminal `End` chunk recorded on a provider span, if any. */
export const spanEnd = <Detail = unknown>(
  node: Pick<SpanNode<Detail>, "chunks">,
): End | undefined => findLastMatch(node.chunks, isEnd);
