# Hardening the Transcript

Chapter 4 handles corrupt JSON, malformed shapes, and orphaned tool pairs locally, and `loopWith()` already gives you two invariants for free:

- **In-flight `reply` protection:** `loopWith()` keeps the active `model(tool_call)` turn off `session` while `bash` runs, so appending a new `user` message (such as a base64 screenshot) to `transcript.json` never wedges between a `tool_call` and its upcoming `tool_result`.
- **Paused turns (`end === "pause"`):** `loopWith()` automatically continues paused turns (such as Anthropic `pause_turn` or Gemini `requires_continuation`) and persists each segment before yielding `End`.

Three transcript edge cases remain before the harness handles real multi-provider sessions reliably:

1. **Thinking blocks, bulky metadata, and crash-safe writes:** When extended or adaptive thinking is enabled, writing thinking blocks into `transcript.json` causes three problems:
   - **Anthropic `reasoning_extraction` refusals:** If the model prints `transcript.json` via `bash`, its own thinking enters a `tool_result`, triggering an Anthropic refusal (`end: "refusal"`, `turn.details?.anthropic?.stop_details?.category === "reasoning_extraction"`). Once persisted in history, subsequent requests keep being refused until that tool result is removed.
   - **Prefix-bound thinking signatures:** Anthropic binds signed `thinking` blocks to the preceding conversation prefix; editing earlier turns invalidates later thinking blocks and triggers HTTP `400` unless you strip them or opt into Anthropic's [`thinking.block_binding.prefix_mismatch_behavior: "drop_block"`](/providers/anthropic/betas-and-options#thinking-block-binding) beta—yet Anthropic still requires intact `thinking` blocks across unedited tool turns and `pause_turn` continuations.
   - **Noise and partial writes:** Opaque thinking signatures, per-message `details`/`usage`, and `tool_call.details` add kilobytes of noise to `transcript.json`, and non-atomic `writeFileSync` can leave half-written JSON if a process is killed mid-write.
2. **Policy invariants:** Beyond syntax and wire structure, you may want to enforce application rules on model edits (for example, keeping `message[0]`, the original user task, immutable).
3. **Server-side HTTP `400` and provider validation rejections:** Valid JSON that passes local checks can still violate vendor-specific rules (for example, emptying `transcript.json` to `[]` so the next request starts with a `"model"` turn), or trigger a provider serialization error on the combined history.

## Stripping Reasoning, Native State & Atomic Writes (`stripForDisc`, `write`)

Update the imports at the top of `transcript.ts` to add `mkdirSync`, `renameSync`, `dirname`, `isNative`, `isReasoning`, `isToolCall`, and `Part`:

<<< ./transcript.ts#imports

Providers only read `content` when resending previous turns—`details` and `usage` on `ModelMessage` (and `details` on `tool_call` parts) are not needed in the editable transcript. Filtering them out alongside `isReasoning(p)` and `isNative(p)` (dropping every vendor's opaque reasoning/native state without inspecting `NativePart.value` or hardcoding vendor schemas, plus dropping any model turn whose `content` becomes empty), then writing to `${file}.tmp` and renaming into place, keeps `transcript.json` compact, editable, future-model-tolerant, and crash-atomic across any provider (see [Functional Core, Imperative Shell](/foundations/functional-core)):

<<< ./transcript.ts#strip-for-disc

## Preserving Native State Across Mid-Loop Edits (`restoreNative`)

Because `stripForDisc()` strips opaque `NativePart` blocks before writing `transcript.json`, an in-loop edit on disk (such as trimming a verbose tool result) would otherwise drop signed thinking or encrypted reasoning items from earlier model turns in the active tool chain. `restoreNative()` matches post-last-user model turns by their `tool_call` IDs—restoring unedited turns verbatim to preserve exact part ordering and prepending native blocks onto edited turns:

<<< ./transcript.ts#restore-native

## Detecting Revertable Rejections (`isHttp400` & `isRevertable`)

Only roll back on bad-edit rejections—never swallow transient `429` rate limits, `5xx` outages, or network errors as bad edits. `isHttp400()` handles Anthropic/OpenAI (`status`), proxies (`statusCode`), and Gemini (`INVALID_ARGUMENT` in `err.message`), and `isRevertable()` additionally catches local `TypeError` and provider serializer errors (`anthropic:`, `openai:`, `gemini:`):

<<< ./transcript.ts#is-http-400

## Hardened Session & Rollback Decorator (`step-5.ts`)

Split the hardened behavior cleanly across two orthogonal pieces—still with zero changes to `agentWith()`:

1. **`freehandSession()`:** Funnels every state change (`set`, `commitTurn`, `rollback`) through a single `project(next)` helper so memory and `transcript.json` can never drift out of sync. When `transcript.json` changes during `bash`, `commitTurn()` runs optional `policy(beforeDisk, edited)` checks, restores post-last-user `NativePart` blocks with `restoreNative()`, validates the combined history, and arms a one-turn `fallback` snapshot.
2. **`withRollback(model, onAccept, onReject)`:** A generic pre-stream rejection retry decorator on the inner `model` `Provider` seam. Once `model` yields its first chunk, `onAccept()` clears `fallback`; if `model` throws `isRevertable(err)` before streaming, `onReject(err)` rolls back `session`, re-projects `transcript.json` with a `[harness]` revert notice, and retries once with the recovered `messages`.

<<< ./step-5.ts#run

## Sanity Check: Deterministic HTTP `400` Rollback

You cannot reliably force a live model to trigger an HTTP `400` on command, so test `withRollback` + `freehandSession` recovery with a 15-line fake `Provider`:

<<< ./freehand.test.ts#test-ch5-400

Next: [Resource Meter & Budgets](/patterns/freehand/meter-and-budgets).
