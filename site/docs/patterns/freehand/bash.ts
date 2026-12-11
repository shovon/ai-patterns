// Shell tools for the Freehand harness tutorial.

// #region bash-simple
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { textPart } from "@ai-patterns/conversation";
import { tool } from "@ai-patterns/agent";

const exec = promisify(execFile);

export const bashSimpleIn = (cwd: string) =>
  tool(
    {
      name: "bash",
      description: "Run a bash command and return its output.",
      schema: {
        type: "object",
        properties: { command: { type: "string" } },
        required: ["command"],
      },
    },
    async ({ command }, signal) => {
      const { stdout, stderr } = await exec("bash", ["-c", command], {
        cwd,
        signal,
      });
      return [textPart(`${stdout}${stderr}`.trim() || "(no output)")];
    },
  );
// #endregion bash-simple

// #region bash
export const MAX_OUTPUT_CHARS = 250_000;

export const clipOutput = (
  text: string,
  maxChars = MAX_OUTPUT_CHARS,
): string => {
  if (text.length <= maxChars) return text;
  const half = Math.floor(maxChars / 2);
  return `${text.slice(0, half)}\n... [truncated ${text.length - half * 2} chars] ...\n${text.slice(-half)}`;
};

export const cleanEnv = (cwd: string): NodeJS.ProcessEnv => ({
  PATH: process.env.PATH ?? "/usr/bin:/bin",
  HOME: cwd,
  TMPDIR: cwd,
});

export const bashIn = (
  cwd: string,
  env: NodeJS.ProcessEnv = cleanEnv(cwd),
) =>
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
    async ({ command, timeout_s = 120 }, signal) => {
      const wait = Math.min(86_400, Math.max(1, timeout_s));
      try {
        // For untrusted workloads, isolate via a container or OS sandbox (e.g. `sandbox-exec`).
        const { stdout, stderr } = await exec("bash", ["-c", command], {
          cwd,
          env,
          signal,
          timeout: wait * 1000,
          maxBuffer: 16 * 1024 * 1024,
        });
        return [
          textPart(clipOutput(`${stdout}${stderr}`).trim() || "(no output)"),
        ];
      } catch (err) {
        signal?.throwIfAborted();
        const { code, killed, stdout = "", stderr = "" } = err as {
          code?: number | string;
          killed?: boolean;
          stdout?: string;
          stderr?: string;
        };
        const status = killed
          ? `stopped after ${wait}s`
          : `exit ${code ?? "unknown"}`;
        throw new Error(
          `${clipOutput(`${stdout}${stderr}`)}\n(${status})`.trim(),
        );
      }
    },
  );
// #endregion bash
