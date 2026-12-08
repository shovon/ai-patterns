import {
  ToolLoopAgent,
  isLoopFinished,
  pruneMessages,
  stepCountIs,
  tool,
  type LanguageModel,
  type ToolSet,
} from "ai";
import { createAnthropic } from "@ai-sdk/anthropic";
import { createGoogle } from "@ai-sdk/google";
import { createOpenAI } from "@ai-sdk/openai";
import { z } from "zod";
import {
  computeTurnDollars,
  emptyEdits,
  emptyTokens,
  type TurnRecord,
} from "../metrics.ts";
import { buildIdiomaticPrompt } from "../prompt.ts";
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
  return { model: g(model) };
}

/**
 * Idiomatic Vercel AI SDK v7 agent: ToolLoopAgent + structured tools + pruneMessages
 * (no editable transcript.json, dedicated screenshot & GUI tools on desktop tasks).
 */
export async function runVercelIdiomaticHarness(input: HarnessRunInput): Promise<HarnessRunOutput> {
  const startedAt = Date.now();
  const wire = createWireLogger(input.wireDir);

  const tokens = emptyTokens();
  const edits = emptyEdits();
  const turnLog: TurnRecord[] = [];
  let turns = 0;
  let totalToolCalls = 0;
  let peakContextTokens = 0;
  let dollars = 0;

  const tools: ToolSet = {
    bash: tool({
      description: "Run a shell command in the workspace.",
      inputSchema: z.object({
        command: z.string(),
        timeout_s: z.number().optional(),
      }),
      execute: async ({ command, timeout_s = 120 }, { abortSignal }) => {
        totalToolCalls++;
        if (input.verbose) console.error(`[vercel-idiomatic] $ ${command.slice(0, 140)}`);
        const res = await input.executor.execBash(command, timeout_s, abortSignal);
        return res.output;
      },
    }),
    read_file: tool({
      description: "Read a UTF-8 text file (optionally bounded by start_line and end_line).",
      inputSchema: z.object({
        path: z.string(),
        start_line: z.number().optional(),
        end_line: z.number().optional(),
      }),
      execute: async ({ path, start_line, end_line }, { abortSignal }) => {
        totalToolCalls++;
        const q = JSON.stringify(path);
        const cmd =
          start_line || end_line
            ? `sed -n '${start_line ?? 1},${end_line ?? "$"}p' ${q}`
            : `cat ${q}`;
        const res = await input.executor.execBash(cmd, 30, abortSignal);
        return res.output;
      },
    }),
    write_file: tool({
      description: "Write UTF-8 text content to a file, creating parent directories if needed.",
      inputSchema: z.object({
        path: z.string(),
        content: z.string(),
      }),
      execute: async ({ path, content }, { abortSignal }) => {
        totalToolCalls++;
        const b64 = Buffer.from(content, "utf8").toString("base64");
        const q = JSON.stringify(path);
        const cmd = `mkdir -p "$(dirname ${q})" && printf '%s' '${b64}' | base64 -d > ${q} && echo "wrote ${content.length} bytes"`;
        const res = await input.executor.execBash(cmd, 30, abortSignal);
        return res.output;
      },
    }),
  };

  if (input.isDesktop) {
    tools.screenshot = tool({
      description: "Capture a PNG screenshot of the virtual desktop (DISPLAY=:99, 1280x800).",
      inputSchema: z.object({}),
      execute: async (_args, { abortSignal }) => {
        totalToolCalls++;
        const png = await input.executor.takeScreenshot(abortSignal);
        return { base64: png.toString("base64"), bytes: png.length };
      },
      toModelOutput: ({ output }) => ({
        type: "content" as const,
        value: [
          { type: "text" as const, text: `Captured desktop screenshot (${output.bytes} bytes).` },
          {
            type: "file" as const,
            data: { type: "data" as const, data: output.base64 },
            mediaType: "image/png",
          },
        ],
      }),
    });

    tools.desktop_action = tool({
      description: "Perform a mouse click, double-click, key press, or text entry on DISPLAY=:99 via xdotool.",
      inputSchema: z.object({
        action: z.enum(["click", "double_click", "move", "type", "key"]),
        x: z.number().optional(),
        y: z.number().optional(),
        text: z.string().optional(),
      }),
      execute: async ({ action, x, y, text }, { abortSignal }) => {
        totalToolCalls++;
        let cmd = "";
        if (action === "click") cmd = `xdotool mousemove --sync ${x ?? 0} ${y ?? 0} click 1`;
        else if (action === "double_click") cmd = `xdotool mousemove --sync ${x ?? 0} ${y ?? 0} click --repeat 2 1`;
        else if (action === "move") cmd = `xdotool mousemove --sync ${x ?? 0} ${y ?? 0}`;
        else if (action === "type") cmd = `xdotool type --delay 15 -- ${JSON.stringify(text ?? "")}`;
        else if (action === "key") cmd = `xdotool key -- ${JSON.stringify(text ?? "Return")}`;
        const res = await input.executor.execBash(`${cmd} && sleep 0.25 && echo "ok"`, 30, abortSignal);
        return res.output;
      },
    });
  }

  const { model, providerOptions } = makeVercelModel(input, wire.fetch);
  let stepStartedAt = Date.now();

  const agent = new ToolLoopAgent({
    model,
    instructions: buildIdiomaticPrompt({
      workDir: input.executor.workDir,
      isDesktop: input.isDesktop,
    }),
    tools,
    maxOutputTokens: 32768,
    providerOptions: providerOptions as never,
    stopWhen: [
      isLoopFinished(),
      stepCountIs(input.maxTurns),
      () => dollars >= input.maxDollars,
    ],
    prepareStep: ({ messages }) => {
      stepStartedAt = Date.now();
      // Idiomatic Vercel context management: prune old reasoning & old screenshot/tool calls
      // once the message array grows past 14 messages.
      if (messages.length > 14) {
        return {
          messages: pruneMessages({
            messages,
            reasoning: "before-last-message",
            toolCalls: "before-last-2-messages",
          }),
        };
      }
      return {};
    },
    onStepFinish: (step) => {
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
    },
  });

  let finalAnswer = "";
  let runError: string | undefined;

  try {
    const result = await agent.generate({ prompt: input.taskPrompt });
    finalAnswer = result.text.trim();
    if (turns >= input.maxTurns && result.finishReason === "tool-calls") {
      runError = `maxTurns (${input.maxTurns}) reached`;
    } else if (dollars >= input.maxDollars) {
      runError = `maxDollars ($${input.maxDollars}) reached`;
    }
  } catch (err) {
    runError = String((err as Error)?.message ?? err);
  }

  return {
    harness: "vercel-idiomatic",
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
