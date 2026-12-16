export type Unsubscribe = () => void;

export type Reduce<State, Event> = (state: State, event: Event) => State;

export type RunContext<State, Event> = {
  snapshot: () => State;
  emit: (event: Event) => void;
  signal: AbortSignal;
};

export type Run<State, Event, Input> = (
  input: Input,
  ctx: RunContext<State, Event>,
) => Promise<void> | void;

export type SendOptions = {
  signal?: AbortSignal;
};

export type Process<State, Event, Input> = {
  snapshot: () => State;
  subscribe: (fn: (ev: Event) => void) => Unsubscribe;
  send: (input: Input, opts?: SendOptions) => Promise<void>;
  [Symbol.asyncDispose]?: () => Promise<void>;
};

export type DisposableProcess<State, Event, Input> = Process<
  State,
  Event,
  Input
> & {
  [Symbol.asyncDispose]: () => Promise<void>;
};

const abortError = (signal: AbortSignal): unknown =>
  signal.reason ?? new DOMException("Aborted", "AbortError");

const linkSignals = (
  lifetime: AbortSignal,
  turn?: AbortSignal,
): { signal: AbortSignal; unlink: () => void } => {
  if (!turn) return { signal: lifetime, unlink: () => {} };
  const combined = new AbortController();
  const onLifetime = () => combined.abort(abortError(lifetime));
  const onTurn = () => combined.abort(abortError(turn));
  if (lifetime.aborted) {
    onLifetime();
    return { signal: combined.signal, unlink: () => {} };
  }
  if (turn.aborted) {
    onTurn();
    return { signal: combined.signal, unlink: () => {} };
  }
  lifetime.addEventListener("abort", onLifetime, { once: true });
  turn.addEventListener("abort", onTurn, { once: true });
  return {
    signal: combined.signal,
    unlink: () => {
      lifetime.removeEventListener("abort", onLifetime);
      turn.removeEventListener("abort", onTurn);
    },
  };
};

export function createProcess<State, Event, Input>(
  initial: State,
  reduce: Reduce<State, Event>,
  run: Run<State, Event, Input>,
): DisposableProcess<State, Event, Input> {
  let state = initial;
  const listeners = new Set<(ev: Event) => void>();
  const lifetimeAc = new AbortController();

  let inFlight: Promise<void> | undefined;
  let disposing = false;
  let disposed = false;
  let disposePromise: Promise<void> | undefined;

  const snapshot = () => state;

  const emit = (ev: Event) => {
    state = reduce(state, ev);
    for (const fn of [...listeners]) {
      try {
        fn(ev);
      } catch {
        // Subscriber errors must not break the active run or skip sibling listeners.
      }
    }
  };

  return {
    snapshot,

    subscribe(fn) {
      if (disposed) return () => {};
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },

    async send(input, opts) {
      if (disposing || disposed) {
        throw new Error("Process has been disposed.");
      }
      if (inFlight) {
        throw new Error(
          "Process is already running. Wrap with queued() to serialize overlapping sends.",
        );
      }
      if (opts?.signal?.aborted) {
        throw abortError(opts.signal);
      }

      const { signal, unlink } = linkSignals(lifetimeAc.signal, opts?.signal);
      const runPromise = (async () => {
        try {
          await run(input, { snapshot, emit, signal });
        } finally {
          unlink();
          inFlight = undefined;
        }
      })();
      inFlight = runPromise;
      await runPromise;
    },

    [Symbol.asyncDispose]() {
      if (disposePromise) return disposePromise;
      disposing = true;
      disposePromise = (async () => {
        lifetimeAc.abort(new DOMException("Process disposed", "AbortError"));
        if (inFlight) {
          await inFlight.catch(() => {});
        }
        disposed = true;
        listeners.clear();
      })();
      return disposePromise;
    },
  };
}
