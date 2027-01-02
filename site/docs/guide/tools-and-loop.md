# Tool Calling & Agent Loop

In `@ai-patterns/conversation`, tools are plain data (`ToolSpec`) and an agent is a `for` loop you control. The core package never executes tools automatically—your code validates inputs, runs handlers, and appends `ToolResult` messages. For the first-principles argument and flowchart behind why the loop has this shape, see [Agent Loop from First Principles](/guide/loop-from-first-principles).

If you want a ready-made reusable loop, use [`@ai-patterns/agent-loop`](/packages/agent-loop).

## Defining Tools and Validating Inputs (`ToolSpec` & `parse`)

A `ToolSpec` contains a `name`, a `description`, and a JSON Schema for its input:

```ts
import type { ToolSpec } from "@ai-patterns/conversation";

const readFileTool = {
  name: "read_file",
  description: "Read a UTF-8 text file.",
  schema: {
    type: "object",
    properties: { path: { type: "string" } },
    required: ["path"],
  },
} as const satisfies ToolSpec;
```

Use `parse(schema, call.input)` to validate the model's arguments and infer the TypeScript return type from the same schema:

- **Detailed validation errors:** `parse()` throws an error listing all schema violations. Returning that error to the model via `toolFailure()` lets it self-correct on the next turn.
- **Supported JSON Schema subset:** `type`, `properties`, `required`, `additionalProperties`, `items`, `enum`, `const`, `anyOf`, `minLength`, `maxLength`, `minimum`, `maximum`, `minItems`, and `maxItems`.
- **Schema bugs vs. bad model input:** Any unsupported assertion keyword causes `parse()` to throw a schema error regardless of input so unenforceable constraints fail loudly. Use `isSchemaError(error)` to rethrow schema bugs instead of sending them to the model.
- **Use `as const`:** Adding `as const` preserves literal types for both `parse()` return typing and exhaustiveness checking with `Runs<typeof tools>`.
- **Custom validation:** If you need JSON Schema keywords outside the built-in subset, validate `call.input` with your own validator (e.g., Zod or Ajv).

## Writing an Agent Loop

An agent loop repeatedly calls the provider, checks for paused turns or unresolved tool calls, executes the tools, and appends results until the model finishes:

```ts
import { readFile } from "node:fs/promises";
import Anthropic from "@anthropic-ai/sdk";
import {
  collect,
  isSchemaError,
  isText,
  parse,
  pendingToolCalls,
  textPart,
  toolFailure,
  toolResult,
  user,
  type ToolCall,
  type ToolResult,
  type ToolSpec,
} from "@ai-patterns/conversation";
import { anthropic, type AnthropicMessage } from "@ai-patterns/provider-anthropic";

const claude = anthropic(new Anthropic());
const settings = { model: "claude-opus-5-5", max_tokens: 64000 };

const readFileTool = {
  name: "read_file",
  description: "Read a UTF-8 text file.",
  schema: {
    type: "object",
    properties: { path: { type: "string" } },
    required: ["path"],
  },
} as const satisfies ToolSpec;

const tools = [readFileTool];

const runTool = async (call: ToolCall) => {
  switch (call.name) {
    case "read_file": {
      const { path } = parse(readFileTool.schema, call.input);
      return [textPart(await readFile(path, "utf8"))];
    }
    default:
      throw new Error(`unknown tool: ${call.name}`);
  }
};

const answerCall = async (call: ToolCall): Promise<ToolResult> => {
  try {
    return toolResult(call, await runTool(call));
  } catch (error) {
    if (isSchemaError(error)) throw error;
    return toolFailure(call, error);
  }
};

const messages: AnthropicMessage[] = [user(textPart("What does package.json depend on?"))];

for (;;) {
  messages.push(...(await collect(claude({ messages, tools, settings }))));
  const last = messages.at(-1);
  if (last?.from === "model" && last.end === "pause") continue;

  const calls = pendingToolCalls(messages);
  if (calls.length === 0) break;

  messages.push({ from: "tool", content: await Promise.all(calls.map(answerCall)) });
}

const final = messages.at(-1);
if (final?.from !== "model" || final.end !== "stop") {
  throw new Error("The run did not finish with a completed answer.");
}

// Collect text across the final turn and any immediately preceding paused turns.
const answerTurns = messages.slice(messages.findLastIndex((m) => m.from !== "model") + 1);
const output = answerTurns
  .flatMap((turn) => (turn.from === "model" ? turn.content.filter(isText) : []))
  .map((part) => part.text)
  .join("");
console.log(output);
```

### How the Loop Works

- **`pendingToolCalls(messages)`** returns unanswered tool calls from the trailing model turn when `end === "stop"`. See [Pending Tool Calls](/guide/pending-tool-calls) for every edge case.
- **`toolResult(call, parts)`** builds a success result from text and file parts. **`toolFailure(call, error)`** formats a thrown error as an error result (`error: true`) for the model to read.
- **Paused turns (`end === "pause"`):** Resend `messages` unchanged to let the model continue.
- **Verify `final.end === "stop"`:** The loop also exits on `"length"`, `"refusal"`, or `"unknown"`. Always check `end === "stop"` before treating the output as an answer.
- **Answers across pauses:** A response may span one or more `"pause"` turns followed by a `"stop"` turn. Reading all trailing model turns in order captures the full text (matching what `text()` does).

## Customizing the Loop

Because the loop is plain TypeScript, every policy is a direct edit.

### Type-Checked Handler Table (`Runs`)

Keep tool definitions separate from implementations while enforcing compile-time coverage with `Runs<typeof tools>`:

```ts
import { readdir, readFile } from "node:fs/promises";
import { parse, textPart, type Output, type Runs, type ToolCall, type ToolSpec } from "@ai-patterns/conversation";

const readFileTool = {
  name: "read_file",
  description: "Read a UTF-8 text file.",
  schema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
} as const satisfies ToolSpec;

const listFilesTool = {
  name: "list_files",
  description: "List the files in a folder.",
  schema: { type: "object", properties: { folder: { type: "string" } }, required: ["folder"] },
} as const satisfies ToolSpec;

const tools = [readFileTool, listFilesTool];

const runs: Runs<typeof tools> = {
  read_file: async ({ path }) => [textPart(await readFile(path, "utf8"))],
  list_files: async ({ folder }) => [textPart((await readdir(folder)).join("\n"))],
};

const runTool = (call: ToolCall) => {
  const tool = tools.find((known) => known.name === call.name);
  if (!tool) throw new Error(`unknown tool: ${call.name}`);
  const handler = runs[tool.name] as (input: unknown) => Promise<Output>;
  return handler(parse(tool.schema, call.input));
};
```

- `Runs` is a type-only utility; tools remain plain data.
- Missing handlers, extra handler keys, and mismatched input types all fail at compile time, provided every tool uses `as const` and has a unique `name`.
- Pass extra arguments after the parsed input with the second type parameter—for example, a single per-call context object matching `@ai-patterns/agent-loop`'s convention: `Runs<typeof tools, [context: { call: ToolCall; signal?: AbortSignal }]>` types each handler as `(input, context) => Promise<Output>`.
- For dynamically constructed tool lists whose names are not known at compile time, use a `Record<string, Handler>` and validate coverage at runtime.

### Turn Limits

```ts
for (let requests = 0; ; requests++) {
  if (requests >= 20) throw new Error("Exceeded maximum of 20 requests");
  // ...loop body
}
```

### Human-in-the-Loop Approval & Sequential Execution

```ts
const results: ToolResult[] = [];
for (const call of calls) {
  const allowed = call.name !== "delete_file" || (await confirm(call));
  results.push(
    allowed
      ? await answerCall(call)
      : toolResult(call, [textPart("The user declined this action.")], { error: true }),
  );
}
messages.push({ from: "tool", content: results });
```

To let a reviewer ask what a pending call does before confirming without closing `call.id`, see [Ephemeral Side Questions (`answerToolCalls`)](/guide/pending-tool-calls#ephemeral-side-questions-answertoolcalls).

### Logging Errors and Failing Fast on Application Bugs

```ts
const answerCall = async (call: ToolCall): Promise<ToolResult> => {
  try {
    return toolResult(call, await runTool(call));
  } catch (error) {
    console.error(call.name, error);
    if (isSchemaError(error) || error instanceof TypeError) throw error;
    return toolFailure(call, error);
  }
};
```

### Resuming Partially Answered Histories

If a conversation was saved while some tool calls were already answered and others waited for approval, use `pendingToolCalls()` and `append()` to finish the remaining calls before entering the loop:

```ts
import { append, pendingToolCalls } from "@ai-patterns/conversation";

const results = await Promise.all(pendingToolCalls(loaded).map(answerCall));
const messages: AnthropicMessage[] = results.reduce(append, loaded);
// Enter the normal loop with `messages`
```

- `append()` merges each `ToolResult` into the trailing `"tool"` message if one already exists, or creates a new `"tool"` message if `loaded` ends on a `"model"` turn.
- Never push a second consecutive `"tool"` message manually: both `pendingToolCalls()` and providers only look in the single `"tool"` message immediately following the model turn.
