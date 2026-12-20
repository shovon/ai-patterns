// Bi-directional interactive prompt channel keyed by unique `askId` and linked
// to the active `spanId`. Plain-JSON `AskEvent`s cross IPC, SSE, WebSockets, or ACP.

import { parse, type Infer } from "@ai-patterns/conversation";

/** Catalog of typed interactive prompts: each key maps request payload to reply type. */
export type InteractionMap = Record<string, { req: unknown; res: unknown }>;

/** Snapshot of an open interactive prompt parked on a span. */
export type OpenAsk<I extends InteractionMap> = {
  [K in keyof I]: {
    readonly askId: string;
    readonly spanId?: string;
    readonly kind: K;
    readonly req: I[K]["req"];
  };
}[keyof I];

/** Plain JSON-serializable prompt lifecycle event. */
export type AskEvent<I extends InteractionMap> =
  | ({ readonly type: "ask_open" } & OpenAsk<I>)
  | {
      readonly type: "ask_closed";
      readonly askId: string;
      readonly spanId?: string;
      readonly cancelled: boolean;
    };

/** Channel returned by `createAskChannel()`. */
export type AskChannel<I extends InteractionMap> = {
  /** Suspends the calling async branch until `respond(askId, res)`, `cancel()`, or `signal` abort. */
  readonly ask: <K extends keyof I>(
    kind: K,
    req: I[K]["req"],
    signal?: AbortSignal,
    explicitSpanId?: string,
  ) => Promise<I[K]["res"]>;
  /** Resolves the parked `askId` with `res`. Returns `false` if already settled or unknown. */
  readonly respond: <K extends keyof I>(
    askId: string,
    res: I[K]["res"],
  ) => boolean;
  /** Rejects the parked `askId`. Returns `false` if already settled or unknown. */
  readonly cancel: (askId: string, reason?: unknown) => boolean;
  /** Rejects all open asks associated with `spanId` (wire into `createSpans`'s `onSpanClose`). */
  readonly cancelBySpan: (spanId: string, reason?: unknown) => void;
  /** Rejects all currently open asks. */
  readonly cancelAll: (reason?: unknown) => void;
  /** Returns a snapshot of all currently parked asks. */
  readonly pending: () => readonly OpenAsk<I>[];
};

type ParkedAsk<I extends InteractionMap> = {
  readonly open: OpenAsk<I>;
  readonly resolve: (res: unknown) => void;
  readonly reject: (err: unknown) => void;
  readonly cleanup: () => void;
};

const abortedError = (signal?: AbortSignal): unknown =>
  signal?.reason ?? new DOMException("Aborted", "AbortError");

/** Optional customization hooks for `createAskChannel()`. */
export type CreateAskChannelOptions = {
  /**
   * Custom ask ID generator (defaults to `ask-1`, `ask-2`, ...).
   * Useful for deterministic per-span ask IDs in replay-based workflow engines.
   */
  readonly makeId?: (info: {
    readonly spanId?: string;
    readonly kind: string;
  }) => string;
};

/**
 * Creates a bi-directional prompt channel correlated with `getSpanId()`.
 * Supports multiple concurrent asks within the same span or across parallel sub-agents.
 */
export function createAskChannel<I extends InteractionMap>(
  getSpanId: () => string | undefined,
  onEvent?: (event: AskEvent<I>) => void,
  options?: CreateAskChannelOptions,
): AskChannel<I> {
  let seq = 0;
  const makeId = options?.makeId ?? (() => `ask-${++seq}`);
  const parked = new Map<string, ParkedAsk<I>>();

  const settle = (
    askId: string,
    mode: "resolve" | "reject",
    value: unknown,
  ): boolean => {
    const entry = parked.get(askId);
    if (!entry) return false;
    parked.delete(askId);
    entry.cleanup();
    onEvent?.({
      type: "ask_closed",
      askId,
      ...(entry.open.spanId !== undefined && { spanId: entry.open.spanId }),
      cancelled: mode === "reject",
    });
    if (mode === "resolve") entry.resolve(value);
    else entry.reject(value);
    return true;
  };

  const ask = <K extends keyof I>(
    kind: K,
    req: I[K]["req"],
    signal?: AbortSignal,
    explicitSpanId?: string,
  ): Promise<I[K]["res"]> =>
    new Promise<I[K]["res"]>((resolve, reject) => {
      if (signal?.aborted) {
        reject(abortedError(signal));
        return;
      }
      const spanId = explicitSpanId ?? getSpanId();
      const askId = makeId({
        ...(spanId !== undefined && { spanId }),
        kind: String(kind),
      });
      const openInfo = {
        askId,
        ...(spanId !== undefined && { spanId }),
        kind,
        req,
      } as OpenAsk<I>;

      const onAbort = () => settle(askId, "reject", abortedError(signal));
      signal?.addEventListener("abort", onAbort, { once: true });

      parked.set(askId, {
        open: openInfo,
        resolve: resolve as (res: unknown) => void,
        reject,
        cleanup: () => signal?.removeEventListener("abort", onAbort),
      });

      onEvent?.({ type: "ask_open", ...openInfo });
    });

  return {
    ask,
    respond: (askId, res) => settle(askId, "resolve", res),
    cancel: (askId, reason) =>
      settle(askId, "reject", reason ?? new DOMException("Cancelled", "AbortError")),
    cancelBySpan(spanId, reason) {
      for (const [askId, entry] of [...parked]) {
        if (entry.open.spanId === spanId) {
          settle(
            askId,
            "reject",
            reason ?? new DOMException("Span closed", "AbortError"),
          );
        }
      }
    },
    cancelAll(reason) {
      for (const askId of [...parked.keys()]) {
        settle(
          askId,
          "reject",
          reason ?? new DOMException("Cancelled", "AbortError"),
        );
      }
    },
    pending: () => [...parked.values()].map((p) => p.open),
  };
}

/** Standard interaction entry for schema-driven prompts (MCP / ACP `elicitation`). */
export type FormInteraction = {
  form: {
    req: { readonly message: string; readonly schema: object };
    res: unknown;
  };
};

/**
 * Schema-driven `ask()` helper: infers the reply type with `Infer<S>` and
 * validates the user's response via `parse(schema, raw)`.
 */
export async function askSchema<const S extends object>(
  channel: {
    readonly ask: (
      kind: "form",
      req: { readonly message: string; readonly schema: object },
      signal?: AbortSignal,
      explicitSpanId?: string,
    ) => Promise<unknown>;
  },
  schema: S,
  message: string,
  signal?: AbortSignal,
  explicitSpanId?: string,
): Promise<Infer<S>> {
  const raw = await channel.ask(
    "form",
    { message, schema },
    signal,
    explicitSpanId,
  );
  return parse(schema, raw);
}
