// Generic harness triage for tool-surfaced assessments & sequential unknown-tool guard.
// Zero knowledge of bash, filesystems, or tool-specific input schemas.

import { toolFailure, type ToolCall } from "@ai-patterns/conversation";
import { sequential, type Answer, type Execute } from "@ai-patterns/agent-loop";
import type { ToolAssessment } from "./tools.ts";

export type Decision = "allow" | "ask" | "deny";

export type ApprovalReply =
  | { kind: "allow" }
  | { kind: "allow_session" }
  | { kind: "deny"; reason?: string };

export type Triage = {
  readonly decide: (call: ToolCall, assessment?: ToolAssessment) => Decision;
  readonly isAutoApprove: () => boolean;
  readonly setAutoApprove: (next: boolean) => void;
  readonly allowForSession: (key: string) => void;
};

/** Derives the opaque session-allow key for a tool call. */
export const sessionScopeKey = (
  call: ToolCall,
  assessment?: ToolAssessment,
): string => (assessment?.scope?.key ?? call.name).trim();

/**
 * Tool-agnostic harness triage:
 * - `autoApprove` ignores both `"confirm"` and `"danger"` concerns (user opted out).
 * - Session-allowed opaque scope keys pass without prompting.
 * - Unassessed tools (missing `assessment.concern`) fail safe to `"confirm"` (`"ask"`).
 * - `"none"` passes; `"confirm"` and `"danger"` pause for user confirmation (`"ask"`).
 */
export function createTriage(initialAutoApprove = false): Triage {
  let autoApprove = initialAutoApprove;
  const sessionAllowed = new Set<string>();

  return {
    decide(call, assessment) {
      if (autoApprove) return "allow";
      const key = sessionScopeKey(call, assessment);
      if (key && sessionAllowed.has(key)) return "allow";
      const level = assessment?.concern?.level ?? "confirm";
      return level === "none" ? "allow" : "ask";
    },
    isAutoApprove: () => autoApprove,
    setAutoApprove: (next: boolean) => {
      autoApprove = next;
    },
    allowForSession: (key: string) => {
      const trimmed = key.trim();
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
