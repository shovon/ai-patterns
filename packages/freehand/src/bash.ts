// Shell seam: streaming `localExec` (with PGID cleanup + StringDecoder) and `bash` tool.
// Zero knowledge of sessions, models, approvals, or TUI rendering.

import { spawn } from "node:child_process";
import { homedir, tmpdir } from "node:os";
import { StringDecoder } from "node:string_decoder";
import { textPart, type ToolCall } from "@ai-patterns/conversation";
import { tool } from "@ai-patterns/agent-loop";
import type { CallProcessRegistry } from "./handles.ts";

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
  (cwd: string, env: NodeJS.ProcessEnv = cleanEnv()): ShellExecutor =>
  (command, { timeoutSec, signal, onOutput }) =>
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
  processes?: CallProcessRegistry,
) =>
  tool(BASH_TOOL_SPEC, async ({ command, timeout_s = 120 }, { call, signal }) => {
    const timeoutSec = Math.min(86_400, Math.max(1, timeout_s));
    const handle = call && processes ? processes.of(call.id) : undefined;
    if (call) handle?.start(call);
    try {
      const out = await exec(command, {
        timeoutSec,
        signal,
        ...(handle && { onOutput: (chunk) => handle.appendOutput(chunk) }),
      });
      if (call) handle?.finish(call, { ok: true, output: out });
      return [textPart(out)];
    } catch (err) {
      if (call && handle) {
        if (signal?.aborted) {
          handle.cancel(call);
        } else {
          handle.finish(call, {
            ok: false,
            output: err instanceof Error ? err.message : String(err),
          });
        }
      }
      throw err;
    }
  });

export const bashIn = (
  cwd: string,
  processes?: CallProcessRegistry,
  env?: NodeJS.ProcessEnv,
) => bashWith(localExec(cwd, env), processes);

export const commandOf = (call: ToolCall): string =>
  String((call.input as { command?: string } | null)?.command ?? "");
