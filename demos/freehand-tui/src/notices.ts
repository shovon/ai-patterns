// Lightweight typed pub/sub channel for non-tool harness telemetry
// (turn start, transient/empty retries, disk transcript edits/reverts).

export type Channel<T> = {
  readonly emit: (event: T) => void;
  readonly subscribe: (listener: (event: T) => void) => () => void;
};

export function createChannel<T>(): Channel<T> {
  const listeners = new Set<(event: T) => void>();
  return {
    emit(event) {
      for (const fn of [...listeners]) {
        fn(event);
      }
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export type HarnessNotice =
  | { readonly type: "turn_start"; readonly turn: number }
  | {
      readonly type: "retry_transient";
      readonly attempt: number;
      readonly max: number;
      readonly error: unknown;
    }
  | { readonly type: "retry_empty"; readonly attempt: number; readonly max: number }
  | {
      readonly type: "transcript_edited";
      readonly before: number;
      readonly after: number;
    }
  | { readonly type: "transcript_reverted"; readonly error: unknown };

export const createNoticeChannel = (): Channel<HarnessNotice> =>
  createChannel<HarnessNotice>();
