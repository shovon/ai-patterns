// Chapter 7: Complete, standalone, copy-pasteable Freehand harness (`main.ts`).

// #region main
import { execFile } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname, resolve } from "node:path";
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
  type Provider,
  type TextPart,
  type ToolResult,
  type ToolSpec,
} from "@ai-patterns/conversation";
import {
  anthropic,
  params,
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

export type Validate = (req: {
  system: readonly TextPart[];
  messages: readonly AnyMessage[];
  tools: readonly ToolSpec[];
}) => void;

export const freehandSystem = (file: string): readonly TextPart[] => [
  textPart(`Answer concisely. Your conversation history is stored in ${file} and re-read before every turn; you may edit it with bash to compact or reorganize context.

Rules for editing ${file}:
- Never redirect directly into ${file} (> ${file}); write to a temp file and mv it into place, or use node/python3 to read then write.
- Keep the message shape: { from: "user" | "model" | "tool", content: [{ type: "text", text: "..." }, ...] }. To inspect an image (such as a screenshot), add a "user" message with { type: "file", mediaType: "image/png", data: "<base64>" }.
- Always remove a "model" message containing tool_call parts together with its following "tool" message (never leave one half behind).

After each command, a line beginning [harness] reports the turn, context size, cumulative tokens (and cached share), cost, and elapsed time.`),
];

export const MAX_OUTPUT_CHARS = 250_000;

export const clipOutput = (
  text: string,
  maxChars = MAX_OUTPUT_CHARS,
): string => {
  if (text.length <= maxChars) return text;
  const half = Math.floor(maxChars / 2);
  return `${text.slice(0, half)}\n... [truncated ${text.length - half * 2} chars] ...\n${text.slice(-half)}`;
};

export const cleanEnv = (cwd: string): NodeJS.ProcessEnv => ({
  PATH: process.env.PATH ?? "/usr/bin:/bin",
  HOME: cwd,
  TMPDIR: cwd,
});

export const bashIn = (
  cwd: string,
  env: NodeJS.ProcessEnv = cleanEnv(cwd),
) =>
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
          env,
          signal,
          timeout: wait * 1000,
          maxBuffer: 16 * 1024 * 1024,
        });
        return [
          textPart(clipOutput(`${stdout}${stderr}`).trim() || "(no output)"),
        ];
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
        throw new Error(
          `${clipOutput(`${stdout}${stderr}`)}\n(${status})`.trim(),
        );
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
  messages: readonly AnyMessage[],
): AnyMessage[] =>
  messages.map((m) => {
    if (m.from !== "model") return m;
    const { details: _d, usage: _u, ...rest } = m;
    return {
      ...rest,
      content: m.content
        .filter((p) => !isThinking(p))
        .map((p) => {
          if (isToolCall(p) && "details" in p) {
            const { details: _td, ...partRest } = p as Record<string, unknown>;
            return partRest as Part;
          }
          return p;
        }),
    };
  });

export const checkToolPairs = (messages: readonly AnyMessage[]): boolean =>
  messages.every((msg, i) => {
    if (msg.from === "tool") {
      const prev = messages[i - 1];
      const ids = new Set(
        prev?.from === "model"
          ? prev.content.filter(isToolCall).map((c) => c.id)
          : [],
      );
      return msg.content.every((r) => ids.delete(r.id));
    }
    if (msg.from === "model" && i < messages.length - 1) {
      const callIds = msg.content.filter(isToolCall).map((c) => c.id);
      if (callIds.length === 0) return true;
      const next = messages[i + 1];
      if (next?.from !== "tool") return false;
      const answered = new Set(next.content.map((r) => r.id));
      return callIds.every((id) => answered.has(id));
    }
    return true;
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

export const isRevertable = (err: unknown): boolean =>
  isHttp400(err) ||
  err instanceof TypeError ||
  /^(anthropic|openai|gemini):/i.test(
    String((err as { message?: string } | null)?.message ?? ""),
  );

export const validateHistory = (
  messages: readonly AnyMessage[],
  check?: (messages: readonly AnyMessage[]) => void,
): readonly AnyMessage[] => {
  check?.(messages);
  if (!checkToolPairs(messages)) {
    throw new Error(
      "orphaned or duplicate tool_result, or unanswered tool_call",
    );
  }
  return messages;
};

export const parseHistory = (
  json: string,
  check?: (messages: readonly AnyMessage[]) => void,
): readonly AnyMessage[] => {
  const parsed: unknown = JSON.parse(json);
  if (!Array.isArray(parsed)) throw new Error("expected a JSON array");
  return validateHistory(parsed as AnyMessage[], check);
};

export const read = (
  file: string,
  check?: (messages: readonly AnyMessage[]) => void,
  required = false,
): readonly AnyMessage[] => {
  if (!required && !existsSync(file)) return [];
  return parseHistory(readFileSync(file, "utf8"), check);
};

export const write = (file: string, messages: readonly AnyMessage[]) => {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(stripForDisc(messages), null, 2));
  renameSync(tmp, file);
};

const revert = (
  file: string,
  before: readonly AnyMessage[],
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
  model: Provider<AnyMessage, Part>;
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
    ? (messages: readonly AnyMessage[]) =>
        validate({ system, messages, tools: specs })
    : undefined;

  write(file, [...read(file, check), user(textPart(prompt))]);

  let fallback:
    | { before: readonly AnyMessage[]; results: ToolResult[] }
    | undefined;

  for (;;) {
    let reply: readonly AnyMessage[];
    try {
      reply = await collect(
        model({ system, messages: read(file, check), tools: specs, signal }),
      );
      fallback = undefined;
    } catch (err) {
      if (fallback && isRevertable(err)) {
        revert(file, fallback.before, fallback.results, err);
        fallback = undefined;
        continue;
      }
      throw err;
    }

    const tail = reply.at(-1);
    const paused = tail?.from === "model" && tail.end === "pause";
    const truncated = tail?.from === "model" && tail.end === "length";
    const calls = pendingToolCalls(reply);
    if (calls.length === 0 && !paused && !truncated) {
      write(file, [...read(file, check), ...reply]);
      break;
    }

    checkBudget?.();

    if (paused || truncated) {
      const cut = truncated
        ? reply.flatMap((m) =>
            m.from === "model" ? m.content.filter(isToolCall) : [],
          )
        : [];
      const next: AnyMessage[] =
        cut.length > 0
          ? [
              ...read(file, check),
              ...reply,
              {
                from: "tool",
                content: cut.map((c) =>
                  toolFailure(
                    c,
                    new Error("turn reached max_tokens; command was not run"),
                  ),
                ),
              },
            ]
          : [...read(file, check), ...reply];
      write(file, next);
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
      const edited = read(file, check, true);
      const next: AnyMessage[] = [
        ...edited,
        ...reply,
        { from: "tool", content: results },
      ];
      validateHistory(next, check);
      fallback =
        JSON.stringify(edited) !== JSON.stringify(before)
          ? { before: [...before, ...reply], results }
          : undefined;
      write(file, next);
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
  const file = resolve("./session/transcript.json");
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
    model: meter.counting((req) =>
      claude({ ...(req as Omit<AnthropicRequest, "settings">), settings }),
    ),
    system: freehandSystem(file),
    specs,
    answer,
    file,
    prompt,
    validate: (req) =>
      params({ ...(req as Omit<AnthropicRequest, "settings">), settings }),
    checkBudget: () => {
      const { turn, dollars } = meter.stats();
      if (turn >= 30) throw new Error("maxTurns (30) reached");
      if (dollars >= 5) throw new Error("maxDollars ($5) reached");
    },
  });
  console.log(output);
  console.error(meter.line());
}
// #endregion main
