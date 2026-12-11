# Hardening the Transcript

Chapter 4 handles corrupt JSON, malformed shapes, and orphaned tool results locally. Four real production edge cases remain before the transcript loop is truly resilient:

1. **Appending new `user` messages during `bash`:** In desktop/multimodal workflows, a `bash` command often appends a new `user` message (such as a base64 screenshot) to the end of `transcript.json`. If the active `model(tool_call)` turn is already at the tail of `transcript.json`, that appended `user` message splits the `tool_call` from its upcoming `tool_result`.
2. **Thinking blocks and bulky metadata:** When extended/adaptive thinking is enabled, signed Anthropic `thinking` blocks break if earlier turns are edited and bloat `transcript.json` with unreadable signatures.
3. **Paused turns (`end === "pause"`):** A model turn that pauses mid-work has no pending tool calls (`pendingToolCalls` checks `end === "stop"`), so the Chapter 4 loop would exit early instead of resending history to continue.
4. **Server-side HTTP `400` rejections:** Valid JSON that passes local checks can still violate vendor-specific rules (for example, emptying `transcript.json` to `[]` so the next request starts with a `"model"` turn).

## Stripping Thinking & Metadata (`stripForDisc`)

Providers only read `content` when resending previous turns—`details` and `usage` on `ModelMessage` are never sent back. Filtering out `reasoning` parts, vendor thinking `native` parts, and non-sent metadata inside `write()` keeps `transcript.json` compact and editable across Anthropic, OpenAI, and Gemini (see [Functional Core, Imperative Shell](/foundations/functional-core)):

<<< ./transcript.ts#strip-for-disc

## Detecting Vendor HTTP `400` Rejections (`isHttp400`)

Only roll back on client/request-shape rejections (`400`)—never swallow transient `429` rate limits, `5xx` outages, or network errors as bad edits. `isHttp400()` handles Anthropic/OpenAI (`status`), proxies (`statusCode`), and Gemini (`INVALID_ARGUMENT` in `err.message`):

<<< ./transcript.ts#is-http-400

## Hardened Loop (`step-5.ts`)

Four strictly additive changes harden the loop:

1. **Keep the active `reply` off disk while tools run:** Write `reply` immediately only when the turn is finished (`calls.length === 0`) or paused. While tools execute, `transcript.json` holds only completed turns; afterward, re-attach `[...edited, ...reply, { from: "tool", content: results }]`. This also removes the need for the *"never edit the last message"* rule in `system`.
2. **Switch to `write()`** so every save runs `stripForDisc()`.
3. **Continue on `end === "pause"`** and collect final answer text across all trailing `"model"` turns (matching `text()`).
4. **Track `fallback` across one model call:** Save `{ before: [...before, ...reply], results }` only when `edited` differs from `before`. If `collect(model(...))` throws `isHttp400(err)` while `fallback` is set, call `revert(...)`, clear `fallback`, and `continue` to retry once.

<<< ./step-5.ts#run

## Sanity Check: Deterministic HTTP `400` Rollback

You cannot reliably force a live model to trigger an HTTP `400` on command, so test `fallback` recovery with a 15-line fake `Provider`:

<<< ./freehand.test.ts#test-ch5-400

Next: [Resource Meter & Budgets](/patterns/freehand/meter-and-budgets).
