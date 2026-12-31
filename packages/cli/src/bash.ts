// Shell seam: streaming `localExec` (with PGID cleanup + StringDecoder) and `bash` tool.
// Zero knowledge of sessions, models, approvals, or TUI rendering.

import { spawn } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import { textPart, type ToolCall } from "@ai-patterns/conversation";
import { tool } from "@ai-patterns/agent-loop";
import { assessBashCall } from "./bash-assess.ts";
import { meterEnvVars, stripAipEnv } from "./meter.ts";
import type { HarnessTool } from "./tools.ts";

export const MAX_OUTPUT_CHARS = 250_000;
const MAX_BUFFER_BYTES = 16 * 1024 * 1024;

export const clipOutput = (
  out: string,
  maxChars = MAX_OUTPUT_CHARS,
): string => {
  if (out.length <= maxChars) return out;
  if (maxChars <= 0) return `... [truncated ${out.length} chars] ...`;
  const half = Math.floor(maxChars / 2);
  const head = half > 0 ? out.slice(0, half) : out.slice(0, maxChars);
  const tail = half > 0 ? out.slice(-half) : "";
  const dropped = out.length - head.length - tail.length;
  return tail
    ? `${head}\n... [truncated ${dropped} chars] ...\n${tail}`
    : `${head}\n... [truncated ${dropped} chars] ...`;
};

export const killProcessGroup = (
  pid: number | undefined,
  sig: NodeJS.Signals,
) => {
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

export type ShellChunk = {
  stream: "stdout" | "stderr";
  text: string;
};

export type ShellOutput = ShellChunk & {
  callId: string;
};

export type ShellExecutor = (
  command: string,
  opts: {
    timeoutSec: number;
    signal?: AbortSignal;
    onOutput?: (chunk: ShellChunk) => void;
  },
) => Promise<string>;

export const localExec =
  (
    cwd: string,
    env: NodeJS.ProcessEnv | (() => NodeJS.ProcessEnv) = process.env,
  ): ShellExecutor =>
  (command, { timeoutSec, signal, onOutput }) =>
    new Promise((resolveExec, reject) => {
      if (signal?.aborted) {
        reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
        return;
      }
      const resolvedEnv = typeof env === "function" ? env() : env;
      const child = spawn("bash", ["-c", command], {
        cwd,
        env: resolvedEnv,
        detached: true,
        stdio: ["ignore", "pipe", "pipe"],
      });

      let bytes = 0;
      const chunks: Buffer[] = [];
      let timedOut = false;
      let overflowed = false;
      let killEscalation: ReturnType<typeof setTimeout> | undefined;
      const outDec = new StringDecoder("utf8");
      const errDec = new StringDecoder("utf8");

      const terminate = () => {
        killProcessGroup(child.pid, "SIGTERM");
        killEscalation ??= setTimeout(
          () => killProcessGroup(child.pid, "SIGKILL"),
          1000,
        );
        killEscalation.unref();
      };

      const handleData = (
        stream: "stdout" | "stderr",
        dec: StringDecoder,
        chunk: Buffer,
      ) => {
        if (overflowed) return;
        bytes += chunk.length;
        if (bytes > MAX_BUFFER_BYTES) {
          overflowed = true;
          terminate();
          return;
        }
        chunks.push(chunk);
        const decoded = dec.write(chunk);
        if (decoded) onOutput?.({ stream, text: decoded });
      };

      child.stdout.on("data", (buf: Buffer) =>
        handleData("stdout", outDec, buf),
      );
      child.stderr.on("data", (buf: Buffer) =>
        handleData("stderr", errDec, buf),
      );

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
        const tailOut = outDec.end();
        if (tailOut) onOutput?.({ stream: "stdout", text: tailOut });
        const tailErr = errDec.end();
        if (tailErr) onOutput?.({ stream: "stderr", text: tailErr });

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

export const BASH_TOOL_SPEC = {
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
} as const;

export const bashWith = (
  exec: ShellExecutor,
  onOutput?: (callId: string, chunk: ShellChunk) => void,
) =>
  tool(BASH_TOOL_SPEC, async ({ command, timeout_s = 120 }, { call, signal }) => {
    const timeoutSec = Math.min(86_400, Math.max(1, timeout_s));
    const out = await exec(command, {
      timeoutSec,
      signal,
      ...(call && onOutput
        ? { onOutput: (chunk) => onOutput(call.id, chunk) }
        : {}),
    });
    return [textPart(out)];
  });

export const bashIn = (
  cwd: string,
  onOutput?: (callId: string, chunk: ShellChunk) => void,
  env?: NodeJS.ProcessEnv | (() => NodeJS.ProcessEnv),
) => bashWith(localExec(cwd, env), onOutput);

export type BashToolOptions = {
  readonly cwd: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly exec?: ShellExecutor;
};

export const createBashTool = (options: BashToolOptions): HarnessTool => {
  const { cwd } = options;
  return {
    name: BASH_TOOL_SPEC.name,
    assess: (call) => assessBashCall(call, cwd),
    build: (runtime) => {
      const exec =
        options.exec ??
        localExec(cwd, () => ({
          ...stripAipEnv(options.env ?? process.env),
          ...meterEnvVars(runtime.meterContext()),
        }));
      return bashWith(exec, (callId, chunk) => {
        runtime.emitOutput(callId, chunk);
      });
    },
  };
};

export const commandOf = (call: ToolCall): string =>
  String((call.input as { command?: string } | null)?.command ?? "");
