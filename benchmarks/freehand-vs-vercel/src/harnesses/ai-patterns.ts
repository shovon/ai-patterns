import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { GoogleGenAI } from "@google/genai";
import OpenAI from "openai";
import {
  append,
  isEnd,
  isText,
  pendingToolCalls,
  textPart,
  user,
  type AnyMessage,
  type End,
  type Part,
  type Provider,
  type Request,
} from "@ai-patterns/conversation";
import { agentLoop, tool } from "@ai-patterns/agent-loop";
import { anthropic } from "@ai-patterns/provider-anthropic";
import { gemini } from "@ai-patterns/provider-gemini";
import { openai } from "@ai-patterns/provider-openai";
import {
  computeTurnDollars,
  emptyEdits,
  emptyTokens,
  formatMeter,
  type TurnRecord,
} from "../metrics.ts";
import { buildFreehandPrompt } from "../prompt.ts";
import { createWireLogger } from "../wire-logger.ts";
import type { HarnessRunInput, HarnessRunOutput } from "./types.ts";

const isThinkingPart = (part: Part): boolean => {
  if (part.type === "reasoning") return true;
  if (part.type === "native") {
    const val = (part as { value?: { type?: string } }).value;
    const t = String(val?.type ?? "");
    return t.endsWith("thinking") || t === "reasoning" || t === "thought";
  }
  return false;
};

const stripForDisc = (messages: readonly AnyMessage[]): AnyMessage[] =>
  messages.map((m) => {
    if (m.from !== "model") return m;
    // Strip thinking parts (Anthropic reasoning_extraction) and bulky raw vendor `details`/`usage`
    // metadata so transcript.json stays compact and easy for the model to inspect and edit.
    const { details: _d, usage: _u, ...rest } = m;
    return {
      ...rest,
      content: m.content
        .filter((p) => !isThinkingPart(p))
        .map((p) => {
          if (p.type === "tool_call" && "details" in p) {
            const { details: _td, ...partRest } = p as Record<string, unknown>;
            return partRest as Part;
          }
          return p;
        }),
    };
  });

const appendNoticeToLastTool = (messages: readonly AnyMessage[], line: string): AnyMessage[] => {
  const last = messages.at(-1);
  if (last?.from !== "tool") return [...messages];
  const results = last.content.map((res, idx) =>
    idx < last.content.length - 1 ? res : { ...res, content: [...res.content, textPart(line)] },
  );
  return [...messages.slice(0, -1), { ...last, content: results }];
};

type BoundProvider = Provider<AnyMessage, Part>;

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
  // Gemini Interactions API (uses globalThis.fetch internally; patched around the run)
  const apiKey = process.env.GEMINI_API_KEY ?? process.env.GOOGLE_API_KEY;
  const client = apiKey
    ? new GoogleGenAI({ vertexai: false, apiKey })
    : new GoogleGenAI({
        vertexai: true,
        project: process.env.GOOGLE_CLOUD_PROJECT,
        location: process.env.GOOGLE_CLOUD_LOCATION ?? "global",
      });
  const raw = gemini(client as never);
  const settings = {
    model,
    store: false,
    generation_config: {
      max_output_tokens: 16384,
    },
  };
  return (req: Request<AnyMessage>) => raw({ ...req, settings } as never) as AsyncIterable<Part | End>;
}

function isHttp400(err: unknown): boolean {
  const e = err as { status?: number; statusCode?: number; message?: string };
  if (e?.status === 400 || e?.statusCode === 400) return true;
  const msg = String(e?.message ?? "");
  return /\b400\b|invalid_request_error|INVALID_ARGUMENT/i.test(msg);
}

export async function runAiPatternsHarness(input: HarnessRunInput): Promise<HarnessRunOutput> {
  const startedAt = Date.now();
  const wire = createWireLogger(input.wireDir);
  const originalFetch = globalThis.fetch;
  // For Gemini SDK which reads globalThis.fetch internally, patch globally for this run.
  if (input.model.provider === "gemini") {
    globalThis.fetch = wire.fetch;
  }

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

  let active: AnyMessage[] = [];
  let before: AnyMessage[] | undefined;
  let written = "";

  const save = () => {
    const completed = pendingToolCalls(active).length > 0 ? active.slice(0, -1) : active;
    written = JSON.stringify(stripForDisc(completed), null, 2);
    writeFileSync(transcriptHost, written);
  };

  const adopt = (): string => {
    try {
      const now = readFileSync(transcriptHost, "utf8");
      if (now === written) return "";
      edits.attempts++;
      const parsed: unknown = JSON.parse(now);
      if (!Array.isArray(parsed)) {
        throw new Error("transcript.json must be a JSON array of messages");
      }
      before ??= active;
      // Preserve the in-flight model(tool_call) turn that was intentionally omitted from
      // transcript.json while bash ran, so appending a user/screenshot message never splits
      // tool_call from its upcoming tool_result.
      const inFlight = pendingToolCalls(active).length > 0 ? active.at(-1) : undefined;
      active = inFlight ? [...(parsed as AnyMessage[]), inFlight] : (parsed as AnyMessage[]);
      written = now;
      return "";
    } catch (err) {
      edits.parseReverts++;
      save();
      return `[harness] your edit to ${transcriptAgent} was reverted: ${(err as Error).message}\n`;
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
        console.error(`[ai-patterns] $ ${command.slice(0, 140)}`);
      }
      const res = await input.executor.execBash(command, timeout_s, signal);
      const notice = adopt();
      const meter = formatMeter({
        turn: turns,
        contextTokens: lastContextTokens,
        tokens,
        dollars,
        startedAt,
      });
      return [textPart(`${res.output}\n${notice}${meter}`)];
    },
  );

  const baseProvider = makeBoundProvider(input, wire.fetch);

  // Provider wrapper: sends `active` (the harness's editable history) on every hit,
  // and reverts cleanly on HTTP 400 if an edit to transcript.json was rejected by the API.
  const hit: BoundProvider = async function* (request) {
    try {
      let accepted = false;
      for await (const chunk of baseProvider({ ...request, messages: active })) {
        if (!accepted && before) {
          edits.adopted++;
          before = undefined;
        }
        accepted = true;
        yield chunk;
      }
    } catch (err) {
      if (!before) throw err;
      const is400 = isHttp400(err);
      const isProviderValidation =
        err instanceof TypeError ||
        /^(anthropic|openai|gemini):/i.test(String((err as Error)?.message ?? ""));
      if (!is400 && !isProviderValidation) throw err;
      if (is400) edits.api400Reverts++;
      else edits.schemaReverts++;
      const why = String((err as Error).message).slice(0, 350);
      active = appendNoticeToLastTool(
        before,
        `\n[harness] your edit to ${transcriptAgent} was reverted: ${why}`,
      );
      before = undefined;
      save();
      yield* baseProvider({ ...request, messages: active });
    }
  };

  const systemPrompt = buildFreehandPrompt({
    workDir: input.executor.workDir,
    transcriptPath: transcriptAgent,
    isDesktop: input.isDesktop,
    imageHint: `{"type":"file","mediaType":"image/png","data":"<base64>"} inside a "from":"user" message's content array`,
  });

  const freehand = agentLoop(hit, [bash]);

  active = [user(textPart(input.taskPrompt))];
  save();

  let answer = "";
  let runError: string | undefined;
  let turnStart = Date.now();

  try {
    for await (const chunk of freehand({
      system: [textPart(systemPrompt)],
      messages: active,
    })) {
      active = append(active, chunk);
      if (before) before = append(before, chunk);
      if (isText(chunk)) answer += chunk.text;
      // Write transcript.json once all tool results of a turn have landed (never with a
      // dangling in-flight tool_call at the tail of the file).
      if (chunk.type === "tool_result" && pendingToolCalls(active).length === 0) {
        save();
      }
      if (!isEnd(chunk)) continue;

      const u = chunk.usage;
      const cacheRead = u?.cacheRead ?? 0;
      const cacheWrite = u?.cacheWrite ?? 0;
      // All @ai-patterns providers normalize `usage.input` to total input tokens
      // (already including both cacheRead and cacheWrite).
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

      const lastMsg = active.at(-1);
      const turnToolCalls =
        lastMsg?.from === "model"
          ? lastMsg.content.filter((p) => p.type === "tool_call").length
          : 0;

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

      // Only flush on model turn end when there are no pending tool calls (final turn).
      // Turns with tool calls are flushed after their tool_result chunks arrive above.
      if (turnToolCalls === 0) save();
      if (turnToolCalls > 0) answer = "";
      if (turns >= input.maxTurns) {
        runError = `maxTurns (${input.maxTurns}) reached`;
        break;
      }
      if (dollars >= input.maxDollars) {
        runError = `maxDollars ($${input.maxDollars}) reached`;
        break;
      }
    }
  } catch (err) {
    runError = String((err as Error)?.message ?? err);
  } finally {
    if (input.model.provider === "gemini") {
      globalThis.fetch = originalFetch;
    }
  }

  return {
    harness: "ai-patterns",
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
