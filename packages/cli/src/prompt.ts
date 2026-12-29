// Prompt seam: neutral default system prompt and `--system` / `--append-system` composition.

import { textPart, type TextPart } from "@ai-patterns/conversation";

export const defaultSystem = (cwd?: string): readonly TextPart[] => [
  textPart(
    `You work in a loop through one tool: bash(command, timeout_s?). A turn with no command ends the run and returns your final answer.${cwd ? ` Commands run in ${cwd}.` : ""}`,
  ),
];

export type SystemPromptOptions = {
  readonly cwd?: string;
  readonly system?: string;
  readonly appendSystem?: string;
};

export const composeSystemPrompt = (
  options: SystemPromptOptions = {},
): readonly TextPart[] => {
  const base =
    options.system !== undefined
      ? options.system
      : defaultSystem(options.cwd)[0]!.text;
  const combined = [base, options.appendSystem]
    .filter((part): part is string => part !== undefined && part.length > 0)
    .join("\n\n");
  return combined.length > 0 ? [textPart(combined)] : [];
};
