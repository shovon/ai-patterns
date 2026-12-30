# Shell Tool & Agent Loop

A single call to `claude(...)` cannot inspect the local machine or run commands. Adding a `bash` tool means a model turn can return `tool_call` parts instead of a final text answer, which requires a loop that runs the calls and feeds their `tool_result` parts back to the model.

## Shell Tool Definition (`bash.ts`)

Use `tool()` from `@ai-patterns/agent-loop` to keep the JSON Schema and its execution function side by side while inferring `command: string` directly from `schema`. Wrap the tool in a `bashSimpleIn(cwd)` factory so tests and callers can point `bash` at any directory without relying on `process.cwd()` (see [Deferred Wiring & Capability Passing](/foundations/deferred-wiring)):

<<< ./bash-simple.ts#bash-simple

Because `bashSimpleIn(cwd)` returns a plain `{ spec, run }` object, you can test it directly in one line without calling any model:

```ts
const out = await bashSimpleIn("/tmp").run({ command: "pwd" });
```

## Session-Backed Agent Loop (`agentWith`)

Instead of hand-writing a `for (;;)` loop or fighting `agentLoop()`'s private in-memory `messages` array when Chapter 3 moves history onto disk, compose the agent directly with [`agentWith()`](/packages/agent-loop#agentwithmodel-tools-session-dispatch) and [`memorySession()`](/packages/agent-loop#parallelanswer-sequentialanswer-attachturnbase-reply-results-and-memorysessioninitial) from `@ai-patterns/agent-loop`.

`agentWith(model, tools, session, dispatch)` delegates history ownership to a `Session` (`{ messages, set, commitTurn }`) and tool-batch execution to a `dispatch` function—while returning a standard streaming `Provider` you can consume with `text()`, `for await`, or `traced()`:

<<< ./step-2.ts#run

Notice two deliberate choices:

- **Sequential dispatch (`strictSequential`):** Unlike read-only lookups, two `bash` calls in the same turn often depend on side effects from the first command. Wrapping `sequential()` with `?? toolFailure(...)` also turns hallucinated unknown tool names into readable errors for the model instead of pausing the loop (omit that fallback and pass plain `sequential` if you want unknown tools to pause for caller approval).
- **Swappable `Session` (`memorySession()`):** Starting with `@ai-patterns/agent-loop`'s built-in `memorySession()` (backed by `attachTurn()`) means Chapters 3 through 6 only swap or upgrade the `Session`—`agentWith()` never changes.

## Anthropic CLI Entrypoint (`main.ts`)

Guard the live CLI entrypoint behind `if (import.meta.main)` so importing helpers in a test file never triggers a live API call:

```ts
// main.ts (wiring `bashSimpleIn` and `agentWith`)
import Anthropic from "@anthropic-ai/sdk";
import {
  text,
  textPart,
  user,
  type AnyMessage,
  type Part,
  type Provider,
} from "@ai-patterns/conversation";
import { agentWith, memorySession } from "@ai-patterns/agent-loop";
import {
  anthropic,
  type AnthropicRequest,
} from "@ai-patterns/provider-anthropic";
import { bashSimpleIn } from "./bash.ts";
import { strictSequential } from "./step-2.ts";

if (import.meta.main) {
  const claude = anthropic(new Anthropic());
  const settings = { model: "claude-opus-5-5", max_tokens: 1024 };
  const model: Provider<AnyMessage, Part> = (req) =>
    claude({ ...(req as Omit<AnthropicRequest, "settings">), settings });
  const session = memorySession();
  const agent = agentWith(
    model,
    [bashSimpleIn(process.cwd())],
    session,
    strictSequential,
  );
  const prompt =
    process.argv.slice(2).join(" ") || "What Node version is installed here?";

  const output = await text(
    agent({
      system: [textPart("Answer concisely.")],
      messages: [...(await session.messages()), user(textPart(prompt))],
    }),
  );
  console.log(output);
}
```

## Sanity Check Without API Spend

Verify that `bashSimpleIn` and `agentWith()` execute a real shell command and feed its output back to the model using [`standIn()`](/patterns/#test-stand-ins-standin):

<<< ./freehand.test.ts#test-ch2

Next: [Disk-Backed History](/patterns/freehand/disk-history).
