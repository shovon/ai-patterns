# Shell Tool & Agent Loop

A single call to `claude(...)` cannot inspect the local machine or run commands. Adding a `bash` tool means a model turn can return `tool_call` parts instead of a final text answer, which requires a loop that runs the calls and feeds their `tool_result` parts back to the model.

## Shell Tool Definition (`bash.ts`)

Use `tool()` from `@ai-patterns/agent` to keep the JSON Schema and its execution function side by side while inferring `command: string` directly from `schema`. Wrap the tool in a `bashSimpleIn(cwd)` factory so tests and callers can point `bash` at any directory without relying on `process.cwd()` (see [Deferred Wiring & Capability Passing](/foundations/deferred-wiring)):

<<< ./bash-simple.ts#bash-simple

Because `bashSimpleIn(cwd)` returns a plain `{ spec, run }` object, you can test it directly in one line without calling any model:

```ts
const out = await bashSimpleIn("/tmp").run({ command: "pwd" });
```

## Parameterized Loop (`run`)

Instead of closing over `let messages` inside `agent()`, keep `@ai-patterns/agent`'s smaller building blocks (`tool()`, `specsOf()`, `runnersOf()`, `answerWith()`) and write the `for (;;)` loop directly. Once Chapter 3 moves history onto disk, owning these 15 lines avoids maintaining a second in-memory copy of `messages` (see [Decorators & Middleware: When to Stop Wrapping](/foundations/decorators-and-middleware)).

Place the loop inside an exported `run()` function that accepts `model`, `system`, `specs`, and `answer` as explicit inputs so every chapter stays testable without touching live APIs:

<<< ./step-2.ts#run

Notice two deliberate choices:
- **Sequential `for (const call of calls)`:** Unlike read-only lookups, two `bash` calls in the same turn often depend on side effects from the first command.
- **Explicit `specs` + `answer`:** Passing `specs` and `answer` from the caller keeps `run()` completely decoupled from `bashSimpleIn()` and lets tests plug in any toolset or fake handler.

## Anthropic CLI Entrypoint (`main.ts`)

Guard the live CLI entrypoint behind `if (import.meta.main)` so importing `bashSimpleIn` or `run` in a test file never triggers a live API call:

```ts
// main.ts (wiring `bashSimpleIn` and `run`)
import Anthropic from "@anthropic-ai/sdk";
import { textPart } from "@ai-patterns/conversation";
import {
  anthropic,
  type AnthropicRequest,
} from "@ai-patterns/provider-anthropic";
import { answerWith, runnersOf, specsOf } from "@ai-patterns/agent";
import { bashSimpleIn } from "./bash.ts";
import { run } from "./step-2.ts";

if (import.meta.main) {
  const claude = anthropic(new Anthropic());
  const settings = { model: "claude-opus-5-5", max_tokens: 1024 };
  const tools = [bashSimpleIn(process.cwd())];
  const specs = specsOf(tools);
  const answer = answerWith(specs, runnersOf(tools));

  const output = await run({
    model: (req) => claude({ ...(req as Omit<AnthropicRequest, "settings">), settings }),
    system: [textPart("Answer concisely.")],
    specs,
    answer,
    prompt: process.argv.slice(2).join(" ") || "What Node version is installed here?",
  });
  console.log(output);
}
```

## Sanity Check Without API Spend

Verify that `bashSimpleIn` and `run()` execute a real shell command and feed its output back to the model using [`standIn()`](/patterns/#test-stand-ins-standin):

<<< ./freehand.test.ts#test-ch2

Next: [Disk-Backed History](/patterns/freehand/disk-history).
