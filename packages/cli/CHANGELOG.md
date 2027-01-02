# @ai-patterns/cli

## 0.7.0

### Minor Changes

- e8e16dd: Allow prompt-less continuation of interrupted `user`, `tool`, `pause`, and pending-`tool_call` transcripts for turn-level crash recovery across `--resume` / `-c`, `--messages`, and `--mode rpc`:
  
  - **`classifyTranscript()` and `Runner.continue()`:** Classifies transcripts as `"empty" | "resumable" | "completed"` and continues interrupted turns without appending a synthetic `user` message (zero changes to `@ai-patterns/agent-loop`, preserving prior committed turns on abort/rollback and accounting `--max-turns` via `turnsSinceLastUser`).
  - **One-shot `--resume <path>` / `-c` and `--messages`:** Prompt-less `--resume` / `-c` auto-continues interrupted sessions (preserving paused text in `finalText`) and exits `0` idempotently on already-completed sessions with zero LLM calls; `--messages` accepts prompt-less `tool`, `pause`, and pending-`tool_call` histories; `PrintRunStartEvent.input` and `ParsedMessagesInput.prompt` are optional.
  - **RPC `continue` command:** Adds `{ type: "continue", id?, traceparent? }` to `--mode rpc` with synchronous pre-`launchRun()` validation.
- fa3cbf8: Add Unix-composable observability and distributed tracing seams to `@ai-patterns/cli` (`aip`) with zero observability SDK dependencies:
  
  - **Persistent stdio monitor (`--observer <cmd>`, `AIP_OBSERVER`, `--no-observer`):** Repeatable read-only monitor receiving the full LF-delimited NDJSON event stream on `stdin` without touching `stdout`, with fail-soft bounded queuing, `2s` EOF flush grace on shutdown, automatic `AIP_OBSERVER` propagation to `--tool-server` and `--post-turn` children (plain string for 1 observer, JSON array for >1), and recursion-safe stripping inside observer subprocesses.
  - **Event timestamps & W3C `TRACEPARENT` correlation:** Stamps monotonic epoch-ms `ts`, `traceId`, `spanId`, and `parentSpanId` across `--emit-events`, `--mode rpc`, and `--observer` events, includes sanitized prompt `input` on `run_start` (omitting raw base64 `FilePart.data`), preserves `{ traceId, runSpanId }` across RPC `approval_needed` → `resume` (with optional per-prompt `traceparent`), and forwards `traceparent` via `--tool-server` `params._meta.aip.traceparent` and `--post-turn` `TRACEPARENT` env / JSON.
- ae62fcd: Remove the built-in interactive TUI (`tui.ts`, `tui-components.ts`, `@earendil-works/pi-tui`, `chalk`) and TUI-only `auth.json` / `settings.json` / `history.json` storage, making `@ai-patterns/cli` (`aip`) a strictly headless Unix agent runtime:
  
  - **One-shot mode is now the default:** Run `aip "prompt"` or pipe `stdin` directly; the `-p` / `--print` flag is removed.
  - **Env and `models.json` configuration only:** Credentials and default models resolve from environment variables, `./.env`, `AI_PATTERNS_MODEL`, `--model`, and `~/.config/ai-patterns/models.json`.
  - **Enriched RPC `run_start` metadata:** `--mode rpc` now emits `{ type: "run_start", model, sessionId, sessionFile?, cwd }` (`sessionFile` omitted under `--no-session`), aligning with `--emit-events` for external TUIs, UIs, and observability wrappers.

### Patch Changes

- b32e9b0: Add repeatable `--fallback <model-ref>` (and comma-separated `AI_PATTERNS_FALLBACK`) for cross-provider failover backed by `@ai-patterns/fallback`:
  
  - Add `@ai-patterns/fallback` to `@ai-patterns/cli` dependencies, repeatable `--fallback <ref>` CLI parsing, `parseFallbackEnv()` for comma-separated `AI_PATTERNS_FALLBACK` (overridden by explicit `--fallback`), and up-front `resolveStartupFallbacks()` validation before spawning `--tool-server` or `--observer` subprocesses (with `--doctor` reporting configured fallbacks while keeping inspection commands unblocked).
  - Compose per-candidate `resolveShapeForModel()`, `retryTransient()` (retrying `isTransientError()` blips), and `retryEmpty()` with `@ai-patterns/fallback`'s `fallback()` and `isFailoverError()` gating (`429`, `5xx`, `408`, Node `fetch()` `TypeError("fetch failed")` / `UND_ERR_*` / `AggregateError` network causes, SDK `APIConnectionError`/`APIConnectionTimeoutError`, and immediate `401`/`402`/`403`/`404` failover; HTTP `400`, `SchemaError`, generic `TypeError`s, `AbortSignal`/`APIUserAbortError`, and mid-stream errors never fail over, preserving `withRollback(session)` and `--schema` fail-fast semantics).
  - Make failover sticky within a single run (and across `approval_needed` → `resume`) while resetting to the configured primary on subsequent runs/prompts, meter accepted and discarded `retryEmpty` usage against the `Price` of whichever model actually served each turn, update `AIP_MODEL` / `AIP_CONTEXT_WINDOW` and `makeCheck` to the serving model, emit `model_fallback` notices across `stderr` (unless `-q`), `--emit-events`, `--observer`, and `--mode rpc`, report `model` + optional `primaryModel` on `PrintResult` / `run_end` (and `fallbacks` on `run_start`), and preserve immutable startup fallbacks (deduplicated dynamically) across RPC `set_model`.
- 25862c9: Add opt-in parallel tool-call execution via `aip/assess` (`parallel: true`):
  
  - Extend `ToolAssessment` and `parseToolAssessmentResponse()` with `parallel?: boolean` (failing safe to sequential when omitted, invalid, or on static MCP annotations including `readOnlyHint: true`).
  - Partition tool turns in `createRunner()` into contiguous parallel slices of allowed `parallel: true` calls (bounded by `maxToolConcurrency`, default `8`) separated by sequential/approval barriers, with lazy assessment on cold `resume()`/`continue()`, `allow_session` scope application before partitioning, as-completed WAL checkpointing (`checkpoint: "tool"`), single-server crash isolation, and sibling abort teardown.
  - Upgrade `RunTrace` to per-`callId` `toolTraceparent(callId)` lookup (with span cleanup on abort/`endRun()` and synthetic empty `call.id` fallback), update `runPrint()` to buffer output per `callId` with `lastPrintedCallId` headers on interleaved output, and route overlapping MCP `notifications/message` frames once to `stderr` (respecting `-q`) and the rolling `stderr` buffer instead of duplicating across `tool_output`.
- cc5968a: Add mid-run `steer` and `clear_steer` commands in `--mode rpc` (backed by a turn-boundary steering queue on `Runner`), emitting run-scoped `steer_applied` events, exposing `queuedSteers` in `get_state`, reporting `droppedSteers` on `run_end` when undelivered steers are cleared on exit, auto-continuing on final non-tool turns within `maxTurns` / `maxDollars`, and preserving HTTP `400` transcript rollback notices behind trailing steered user turns.
- 729343c: Add `--schema <json|@file>` for schema-validated structured final output (`request.shape`):
  
  - Add `--schema <json|@file>`, `resolveSchemaArg(raw, cwd)`, and `defaultSchemaName()` supporting inline `{...}` JSON, `@path`, and bare file paths (resolved relative to `--cwd` with `~/` expansion), accepting either raw JSON Schema objects or exact `ShapeSpec` envelopes (`{ schema, settings?, details? }`) and failing fast at startup before spawning `--tool-server` or `--observer` subprocesses.
  - Plumb `shape` and `shapeDefaultName` through `createRunner()` across `run()`, `resume()`, and `continue()`, synthesizing `shape.settings[providerId].name` right before each model call (including across mid-session RPC `set_model` swaps) while respecting explicit other-provider `settings` and keeping schema forwarding verbatim.
  - Buffer plain-mode `stdout` under `--schema` until completion so intermediate tool-turn prose or invalid JSON never leaks into pipes, validate final output (including idempotent `--resume`/`--continue` replays) via `end.reason === "stop"`, `JSON.parse()`, and `@ai-patterns/conversation`'s `parse()`, and populate parsed `output` on successful `--emit-result`, `--emit-events`, `--observer`, and `--mode rpc` `run_end` payloads while preserving error precedence for aborts, `HookStopError`, `TurnLimitError`, budget errors, and `approval_needed`.
- f5dca4c: Add native wall-clock `--timeout <duration>` with clean `AbortSignal` cancellation, MCP/observer teardown, and exit code `124` in `@ai-patterns/cli`, and guard `withRollback` against aborted requests in `@ai-patterns/resilience`:
  
  - **CLI flag & strict duration parser (`@ai-patterns/cli`):** Add `--timeout <duration>` (`parseTimeoutDuration()`, `formatTimeoutDuration()`, `MAX_TIMEOUT_MS = 2_147_483_647`, `EXIT_CODE_TIMEOUT = 124`) accepting positive decimals with optional lowercase suffixes (`ms`, `s`, `m`, `h`, `d`; bare numbers default to seconds) bounded to `[1 ms, 2_147_483_647 ms]`, failing fast with exit `1` on invalid values, `--mode rpc`, or inspection flags before spawning subprocesses.
  - **Whole-lifecycle deadline & clean teardown (`@ai-patterns/cli`):** Share one disarmable `RunDeadline` and continuous signal latch (`createRunDeadline()`) across `--tool-server` startup and `runPrint()` execution (including forwarding `signal` into `Runner.pendingApproval(signal?)`), start `--observer` monitors before `startConfiguredTools()` without direct `process.exit()` leaks, keep teardown (`disposeTools()`, `observer.dispose()`, post-turn termination) on its own bounded cleanup policies, disarm immediately after `drainStream()` (and on non-expired completed-resume fast paths) to avoid false `124` exits, and send `reason: "timed out"` in MCP `notifications/cancelled`.
  - **Structured output & failover isolation (`@ai-patterns/cli`):** Extend `PrintResult` / `PrintRunEndEvent` with optional `reason?: "timeout"` under `status: "aborted"` alongside `error: "timed out after <duration>"` (including on startup timeout and already-expired completed-resume fast paths), and exclude the dedicated `RunTimeoutError` sentinel from `isFailoverError()` while keeping genuine provider/network timeouts eligible for `--fallback`.
  - **Aborted rollback guard (`@ai-patterns/resilience`):** Widen `withRollback()`'s request constraint to include optional `signal?: AbortSignal` and skip transcript rollback whenever `request.signal?.aborted` is true.
- e787c06: Add per-tool WAL checkpointing and `params._meta.aip.callId` for durable tool calls:
  
  - **`@ai-patterns/agent-loop`:** Add opt-in `options?: { checkpoint?: "batch" | "tool" }` (`LoopWithOptions`, defaulting to `"batch"`) to `loopWith()`. Under `checkpoint: "tool"`, `loopWith()` persists the model's `tool_call` turn before `execute()` and commits each `ToolResult` via `session.commitTurn([], [result])` before yielding it.
  - **`@ai-patterns/cli`:** Enable `checkpoint: "tool"` in `createRunner()`, forward `callId` under `params._meta.aip` on MCP `tools/call` requests (omitting empty synthetic IDs), and harden `diskSession.commit()` for partial tool turns (immediate trailing-call-completed `makeCheck` validation on disk edits, preserved HTTP 400 `fallback` across multi-tool commits, and lazy batch-completion gating for `DiskSessionHooks.footer`).
- Updated dependencies [f5dca4c]
- Updated dependencies [e787c06]
  - @ai-patterns/resilience@0.1.2
  - @ai-patterns/agent-loop@0.5.1

## 0.6.0

### Minor Changes

- 09da703: Extract resilience & catalog, decouple Freehand, and add conversation/agent-loop helpers

### Patch Changes

- Updated dependencies [09da703]
  - @ai-patterns/agent-loop@0.5.0
  - @ai-patterns/conversation@0.3.0
  - @ai-patterns/catalog@0.1.1
  - @ai-patterns/provider-anthropic@0.2.1
  - @ai-patterns/provider-chat-completions@0.2.1
  - @ai-patterns/provider-openai@0.2.1
  - @ai-patterns/resilience@0.1.1
