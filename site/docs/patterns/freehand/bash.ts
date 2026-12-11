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
export const bashIn = (cwd: string) =>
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
          signal,
          timeout: wait * 1000,
          maxBuffer: 16 * 1024 * 1024,
        });
        return [textPart(`${stdout}${stderr}`.trim() || "(no output)")];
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
        throw new Error(`${stdout}${stderr}\n(${status})`.trim());
      }
    },
  );
// #endregion bash
