---
"@ai-patterns/cli": minor
---

Allow prompt-less continuation of interrupted `user`, `tool`, `pause`, and pending-`tool_call` transcripts for turn-level crash recovery across `--resume` / `-c`, `--messages`, and `--mode rpc`:

- **`classifyTranscript()` and `Runner.continue()`:** Classifies transcripts as `"empty" | "resumable" | "completed"` and continues interrupted turns without appending a synthetic `user` message (zero changes to `@ai-patterns/agent-loop`, preserving prior committed turns on abort/rollback and accounting `--max-turns` via `turnsSinceLastUser`).
- **One-shot `--resume <path>` / `-c` and `--messages`:** Prompt-less `--resume` / `-c` auto-continues interrupted sessions (preserving paused text in `finalText`) and exits `0` idempotently on already-completed sessions with zero LLM calls; `--messages` accepts prompt-less `tool`, `pause`, and pending-`tool_call` histories; `PrintRunStartEvent.input` and `ParsedMessagesInput.prompt` are optional.
- **RPC `continue` command:** Adds `{ type: "continue", id?, traceparent? }` to `--mode rpc` with synchronous pre-`launchRun()` validation.
