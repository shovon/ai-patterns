// CLI-facing meter formatters, `AIP_*` metadata env vars, and opt-in
// model-facing meter hooks (`--meter`, `--meter-format`, `--meter-cmd`).
// Pure pricing & usage tracking live in `@ai-patterns/catalog`.

import { spawn } from "node:child_process";
import type { MeterStats } from "@ai-patterns/catalog";
import { killProcessGroup } from "./bash.ts";

export {
  EMPTY_SPENT,
  ZERO_PRICE,
  addUsage,
  createMeter,
  type Meter,
  type MeterStats,
  type Price,
  type Spent,
} from "@ai-patterns/catalog";

export const defaultLine = (s: MeterStats) =>
  `[harness] turn ${s.turn} | context ${s.context} tokens | ` +
  `total in ${s.in} (cached ${s.cached}) out ${s.out} | ` +
  `$${s.dollars.toFixed(2)} | ${(s.elapsedMs / 60_000).toFixed(1)} min elapsed`;

export type MeterContext = MeterStats & {
  /** 1-indexed turn count within the current user prompt (bounded by `maxTurns`). */
  readonly promptTurn: number;
  readonly maxTurns: number;
  readonly maxDollars: number;
  readonly contextWindow?: number;
  readonly modelId?: string;
  readonly sessionFile: string;
  readonly cwd: string;
};

export type MeterFooterConfig =
  | { readonly mode: "off" }
  | { readonly mode: "default" }
  | { readonly mode: "format"; readonly template: string }
  | { readonly mode: "cmd"; readonly command: string };

const computeCachePct = (ctx: Pick<MeterStats, "in" | "cached">): number =>
  ctx.in > 0 ? Math.round((ctx.cached / ctx.in) * 100) : 0;

const computeContextPct = (
  ctx: Pick<MeterContext, "context" | "contextWindow">,
): number | undefined =>
  ctx.contextWindow && ctx.contextWindow > 0
    ? Math.min(100, Math.round((ctx.context / ctx.contextWindow) * 100))
    : undefined;

/** Built-in opt-in `--meter` line with denominators (`turn/max`, `context/window`, `$/max`). */
export const formatDefaultMeter = (ctx: MeterContext): string => {
  const cachePct = computeCachePct(ctx);
  const ctxPct = computeContextPct(ctx);
  const ctxPart =
    ctx.contextWindow && ctx.contextWindow > 0 && ctxPct !== undefined
      ? `${ctx.context}/${ctx.contextWindow} (${ctxPct}%)`
      : `${ctx.context} tokens`;
  return (
    `[harness] turn ${ctx.promptTurn}/${ctx.maxTurns} | context ${ctxPart} | ` +
    `in ${ctx.in} (cached ${cachePct}%) out ${ctx.out} | ` +
    `$${ctx.dollars.toFixed(2)}/$${ctx.maxDollars.toFixed(2)} | ` +
    `${(ctx.elapsedMs / 60_000).toFixed(1)} min`
  );
};

/** Read-only `AIP_*` metadata env vars exposed to `bash` and `--meter-cmd` subprocesses. */
export const meterEnvVars = (ctx: MeterContext): Record<string, string> => ({
  AIP_SESSION_FILE: ctx.sessionFile,
  AIP_TURN: String(ctx.promptTurn),
  AIP_SESSION_TURN: String(ctx.turn),
  AIP_MAX_TURNS: String(ctx.maxTurns),
  AIP_CONTEXT_TOKENS: String(ctx.context),
  ...(ctx.contextWindow !== undefined && {
    AIP_CONTEXT_WINDOW: String(ctx.contextWindow),
  }),
  AIP_IN_TOKENS: String(ctx.in),
  AIP_CACHED_TOKENS: String(ctx.cached),
  AIP_OUT_TOKENS: String(ctx.out),
  AIP_DOLLARS: ctx.dollars.toFixed(4),
  AIP_MAX_DOLLARS: String(ctx.maxDollars),
  AIP_ELAPSED_MS: String(ctx.elapsedMs),
  ...(ctx.modelId !== undefined && { AIP_MODEL: ctx.modelId }),
});

/** Single-pass placeholder expansion for `--meter-format <tpl>`. */
export const formatMeterTemplate = (
  template: string,
  ctx: MeterContext,
): string => {
  const cachePct = computeCachePct(ctx);
  const ctxPct = computeContextPct(ctx);
  const values: Record<string, string> = {
    turn: String(ctx.promptTurn),
    sessionTurn: String(ctx.turn),
    maxTurns: String(ctx.maxTurns),
    context: String(ctx.context),
    contextWindow:
      ctx.contextWindow !== undefined ? String(ctx.contextWindow) : "",
    contextPct: ctxPct !== undefined ? String(ctxPct) : "",
    in: String(ctx.in),
    cached: String(ctx.cached),
    cachePct: String(cachePct),
    out: String(ctx.out),
    dollars: ctx.dollars.toFixed(2),
    maxDollars: ctx.maxDollars.toFixed(2),
    elapsedMin: (ctx.elapsedMs / 60_000).toFixed(1),
    elapsedMs: String(ctx.elapsedMs),
    model: ctx.modelId ?? "",
    sessionFile: ctx.sessionFile,
    cwd: ctx.cwd,
  };
  return template.replace(/\{([A-Za-z0-9_]+)\}/g, (match, key: string) =>
    Object.prototype.hasOwnProperty.call(values, key) ? values[key]! : match,
  );
};

const MAX_METER_CMD_BYTES = 16 * 1024;
const MAX_METER_CMD_CHARS = 4_096;
const DEFAULT_METER_CMD_TIMEOUT_MS = 2_000;

/**
 * Runs an external `--meter-cmd` formatter with turn stats JSON on `stdin` and
 * `AIP_*` env vars. Fails soft (returns `undefined`) on non-zero exit, timeout,
 * overflow, or empty stdout so a flaky meter script never breaks a run.
 */
export const runMeterCommand = (
  command: string,
  ctx: MeterContext,
  baseEnv: NodeJS.ProcessEnv,
  timeoutMs = DEFAULT_METER_CMD_TIMEOUT_MS,
): Promise<string | undefined> =>
  new Promise((resolveMeter) => {
    const child = spawn("bash", ["-c", command], {
      cwd: ctx.cwd,
      env: { ...baseEnv, ...meterEnvVars(ctx) },
      detached: true,
      stdio: ["pipe", "pipe", "ignore"],
    });

    const chunks: Buffer[] = [];
    let bytes = 0;
    let timedOut = false;
    let overflowed = false;
    let settled = false;
    let killEscalation: ReturnType<typeof setTimeout> | undefined;

    const terminate = () => {
      killProcessGroup(child.pid, "SIGTERM");
      killEscalation ??= setTimeout(
        () => killProcessGroup(child.pid, "SIGKILL"),
        250,
      );
      killEscalation.unref();
    };

    const finish = (value: string | undefined) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (killEscalation) clearTimeout(killEscalation);
      resolveMeter(value);
    };

    const timer = setTimeout(() => {
      timedOut = true;
      terminate();
    }, timeoutMs);
    timer.unref();

    child.stdout.on("data", (buf: Buffer) => {
      if (overflowed) return;
      bytes += buf.length;
      if (bytes > MAX_METER_CMD_BYTES) {
        overflowed = true;
        terminate();
        return;
      }
      chunks.push(buf);
    });

    child.stdin.on("error", () => {
      // Ignore EPIPE when the command exits before reading stdin.
    });
    child.stdin.end(`${JSON.stringify(ctx)}\n`);

    child.on("error", () => finish(undefined));
    child.on("close", (code) => {
      if (code !== 0 || timedOut || overflowed) {
        finish(undefined);
        return;
      }
      const trimmed = Buffer.concat(chunks).toString("utf8").trim();
      if (!trimmed) {
        finish(undefined);
        return;
      }
      finish(
        trimmed.length > MAX_METER_CMD_CHARS
          ? trimmed.slice(0, MAX_METER_CMD_CHARS)
          : trimmed,
      );
    });
  });

export const resolveMeterFooter = async (
  config: MeterFooterConfig,
  ctx: MeterContext,
  baseEnv: NodeJS.ProcessEnv,
): Promise<string | undefined> => {
  switch (config.mode) {
    case "off":
      return undefined;
    case "default":
      return formatDefaultMeter(ctx);
    case "format": {
      const text = formatMeterTemplate(config.template, ctx).trim();
      return text || undefined;
    }
    case "cmd":
      return runMeterCommand(config.command, ctx, baseEnv);
  }
};
