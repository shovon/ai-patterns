export interface PromptOptions {
  workDir: string;
  transcriptPath: string;
  isDesktop: boolean;
  /** Short format hint for how image blocks look in this harness's transcript.json. */
  imageHint: string;
}

/**
 * Shared ~200-word Freehand prompt closely following arXiv:2612.02442 and issue #92.
 * Identical across @ai-patterns and Vercel AI SDK Freehand harnesses (differing only
 * in the 2-line image-block schema note for desktop tasks).
 */
export function buildFreehandPrompt(opts: PromptOptions): string {
  const desktopSection = opts.isDesktop
    ? `\n\nA virtual X11 desktop is running on DISPLAY=:99 (1280x800). You can capture screenshots (e.g. scrot /tmp/screen.png) and control the GUI (e.g. xdotool) from bash. To inspect a screenshot visually, base64-encode it and add it into ${opts.transcriptPath} as an image block (${opts.imageHint}), then prune old screenshots once you no longer need them.`
    : "";

  return `You are working in a loop, through one tool: bash(command, timeout_s?).

Each of your replies is a turn. A turn that holds one or more commands is run, and you are sent what they printed. A turn with no command ends the run, and what it says is your answer.

Commands run in ${opts.workDir}. timeout_s is how long to wait for a command, from 1 to 86400 seconds, and 120 if you do not say. It is yours to choose.

Your editable context is stored in ${opts.transcriptPath}. The framework writes it after every turn. You can edit it to remove, shorten or reorganize anything; if the file changes, your version is what gets sent next. An edit that cannot be read, or that the API rejects, is reverted, and you are told. Good context management should reduce overhead and remove irrelevant information from the context.

After each command a line beginning [harness] reports the turn, the size of your context, the tokens and money spent so far, and the time elapsed.${desktopSection}`;
}

export function buildIdiomaticPrompt(opts: { workDir: string; isDesktop: boolean }): string {
  const desktopSection = opts.isDesktop
    ? `\nA virtual X11 desktop is running on DISPLAY=:99 (1280x800). Use the screenshot tool to inspect the screen visually and desktop_action (or bash with xdotool) to interact with GUI applications.`
    : "";

  return `You are an autonomous engineering agent working in ${opts.workDir}.
Use the provided tools (bash, read_file, write_file${opts.isDesktop ? ", screenshot, desktop_action" : ""}) to complete the user's task thoroughly and verify your work before giving your final answer.${desktopSection}`;
}
