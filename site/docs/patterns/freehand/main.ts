// Chapter 7: Complete, standalone, copy-pasteable Freehand harness (`main.ts`).

// #region main
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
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
  type AnthropicSettings,
} from "@ai-patterns/provider-anthropic";
import {
  answerWith,
  runnersOf,
  specsOf,
  tool,
  type Answer,
} from "@ai-patterns/agent";
import { createMeter } from "./meter.ts";

export type Validate = (req: {
  system: readonly TextPart[];
  messages: readonly AnyMessage[];
  tools: readonly ToolSpec[];
}) => void;

export const freehandSystem = (
  file: string,
  cwd?: string,
): readonly TextPart[] => [
  textPart(`You work in a loop through one tool: bash(command, timeout_s?). A turn with no command ends the run and returns your final answer.${cwd ? ` Commands run in ${cwd}.` : ""}

Your conversation history is stored in ${file} and re-read before every turn; you may edit it with bash to compact or reorganize context. Invalid edits or edits the API rejects are automatically reverted and reported back to you.

Rules for editing ${file}:
- Never redirect directly into ${file} (> ${file}); write to a temp file and mv it into place, or use node/python3 to read then write.
- Keep the message shape: { from: "user" | "model" | "tool", content: [{ type: "text", text: "..." }, ...] }. To inspect an image (such as a screenshot), add a "user" message with { type: "file", mediaType: "image/png", data: "<base64>" }.
- Always remove a "model" message containing tool_call parts together with its following "tool" message (never leave one half behind).

After each command, a line beginning [harness] reports the turn, context size, cumulative tokens (and cached share), cost, and elapsed time.`),
];

export const MAX_OUTPUT_CHARS = 250_000;
const MAX_BUFFER_BYTES = 16 * 1024 * 1024;

export const clipOutput = (
  text: string,
  maxChars = MAX_OUTPUT_CHARS,
): string => {
  if (text.length <= maxChars) return text;
  const half = Math.floor(maxChars / 2);
  return `${text.slice(0, half)}\n... [truncated ${text.length - half * 2} chars] ...\n${text.slice(-half)}`;
};

export const cleanEnv = (
  home: string = homedir(),
  tmp: string = tmpdir(),
): NodeJS.ProcessEnv => ({
  PATH: process.env.PATH ?? "/usr/bin:/bin",
  HOME: home,
  TMPDIR: tmp,
});

const killProcessGroup = (pid: number | undefined, sig: NodeJS.Signals) => {
  if (!pid) return;
  try {
    process.kill(-pid, sig);
  } catch {
    try {
      process.kill(pid, sig);
    } catch {
      // Process already exited.
    }
  }
};

const runBash = (
  command: string,
  opts: {
    cwd: string;
    env: NodeJS.ProcessEnv;
    wait: number;
    signal?: AbortSignal;
  },
): Promise<string> =>
  new Promise((resolve, reject) => {
    if (opts.signal?.aborted) {
      reject(opts.signal.reason ?? new DOMException("Aborted", "AbortError"));
      return;
    }
    const child = spawn("bash", ["-c", command], {
      cwd: opts.cwd,
      env: opts.env,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let bytes = 0;
    const chunks: Buffer[] = [];
    let timedOut = false;
    let overflowed = false;
    let killEscalation: ReturnType<typeof setTimeout> | undefined;

    const terminate = () => {
      killProcessGroup(child.pid, "SIGTERM");
      killEscalation ??= setTimeout(
        () => killProcessGroup(child.pid, "SIGKILL"),
        1000,
      );
      killEscalation.unref();
    };

    const onChunk = (chunk: Buffer) => {
      if (overflowed) return;
      bytes += chunk.length;
      if (bytes > MAX_BUFFER_BYTES) {
        overflowed = true;
        terminate();
        return;
      }
      chunks.push(chunk);
    };
    child.stdout.on("data", onChunk);
    child.stderr.on("data", onChunk);

    const timer = setTimeout(() => {
      timedOut = true;
      terminate();
    }, opts.wait * 1000);
    const onAbort = () => terminate();
    opts.signal?.addEventListener("abort", onAbort, { once: true });

    const cleanup = () => {
      clearTimeout(timer);
      if (killEscalation) clearTimeout(killEscalation);
      opts.signal?.removeEventListener("abort", onAbort);
    };

    child.on("error", (err) => {
      cleanup();
      reject(err);
    });
    child.on("close", (code) => {
      cleanup();
      if (opts.signal?.aborted) {
        reject(opts.signal.reason ?? new DOMException("Aborted", "AbortError"));
        return;
      }
      const out = clipOutput(Buffer.concat(chunks).toString("utf8"));
      if (code === 0 && !timedOut && !overflowed) {
        resolve(out.trim() || "(no output)");
        return;
      }
      const status = timedOut
        ? `stopped after ${opts.wait}s`
        : overflowed
          ? "output exceeded 16 MiB"
          : `exit ${code ?? "unknown"}`;
      reject(new Error(`${out}\n(${status})`.trim()));
    });
  });

export const bashIn = (
  cwd: string,
  env: NodeJS.ProcessEnv = cleanEnv(),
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
      const out = await runBash(command, { cwd, env, wait, signal });
      return [textPart(out)];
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
  messages.flatMap((m): AnyMessage[] => {
    if (m.from !== "model") return [m];
    const { details: _d, usage: _u, ...rest } = m;
    const content = m.content
      .filter((p) => !isThinking(p))
      .map((p) => {
        if (isToolCall(p) && "details" in p) {
          const { details: _td, ...partRest } = p as Record<string, unknown>;
          return partRest as Part;
        }
        return p;
      });
    return content.length > 0 ? [{ ...rest, content }] : [];
  });

export const CONTINUE_PROMPT = "Continue.";

const keepSendable = (messages: readonly AnyMessage[]): AnyMessage[] =>
  messages.filter(
    (m) =>
      m.from !== "model" ||
      m.content.some((p) => p.type !== "reasoning" && p.type !== "tool_input"),
  );

export const finalAnswer = (history: readonly AnyMessage[]): string => {
  if (history.at(-1)?.from !== "model") return "";
  let start = history.length - 1;
  while (start > 0) {
    const prev = history[start - 1];
    const prior = history[start - 2];
    if (prev?.from === "model" && prev.end === "pause") {
      start--;
    } else if (
      prev?.from === "user" &&
      prev.content.length === 1 &&
      isText(prev.content[0]!) &&
      prev.content[0]!.text === CONTINUE_PROMPT &&
      prior?.from === "model" &&
      prior.end === "length"
    ) {
      start -= 2;
    } else {
      break;
    }
  }
  return history
    .slice(start)
    .flatMap((m) => (m.from === "model" ? m.content.filter(isText) : []))
    .map((p) => p.text)
    .join("");
};

export const isContextWindowExceeded = (
  msg: AnyMessage | undefined,
): boolean => {
  if (msg?.from !== "model" || msg.end !== "length") return false;
  const anthropic = msg.details?.anthropic as
    | { stop_reason?: string }
    | undefined;
  return anthropic?.stop_reason === "model_context_window_exceeded";
};

const callKey = (m: AnyMessage): string =>
  m.from === "model"
    ? m.content
        .filter(isToolCall)
        .map((c) => c.id)
        .join("\0")
    : "";

export const restoreThinking = (
  edited: readonly AnyMessage[],
  live: readonly AnyMessage[],
): readonly AnyMessage[] => {
  const byCall = new Map<string, readonly Part[]>();
  for (const m of live) {
    if (m.from !== "model") continue;
    const thinking = m.content.filter(
      (p) => p.type === "native" && isThinking(p),
    );
    const key = callKey(m);
    if (thinking.length > 0 && key) byCall.set(key, thinking);
  }
  if (byCall.size === 0) return edited;

  let lastUser = -1;
  for (let i = edited.length - 1; i >= 0; i--) {
    if (edited[i]!.from === "user") {
      lastUser = i;
      break;
    }
  }
  return edited.map((m, i) => {
    if (i <= lastUser || m.from !== "model" || m.content.some(isThinking)) {
      return m;
    }
    const thinking = byCall.get(callKey(m));
    return thinking ? { ...m, content: [...thinking, ...m.content] } : m;
  });
};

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
): AnyMessage[] => {
  const last = results.at(-1)!;
  const note = `\n[harness] edit to ${file} reverted: ${String((err as Error).message).slice(0, 300)}`;
  const annotated = [
    ...results.slice(0, -1),
    { ...last, content: [...last.content, textPart(note)] },
  ];
  const restored: AnyMessage[] = [...before, { from: "tool", content: annotated }];
  write(file, restored);
  return restored;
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

  let history: readonly AnyMessage[] = [
    ...read(file, check),
    user(textPart(prompt)),
  ];
  write(file, history);

  let fallback:
    | { before: readonly AnyMessage[]; results: ToolResult[] }
    | undefined;

  for (;;) {
    let reply: readonly AnyMessage[];
    try {
      reply = await collect(
        model({ system, messages: history, tools: specs, signal }),
      );
      fallback = undefined;
    } catch (err) {
      if (fallback && isRevertable(err)) {
        history = revert(file, fallback.before, fallback.results, err);
        fallback = undefined;
        continue;
      }
      throw err;
    }

    const tail = reply.at(-1);
    if (isContextWindowExceeded(tail)) {
      history = [...history, ...reply];
      write(file, history);
      throw new Error("model context window exceeded");
    }
    const paused = tail?.from === "model" && tail.end === "pause";
    const truncated = tail?.from === "model" && tail.end === "length";
    const calls = pendingToolCalls(reply);
    if (calls.length === 0 && !paused && !truncated) {
      history = [...history, ...reply];
      write(file, history);
      break;
    }

    checkBudget?.();

    if (paused || truncated) {
      const cut = truncated
        ? reply.flatMap((m) =>
            m.from === "model" ? m.content.filter(isToolCall) : [],
          )
        : [];
      history =
        cut.length > 0
          ? [
              ...history,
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
          : truncated
            ? [
                ...history,
                ...keepSendable(reply),
                user(textPart(CONTINUE_PROMPT)),
              ]
            : [...history, ...keepSendable(reply)];
      write(file, history);
      continue;
    }

    const beforeDisk = read(file, check);
    const beforeLive = history;

    const results: ToolResult[] = [];
    for (const call of calls) {
      results.push(
        (await answer(call, signal)) ??
          toolFailure(call, new Error(`unknown tool: ${call.name}`)),
      );
    }

    try {
      const edited = read(file, check, true);
      const changed = JSON.stringify(edited) !== JSON.stringify(beforeDisk);
      const next: AnyMessage[] = [
        ...(changed ? restoreThinking(edited, beforeLive) : beforeLive),
        ...reply,
        { from: "tool", content: results },
      ];
      if (changed) validateHistory(next, check);
      fallback = changed
        ? { before: [...beforeLive, ...reply], results }
        : undefined;
      history = next;
      write(file, history);
    } catch (err) {
      fallback = undefined;
      history = revert(file, [...beforeLive, ...reply], results, err);
    }
  }

  return finalAnswer(history);
}

if (import.meta.main) {
  const cwd = process.cwd();
  const file = resolve(
    process.env.FREEHAND_TRANSCRIPT ||
      `./session/${new Date().toISOString().replaceAll(":", "-")}-${randomUUID().slice(0, 8)}.json`,
  );
  const claude = anthropic(new Anthropic());
  const settings: AnthropicSettings = {
    model: "claude-opus-5-5",
    max_tokens: 64000,
    cache_control: { type: "ephemeral" },
  };
  const meter = createMeter({ input: 4, cached: 0.2, caching: 5, output: 20 });
  const tools = [meter.wrap(bashIn(cwd))];
  const specs = specsOf(tools);
  const answer = answerWith(specs, runnersOf(tools));
  const prompt =
    process.argv.slice(2).join(" ") || "What Node version is installed here?";

  const output = await run({
    model: meter.counting((req) =>
      claude({ ...(req as Omit<AnthropicRequest, "settings">), settings }),
    ),
    system: freehandSystem(file, cwd),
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
  console.error(`[harness] transcript: ${file}`);
  console.error(meter.line());
}
// #endregion main
