// Dispatch & approval seam: pure command policy + `dispatch` decorators.
// Zero knowledge of bash internals, sessions, models, or TUI rendering.

import {
  toolFailure,
  type ToolCall,
  type ToolResult,
} from "@ai-patterns/conversation";
import {
  sequential,
  type Answer,
  type Execute,
} from "@ai-patterns/agent-loop";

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

const HAS_SHELL_META = /[;&|`$<>()\n]/;
const SAFE_READONLY =
  /^(ls|pwd|cat|head|tail|wc|rg|which|uname|whoami|date|node -v|npm -v|git (status|diff|log|branch|show|rev-parse))\b/;

const rawCommand = (call: ToolCall): string =>
  String((call.input as { command?: string } | null)?.command ?? "");

export function createBashPolicy(initialYolo = false) {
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

export const strictSequential = (answer: Answer): Execute =>
  sequential(
    async (call, signal) =>
      (await answer(call, signal)) ??
      toolFailure(call, new Error(`unknown tool: ${call.name}`)),
  );

export const withApproval =
  (
    dispatch: (answer: Answer) => Execute,
    policy: Policy,
    ask: AskUser,
    onAllowSession?: (call: ToolCall) => void,
  ) =>
  (answer: Answer): Execute =>
    dispatch(async (call, signal) => {
      const verdict = policy(call);
      if (verdict === "deny") {
        return toolFailure(call, new Error("blocked by policy"));
      }
      if (verdict === "ask") {
        const reply = await ask(call, signal);
        if (reply.kind === "deny") {
          const msg = reply.reason
            ? `user denied command: ${reply.reason}`
            : "user denied command";
          return toolFailure(call, new Error(msg));
        }
        if (reply.kind === "allow_session") onAllowSession?.(call);
      }
      return answer(call, signal);
    });

export const withToolLifecycle =
  (
    dispatch: (answer: Answer) => Execute,
    onStart?: (call: ToolCall) => void,
    onEnd?: (
      call: ToolCall,
      result: ToolResult | undefined,
      elapsedMs: number,
    ) => void,
  ) =>
  (answer: Answer): Execute =>
    dispatch(async (call, signal) => {
      const started = Date.now();
      onStart?.(call);
      let result: ToolResult | undefined;
      try {
        result = await answer(call, signal);
        return result;
      } finally {
        onEnd?.(call, result, Date.now() - started);
      }
    });
