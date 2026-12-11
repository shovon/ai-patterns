# Complete Code, Deployment & Next Steps

Putting Chapters 1 through 6 together produces two small, copy-pasteable TypeScript files—`meter.ts` and `main.ts`—with every pure helper exported, zero hidden module globals, and all Anthropic/tool/meter wiring isolated in one visible `if (import.meta.main)` composition root.

## Complete Copy-Pasteable Code

### `meter.ts`

<<< ./meter.ts#meter

### `main.ts`

```ts
// main.ts
import { execFile } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { promisify } from "node:util";
import Anthropic from "@anthropic-ai/sdk";
import {
  collect,
  isText,
  isToolCall,
  pendingToolCalls,
  textPart,
  toolFailure,
  user,
  type AnyMessage,
  type Part,
  type Takes,
  type TextPart,
  type ToolResult,
  type ToolSpec,
} from "@ai-patterns/conversation";
import {
  anthropic,
  cleaned,
  params,
  type AnthropicMessage,
  type AnthropicRequest,
} from "@ai-patterns/provider-anthropic";
import {
  answering,
  runnersOf,
  specsOf,
  tool,
  type Answer,
} from "@ai-patterns/agent";
import { createMeter } from "./meter.ts";

const exec = promisify(execFile);

type ModelPart = Extract<AnthropicMessage, { from: "model" }>["content"][number];
export type Model = Takes<Omit<AnthropicRequest, "settings">, ModelPart>;
export type Validate = (req: {
  system: readonly TextPart[];
  messages: readonly AnthropicMessage[];
  tools: readonly ToolSpec[];
}) => void;

export const freehandSystem = (file: string): readonly TextPart[] => [
  textPart(`Answer concisely. Your conversation history is stored in ${file} and re-read before every turn; you may edit it with bash to compact or reorganize context.

Rules for editing ${file}:
- Never redirect directly into ${file} (> ${file}); write to a temp file and mv it into place, or use node/python3 to read then write.
- Keep the message shape: { from: "user" | "model" | "tool", content: [{ type: "text", text: "..." }, ...] }.
- Always remove a "model" message containing tool_call parts together with its following "tool" message (never leave one half behind).

After each command, a line beginning [harness] reports the turn, context size, cumulative tokens (and cached share), cost, and elapsed time.`),
];

export const bashIn = (cwd: string) =>
  tool(
    {
      name: "bash",
      description:
        "Run a bash command and return its output. `timeout_s` is 1–86400 seconds (default 120).",
      schema: {
        type: "object",
        properties: {
          command: { type: "string" },
          timeout_s: { type: "number" },
        },
        required: ["command"],
      },
    },
    async ({ command, timeout_s = 120 }, signal) => {
      const wait = Math.min(86_400, Math.max(1, timeout_s));
      try {
        const { stdout, stderr } = await exec("bash", ["-c", command], {
          cwd,
          signal,
          timeout: wait * 1000,
          maxBuffer: 16 * 1024 * 1024,
        });
        return [textPart(`${stdout}${stderr}`.trim() || "(no output)")];
      } catch (err) {
        signal?.throwIfAborted();
        const { code, killed, stdout = "", stderr = "" } = err as {
          code?: number | string;
          killed?: boolean;
          stdout?: string;
          stderr?: string;
        };
        const status = killed
          ? `stopped after ${wait}s`
          : `exit ${code ?? "unknown"}`;
        throw new Error(`${stdout}${stderr}\n(${status})`.trim());
      }
    },
  );

export const isThinking = (part: Part): boolean =>
  part.type === "reasoning" ||
  (part.type === "native" &&
    /thinking$|^(reasoning|thought)$/.test(
      String((part as { value?: { type?: string } }).value?.type ?? ""),
    ));

export const stripForDisc = (
  messages: readonly AnthropicMessage[],
): AnthropicMessage[] =>
  messages.map((m) => {
    if (m.from !== "model") return m;
    const { details: _d, usage: _u, ...rest } = m;
    return { ...rest, content: m.content.filter((p) => !isThinking(p)) };
  });

export const checkToolPairs = (messages: readonly AnyMessage[]): boolean =>
  messages.every((msg, i) => {
    if (msg.from !== "tool") return true;
    const prev = messages[i - 1];
    const ids = new Set(
      prev?.from === "model"
        ? prev.content.filter(isToolCall).map((c) => c.id)
        : [],
    );
    return msg.content.every((r) => ids.delete(r.id));
  });

export const isHttp400 = (err: unknown): boolean => {
  const e = err as {
    status?: number;
    statusCode?: number;
    message?: string;
  } | null;
  if (e?.status === 400 || e?.statusCode === 400) return true;
  return /\b400\b|invalid_request_error|INVALID_ARGUMENT/i.test(
    String(e?.message ?? ""),
  );
};

export const parseHistory = (
  json: string,
  check?: (messages: readonly AnthropicMessage[]) => void,
): readonly AnthropicMessage[] => {
  const parsed: unknown = JSON.parse(json);
  if (!Array.isArray(parsed)) throw new Error("expected a JSON array");
  const ready = cleaned(parsed as AnthropicMessage[]);
  check?.(ready);
  if (!checkToolPairs(ready)) {
    throw new Error(
      "orphaned or duplicate tool_result without matching tool_call",
    );
  }
  return ready;
};

export const read = (
  file: string,
  check?: (messages: readonly AnthropicMessage[]) => void,
): readonly AnthropicMessage[] =>
  existsSync(file) ? parseHistory(readFileSync(file, "utf8"), check) : [];

export const write = (file: string, messages: readonly AnthropicMessage[]) =>
  writeFileSync(file, JSON.stringify(stripForDisc(messages), null, 2));

const revert = (
  file: string,
  before: readonly AnthropicMessage[],
  results: ToolResult[],
  err: unknown,
) => {
  const last = results.at(-1)!;
  const note = `\n[harness] edit to ${file} reverted: ${String((err as Error).message).slice(0, 300)}`;
  const annotated = [
    ...results.slice(0, -1),
    { ...last, content: [...last.content, textPart(note)] },
  ];
  write(file, [...before, { from: "tool", content: annotated }]);
};

export type RunInput = {
  model: Model;
  system: readonly TextPart[];
  specs: readonly ToolSpec[];
  answer: Answer;
  file: string;
  prompt: string;
  validate?: Validate;
  checkBudget?: () => void;
  signal?: AbortSignal;
};

export async function run({
  model,
  system,
  specs,
  answer,
  file,
  prompt,
  validate,
  checkBudget,
  signal,
}: RunInput): Promise<string> {
  const check = validate
    ? (messages: readonly AnthropicMessage[]) =>
        validate({ system, messages, tools: specs })
    : undefined;

  write(file, [...read(file, check), user(textPart(prompt))]);

  let fallback:
    | { before: readonly AnthropicMessage[]; results: ToolResult[] }
    | undefined;

  for (;;) {
    let reply: readonly AnthropicMessage[];
    try {
      reply = await collect(
        model({ system, messages: read(file, check), tools: specs, signal }),
      );
      fallback = undefined;
    } catch (err) {
      if (fallback && isHttp400(err)) {
        revert(file, fallback.before, fallback.results, err);
        fallback = undefined;
        continue;
      }
      throw err;
    }

    const tail = reply.at(-1);
    const paused = tail?.from === "model" && tail.end === "pause";
    const calls = pendingToolCalls(reply);
    if (calls.length === 0 && !paused) {
      write(file, [...read(file, check), ...reply]);
      break;
    }

    checkBudget?.();

    if (paused) {
      write(file, [...read(file, check), ...reply]);
      continue;
    }

    const before = read(file, check);

    const results: ToolResult[] = [];
    for (const call of calls) {
      results.push(
        (await answer(call, signal)) ??
          toolFailure(call, new Error(`unknown tool: ${call.name}`)),
      );
    }

    try {
      const edited = read(file, check);
      fallback =
        JSON.stringify(edited) !== JSON.stringify(before)
          ? { before: [...before, ...reply], results }
          : undefined;
      write(file, [...edited, ...reply, { from: "tool", content: results }]);
    } catch (err) {
      fallback = undefined;
      revert(file, [...before, ...reply], results, err);
    }
  }

  const history = read(file, check);
  const answerTurns = history.slice(
    history.findLastIndex((m) => m.from !== "model") + 1,
  );
  return answerTurns
    .flatMap((m) => (m.from === "model" ? m.content.filter(isText) : []))
    .map((p) => p.text)
    .join("");
}

if (import.meta.main) {
  const file = "./transcript.json";
  const claude = anthropic(new Anthropic());
  const settings = {
    model: "claude-opus-5-5",
    max_tokens: 64000,
    cache_control: { type: "ephemeral" as const },
  };
  const meter = createMeter({ input: 8, cached: 0.8, caching: 10, output: 40 });
  const tools = [meter.wrap(bashIn(process.cwd()))];
  const specs = specsOf(tools);
  const answer = answering(specs, runnersOf(tools));
  const prompt =
    process.argv.slice(2).join(" ") || "What Node version is installed here?";

  const output = await run({
    model: meter.counting((req) => claude({ ...req, settings })),
    system: freehandSystem(file),
    specs,
    answer,
    file,
    prompt,
    validate: (req) => params({ ...req, settings }),
    checkBudget: () => {
      const { turn, dollars } = meter.stats();
      if (turn >= 30) throw new Error("maxTurns (30) reached");
      if (dollars >= 5) throw new Error("maxDollars ($5) reached");
    },
  });
  console.log(output);
  console.error(meter.line());
}
```

Run it with `ANTHROPIC_API_KEY=... node main.ts "What Node version is installed here?"`.

## Deployment & Isolation

The harness loop itself needs no changes to run safely in production—only the shell execution boundary changes:

- **Inside a container or microVM:** Run `main.ts` inside the container as-is, pass an explicit clean `env` object (`{ PATH, HOME }`) to `exec("bash", ...)` so child shell commands cannot read `ANTHROPIC_API_KEY` from `process.env`, and place `transcript.json` in a dedicated session directory (`/session/transcript.json`) separate from `/work`.
- **Host-orchestrated container:** Keep `main.ts` and API keys on the host and swap only the `exec("bash", ...)` call inside `bashIn` for `exec("docker", ["exec", containerId, "bash", "-c", command])` with `/session` bind-mounted between host and container.
- **Crash-atomic disk writes:** Replace `writeFileSync(file, json)` in `write()` with `writeFileSync(`${file}.tmp`, json); renameSync(`${file}.tmp`, file);` so killing the process mid-write never leaves a half-written JSON file.
- **Exposing a worker as a stateless `Provider`:** If an outer orchestrator needs to compose multiple Freehand workers, boot one fresh container/microVM per task, seed its `transcript.json` from `request.messages`, stream NDJSON chunks back over `stdout` or SSE, and tear down the VM when done—keeping the outer `Provider` contract strictly stateless (see [Writing a Custom Provider](/guide/custom-provider#stateless-across-calls)).

## Retrofitting an Existing `agent()` (Paired Seams Note)

If you do not own the loop—for example, a shared module hands you an `agent()` factory that accepts `model`—you can still attach external storage without modifying `agent()` by bracketing it with two coupled wrappers:

- **Inner seam (`fromStore(model, store)`):** Replaces `request.messages` with `store.read()` before every inner model turn.
- **Outer seam (`intoStore(agent, store)`):** Persists incoming messages and writes each yielded chunk (`append(store.read(), chunk)`) back to `store` before yielding onward.

Outer-only wrapping without `fromStore` diverges mid-run because `agent()` keeps sending its stale in-memory `messages` to `model`. Keep `intoStore` strictly at the outermost application boundary (never underneath stateless combinators such as `fallback()`), because it shifts `request.messages` from full history to new delta messages.

## Benchmarks & Related Reading

- **Empirical benchmark:** See [`benchmarks/freehand-vs-vercel/RESULTS.md`](https://github.com/shovon/ai-patterns/blob/main/benchmarks/freehand-vs-vercel/RESULTS.md) in the repository for recorded 4-way terminal and desktop benchmark results comparing an `ai-patterns` Freehand harness against Vercel AI SDK and verbatim `microsoft/FreeHand`.
- **Foundations:** [Functional Core, Imperative Shell](/foundations/functional-core), [Decorators & Middleware](/foundations/decorators-and-middleware), [Deferred Wiring & Capability Passing](/foundations/deferred-wiring), and [Errors as Values & Boundary Parsing](/foundations/errors-as-values).
- **Related patterns:** [Custom Agent Loop](/patterns/agent-loop), [Middleware Around an Agent](/patterns/middleware), and [Writing a Custom Provider](/guide/custom-provider).
