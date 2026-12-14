import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import OpenAI from "openai";
import {
  isEnd,
  isNative,
  isReasoning,
  isText,
  isToolCall,
  parseMessages,
  textPart,
  toolFailure,
  user,
  type AnyMessage,
  type End,
  type Part,
  type Provider,
  type Request,
  type Takes,
  type ToolResult,
} from "@ai-patterns/conversation";
import {
  agentWith,
  attachTurn,
  sequential,
  tool,
  type Answer,
  type Execute,
  type Session,
} from "@ai-patterns/agent-loop";
import { anthropic } from "@ai-patterns/provider-anthropic";
import { named as chatNamed } from "@ai-patterns/provider-chat-completions";
import { openai } from "@ai-patterns/provider-openai";
import {
  computeTurnDollars,
  emptyEdits,
  emptyTokens,
  formatMeter,
  type EditStats,
  type TurnRecord,
} from "../metrics.ts";
import { buildFreehandPrompt } from "../prompt.ts";
import { createWireLogger } from "../wire-logger.ts";
import type { HarnessRunInput, HarnessRunOutput } from "./types.ts";

type BoundProvider = Provider<AnyMessage, Part>;

const stripForDisc = (messages: readonly AnyMessage[]): AnyMessage[] =>
  messages.flatMap((m): AnyMessage[] => {
    if (m.from !== "model") return [m];
    const content = m.content
      .filter((p) => !isReasoning(p) && !isNative(p))
      .map((p): Part => {
        if (!isToolCall(p)) return p;
        const { details: _td, ...rest } = p;
        return rest;
      });
    if (content.length === 0) return [];
    return [{ from: "model", content, end: m.end }];
  });

const callKey = (m: AnyMessage): string =>
  m.from === "model"
    ? m.content
        .filter(isToolCall)
        .map((c) => c.id)
        .join(",")
    : "";

const restoreNative = (
  edited: readonly AnyMessage[],
  live: readonly AnyMessage[],
): AnyMessage[] => {
  const afterUser = live.findLastIndex((m) => m.from === "user");
  const liveByCalls = new Map<string, Extract<AnyMessage, { from: "model" }>>();
  for (const m of live.slice(afterUser + 1)) {
    const key = callKey(m);
    if (
      m.from === "model" &&
      key &&
      m.content.some((p) => isNative(p) || (isToolCall(p) && p.details !== undefined))
    ) {
      liveByCalls.set(key, m);
    }
  }
  if (liveByCalls.size === 0) return [...edited];

  const editedAfterUser = edited.findLastIndex((m) => m.from === "user");
  return edited.map((m, i): AnyMessage => {
    if (i <= editedAfterUser || m.from !== "model") return m;
    const orig = liveByCalls.get(callKey(m));
    if (!orig) return m;
    const strippedOrig = stripForDisc([orig])[0];
    if (strippedOrig && JSON.stringify(strippedOrig.content) === JSON.stringify(m.content)) {
      return orig;
    }
    const native = orig.content.filter(isNative);
    const detailsByCallId = new Map(
      orig.content
        .filter(isToolCall)
        .filter((c) => c.details !== undefined)
        .map((c) => [c.id, c.details]),
    );
    const restoredContent = m.content
      .filter((p) => !isNative(p))
      .map((p): Part => {
        if (!isToolCall(p)) return p;
        const details = detailsByCallId.get(p.id);
        return details !== undefined ? { ...p, details } : p;
      });
    return {
      ...m,
      content: [...native, ...restoredContent],
    };
  });
};

const writeAtomic = (file: string, messages: readonly AnyMessage[]): void => {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(stripForDisc(messages), null, 2));
  renameSync(tmp, file);
};

const withFooter = (results: readonly ToolResult[], line: string): ToolResult[] => {
  if (results.length === 0) return [];
  const last = results.at(-1)!;
  return [...results.slice(0, -1), { ...last, content: [...last.content, textPart(`\n${line}`)] }];
};

const appendRevertNotice = (
  messages: readonly AnyMessage[],
  transcriptAgent: string,
  err: unknown,
): AnyMessage[] => {
  const last = messages.at(-1);
  if (last?.from !== "tool" || last.content.length === 0) return [...messages];
  const note = `[harness] your edit to ${transcriptAgent} was reverted: ${String((err as Error).message).slice(0, 350)}`;
  return [...messages.slice(0, -1), { ...last, content: withFooter(last.content, note) }];
};

const isHttp400 = (err: unknown): boolean => {
  const e = err as { status?: number; statusCode?: number; message?: string };
  const msg = String(e?.message ?? "");
  if (/prohibited.?content/i.test(msg)) return false;
  if (e?.status === 400 || e?.statusCode === 400) return true;
  return /\b400\b|invalid_request_error|INVALID_ARGUMENT/i.test(msg);
};

const isRevertable = (err: unknown): boolean => {
  const msg = String((err as { message?: string } | null)?.message ?? "");
  if (/prohibited.?content/i.test(msg)) return false;
  return (
    isHttp400(err) ||
    err instanceof TypeError ||
    /^(anthropic|openai|gemini):/i.test(msg)
  );
};

const retryEmpty =
  <R, Out extends Part>(
    model: Takes<R, Out>,
    maxRetries = 2,
  ): Takes<R, Out> =>
  async function* (request) {
    for (let attempt = 0; ; attempt++) {
      const buffered: (Out | End)[] = [];
      let hasContent = false;
      let keepEmpty = false;
      for await (const chunk of model(request)) {
        if (
          (isText(chunk) && chunk.text.trim() !== "") ||
          isToolCall(chunk)
        ) {
          hasContent = true;
        }
        if (
          isEnd(chunk) &&
          (chunk.reason === "pause" || chunk.reason === "length")
        ) {
          keepEmpty = true;
        }
        if (hasContent) {
          if (buffered.length > 0) {
            yield* buffered;
            buffered.length = 0;
          }
          yield chunk;
        } else {
          buffered.push(chunk);
        }
      }
      if (hasContent || keepEmpty || attempt >= maxRetries) {
        yield* buffered;
        return;
      }
    }
  };

const withRollback =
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

const capped =
  <R, Out extends Part>(
    provider: Takes<R, Out>,
    checkBudget: () => void,
  ): Takes<R, Out> =>
  async function* (request) {
    let hasCalls = false;
    for await (const chunk of provider(request)) {
      if (isToolCall(chunk)) hasCalls = true;
      yield chunk;
      if (isEnd(chunk)) {
        const more = hasCalls || chunk.reason === "pause";
        hasCalls = false;
        if (more) checkBudget();
      }
    }
  };

const strictSequential = (answer: Answer): Execute =>
  sequential(async (call, signal) =>
    (await answer(call, signal)) ??
    toolFailure(call, new Error(`unknown tool: ${call.name}`)),
  );

function makeBoundProvider(
  input: HarnessRunInput,
  wireFetch: typeof globalThis.fetch,
): BoundProvider {
  const { provider, model } = input.model;
  if (provider === "anthropic") {
    const client = new Anthropic({ fetch: wireFetch });
    const raw = anthropic(client as never);
    const settings = {
      model,
      max_tokens: 32768,
      thinking: { type: "adaptive" as const },
      output_config: { effort: "high" as const },
      cache_control: { type: "ephemeral" as const },
    };
    return (req: Request<AnyMessage>) => raw({ ...req, settings } as never) as AsyncIterable<Part | End>;
  }
  if (provider === "openai") {
    const client = new OpenAI({ fetch: wireFetch });
    const raw = openai(client as never);
    const settings = {
      model,
      store: false,
      reasoning: { effort: "high" as const },
      max_output_tokens: 32768,
    };
    return (req: Request<AnyMessage>) => raw({ ...req, settings } as never) as AsyncIterable<Part | End>;
  }
  // Gemini via Google's OpenAI-compatible Chat Completions endpoint (preserves
  // `extra_content.google.thought_signature` via `details.gemini.unread` and avoids
  // AI Studio `/v1beta/interactions` false-positive `prohibited_content` blocks).
  const apiKey = process.env.GEMINI_API_KEY ?? process.env.GOOGLE_API_KEY;
  if (!apiKey) {
    throw new Error("Missing GEMINI_API_KEY (or GOOGLE_API_KEY) for Gemini");
  }
  const client = new OpenAI({
    baseURL: "https://generativelanguage.googleapis.com/v1beta/openai/",
    apiKey,
    fetch: wireFetch,
  });
  const raw = chatNamed("gemini").provider(client as never);
  const settings = {
    model,
    max_completion_tokens: 16384,
    reasoning_effort: "high" as const,
    stream_options: { include_usage: true },
  };
  return (req: Request<AnyMessage>) => raw({ ...req, settings } as never) as AsyncIterable<Part | End>;
}

function freehandSession(opts: {
  file: string;
  transcriptAgent: string;
  footer: () => string;
  edits: EditStats;
}): Session & {
  accept: () => void;
  rollback: (err: unknown) => readonly AnyMessage[] | undefined;
} {
  let live: readonly AnyMessage[] = existsSync(opts.file)
    ? parseMessages(JSON.parse(readFileSync(opts.file, "utf8")))
    : [];
  let disk: readonly AnyMessage[] = stripForDisc(live);
  let fallback: readonly AnyMessage[] | undefined;

  const project = (next: readonly AnyMessage[]) => {
    live = next;
    disk = stripForDisc(next);
    writeAtomic(opts.file, disk);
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
      const committed = withFooter(results, opts.footer());

      let parsed: unknown;
      try {
        parsed = JSON.parse(readFileSync(opts.file, "utf8"));
        if (!Array.isArray(parsed)) {
          throw new Error("transcript.json must be a JSON array of messages");
        }
      } catch (err) {
        opts.edits.attempts++;
        opts.edits.parseReverts++;
        fallback = undefined;
        project(appendRevertNotice(attachTurn(beforeLive, reply, committed), opts.transcriptAgent, err));
        return;
      }

      const changed = JSON.stringify(parsed) !== JSON.stringify(beforeDisk);
      if (!changed) {
        fallback = undefined;
        project(attachTurn(beforeLive, reply, committed));
        return;
      }

      opts.edits.attempts++;
      try {
        const edited = parseMessages(parsed);
        const base = restoreNative(edited, beforeLive);
        const next = attachTurn(base, reply, committed);
        parseMessages(next);
        fallback = attachTurn(beforeLive, reply, committed);
        project(next);
      } catch (err) {
        opts.edits.schemaReverts++;
        fallback = undefined;
        project(appendRevertNotice(attachTurn(beforeLive, reply, committed), opts.transcriptAgent, err));
      }
    },

    accept() {
      if (fallback) {
        opts.edits.adopted++;
        fallback = undefined;
      }
    },

    rollback(err) {
      if (!fallback) return undefined;
      const restored = appendRevertNotice(fallback, opts.transcriptAgent, err);
      fallback = undefined;
      project(restored);
      return live;
    },
  };
}

export async function runAiPatternsSessionHarness(input: HarnessRunInput): Promise<HarnessRunOutput> {
  const startedAt = Date.now();
  const wire = createWireLogger(input.wireDir);

  const transcriptHost = join(input.executor.sessionDirHost, "transcript.json");
  const transcriptAgent = `${input.executor.sessionDirAgent}/transcript.json`;

  const tokens = emptyTokens();
  const edits = emptyEdits();
  const turnLog: TurnRecord[] = [];
  let turns = 0;
  let totalToolCalls = 0;
  let peakContextTokens = 0;
  let dollars = 0;
  let lastContextTokens = 0;
  let turnStart = Date.now();

  const meterLine = () =>
    formatMeter({
      turn: turns,
      contextTokens: lastContextTokens,
      tokens,
      dollars,
      startedAt,
    });

  // Inner Provider decorator: folds token usage & turn metrics on every accepted End chunk.
  const counting =
    <R, Out extends Part>(model: Takes<R, Out>): Takes<R, Out> =>
    async function* (request) {
      let turnToolCalls = 0;
      for await (const chunk of model(request)) {
        if (isToolCall(chunk)) turnToolCalls++;
        if (isEnd(chunk)) {
          const u = chunk.usage;
          const cacheRead = u?.cacheRead ?? 0;
          const cacheWrite = u?.cacheWrite ?? 0;
          const rawInput = u?.input ?? 0;
          const inputUncached = Math.max(0, rawInput - cacheRead - cacheWrite);
          const contextTokens = inputUncached + cacheRead + cacheWrite;
          const outputTokens = u?.output ?? 0;
          const reasoningTokens = u?.reasoning ?? 0;
          const turnUsd = computeTurnDollars(input.model.price, {
            inputUncached,
            cacheRead,
            cacheWrite,
            output: outputTokens,
          });

          turns++;
          lastContextTokens = contextTokens;
          if (contextTokens > peakContextTokens) peakContextTokens = contextTokens;
          tokens.inputUncached += inputUncached;
          tokens.cacheRead += cacheRead;
          tokens.cacheWrite += cacheWrite;
          tokens.inputTotal += contextTokens;
          tokens.output += outputTokens;
          tokens.reasoning += reasoningTokens;
          dollars += turnUsd;

          turnLog.push({
            turn: turns,
            contextTokens,
            inputUncached,
            cacheRead,
            cacheWrite,
            output: outputTokens,
            reasoning: reasoningTokens,
            dollars: turnUsd,
            durationMs: Date.now() - turnStart,
            toolCalls: turnToolCalls,
            finishReason: chunk.reason,
          });
          turnStart = Date.now();
          turnToolCalls = 0;
        }
        yield chunk;
      }
    };

  const bash = tool(
    {
      name: "bash",
      description: "Run a command in the shell.",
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
      totalToolCalls++;
      if (input.verbose) {
        console.error(`[ai-patterns-session] $ ${command.slice(0, 140)}`);
      }
      const res = await input.executor.execBash(command, timeout_s, signal);
      return [textPart(res.output)];
    },
  );

  const systemPrompt = buildFreehandPrompt({
    workDir: input.executor.workDir,
    transcriptPath: transcriptAgent,
    isDesktop: input.isDesktop,
    imageHint: `{"type":"file","mediaType":"image/png","data":"<base64>"} inside a "from":"user" message's content array`,
  });

  const checkBudget = () => {
    if (turns >= input.maxTurns) throw new Error(`maxTurns (${input.maxTurns}) reached`);
    if (dollars >= input.maxDollars) throw new Error(`maxDollars ($${input.maxDollars}) reached`);
  };

  // Composition root matching the Freehand tutorial (main.ts)
  const model = makeBoundProvider(input, wire.fetch);
  const session = freehandSession({ file: transcriptHost, transcriptAgent, footer: meterLine, edits });
  const counted = counting(model);
  const retried = retryEmpty(counted);
  const backed = withRollback(retried, session.accept, (err) => {
    if (!isRevertable(err)) return undefined;
    const recovered = session.rollback(err);
    if (!recovered) return undefined;
    if (isHttp400(err)) edits.api400Reverts++;
    else edits.schemaReverts++;
    return recovered;
  });
  const loop = agentWith(backed, [bash], session, strictSequential);
  const agent = capped(loop, checkBudget);

  let answer = "";
  let turnHasCalls = false;
  let runError: string | undefined;

  try {
    for await (const chunk of agent({
      system: [textPart(systemPrompt)],
      messages: [...(await session.messages()), user(textPart(input.taskPrompt))],
    })) {
      if (isToolCall(chunk)) turnHasCalls = true;
      if (isText(chunk)) answer += chunk.text;
      if (isEnd(chunk)) {
        if (turnHasCalls) answer = "";
        turnHasCalls = false;
      }
    }
  } catch (err) {
    runError = String((err as Error)?.message ?? err);
  }

  return {
    harness: "ai-patterns-session",
    turns,
    toolCalls: totalToolCalls,
    tokens,
    peakContextTokens,
    dollars,
    durationMs: Date.now() - startedAt,
    edits,
    httpRequests: wire.stats.requests,
    http4xxErrors: wire.stats.http4xx,
    finalAnswer: answer.trim(),
    error: runError,
    turnLog,
  };
}
