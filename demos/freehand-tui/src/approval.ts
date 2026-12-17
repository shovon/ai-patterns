// Command approval policy & interactive permission types.
// Pure policy logic — execution order lives explicitly in `runner.ts`.

import type { ToolCall } from "@ai-patterns/conversation";

export type Decision = "allow" | "ask" | "deny";
export type Policy = (call: ToolCall) => Decision;

export type ApprovalReply =
  | { kind: "allow" }
  | { kind: "allow_session" }
  | { kind: "deny"; reason?: string };

export type AskUser = (
  call: ToolCall,
  signal?: AbortSignal,
) => Promise<ApprovalReply>;

export type BashPolicy = {
  readonly policy: Policy;
  readonly isYolo: () => boolean;
  readonly setYolo: (next: boolean) => void;
  readonly allowForSession: (cmd: string) => void;
};

const HAS_SHELL_META = /[;&|`$<>()\n]/;
const SAFE_READONLY =
  /^(ls|pwd|cat|head|tail|wc|rg|which|uname|whoami|date|node -v|npm -v|git (status|diff|log|branch|show|rev-parse))\b/;

const rawCommand = (call: ToolCall): string =>
  String((call.input as { command?: string } | null)?.command ?? "");

export function createBashPolicy(initialYolo = false): BashPolicy {
  let yolo = initialYolo;
  const sessionAllowed = new Set<string>();

  const policy: Policy = (call) => {
    if (yolo) return "allow";
    if (call.name !== "bash") return "ask";
    const cmd = rawCommand(call).trim();
    if (!cmd) return "allow";
    if (sessionAllowed.has(cmd)) return "allow";
    if (!HAS_SHELL_META.test(cmd) && SAFE_READONLY.test(cmd)) return "allow";
    return "ask";
  };

  return {
    policy,
    isYolo: () => yolo,
    setYolo: (next: boolean) => {
      yolo = next;
    },
    allowForSession: (cmd: string) => {
      const trimmed = cmd.trim();
      if (trimmed) sessionAllowed.add(trimmed);
    },
  };
}
