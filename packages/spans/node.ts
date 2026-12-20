// Node / Bun / Deno / Cloudflare Workers (`nodejs_compat`) ambient scope adapter.

import { AsyncLocalStorage } from "node:async_hooks";
import type { Ambient } from "./instrument.ts";

/** Creates an `Ambient<T>` dynamic scope backed by `node:async_hooks`'s `AsyncLocalStorage`. */
export const nodeAmbient = <T>(): Ambient<T> => {
  const als = new AsyncLocalStorage<T>();
  return {
    current: () => als.getStore(),
    run: (value, fn) => als.run(value, fn),
  };
};
