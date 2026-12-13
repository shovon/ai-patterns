// Chapter 2 shell tool for the Freehand harness tutorial.

// #region bash-simple
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { textPart } from "@ai-patterns/conversation";
import { tool } from "@ai-patterns/agent-loop";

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
    async ({ command }, { signal }) => {
      const { stdout, stderr } = await exec("bash", ["-c", command], {
        cwd,
        signal,
      });
      return [textPart(`${stdout}${stderr}`.trim() || "(no output)")];
    },
  );
// #endregion bash-simple
