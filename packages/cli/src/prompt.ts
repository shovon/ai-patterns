// Prompt seam: neutral, tool-driven default system prompt and `--system` / `--append-system` composition.

import { textPart, type TextPart, type ToolSpec } from "@ai-patterns/conversation";

export const defaultSystem = (
  cwd?: string,
  tools: readonly ToolSpec[] = [],
): readonly TextPart[] => {
  const names = tools.map((t) => t.name);
  const cwdNote = cwd ? ` Working directory: ${cwd}.` : "";
  if (names.length === 0) {
    return cwd ? [textPart(`Working directory: ${cwd}.`)] : [];
  }
  const toolPhrase =
    names.length === 1
      ? `You work in a loop through one tool: ${names[0]}.`
      : `You work in a loop through these tools: ${names.join(", ")}.`;
  return [
    textPart(
      `${toolPhrase} A turn with no tool call ends the run and returns your final answer.${cwdNote}`,
    ),
  ];
};

export type SystemPromptOptions = {
  readonly cwd?: string;
  readonly tools?: readonly ToolSpec[];
  readonly system?: string;
  readonly appendSystem?: string;
};

export const composeSystemPrompt = (
  options: SystemPromptOptions = {},
): readonly TextPart[] => {
  const base =
    options.system !== undefined
      ? options.system
      : (defaultSystem(options.cwd, options.tools)[0]?.text ?? "");
  const combined = [base, options.appendSystem]
    .filter((part): part is string => part !== undefined && part.length > 0)
    .join("\n\n");
  return combined.length > 0 ? [textPart(combined)] : [];
};
