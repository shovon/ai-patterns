// Generic text-clipping and cross-platform process-tree teardown helpers
// shared by `--tool-server` and `--post-turn`. Zero shell/tool assumptions.

import { spawn } from "node:child_process";

export const MAX_OUTPUT_CHARS = 250_000;

/**
 * Clips long text to `maxChars` keeping head and tail around a truncation
 * marker. Guards `maxChars < 2` so `slice(-0)` can never return the full string.
 */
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

/** Sends `sig` to a detached POSIX process group (`-pid`), falling back to `pid`. */
export const killProcessGroup = (
  pid: number | undefined,
  sig: NodeJS.Signals,
): void => {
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

/**
 * Terminates a spawned subprocess and its descendants:
 * - On POSIX: sends `sig` to the detached process group (`-pid`), falling back to `pid`.
 * - On Windows: invokes `taskkill /pid <pid> /t /f` directly (with async `error` listener
 *   falling back to `process.kill(pid)`) so descendant trees are never orphaned.
 */
export const terminateProcessTree = (
  pid: number | undefined,
  sig: NodeJS.Signals,
  platform: NodeJS.Platform = process.platform,
): void => {
  if (!pid) return;
  if (platform === "win32") {
    const fallbackKill = () => {
      try {
        process.kill(pid);
      } catch {
        // Process already exited.
      }
    };
    try {
      const killer = spawn("taskkill", ["/pid", String(pid), "/t", "/f"], {
        stdio: "ignore",
        windowsHide: true,
      });
      killer.on("error", fallbackKill);
      killer.unref();
    } catch {
      fallbackKill();
    }
    return;
  }
  killProcessGroup(pid, sig);
};
