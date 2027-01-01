// Internal CLI tool seam: tool-surfaced assessments (presentation, concern level,
// opaque session-allow scope) and generic runtime hooks (streaming output + meter context).
// Zero knowledge of bash or any specific tool implementation.

import type { ToolCall, ToolSpec } from "@ai-patterns/conversation";
import type { Answer, AnyTool } from "@ai-patterns/agent-loop";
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
  readonly parallel?: boolean;
};

export type ToolOutputChunk = {
  readonly stream?: "stdout" | "stderr";
  readonly text: string;
};

export type HarnessToolRuntime = {
  readonly emitOutput: (callId: string, chunk: ToolOutputChunk) => void;
  /**
   * Returns current turn/meter metadata. Pass the active `call.id` to correlate
   * `traceparent` with the call's tool span; omitting `callId` (or passing `""`)
   * falls back to the enclosing run span.
   */
  readonly meterContext: (callId?: string) => MeterContext;
};

export type ToolAssessContext = {
  readonly signal?: AbortSignal;
  readonly sessionFile?: string;
};

export type HarnessTool = {
  readonly name: string;
  readonly build: (runtime: HarnessToolRuntime) => AnyTool;
  /**
   * Optional raw `Answer` factory that bypasses `answerWith()`'s strict
   * `@ai-patterns/conversation` `parse()` validation (used by `--tool-server`
   * MCP tools whose JSON Schemas may use third-party keywords like `format`,
   * `pattern`, `oneOf`, or `$ref`). When present, `spec` is still read from
   * `spec` / `build(runtime).spec` and forwarded to the model.
   */
  readonly answer?: (runtime: HarnessToolRuntime) => Answer;
  readonly spec?: ToolSpec;
  readonly assess?: (
    call: ToolCall,
    context?: ToolAssessContext,
  ) => ToolAssessment | Promise<ToolAssessment>;
  /**
   * When `true`, `assess()` is asynchronous (e.g., invokes `aip/assess` over
   * `--tool-server` JSON-RPC) and must only be invoked in async runner paths,
   * never from synchronous history-replay fallbacks like `describeCall()`.
   */
  readonly assessAsync?: boolean;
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
