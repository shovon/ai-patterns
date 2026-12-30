// Internal CLI tool seam: tool-surfaced assessments (presentation, concern level,
// opaque session-allow scope) and generic runtime hooks (streaming output + meter context).
// Zero knowledge of bash or any specific tool implementation.

import type { ToolCall } from "@ai-patterns/conversation";
import type { AnyTool } from "@ai-patterns/agent-loop";
import type { MeterContext } from "./meter.ts";

export type ConcernLevel = "none" | "confirm" | "danger";

export type ToolConcern = {
  readonly level: ConcernLevel;
  readonly reason?: string;
};

export type ToolPresentation = {
  readonly prefix: string;
  readonly detail: string;
  readonly label: string;
  readonly preview?: string;
};

export type ToolScope = {
  readonly key: string;
  readonly label?: string;
};

export type ToolAssessment = {
  readonly presentation?: ToolPresentation;
  readonly concern?: ToolConcern;
  readonly scope?: ToolScope;
};

export type ToolOutputChunk = {
  readonly stream?: "stdout" | "stderr";
  readonly text: string;
};

export type HarnessToolRuntime = {
  readonly emitOutput: (callId: string, chunk: ToolOutputChunk) => void;
  readonly meterContext: () => MeterContext;
};

export type HarnessTool = {
  readonly name: string;
  readonly build: (runtime: HarnessToolRuntime) => AnyTool;
  readonly assess?: (call: ToolCall) => ToolAssessment;
};

/**
 * Generic fallback presentation for tools that do not supply `assess().presentation`.
 * Zero tool-specific special cases.
 */
export function defaultPresentation(call: ToolCall): ToolPresentation {
  const input =
    typeof call.input === "object" &&
    call.input !== null &&
    !Array.isArray(call.input)
      ? (call.input as Record<string, unknown>)
      : undefined;

  const pathArg =
    typeof input?.path === "string"
      ? input.path
      : typeof input?.file_path === "string"
        ? input.file_path
        : typeof input?.file === "string"
          ? input.file
          : undefined;
  if (pathArg) {
    return {
      prefix: call.name,
      detail: pathArg,
      label: `${call.name} ${pathArg}`,
    };
  }
  if (input && Object.keys(input).length > 0) {
    const summary = JSON.stringify(input);
    return {
      prefix: call.name,
      detail: summary,
      label: `${call.name} ${summary}`,
    };
  }
  return { prefix: call.name, detail: "", label: call.name };
}

export function resolvePresentation(
  call: ToolCall,
  assessment?: ToolAssessment,
): ToolPresentation {
  return assessment?.presentation ?? defaultPresentation(call);
}
