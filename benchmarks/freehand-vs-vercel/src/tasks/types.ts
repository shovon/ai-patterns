export interface BenchTask {
  id: string;
  category: "terminal" | "desktop";
  title: string;
  /** Task prompt given to the agent. */
  prompt: string;
  /** Bash script run inside the fresh container before the agent starts. */
  setupScript: string;
  /** Bash script run inside the container after the agent finishes (exit 0 = PASS). */
  verifyScript: string;
  defaultMaxTurns: number;
  defaultMaxDollars: number;
}
