// Command approval policy & single handle-backed `Execute` gate.
// Zero UI imports: approvals suspend on `processes.of(call.id).requestApproval()`
// until any attached client (TUI modal, ACP RPC, CLI auto-deny) calls `respond()`.

import { toolFailure, type ToolCall } from "@ai-patterns/conversation";
import { sequential, type Answer, type Execute } from "@ai-patterns/agent-loop";
import type { CallProcessRegistry } from "./handles.ts";

export type Decision = "allow" | "ask" | "deny";
export type Policy = (call: ToolCall) => Decision;

export type ApprovalReply =
  | { kind: "allow" }
  | { kind: "allow_session" }
  | { kind: "deny"; reason?: string };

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

/**
 * Sequential `Execute` dispatcher that answers every call (returning `toolFailure`
 * for unknown tools so `loopWith` never exits with an orphaned `tool_call`).
 */
export const strictSequential = (
  answer: Answer,
  processes?: CallProcessRegistry,
): Execute =>
  sequential(async (call, signal) => {
    const res = await answer(call, signal);
    if (res !== undefined) return res;
    const msg = `unknown tool: ${call.name}`;
    processes?.of(call.id).finish(call, { ok: false, output: msg });
    return toolFailure(call, new Error(msg));
  });

/**
 * Single `Execute` gate: checks `policy`, suspends on the call's process handle
 * when approval is needed, and delegates approved calls to `strictSequential`.
 */
export const withApproval =
  (policy: BashPolicy, processes: CallProcessRegistry) =>
  (answer: Answer): Execute =>
    sequential(async (call, signal) => {
      const verdict = policy.policy(call);
      const handle = processes.of(call.id);

      if (verdict === "deny") {
        const msg = "blocked by policy";
        handle.finish(call, { ok: false, denied: true, output: msg });
        return toolFailure(call, new Error(msg));
      }

      if (verdict === "ask") {
        const reply = await handle.requestApproval(call, signal);
        if (reply.kind === "deny") {
          const msg = reply.reason
            ? `user denied command: ${reply.reason}`
            : "user denied command";
          handle.finish(call, { ok: false, denied: true, output: msg });
          return toolFailure(call, new Error(msg));
        }
        if (reply.kind === "allow_session") {
          policy.allowForSession(rawCommand(call));
        }
      }

      const res = await answer(call, signal);
      if (res !== undefined) return res;
      const msg = `unknown tool: ${call.name}`;
      handle.finish(call, { ok: false, output: msg });
      return toolFailure(call, new Error(msg));
    });
