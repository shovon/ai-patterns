# Hardening the Transcript

Chapter 4 handles corrupt JSON, malformed shapes, and orphaned tool pairs locally, and `loopWith()` already gives you two invariants for free:

- **In-flight `reply` protection:** `loopWith()` keeps the active `model(tool_call)` turn off `session` while `bash` runs, so appending a new `user` message (such as a base64 screenshot) to `transcript.json` never wedges between a `tool_call` and its upcoming `tool_result`.
- **Paused turns (`end === "pause"`):** `loopWith()` automatically continues paused turns (such as Anthropic `pause_turn` or Gemini `requires_continuation`) and persists each segment before yielding `End`.

Three edge cases remain before the harness handles real multi-provider sessions reliably:

1. **Thinking blocks, bulky metadata, and crash-safe writes:** When extended or adaptive thinking is enabled, writing thinking blocks into `transcript.json` causes three problems:
   - **Anthropic `reasoning_extraction` refusals:** If the model prints `transcript.json` via `bash`, its own thinking enters a `tool_result`, triggering an Anthropic refusal (`end: "refusal"`, `turn.details?.anthropic?.stop_details?.category === "reasoning_extraction"`). Once persisted in history, subsequent requests keep being refused until that tool result is removed.
   - **Prefix-bound thinking signatures:** Anthropic binds signed `thinking` blocks to the preceding conversation prefix; editing earlier turns invalidates later thinking blocks and triggers HTTP `400` unless you strip them or opt into Anthropic's [`thinking.block_binding.prefix_mismatch_behavior: "drop_block"`](/providers/anthropic/betas-and-options#thinking-block-binding) beta—yet Anthropic still requires intact `thinking` blocks across unedited tool turns and `pause_turn` continuations.
   - **Noise and partial writes:** Opaque thinking signatures, per-message `details`/`usage`, and `tool_call.details` add kilobytes of noise to `transcript.json`, and non-atomic `writeFileSync` can leave half-written JSON if a process is killed mid-write.
2. **Policy invariants:** Beyond syntax and wire structure, you may want to enforce application rules on model edits (for example, keeping `message[0]`, the original user task, immutable).
3. **API rejections and flaky responses:** Valid JSON that passes local checks can still trigger a server-side HTTP `400` (for example, emptying `transcript.json` to `[]` so the next request starts with a `"model"` turn), while real networks also produce transient `429`/`5xx` failures and occasional silent empty replies.

## Storage Projection & Atomic Writes (`stripForStorage`, `write`)

Update the imports at the top of `transcript.ts` to add `mkdirSync`, `renameSync`, `dirname`, and [`stripForStorage`](/guide/settings-and-history#storage-projection-native-restoration-stripforstorage-restorenative) from `@ai-patterns/conversation`:

<<< ./transcript.ts#imports

`stripForStorage(messages)` removes `reasoning` parts, vendor-opaque `native` parts, per-message `details`/`usage`, and `tool_call.details` from `"model"` messages—dropping any model turn whose `content` becomes empty—without hardcoding vendor schemas. Pair it with an atomic write (`${file}.tmp` followed by `renameSync`) so `transcript.json` stays compact, editable, portable across providers, and crash-safe (see [Functional Core, Imperative Shell](/foundations/functional-core)):

<<< ./transcript.ts#write-atomic

## Preserving Native State Across Mid-Loop Edits (`restoreNative`)

Because `stripForStorage()` drops opaque `NativePart` blocks and `tool_call.details` before writing `transcript.json`, an in-loop edit on disk (such as trimming a verbose tool result) would otherwise drop signed thinking blocks or Gemini thought signatures from earlier model turns in the active tool chain.

[`restoreNative(edited, live)`](/guide/settings-and-history#storage-projection-native-restoration-stripforstorage-restorenative) in `@ai-patterns/conversation` solves this by matching post-last-user tool-calling model turns by their `tool_call.id` sequence—restoring unedited turns verbatim (preserving exact part order) and re-attaching `native` blocks and `tool_call.details` onto edited turns.

## Hardened Session (`freehandSession`)

Implement `freehandSession()` as a `Session & RollbackHandle`—still with zero changes to `agentWith()`:

- **Single sync point (`project`):** Every state transition (`set`, `commitTurn`, `rollback`) updates `live` in memory, projects `disk = stripForStorage(next)`, and atomically writes `transcript.json` so memory and disk never drift.
- **Edit detection, policy, and restoration:** On `commitTurn()`, if `transcript.json` changed during `bash`, `freehandSession()` runs optional `policy(beforeDisk, edited)`, restores active post-last-user vendor state via `restoreNative(edited, beforeLive)`, validates the combined history, and arms a one-turn `fallback` snapshot.
- **`RollbackHandle` (`accept` & `rollback`):** Exposes `{ accept, rollback }` directly so [`@ai-patterns/resilience`](/packages/resilience)'s `withRollback(session)` plugs in with no glue wrappers.

<<< ./step-5.ts#run

## Composing Model Resilience (`pipe`, `retryTransient`, `retryEmpty`, `withRollback`)

Instead of hand-rolling retry loops and error matchers inside the harness, compose three `Provider -> Provider` combinators from [`@ai-patterns/resilience`](/packages/resilience) left-to-right with `pipe()` around the inner `model`:

```ts
import {
  pipe,
  retryEmpty,
  retryTransient,
  withRollback,
} from "@ai-patterns/resilience";

const resilientModel = pipe(
  model,
  retryTransient(),
  retryEmpty(),
  withRollback(session),
);
const agent = agentWith(resilientModel, tools, session, strictSequential);
```

Each combinator enforces one focused invariant:

| Combinator | Behavior & Invariants |
| --- | --- |
| **`retryTransient()`** | Exponential backoff on pre-stream HTTP `429`, `5xx`, and transient network failures (`isTransientError`). Never retries after yielding a chunk, and aborts immediately when `request.signal` fires. |
| **`retryEmpty()`** | Retries silent empty replies (zero non-whitespace text and zero `tool_call`s). Streams display-only `reasoning` live while buffering `native`, whitespace, and `End` until real content arrives; preserves intentional `pause` and `length` stops; exposes `onDiscard(end)` for billing discarded attempts (wired in Chapter 6). |
| **`withRollback(session)`** | Clears `fallback` via `session.accept()` on the first streamed chunk. On a pre-stream error matching `isRevertable(err)` (HTTP `400`, `TypeError`, `invalid_request_error`, `INVALID_ARGUMENT`), calls `session.rollback(err)` once to restore `fallback` with a `[harness]` revert notice and retries the turn. Explicitly excludes policy blocks (`prohibited_content`) and context-length overflow errors so an insufficient compaction is never reverted back to a larger history. |

## Sanity Check: Deterministic HTTP `400` Rollback

You cannot reliably force a live model to trigger an HTTP `400` on command, so verify `withRollback(session)` + `freehandSession()` recovery with a 15-line fake `Provider`:

<<< ./freehand.test.ts#test-ch5-400

Next: [Resource Meter & Budgets](/patterns/freehand/meter-and-budgets).
