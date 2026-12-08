import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  generateText,
  isLoopFinished,
  stepCountIs,
  tool,
  type LanguageModel,
  type ModelMessage,
} from "ai";
import { createAnthropic } from "@ai-sdk/anthropic";
import { createGoogle } from "@ai-sdk/google";
import { createOpenAI } from "@ai-sdk/openai";
import { z } from "zod";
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

function makeVercelModel(
  input: HarnessRunInput,
  wireFetch: typeof globalThis.fetch,
): { model: LanguageModel; providerOptions?: Record<string, Record<string, unknown>> } {
  const { provider, model } = input.model;
  if (provider === "anthropic") {
    const a = createAnthropic({ fetch: wireFetch });
    return {
      model: a(model),
      providerOptions: {
        anthropic: {
          thinking: { type: "adaptive" },
          effort: "high",
          cacheControl: { type: "ephemeral" },
        },
      },
    };
  }
  if (provider === "openai") {
    const o = createOpenAI({ fetch: wireFetch });
    return {
      model: o(model),
      providerOptions: {
        openai: {
          store: false,
          reasoningEffort: "high",
        },
      },
    };
  }
  const g = createGoogle({
    apiKey: process.env.GOOGLE_GENERATIVE_AI_API_KEY ?? process.env.GEMINI_API_KEY,
    fetch: wireFetch,
  });
  return {
    model: g(model),
  };
}

function stripReasoningForDisc(messages: ModelMessage[]): ModelMessage[] {
  return messages.map((m) => {
    if (m.role !== "assistant" || !Array.isArray(m.content)) return m;
    return {
      ...m,
      content: m.content.filter((part) => part.type !== "reasoning"),
    };
  });
}

function appendNoticeToLastTool(messages: ModelMessage[], line: string): ModelMessage[] {
  const last = messages.at(-1);
  if (!last || last.role !== "tool" || !Array.isArray(last.content) || last.content.length === 0) {
    return [...messages, { role: "user", content: line }];
  }
  const updated = last.content.map((part, idx) => {
    if (idx !== last.content.length - 1 || part.type !== "tool-result") return part;
    const out = part.output;
    if (out.type === "text") {
      return { ...part, output: { type: "text" as const, value: `${out.value}\n${line}` } };
    }
    if (out.type === "content") {
      return {
        ...part,
        output: { type: "content" as const, value: [...out.value, { type: "text" as const, text: line }] },
      };
    }
    return part;
  });
  return [...messages.slice(0, -1), { ...last, content: updated }];
}

function classifyRevertError(err: unknown): "schema" | "api400" | "other" {
  if (err instanceof TypeError) return "schema";
  const e = err as { name?: string; statusCode?: number; status?: number; message?: string };
  const name = String(e?.name ?? "");
  const msg = String(e?.message ?? "");
  if (name.includes("TypeValidation") || name.includes("InvalidPrompt") || /zod|schema|validation/i.test(msg)) {
    return "schema";
  }
  if (e?.statusCode === 400 || e?.status === 400 || /\b400\b|invalid_request_error|INVALID_ARGUMENT/i.test(msg)) {
    return "api400";
  }
  return "other";
}

export async function runVercelFreehandHarness(input: HarnessRunInput): Promise<HarnessRunOutput> {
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

  let active: ModelMessage[] = [{ role: "user", content: input.taskPrompt }];
  let before: ModelMessage[] | undefined;
  let written = "";
  let editPhase: "none" | "edited_this_step" | "sent_to_api" = "none";

  const save = () => {
    written = JSON.stringify(stripReasoningForDisc(active), null, 2);
    writeFileSync(transcriptHost, written);
  };
  save();

  const adopt = (): string => {
    try {
      const now = readFileSync(transcriptHost, "utf8");
      if (now === written) return "";
      edits.attempts++;
      const parsed: unknown = JSON.parse(now);
      if (!Array.isArray(parsed)) {
        throw new Error("transcript.json must be a JSON array of messages");
      }
      before ??= structuredClone(active);
      active = parsed as ModelMessage[];
      written = now;
      editPhase = "edited_this_step";
      return "";
    } catch (err) {
      edits.parseReverts++;
      save();
      return `[harness] your edit to ${transcriptAgent} was reverted: ${(err as Error).message}\n`;
    }
  };

  const bash = tool({
    description: "Run a command in the shell.",
    inputSchema: z.object({
      command: z.string(),
      timeout_s: z.number().optional(),
    }),
    execute: async ({ command, timeout_s = 120 }, { abortSignal }) => {
      totalToolCalls++;
      if (input.verbose) {
        console.error(`[vercel-freehand] $ ${command.slice(0, 140)}`);
      }
      const res = await input.executor.execBash(command, timeout_s, abortSignal);
      const notice = adopt();
      const meter = formatMeter({
        turn: turns,
        contextTokens: lastContextTokens,
        tokens,
        dollars,
        startedAt,
      });
      return `${res.output}\n${notice}${meter}`;
    },
  });

  const { model, providerOptions } = makeVercelModel(input, wire.fetch);
  const instructions = buildFreehandPrompt({
    workDir: input.executor.workDir,
    transcriptPath: transcriptAgent,
    isDesktop: input.isDesktop,
    imageHint: `{"type":"file","data":"<base64>","mediaType":"image/png"} inside a user message's content array`,
  });

  let finalAnswer = "";
  let runError: string | undefined;
  let stepStartedAt = Date.now();

  // Outer retry loop handles SDK Zod validation / HTTP 400 rollback when the model
  // edits transcript.json into an invalid shape (generateText throws out of its internal loop).
  while (turns < input.maxTurns && dollars < input.maxDollars) {
    const remainingTurns = Math.max(1, input.maxTurns - turns);
    try {
      const result = await generateText({
        model,
        instructions,
        messages: active,
        tools: { bash },
        maxOutputTokens: 32768,
        providerOptions: providerOptions as never,
        stopWhen: [
          isLoopFinished(),
          stepCountIs(remainingTurns),
          () => dollars >= input.maxDollars,
        ],
        prepareStep: () => {
          stepStartedAt = Date.now();
          return { messages: active };
        },
        onStepFinish: (step) => {
          if (editPhase === "sent_to_api") {
            // The API accepted the edit sent at the start of this step.
            edits.adopted++;
            before = undefined;
            editPhase = "none";
          }

          if (editPhase === "edited_this_step" && before) {
            // The bash tool in THIS step edited transcript.json. Because Vercel's onStepFinish
            // runs AFTER tool execution (unlike @ai-patterns's streaming turn end), transcript.json
            // did not yet contain this step's assistant tool-call message. Append step.response.messages
            // (assistant call + tool result) so tool call/result pairing stays valid on the next step.
            before = [...before, ...step.response.messages];
            active = [...active, ...step.response.messages];
            editPhase = "sent_to_api";
          } else {
            active = [...active, ...step.response.messages];
          }

          const u = step.usage;
          const totalIn = u.inputTokens ?? 0;
          const cacheRead = u.inputTokenDetails?.cacheReadTokens ?? 0;
          const cacheWrite = u.inputTokenDetails?.cacheWriteTokens ?? 0;
          const inputUncached =
            u.inputTokenDetails?.noCacheTokens ?? Math.max(0, totalIn - cacheRead - cacheWrite);
          const contextTokens = inputUncached + cacheRead + cacheWrite;
          const outputTokens = u.outputTokens ?? 0;
          const reasoningTokens = u.outputTokenDetails?.reasoningTokens ?? 0;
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
            durationMs: Date.now() - stepStartedAt,
            toolCalls: step.toolCalls.length,
            finishReason: step.finishReason,
          });
          save();
        },
      });
      finalAnswer = result.text.trim();
      if (turns >= input.maxTurns && result.finishReason === "tool-calls") {
        runError = `maxTurns (${input.maxTurns}) reached`;
      } else if (dollars >= input.maxDollars) {
        runError = `maxDollars ($${input.maxDollars}) reached`;
      }
      break;
    } catch (err) {
      const kind = classifyRevertError(err);
      if (before && (kind === "schema" || kind === "api400")) {
        if (kind === "schema") edits.schemaReverts++;
        else edits.api400Reverts++;
        const why = String((err as Error).message).slice(0, 350);
        active = appendNoticeToLastTool(
          before,
          `[harness] your edit to ${transcriptAgent} was reverted (${kind}): ${why}`,
        );
        before = undefined;
        editPhase = "none";
        save();
        continue;
      }
      runError = String((err as Error)?.message ?? err);
      break;
    }
  }

  return {
    harness: "vercel-freehand",
    turns,
    toolCalls: totalToolCalls,
    tokens,
    peakContextTokens,
    dollars,
    durationMs: Date.now() - startedAt,
    edits,
    httpRequests: wire.stats.requests,
    http4xxErrors: wire.stats.http4xx,
    finalAnswer,
    error: runError,
    turnLog,
  };
}
