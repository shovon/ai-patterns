import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DockerTaskContainer } from "../container.ts";
import {
  computeTurnDollars,
  emptyEdits,
  emptyTokens,
  type TurnRecord,
} from "../metrics.ts";
import type { HarnessRunInput, HarnessRunOutput } from "./types.ts";

interface FreehandMeta {
  turn?: number;
  status?: string;
  finish_summary?: string | null;
  model_calls?: number;
  input_tokens?: number;
  cached_tokens?: number;
  cache_write_tokens?: number;
  output_tokens?: number;
  reasoning_tokens?: number;
  cost_usd?: number;
  last_context_tokens?: number;
  tool_calls?: number;
  bash_calls?: number;
  transcript_edits?: number;
}

interface JournalRecord {
  ts?: number;
  turn?: number;
  kind?: string;
  input_tokens?: number;
  cached_tokens?: number;
  cache_write_tokens?: number;
  output_tokens?: number;
  reasoning_tokens?: number;
  cost_usd?: number;
  latency_s?: number;
  status?: string;
  error?: string;
  reason?: string;
}

/**
 * Runs the actual, unmodified `microsoft/FreeHand` Python runtime inside the task container
 * (identical to how `freehand.integrations.harbor` executes it) and parses its `.state/meta.json`
 * and `log/journal.jsonl` into the benchmark's unified metrics schema.
 */
export async function runMicrosoftFreehandHarness(
  input: HarnessRunInput,
): Promise<HarnessRunOutput> {
  const startedAt = Date.now();

  if (!(input.executor instanceof DockerTaskContainer)) {
    throw new Error("microsoft-freehand harness requires DockerTaskContainer");
  }
  const container = input.executor;
  const sessionHost = container.sessionDirHost;

  const { provider, model } = input.model;
  const providerConfig =
    provider === "anthropic"
      ? {
          fhProvider: "anthropic",
          apiBase: "https://api.anthropic.com",
          apiKeyEnv: "ANTHROPIC_API_KEY",
          apiKey: process.env.ANTHROPIC_API_KEY,
        }
      : provider === "openai"
        ? {
            fhProvider: "openai-responses",
            apiBase: "https://api.openai.com/v1",
            apiKeyEnv: "OPENAI_API_KEY",
            apiKey: process.env.OPENAI_API_KEY,
          }
        : provider === "gemini"
          ? {
              fhProvider: "openai-chat",
              apiBase: "https://generativelanguage.googleapis.com/v1beta/openai",
              apiKeyEnv: "GEMINI_API_KEY",
              apiKey: process.env.GEMINI_API_KEY ?? process.env.GOOGLE_API_KEY,
            }
          : undefined;

  if (!providerConfig) {
    return {
      harness: "microsoft-freehand",
      turns: 0,
      toolCalls: 0,
      tokens: emptyTokens(),
      peakContextTokens: 0,
      dollars: 0,
      durationMs: Date.now() - startedAt,
      edits: emptyEdits(),
      httpRequests: 0,
      http4xxErrors: 0,
      finalAnswer: "",
      error: `microsoft/FreeHand does not support provider "${provider}"`,
      turnLog: [],
    };
  }

  const { fhProvider, apiBase, apiKeyEnv, apiKey } = providerConfig;
  if (!apiKey) {
    throw new Error(`Missing ${apiKeyEnv} in environment for microsoft-freehand`);
  }

  // Match Microsoft FreeHand's exact config.json defaults (with compaction disabled, api_key auth,
  // and our task's maxTurns / maxDollars caps + workdir=/workspace).
  const cfg = {
    model,
    provider: fhProvider,
    api_base: apiBase,
    api_key_env: apiKeyEnv,
    auth: "api_key",
    stream: true,
    prompt_cache_key: true,
    reasoning_effort: "high",
    keep_reasoning_items: true,
    compaction: { enabled: false },
    workdir: container.workDir,
    bash_timeout_s: 120,
    status_line: true,
    max_turns: input.maxTurns,
    max_cost_usd: input.maxDollars,
    pricing_per_token: {
      input: input.model.price.input / 1_000_000,
      cached_input: input.model.price.cached / 1_000_000,
      cache_write: input.model.price.caching / 1_000_000,
      output: input.model.price.output / 1_000_000,
    },
  };

  writeFileSync(join(sessionHost, "config.json"), JSON.stringify(cfg, null, 2) + "\n");
  writeFileSync(join(sessionHost, "task.md"), input.taskPrompt.trim() + "\n");

  // Stage microsoft/FreeHand's official runtime/ and prompt.md into /session inside the container.
  // For desktop tasks, append the same minimal DISPLAY=:99 note so the model knows X11 is on :99.
  const desktopAppendix = input.isDesktop
    ? `\nA virtual X11 desktop is running on DISPLAY=:99 (1280x800). You can capture screenshots (e.g. scrot /tmp/screen.png) and control the GUI (e.g. xdotool) from bash.\n`
    : "";
  const desktopB64 = Buffer.from(desktopAppendix, "utf8").toString("base64");

  const stageCmd = [
    "set -e",
    "mkdir -p /session/src /session/log /session/.state",
    "cp -r /opt/freehand-repo/src/freehand/runtime/. /session/src/",
    "cp /opt/freehand-repo/src/freehand/prompt.md /session/prompt.md",
    desktopAppendix
      ? `printf '%s' '${desktopB64}' | base64 -d >> /session/prompt.md`
      : "true",
    "chmod +x /session/src/run.sh /session/src/agent.py",
  ].join(" && ");

  const stageRes = await container.runInternalScript(stageCmd, 30);
  if (stageRes.exitCode !== 0) {
    throw new Error(`Failed staging microsoft/FreeHand runtime: ${stageRes.output}`);
  }

  // Execute the unmodified FreeHand runtime via run.sh (cap overall task wall time at 15 min).
  const execRes = await container.runInternalScript(
    "bash /session/src/run.sh",
    900,
    {
      FREEHAND_SESSION: "/session",
      [apiKeyEnv]: apiKey,
    },
  );

  // Parse .state/meta.json and log/journal.jsonl produced by microsoft/FreeHand.
  const metaPath = join(sessionHost, ".state", "meta.json");
  const journalPath = join(sessionHost, "log", "journal.jsonl");
  const resultMdPath = join(sessionHost, "log", "result.md");
  const stderrPath = join(sessionHost, "log", "stderr.log");

  const meta: FreehandMeta = existsSync(metaPath)
    ? (JSON.parse(readFileSync(metaPath, "utf8")) as FreehandMeta)
    : {};

  const tokens = emptyTokens();
  const edits = emptyEdits();
  const turnLog: TurnRecord[] = [];
  let peakContextTokens = 0;
  let http4xxErrors = 0;

  if (existsSync(journalPath)) {
    const lines = readFileSync(journalPath, "utf8")
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    let callIdx = 0;
    for (const line of lines) {
      let rec: JournalRecord;
      try {
        rec = JSON.parse(line) as JournalRecord;
      } catch {
        continue;
      }
      if (rec.kind === "model_call") {
        callIdx++;
        const inp = Number(rec.input_tokens ?? 0);
        const cR = Number(rec.cached_tokens ?? 0);
        const cW = Number(rec.cache_write_tokens ?? 0);
        const inU = Math.max(0, inp - cR - cW);
        const out = Number(rec.output_tokens ?? 0);
        const reas = Number(rec.reasoning_tokens ?? 0);
        const usd = computeTurnDollars(input.model.price, {
          inputUncached: inU,
          cacheRead: cR,
          cacheWrite: cW,
          output: out,
        });
        if (inp > peakContextTokens) peakContextTokens = inp;
        turnLog.push({
          turn: Number(rec.turn ?? callIdx),
          contextTokens: inp,
          inputUncached: inU,
          cacheRead: cR,
          cacheWrite: cW,
          output: out,
          reasoning: reas,
          dollars: usd,
          durationMs: Math.round(Number(rec.latency_s ?? 0) * 1000),
          toolCalls: 0,
          finishReason: String(rec.status ?? "completed"),
        });
      } else if (rec.kind && /revert/i.test(rec.kind)) {
        const detail = JSON.stringify(rec);
        if (/json|parse/i.test(detail)) edits.parseReverts++;
        else edits.api400Reverts++;
        http4xxErrors++;
      } else if (rec.kind && /error/i.test(rec.kind) && /\b4\d\d\b/.test(JSON.stringify(rec))) {
        http4xxErrors++;
      }
    }
  }

  const totalIn = Number(meta.input_tokens ?? 0);
  const totalCacheRead = Number(meta.cached_tokens ?? 0);
  const totalCacheWrite = Number(meta.cache_write_tokens ?? 0);
  const totalInUncached = Math.max(0, totalIn - totalCacheRead - totalCacheWrite);
  const totalOut = Number(meta.output_tokens ?? 0);
  const totalReasoning = Number(meta.reasoning_tokens ?? 0);

  tokens.inputTotal = totalIn;
  tokens.cacheRead = totalCacheRead;
  tokens.cacheWrite = totalCacheWrite;
  tokens.inputUncached = totalInUncached;
  tokens.output = totalOut;
  tokens.reasoning = totalReasoning;

  if (peakContextTokens === 0 && meta.last_context_tokens) {
    peakContextTokens = Number(meta.last_context_tokens);
  }

  const dollars = computeTurnDollars(input.model.price, {
    inputUncached: totalInUncached,
    cacheRead: totalCacheRead,
    cacheWrite: totalCacheWrite,
    output: totalOut,
  });

  const adoptedEdits = Number(meta.transcript_edits ?? 0);
  edits.adopted = adoptedEdits;
  edits.attempts = adoptedEdits + edits.parseReverts + edits.schemaReverts + edits.api400Reverts;

  const finalAnswer = existsSync(resultMdPath)
    ? readFileSync(resultMdPath, "utf8").trim()
    : String(meta.finish_summary ?? "");

  let runError: string | undefined;
  if (execRes.exitCode !== 0) {
    const stderrTail = existsSync(stderrPath)
      ? readFileSync(stderrPath, "utf8").trim().slice(-300)
      : execRes.output.slice(-300);
    runError = `freehand exited ${execRes.exitCode}: ${stderrTail}`;
  } else if (meta.status && !["done", "replied", "idle", "completed"].includes(meta.status)) {
    runError = `status=${meta.status}: ${meta.finish_summary ?? ""}`;
  }

  return {
    harness: "microsoft-freehand",
    turns: Number(meta.turn ?? turnLog.length),
    toolCalls: Number(meta.tool_calls ?? meta.bash_calls ?? 0),
    tokens,
    peakContextTokens,
    dollars,
    durationMs: Date.now() - startedAt,
    edits,
    httpRequests: Number(meta.model_calls ?? turnLog.length),
    http4xxErrors,
    finalAnswer,
    error: runError,
    turnLog,
  };
}
