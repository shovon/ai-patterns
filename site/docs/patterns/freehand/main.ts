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
  isNative,
  isReasoning,
  isToolCall,
  parseMessages,
  text,
  textPart,
  toolFailure,
  user,
  type AnyMessage,
  type Output,
  type Part,
  type Provider,
  type Takes,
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
  agentWith,
  attachTurn,
  sequential,
  tool,
  type Answer,
  type Execute,
  type Session,
  type ToolContext,
} from "@ai-patterns/agent-loop";
import { capped, createMeter } from "./meter.ts";

export type Validate = (req: {
  system: readonly TextPart[];
  messages: readonly AnyMessage[];
  tools: readonly ToolSpec[];
}) => void;

export type AnyTool = {
  spec: ToolSpec;
  run: (input: never, context?: ToolContext) => Promise<Output>;
};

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

After each turn, a line beginning [harness] reports the turn, context size, cumulative tokens (and cached share), cost, and elapsed time.`),
];

export const MAX_OUTPUT_CHARS = 250_000;
const MAX_BUFFER_BYTES = 16 * 1024 * 1024;

export const clipOutput = (
  out: string,
  maxChars = MAX_OUTPUT_CHARS,
): string => {
  if (out.length <= maxChars) return out;
  const half = Math.floor(maxChars / 2);
  return `${out.slice(0, half)}\n... [truncated ${out.length - half * 2} chars] ...\n${out.slice(-half)}`;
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

export type ShellExecutor = (
  command: string,
  opts: { timeoutSec: number; signal?: AbortSignal },
) => Promise<string>;

export const localExec =
  (cwd: string, env: NodeJS.ProcessEnv = cleanEnv()): ShellExecutor =>
  (command, { timeoutSec, signal }) =>
    new Promise((resolveExec, reject) => {
      if (signal?.aborted) {
        reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
        return;
      }
      const child = spawn("bash", ["-c", command], {
        cwd,
        env,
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
      }, timeoutSec * 1000);
      const onAbort = () => terminate();
      signal?.addEventListener("abort", onAbort, { once: true });

      const cleanup = () => {
        clearTimeout(timer);
        if (killEscalation) clearTimeout(killEscalation);
        signal?.removeEventListener("abort", onAbort);
      };

      child.on("error", (err) => {
        cleanup();
        reject(err);
      });
      child.on("close", (code) => {
        cleanup();
        if (signal?.aborted) {
          reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
          return;
        }
        const out = clipOutput(Buffer.concat(chunks).toString("utf8"));
        if (code === 0 && !timedOut && !overflowed) {
          resolveExec(out.trim() || "(no output)");
          return;
        }
        const status = timedOut
          ? `stopped after ${timeoutSec}s`
          : overflowed
            ? "output exceeded 16 MiB"
            : `exit ${code ?? "unknown"}`;
        reject(new Error(`${out}\n(${status})`.trim()));
      });
    });

export const bashWith = (exec: ShellExecutor) =>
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
    async ({ command, timeout_s = 120 }, { signal }) => {
      const timeoutSec = Math.min(86_400, Math.max(1, timeout_s));
      const out = await exec(command, { timeoutSec, signal });
      return [textPart(out)];
    },
  );

export const bashIn = (cwd: string, env: NodeJS.ProcessEnv = cleanEnv()) =>
  bashWith(localExec(cwd, env));

export const stripForDisc = (
  messages: readonly AnyMessage[],
): AnyMessage[] =>
  messages.flatMap((m): AnyMessage[] => {
    if (m.from !== "model") return [m];
    const { details: _d, usage: _u, ...rest } = m;
    const content = m.content
      .filter((p) => !isReasoning(p) && !isNative(p))
      .map((p) => {
        if (isToolCall(p) && "details" in p) {
          const { details: _td, ...partRest } = p as Record<string, unknown>;
          return partRest as Part;
        }
        return p;
      });
    return content.length > 0 ? [{ ...rest, content }] : [];
  });

const callKey = (m: AnyMessage): string =>
  m.from === "model"
    ? m.content
        .filter(isToolCall)
        .map((c) => c.id)
        .join("\0")
    : "";

export const restoreNative = (
  edited: readonly AnyMessage[],
  live: readonly AnyMessage[],
): readonly AnyMessage[] => {
  const byCall = new Map<string, AnyMessage>();
  for (const m of live) {
    if (m.from !== "model" || !m.content.some(isNative)) continue;
    const key = callKey(m);
    if (key) byCall.set(key, m);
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
    if (i <= lastUser || m.from !== "model" || m.content.some(isNative)) {
      return m;
    }
    const orig = byCall.get(callKey(m));
    if (!orig) return m;
    if (JSON.stringify(stripForDisc([orig])) === JSON.stringify([m])) {
      return orig;
    }
    const natives = orig.content.filter(isNative);
    return { ...m, content: [...natives, ...m.content] };
  });
};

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
  messages: unknown,
  check?: (messages: readonly AnyMessage[]) => void,
): readonly AnyMessage[] => {
  const valid = parseMessages(messages);
  check?.(valid);
  return valid;
};

export const parseHistory = (
  json: string,
  check?: (messages: readonly AnyMessage[]) => void,
): readonly AnyMessage[] => validateHistory(JSON.parse(json), check);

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

export const withFooter = (
  results: readonly ToolResult[],
  line: string,
): ToolResult[] => {
  if (results.length === 0) return [];
  const last = results.at(-1)!;
  return [
    ...results.slice(0, -1),
    { ...last, content: [...last.content, textPart(`\n${line}`)] },
  ];
};

export const appendRevertNotice = (
  messages: readonly AnyMessage[],
  file: string,
  err: unknown,
): AnyMessage[] => {
  const last = messages.at(-1);
  if (last?.from !== "tool" || last.content.length === 0) return [...messages];
  const note = `[harness] edit to ${file} reverted: ${String((err as Error).message).slice(0, 300)}`;
  return [
    ...messages.slice(0, -1),
    { ...last, content: withFooter(last.content, note) },
  ];
};

export const withRollback =
  <R extends { messages: readonly AnyMessage[] }, Out extends Part>(
    model: Takes<R, Out>,
    onAccept: () => void,
    onReject: (err: unknown) => readonly AnyMessage[] | undefined,
  ): Takes<R, Out> =>
  async function* (request) {
    let accepted = false;
    try {
      for await (const chunk of model(request)) {
        if (!accepted) {
          accepted = true;
          onAccept();
        }
        yield chunk;
      }
    } catch (err) {
      if (accepted) throw err;
      const recovered = onReject(err);
      if (!recovered) throw err;
      yield* model({ ...request, messages: recovered });
    }
  };

export const strictSequential = (answer: Answer): Execute =>
  sequential(async (call, signal) =>
    (await answer(call, signal)) ??
    toolFailure(call, new Error(`unknown tool: ${call.name}`)),
  );

export type FreehandSessionOptions = {
  file: string;
  check?: (messages: readonly AnyMessage[]) => void;
  policy?: (
    before: readonly AnyMessage[],
    after: readonly AnyMessage[],
  ) => void;
  footer?: () => string;
};

export type FreehandSession = Session & {
  accept: () => void;
  rollback: (err: unknown) => readonly AnyMessage[] | undefined;
};

export function freehandSession({
  file,
  check,
  policy,
  footer,
}: FreehandSessionOptions): FreehandSession {
  let live: readonly AnyMessage[] = read(file, check);
  let disk: readonly AnyMessage[] = stripForDisc(live);
  let fallback: readonly AnyMessage[] | undefined;

  const project = (next: readonly AnyMessage[]) => {
    live = next;
    disk = stripForDisc(next);
    write(file, disk);
  };

  return {
    messages: () => live,

    set(next) {
      fallback = undefined;
      project(next);
    },

    commitTurn(reply, results) {
      const beforeDisk = disk;
      const beforeLive = live;
      const committed = footer ? withFooter(results, footer()) : results;

      try {
        const edited = read(file, check, true);
        const changed = JSON.stringify(edited) !== JSON.stringify(beforeDisk);
        if (changed) policy?.(beforeDisk, edited);

        const base = changed ? restoreNative(edited, beforeLive) : beforeLive;
        const next = attachTurn(base, reply, committed);
        if (changed) validateHistory(next, check);

        fallback = changed ? attachTurn(beforeLive, reply, committed) : undefined;
        project(next);
      } catch (err) {
        fallback = undefined;
        project(
          appendRevertNotice(
            attachTurn(beforeLive, reply, committed),
            file,
            err,
          ),
        );
      }
    },

    accept() {
      fallback = undefined;
    },

    rollback(err) {
      if (!fallback) return undefined;
      const restored = appendRevertNotice(fallback, file, err);
      fallback = undefined;
      project(restored);
      return live;
    },
  };
}

export type FreehandOptions = {
  model: Provider<AnyMessage, Part>;
  tools: readonly AnyTool[];
  file: string;
  check?: (messages: readonly AnyMessage[]) => void;
  policy?: FreehandSessionOptions["policy"];
  meter?: ReturnType<typeof createMeter>;
  checkBudget?: () => void;
};

/** Composes Freehand as a standard streaming `Provider` + `FreehandSession`. */
export function freehandWith({
  model,
  tools,
  file,
  check,
  policy,
  meter,
  checkBudget,
}: FreehandOptions) {
  const session = freehandSession({
    file,
    check,
    policy,
    footer: meter ? meter.line : undefined,
  });
  const counted = meter ? meter.counting(model) : model;
  const backed = withRollback(
    counted,
    session.accept,
    (err) => (isRevertable(err) ? session.rollback(err) : undefined),
  );
  const loop = agentWith(backed, tools, session, strictSequential);
  const agent = checkBudget ? capped(loop, checkBudget) : loop;
  return { agent, session };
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
  const tools = [bashIn(cwd)];
  const specs = tools.map((t) => t.spec);
  const system = freehandSystem(file, cwd);
  const prompt =
    process.argv.slice(2).join(" ") || "What Node version is installed here?";

  const { agent, session } = freehandWith({
    model: (req) =>
      claude({ ...(req as Omit<AnthropicRequest, "settings">), settings }),
    tools,
    file,
    check: (messages) =>
      params({
        system,
        messages: messages as AnthropicRequest["messages"],
        tools: specs,
        settings,
      }),
    meter,
    checkBudget: () => {
      const { turn, dollars } = meter.stats();
      if (turn >= 30) throw new Error("maxTurns (30) reached");
      if (dollars >= 5) throw new Error("maxDollars ($5) reached");
    },
  });

  const history = [...(await session.messages()), user(textPart(prompt))];
  const output = await text(agent({ system, messages: history }));
  console.log(output);
  console.error(`[harness] transcript: ${file}`);
  console.error(meter.line());
}
// #endregion main
