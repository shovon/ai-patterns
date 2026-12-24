import { textPart, type ToolResult } from "@ai-patterns/conversation";

/** Appends a single harness notice line to a `ToolResult` without mutating it. */
export const appendFooter = (result: ToolResult, line: string): ToolResult => ({
  ...result,
  content: [...result.content, textPart(`\n${line}`)],
});
