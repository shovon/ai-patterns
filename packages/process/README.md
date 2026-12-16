# @ai-patterns/process

Minimal hot observable `Process<State, Event, Input>` primitive with pure event-sourced state transitions, `AbortSignal` turn cancellation, and `[Symbol.asyncDispose]` teardown. Zero dependencies, completely AI-agnostic.

**Full documentation:** [shovon.github.io/ai-patterns/packages/process](https://shovon.github.io/ai-patterns/packages/process)

## Install

```sh
npm install @ai-patterns/process
```

## Quick Example

```ts
import { createProcess, queued } from "@ai-patterns/process";

type State = { status: "idle" | "running"; output: string };
type Event =
  | { type: "started" }
  | { type: "chunk"; text: string }
  | { type: "done" };

await using job = queued(
  createProcess<State, Event, string>(
    { status: "idle", output: "" },
    (state, ev) => {
      switch (ev.type) {
        case "started":
          return { status: "running", output: "" };
        case "chunk":
          return { ...state, output: state.output + ev.text };
        case "done":
          return { ...state, status: "idle" };
      }
    },
    async (task, { emit }) => {
      emit({ type: "started" });
      emit({ type: "chunk", text: `ran ${task}` });
      emit({ type: "done" });
    },
  ),
);

const off = job.subscribe((ev) => console.log(ev));
await job.send("lint");
off();
console.log(job.snapshot());
```

## Documentation

- [API reference, combinators, and implementer invariants](https://shovon.github.io/ai-patterns/packages/process)
- [Composition roots & anti-patterns](https://shovon.github.io/ai-patterns/foundations/composition-roots-and-anti-patterns)
