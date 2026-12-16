import type {
  DisposableProcess,
  Process,
  SendOptions,
} from "./create-process.ts";

const abortError = (signal: AbortSignal): unknown =>
  signal.reason ?? new DOMException("Aborted", "AbortError");

type PendingItem<Input> = {
  input: Input;
  opts: SendOptions | undefined;
  resolve: () => void;
  reject: (err: unknown) => void;
  cleanupAbort: () => void;
};

/**
 * Serializes overlapping `send()` calls on a `Process` in FIFO order.
 * Aborting an item's `opts.signal` while it is still waiting removes it from
 * the queue immediately without affecting the active run.
 */
export function queued<State, Event, Input>(
  proc: Process<State, Event, Input>,
): DisposableProcess<State, Event, Input> {
  const pending: PendingItem<Input>[] = [];
  let draining: Promise<void> | undefined;
  let disposed = false;
  let disposePromise: Promise<void> | undefined;

  const drain = async () => {
    try {
      while (pending.length > 0 && !disposed) {
        const item = pending.shift()!;
        item.cleanupAbort();
        if (item.opts?.signal?.aborted) {
          item.reject(abortError(item.opts.signal));
          continue;
        }
        try {
          await proc.send(item.input, item.opts);
          item.resolve();
        } catch (err) {
          item.reject(err);
        }
      }
    } finally {
      draining = undefined;
      if (pending.length > 0 && !disposed) {
        draining = drain();
      }
    }
  };

  return {
    snapshot: () => proc.snapshot(),
    subscribe: (fn) => proc.subscribe(fn),

    send(input, opts) {
      if (disposed) {
        return Promise.reject(new Error("Process has been disposed."));
      }
      if (opts?.signal?.aborted) {
        return Promise.reject(abortError(opts.signal));
      }

      return new Promise<void>((resolve, reject) => {
        const signal = opts?.signal;
        const onAbort = () => {
          const idx = pending.indexOf(item);
          if (idx !== -1) {
            pending.splice(idx, 1);
            reject(abortError(signal!));
          }
        };

        const item: PendingItem<Input> = {
          input,
          opts,
          resolve,
          reject,
          cleanupAbort: () => {
            signal?.removeEventListener("abort", onAbort);
          },
        };

        signal?.addEventListener("abort", onAbort, { once: true });
        pending.push(item);

        if (!draining) {
          draining = drain();
        }
      });
    },

    [Symbol.asyncDispose]() {
      if (disposePromise) return disposePromise;
      disposed = true;
      disposePromise = (async () => {
        const err = new Error("Process has been disposed.");
        while (pending.length > 0) {
          const item = pending.shift()!;
          item.cleanupAbort();
          item.reject(err);
        }
        await proc[Symbol.asyncDispose]?.();
        if (draining) {
          await draining.catch(() => {});
        }
      })();
      return disposePromise;
    },
  };
}

/**
 * Projects a process's `State` into a derived view (for example, a lightweight
 * dashboard row). Memoizes by `Object.is` on the source state so `snapshot()`
 * preserves referential stability for subscribers like `useSyncExternalStore`.
 */
export function mapState<State, Projected, Event, Input>(
  proc: DisposableProcess<State, Event, Input>,
  project: (state: State) => Projected,
): DisposableProcess<Projected, Event, Input>;
export function mapState<State, Projected, Event, Input>(
  proc: Process<State, Event, Input>,
  project: (state: State) => Projected,
): Process<Projected, Event, Input>;
export function mapState<State, Projected, Event, Input>(
  proc: Process<State, Event, Input>,
  project: (state: State) => Projected,
): Process<Projected, Event, Input> {
  let hasCache = false;
  let lastState: State;
  let lastProjected: Projected;

  const mapped: Process<Projected, Event, Input> = {
    snapshot() {
      const next = proc.snapshot();
      if (hasCache && Object.is(next, lastState)) {
        return lastProjected;
      }
      lastState = next;
      lastProjected = project(next);
      hasCache = true;
      return lastProjected;
    },
    subscribe: (fn) => proc.subscribe(fn),
    send: (input, opts) => proc.send(input, opts),
  };

  if (proc[Symbol.asyncDispose]) {
    mapped[Symbol.asyncDispose] = () => proc[Symbol.asyncDispose]!();
  }

  return mapped;
}

/**
 * Bridges a hot `Process.subscribe()` tap into a pull-based `AsyncIterable<Event>`
 * (for SSE endpoints, scripts, or `for await` loops). Unsubscribes cleanly when
 * the consumer exits (`break` / `return`) or `opts.signal` aborts.
 */
export async function* events<State, Event, Input>(
  proc: Process<State, Event, Input>,
  opts?: { signal?: AbortSignal },
): AsyncIterable<Event> {
  const signal = opts?.signal;
  if (signal?.aborted) return;

  const buffer: Event[] = [];
  let wake: (() => void) | undefined;
  let done = false;

  const notify = () => {
    if (wake) {
      const fn = wake;
      wake = undefined;
      fn();
    }
  };

  const onAbort = () => {
    done = true;
    notify();
  };

  const unsub = proc.subscribe((ev) => {
    if (done) return;
    buffer.push(ev);
    notify();
  });
  signal?.addEventListener("abort", onAbort, { once: true });

  try {
    while (true) {
      while (buffer.length > 0) {
        yield buffer.shift()!;
      }
      if (done) return;
      await new Promise<void>((resolve) => {
        wake = resolve;
      });
    }
  } finally {
    done = true;
    unsub();
    signal?.removeEventListener("abort", onAbort);
  }
}
