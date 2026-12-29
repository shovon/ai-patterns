# Freehand Agent Harness: Single-Turn Call

This seven-part walkthrough builds a minimal **Freehand** agent harness (inspired by *Freehand: The Bitter Lesson Comes to Agent Harnesses*, arXiv:2612.02442) on top of `@ai-patterns/conversation`, `@ai-patterns/agent-loop`, and `@ai-patterns/provider-anthropic`.

Treat Freehand here as a **starting-point pattern**, not a finished product or the final word in harness design. Rather than locking a frontier model into fixed workflows, specialized tool suites, and hardcoded compaction thresholds upfront, Freehand gives the model three clean primitives:

1. **A single shell tool (`bash`)** with model-chosen command timeouts and sequential dispatch.
2. **An editable transcript on disk (`transcript.json`)** managed by a `Session` that re-reads before every model turn, with automatic rollback on invalid edits.
3. **A factual resource meter (`[harness] ...`)** appended once per turn into committed history showing turn count, context tokens, cache share, dollar spend, and elapsed time—while keeping live UI tool outputs pure.

Every chapter starts from the previous working program, hits one concrete limitation, and upgrades either the `Session` or a `Provider` decorator without rewriting the loop—ending with [Going Beyond Freehand](/patterns/freehand/complete-and-deploy#going-beyond-freehand) so you can extend this baseline with domain tools, custom truncation policies, multi-vendor routing, or sub-agents as your requirements grow. Each stage keeps its helpers exported and testable with plain [`standIn()`](/patterns/#test-stand-ins-standin) fakes so you can verify edge cases (corrupt JSON, HTTP `400` rollback, paused turns, token budgets) deterministically without spending API credits.

> [!NOTE]
> **Frontier-model scope & what editable memory buys:** A central finding of *Freehand* (`arXiv:2612.02442`) is a *crutch-to-cage* reversal: removing preset workflows and specialized tools helps **frontier** models outperform heavily scaffolded harnesses at lower cost, whereas **smaller or lower-tier** models still perform better with structured tool suites and guardrails. In the paper's ablations, execution freedom drives the accuracy gains, while the editable transcript and resource meter primarily reduce cost on long-horizon or bulky-output tasks. See [Paper and Reference Alignment Notes](/patterns/freehand/complete-and-deploy#paper-and-reference-alignment-notes) in Chapter 7 for full tradeoffs.

> [!TIP]
> **Reusable packages & running via `aip`:** This walkthrough builds each helper inline so every line stays transparent. In production harnesses, import the extracted primitives directly from [`@ai-patterns/conversation`](/guide/settings-and-history#storage-projection-native-restoration-stripforstorage-restorenative) (`stripForStorage`, `restoreNative`), [`@ai-patterns/agent-loop`](/packages/agent-loop#capped-checkbudget) (`capped`, `withPromptGuard`), [`@ai-patterns/resilience`](/packages/resilience) (`pipe`, `retryTransient`, `retryEmpty`, `withRollback`, `isRevertable`), and [`@ai-patterns/catalog`](/packages/catalog) (`buildCatalog`, `createMeter`). Or run Freehand out-of-band on `npx @ai-patterns/cli` (`aip`), which ships with a neutral default prompt and supports `aip --meter --append-system <freehand.md>` (see [`packages/cli/README.md`](https://github.com/shovon/ai-patterns/blob/main/packages/cli/README.md#recreating-freehand-out-of-band)).

## Chapter Map

| Chapter | Focus | Key Addition |
|---|---|---|
| **1. Single-Turn Call** *(this page)* | Baseline setup and one-shot completion | `text(claude(...))` |
| [2. Shell Tool & Agent Loop](/patterns/freehand/shell-and-loop) | Executing `bash` sequentially as a `Provider` | `bashSimpleIn()`, `memorySession()`, `strictSequential`, `agentWith()` |
| [3. Disk-Backed History](/patterns/freehand/disk-history) | Swapping in a disk-backed `Session` with zero loop changes | `readNaive()`, `writeNaive()`, `naiveDiskSession()`, self-editing for free |
| [4. Prompt Rules & Boundary Parsing](/patterns/freehand/boundary-parsing) | Surviving malformed model edits locally | `parseMessages()`, `parseHistory()`, `validateHistory()`, `validatedDiskSession()` |
| [5. Hardening the Transcript](/patterns/freehand/hardening) | Transcript invariants, native state & HTTP `400` rollback | `stripForDisc()`, `restoreNative()`, atomic `write()`, `freehandSession()`, `withRollback()` |
| [6. Resource Meter & Budgets](/patterns/freehand/meter-and-budgets) | Live telemetry, safety limits, and spend caps | `meter.ts`, `capped()`, `bashWith()`, `localExec()`, `clipOutput()`, `cleanEnv()` |
| [7. Complete Code, Deployment & Next Steps](/patterns/freehand/complete-and-deploy) | Full streaming `Provider`, provider swapping, containers, and benchmarks | Copy-pasteable `main.ts` + `meter.ts`, OpenAI/Gemini/Ollama swap, microVM isolation, benchmark link |

## Project Setup

Install the core package, the agent utilities, and the Anthropic provider plus SDK (targeting Node 26+ with native TypeScript execution):

```sh
npm init -y && npm pkg set type=module
npm install @ai-patterns/conversation @ai-patterns/agent-loop @ai-patterns/provider-anthropic @anthropic-ai/sdk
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
