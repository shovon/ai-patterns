// Pure command approval policy & sequential unknown-tool guard.
// Zero UI or transport imports; `Runner` implementations inspect `policy.policy(call)`
// and pause via `agentWith()`'s native `pendingToolCalls` stop-and-resume.

import { toolFailure, type ToolCall } from "@ai-patterns/conversation";
import { sequential, type Answer, type Execute } from "@ai-patterns/agent-loop";

export type Decision = "allow" | "ask" | "deny";
export type Policy = (call: ToolCall) => Decision;

export type ApprovalReply =
  | { kind: "allow" }
  | { kind: "allow_session" }
  | { kind: "deny"; reason?: string };

export type BashPolicy = {
  readonly policy: Policy;
  readonly isAutoApprove: () => boolean;
  readonly setAutoApprove: (next: boolean) => void;
  readonly allowForSession: (cmd: string) => void;
};

const HAS_SHELL_META = /[;&|`$<>()\n]/;
const SAFE_READONLY =
  /^(ls|pwd|cat|head|tail|wc|rg|which|uname|whoami|date|node -v|npm -v|git (status|diff|log|branch|show|rev-parse))\b/;

const rawCommand = (call: ToolCall): string =>
  String((call.input as { command?: string } | null)?.command ?? "");

export function createBashPolicy(initialAutoApprove = false): BashPolicy {
  let autoApprove = initialAutoApprove;
  const sessionAllowed = new Set<string>();

  const policy: Policy = (call) => {
    if (autoApprove) return "allow";
    if (call.name !== "bash") return "ask";
    const cmd = rawCommand(call).trim();
    if (!cmd) return "allow";
    if (sessionAllowed.has(cmd)) return "allow";
    if (!HAS_SHELL_META.test(cmd) && SAFE_READONLY.test(cmd)) return "allow";
    return "ask";
  };

  return {
    policy,
    isAutoApprove: () => autoApprove,
    setAutoApprove: (next: boolean) => {
      autoApprove = next;
    },
    allowForSession: (cmd: string) => {
      const trimmed = cmd.trim();
      if (trimmed) sessionAllowed.add(trimmed);
    },
  };
}

/**
 * Sequential `Execute` dispatcher that answers every call (returning `toolFailure`
 * for unknown tools so `loopWith` never exits with an orphaned `tool_call`).
 */
export const strictSequential = (answer: Answer): Execute =>
  sequential(async (call, signal) => {
    const res = await answer(call, signal);
    if (res !== null) return res;
    return toolFailure(call, new Error(`unknown tool: ${call.name}`));
  });
