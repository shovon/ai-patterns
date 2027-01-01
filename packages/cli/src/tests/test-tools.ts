// Test-only shell `HarnessTool` fixture used across CLI integration tests
// to exercise streaming `tool_output`, approval pauses (`none`/`confirm`/`danger`),
// `AIP_*` env forwarding, and detached PGID teardown without shipping built-in `bash`.

import { spawn } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import { textPart, type ToolCall } from "@ai-patterns/conversation";
import { tool } from "@ai-patterns/agent-loop";
import { meterEnvVars, stripAipEnv } from "../meter.ts";
import { clipOutput, terminateProcessTree } from "../process.ts";
import type { HarnessTool, ToolAssessment } from "../tools.ts";

export const TEST_SHELL_SPEC = {
  name: "bash",
  description: "Run a shell command (test fixture).",
  schema: {
    type: "object",
    properties: {
      command: { type: "string" },
      timeout_s: { type: "number" },
    },
    required: ["command"],
  },
} as const;

const HAS_SHELL_META = /[;&|`$<>()\n\r]/;
const READONLY_PREFIXES = new Set(["pwd", "whoami", "echo", "printf", "ls", "cat"]);

export const assessTestShellCall = (call: ToolCall): ToolAssessment => {
  const raw = String((call.input as { command?: string } | null)?.command ?? "");
  const trimmed = raw.trim();
  const presentation = trimmed
    ? { prefix: "$", detail: raw, label: `$ ${raw}` }
    : { prefix: "$", detail: "bash", label: "bash" };

  if (!trimmed) {
    return { presentation, concern: { level: "none" } };
  }

  const scope = {
    key: `bash:${trimmed}`,
    label: `Allow \`${trimmed.length > 60 ? `${trimmed.slice(0, 59)}…` : trimmed}\` (this session)`,
  };

  if (/(?:^|[\s/])(?:\.env|\.\.|id_rsa)(?:[\s/]|$)/.test(trimmed)) {
    return {
      presentation,
      concern: { level: "danger", reason: "references sensitive path" },
      scope,
    };
  }

  const first = trimmed.split(/\s+/)[0] ?? "";
  if (!HAS_SHELL_META.test(trimmed) && READONLY_PREFIXES.has(first)) {
    return { presentation, concern: { level: "none" }, scope };
  }

  return {
    presentation,
    concern: { level: "confirm", reason: `runs command (${first || "shell"})` },
    scope,
  };
};

export const testShellExec =
  (
    cwd: string,
    env: NodeJS.ProcessEnv | (() => NodeJS.ProcessEnv) = process.env,
  ) =>
  (
    command: string,
    opts: {
      readonly timeoutSec: number;
      readonly signal?: AbortSignal;
      readonly onOutput?: (chunk: { stream: "stdout" | "stderr"; text: string }) => void;
    },
  ): Promise<string> =>
    new Promise((resolveExec, rejectExec) => {
      const { timeoutSec, signal, onOutput } = opts;
      if (signal?.aborted) {
        rejectExec(signal.reason ?? new DOMException("Aborted", "AbortError"));
        return;
      }
      const resolvedEnv = typeof env === "function" ? env() : env;
      const isWin = process.platform === "win32";
      const child = spawn("bash", ["-c", command], {
        cwd,
        env: resolvedEnv,
        detached: !isWin,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });

      const chunks: Buffer[] = [];
      let timedOut = false;
      let killEscalation: ReturnType<typeof setTimeout> | undefined;
      const outDec = new StringDecoder("utf8");
      const errDec = new StringDecoder("utf8");

      const terminate = () => {
        if (isWin) {
          terminateProcessTree(child.pid, "SIGKILL");
          return;
        }
        terminateProcessTree(child.pid, "SIGTERM");
        killEscalation ??= setTimeout(
          () => terminateProcessTree(child.pid, "SIGKILL"),
          1000,
        );
        killEscalation.unref();
      };

      const handle = (
        stream: "stdout" | "stderr",
        dec: StringDecoder,
        buf: Buffer,
      ) => {
        chunks.push(buf);
        const text = dec.write(buf);
        if (text) onOutput?.({ stream, text });
      };

      child.stdout.on("data", (buf: Buffer) => handle("stdout", outDec, buf));
      child.stderr.on("data", (buf: Buffer) => handle("stderr", errDec, buf));

      const timer = setTimeout(() => {
        timedOut = true;
        terminate();
      }, timeoutSec * 1000);
      timer.unref();

      const onAbort = () => terminate();
      signal?.addEventListener("abort", onAbort, { once: true });

      const cleanup = () => {
        clearTimeout(timer);
        if (killEscalation) clearTimeout(killEscalation);
        signal?.removeEventListener("abort", onAbort);
      };

      child.on("error", (err) => {
        cleanup();
        rejectExec(err);
      });
      child.on("close", (code) => {
        cleanup();
        const tOut = outDec.end();
        if (tOut) onOutput?.({ stream: "stdout", text: tOut });
        const tErr = errDec.end();
        if (tErr) onOutput?.({ stream: "stderr", text: tErr });

        if (signal?.aborted) {
          rejectExec(signal.reason ?? new DOMException("Aborted", "AbortError"));
          return;
        }
        const out = clipOutput(Buffer.concat(chunks).toString("utf8"));
        if (code === 0 && !timedOut) {
          resolveExec(out.trim() || "(no output)");
          return;
        }
        const status = timedOut
          ? `stopped after ${timeoutSec}s`
          : `exit ${code ?? "unknown"}`;
        rejectExec(new Error(`${out}\n(${status})`.trim()));
      });
    });

export const testShellIn = (cwd: string) => {
  const exec = testShellExec(cwd);
  return tool(TEST_SHELL_SPEC, async ({ command, timeout_s = 120 }, { signal }) => {
    const out = await exec(command, {
      timeoutSec: Math.min(86_400, Math.max(1, timeout_s)),
      signal,
    });
    return [textPart(out)];
  });
};

export const createTestShellTool = (options: {
  readonly cwd: string;
  readonly env?: NodeJS.ProcessEnv;
}): HarnessTool => ({
  name: TEST_SHELL_SPEC.name,
  assess: (call) => assessTestShellCall(call),
  build: (runtime) =>
    tool(
      TEST_SHELL_SPEC,
      async ({ command, timeout_s = 120 }, { call, signal }) => {
        const exec = testShellExec(options.cwd, () => ({
          ...stripAipEnv(options.env ?? process.env),
          ...meterEnvVars(runtime.meterContext(call?.id)),
        }));
        const out = await exec(command, {
          timeoutSec: Math.min(86_400, Math.max(1, timeout_s)),
          signal,
          ...(call
            ? { onOutput: (chunk) => runtime.emitOutput(call.id, chunk) }
            : {}),
        });
        return [textPart(out)];
      },
    ),
});
