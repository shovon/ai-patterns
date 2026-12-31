# Freehand Agent Harness: Single-Turn Call

This seven-part walkthrough builds a minimal **Freehand** agent harness (inspired by *Freehand: The Bitter Lesson Comes to Agent Harnesses*, arXiv:2612.02442) on top of `@ai-patterns/conversation`, `@ai-patterns/agent-loop`, `@ai-patterns/resilience`, `@ai-patterns/catalog`, and `@ai-patterns/provider-anthropic`.

Treat Freehand here as a **starting-point pattern**, not a finished product or the final word in harness design. Rather than locking a frontier model into fixed workflows, specialized tool suites, and hardcoded compaction thresholds upfront, Freehand gives the model three clean primitives:

1. **A single shell tool (`bash`)** with model-chosen command timeouts and sequential dispatch.
2. **An editable transcript on disk (`transcript.json`)** managed by a `Session` that re-reads before every model turn, with automatic rollback on invalid edits.
3. **A factual resource meter (`[harness] ...`)** appended once per turn into committed history showing turn count, context tokens, cache share, dollar spend, and elapsed time—while keeping live UI tool outputs pure.

Every chapter starts from the previous working program, hits one concrete limitation, and upgrades either the `Session` or a `Provider` combinator without rewriting the loop—ending with [Going Beyond Freehand](/patterns/freehand/complete-and-deploy#going-beyond-freehand) so you can extend this baseline with domain tools, custom truncation policies, multi-vendor routing, or sub-agents as your requirements grow. Each stage keeps its Freehand-specific helpers exported and testable with plain [`standIn()`](/patterns/#test-stand-ins-standin) fakes so you can verify edge cases (corrupt JSON, HTTP `400` rollback, paused turns, token budgets) deterministically without spending API credits.

> [!NOTE]
> **Frontier-model scope & what editable memory buys:** A central finding of *Freehand* (`arXiv:2612.02442`) is a *crutch-to-cage* reversal: removing preset workflows and specialized tools helps **frontier** models outperform heavily scaffolded harnesses at lower cost, whereas **smaller or lower-tier** models still perform better with structured tool suites and guardrails. In the paper's ablations, execution freedom drives the accuracy gains, while the editable transcript and resource meter primarily reduce cost on long-horizon or bulky-output tasks. See [Paper and Reference Alignment Notes](/patterns/freehand/complete-and-deploy#paper-and-reference-alignment-notes) in Chapter 7 for full tradeoffs.

> [!TIP]
> **Running Freehand out-of-band via `aip`:** This walkthrough builds a custom harness directly on `@ai-patterns/*` combinators. If you want a ready-made headless CLI/RPC runner instead, `npx @ai-patterns/cli` (`aip`) ships with a neutral default prompt and recreates Freehand out-of-band via `aip --tool-server aip-bash-mcp --auto-approve --append-system <freehand.md> --post-turn <freehand-meter.mjs> "<prompt>"` (or with `--mode rpc`)—see [Out-of-Band Freehand Self-Managed Memory](/packages/cli#out-of-band-freehand-self-managed-memory).

## Chapter Map

| Chapter | Focus | Key Addition |
|---|---|---|
| **1. Single-Turn Call** *(this page)* | Baseline setup and one-shot completion | `text(claude(...))` |
| [2. Shell Tool & Agent Loop](/patterns/freehand/shell-and-loop) | Executing `bash` sequentially as a `Provider` | `bashSimpleIn()`, `memorySession()`, `strictSequential`, `agentWith()` |
| [3. Disk-Backed History](/patterns/freehand/disk-history) | Swapping in a disk-backed `Session` with zero loop changes | `readNaive()`, `writeNaive()`, `naiveDiskSession()`, self-editing for free |
| [4. Prompt Rules & Boundary Parsing](/patterns/freehand/boundary-parsing) | Surviving malformed model edits locally | `parseMessages()`, `parseHistory()`, `validateHistory()`, `validatedDiskSession()` |
| [5. Hardening the Transcript](/patterns/freehand/hardening) | Transcript invariants, native state & resilience combinators | `stripForStorage()`, `restoreNative()`, atomic `write()`, `freehandSession()`, `pipe()`, `retryTransient()`, `retryEmpty()`, `withRollback()` |
| [6. Resource Meter & Budgets](/patterns/freehand/meter-and-budgets) | Live telemetry, safety limits, and spend caps | `createMeter()`, `withMeter()`, `capped()`, `withPromptGuard()`, `bashWith()`, `localExec()`, `clipOutput()`, `cleanEnv()` |
| [7. Complete Code, Deployment & Next Steps](/patterns/freehand/complete-and-deploy) | Standalone streaming `Provider`, catalog/provider swapping, containers, and benchmarks | Copy-pasteable `main.ts`, `@ai-patterns/catalog` & direct vendor swap, microVM isolation, benchmark link |

## Project Setup

Install the core packages, resilience and catalog combinators, and the Anthropic provider plus SDK (targeting Node 26+ with native TypeScript execution):

```sh
npm init -y && npm pkg set type=module
npm install @ai-patterns/conversation @ai-patterns/agent-loop @ai-patterns/resilience @ai-patterns/catalog @ai-patterns/provider-anthropic @anthropic-ai/sdk
```

Set `ANTHROPIC_API_KEY` in your environment before running live calls.

## Baseline: One Model Hit

Start with the simplest possible single-turn call in `main.ts`—no tools, no loop, and no persistence:

```ts
// main.ts
import Anthropic from "@anthropic-ai/sdk";
import { text, textPart, user } from "@ai-patterns/conversation";
import { anthropic } from "@ai-patterns/provider-anthropic";

const claude = anthropic(new Anthropic());
const settings = { model: "claude-opus-5-5", max_tokens: 1024 };

const answer = await text(
  claude({
    system: [textPart("Answer concisely.")],
    messages: [user(textPart("Why is the sky blue?"))],
    settings,
  }),
);

console.log(answer);
```

Run it with `node main.ts`. Every provider in `ai-patterns` shares the exact same `(request) => AsyncIterable<Part | End>` contract, so swapping Anthropic for OpenAI or Gemini only changes the client constructor and `settings`.

Next: [Shell Tool & Agent Loop](/patterns/freehand/shell-and-loop).
