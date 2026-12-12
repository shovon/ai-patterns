# Hardening the Transcript

Chapter 4 handles corrupt JSON, malformed shapes, and orphaned tool pairs locally. Four transcript edge cases remain before the loop handles real multi-provider sessions reliably:

1. **Appending new `user` messages during `bash`:** In desktop/multimodal workflows, a `bash` command often appends a new `user` message (such as a base64 screenshot) to the end of `transcript.json`. If the active `model(tool_call)` turn is already at the tail of `transcript.json`, that appended `user` message splits the `tool_call` from its upcoming `tool_result`.
2. **Thinking blocks, bulky metadata, and crash-safe writes:** When extended/adaptive thinking is enabled, signed Anthropic `thinking` blocks break if earlier turns are edited and bloat `transcript.json` with unreadable signatures—yet Anthropic requires intact `thinking` blocks across unedited tool turns and `pause_turn` continuations. Per-message `details`/`usage` and `tool_call.details` also add kilobytes of noise, and non-atomic `writeFileSync` can leave half-written JSON if a process is killed mid-write.
3. **Paused turns (`end === "pause"`):** Providers emit `end: "pause"` when a reply spans multiple requests (such as Anthropic `pause_turn` or Gemini `requires_continuation`). Because `pendingToolCalls()` requires `end === "stop"`, the Chapter 4 loop would exit early instead of continuing and joining the reply's text.
4. **Server-side HTTP `400` and provider validation rejections:** Valid JSON that passes local checks can still violate vendor-specific rules (for example, emptying `transcript.json` to `[]` so the next request starts with a `"model"` turn), or trigger a provider serialization error on the combined history.

## Stripping Reasoning, Native State & Atomic Writes (`stripForDisc`, `write`)

Update the imports at the top of `transcript.ts` to add `mkdirSync`, `renameSync`, `dirname`, `isNative`, `isReasoning`, and `Part`:

<<< ./transcript.ts#imports

Providers only read `content` when resending previous turns—`details` and `usage` on `ModelMessage` (and `details` on `tool_call` parts) are not needed in the editable transcript. Filtering them out alongside `isReasoning(p)` and `isNative(p)` (dropping every vendor's opaque reasoning/native state without inspecting `NativePart.value` or hardcoding vendor schemas, plus dropping any model turn whose `content` becomes empty), then writing to `${file}.tmp` and renaming into place, keeps `transcript.json` compact, editable, future-model-tolerant, and crash-atomic across any provider (see [Functional Core, Imperative Shell](/foundations/functional-core)):

<<< ./transcript.ts#strip-for-disc

## Preserving Native State Across Mid-Loop Edits (`restoreNative`)

Because `stripForDisc()` strips opaque `NativePart` blocks before writing `transcript.json`, an in-loop edit on disk (such as trimming a verbose tool result) would otherwise drop signed thinking or encrypted reasoning items from earlier model turns in the active tool chain. `restoreNative()` matches post-last-user model turns by their `tool_call` IDs—restoring unedited turns verbatim to preserve exact part ordering and prepending native blocks onto edited turns:

<<< ./transcript.ts#restore-native

## Detecting Revertable Rejections (`isHttp400` & `isRevertable`)

Only roll back on bad-edit rejections—never swallow transient `429` rate limits, `5xx` outages, or network errors as bad edits. `isHttp400()` handles Anthropic/OpenAI (`status`), proxies (`statusCode`), and Gemini (`INVALID_ARGUMENT` in `err.message`), and `isRevertable()` additionally catches local `TypeError` and provider serializer errors (`anthropic:`, `openai:`, `gemini:`):

<<< ./transcript.ts#is-http-400

## Hardened Loop (`step-5.ts`)

Four strictly additive changes harden the loop:

1. **Keep the active `reply` off disk while tools run, and preserve opaque `NativePart` state across tool loops and mid-loop edits:** While tools execute, `transcript.json` holds only completed turns (`stripForDisc()`'d via `write()`); afterward, read with `required = true` (catching `rm transcript.json` locally). When `transcript.json` is unchanged, keep the in-memory `history`; when `transcript.json` changes, call `restoreNative(edited, beforeLive)` to re-attach opaque `NativePart` blocks (such as signed thinking or encrypted reasoning items) onto surviving post-last-user `model` turns—restoring unedited turns verbatim to preserve exact part order—so mid-loop compaction edits (like trimming a verbose tool result) do not lose vendor state required in the active tool chain, then validate via `validateHistory()` and save atomically. This also removes the need for the *"never edit the last message"* rule in `system`.
2. **Switch to `write()`** so every save runs `stripForDisc()` (never writing empty `content: []` turns) and atomic `renameSync`, and pass `write` to `revert()`.
3. **Continue cleanly on `end === "pause"`:** Resume paused turns directly (matching [`loop()`](/patterns/agent-loop) in `@ai-patterns/agent-loop`), and join text across trailing consecutive model turns after the loop finishes. Application policies for `max_tokens` (`end === "length"`) truncation are intentionally left out of the core loop and covered in [Going Beyond Freehand](/patterns/freehand/complete-and-deploy#going-beyond-freehand).
4. **Track `fallback` across one model call:** Save `{ before: [...beforeLive, ...reply], results }` only when `edited` differs from `beforeDisk`. If `collect(model(...))` throws `isRevertable(err)` while `fallback` is set, restore both disk and `history` via `revert(...)`, clear `fallback`, and `continue` to retry once.

<<< ./step-5.ts#run

## Sanity Check: Deterministic HTTP `400` Rollback

You cannot reliably force a live model to trigger an HTTP `400` on command, so test `fallback` recovery with a 15-line fake `Provider`:

<<< ./freehand.test.ts#test-ch5-400

Next: [Resource Meter & Budgets](/patterns/freehand/meter-and-budgets).
