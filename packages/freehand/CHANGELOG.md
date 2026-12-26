# @ai-patterns/freehand

## 0.4.0

### Minor Changes

- eab8e9f: Generalize the internal `Runner` seam and decouple Views and `--mode rpc` from Freehand/`bash`-specific types:
  
  - Rename internal `FreehandRunner` -> `Runner` (keeping `createFreehandRunner(): Runner` as the concrete implementation).
  - Replace `bash_output` on `RunnerEvent` / `--mode rpc` with flat `tool_output` (`{ type: "tool_output", callId, stream?, text }`).
  - Rename `yolo` / `setYolo` / `set_yolo` -> `autoApprove` / `setAutoApprove` / `set_auto_approve` on `Runner`, `RunnerSnapshot`, and `--mode rpc` (keeping `--yolo` as a CLI alias for `--auto-approve` and `/yolo` as a TUI alias for `/auto-approve`, with the `StatusBar` badge updated to `AUTO`).
  - Decouple CLI/TUI tool label formatting from `bash.ts` via `formatToolCall()` and derive per-prompt `maxTurns` directly from `messages` so turn limits persist across restarts.

## 0.3.0

### Minor Changes

- a441770: Replace ACP v1 server (`freehand acp` / `--acp` and `@agentclientprotocol/sdk`) with a single-session bidirectional LF-delimited JSONL RPC mode (`freehand --mode rpc`) streaming `RunnerEvent`s directly over `stdin`/`stdout` with stop-and-resume approval commands (`prompt`, `resume`, `cancel_pending`, `abort`, session/model management).

## 0.2.0

### Minor Changes

- 2c69c33: Improve Freehand TUI model onboarding with zero-key startup, `auth.json` (`0600`) credential storage, persisted `defaultModel` in `settings.json`, `/login` and `/logout` commands, and a fuzzy-searchable `/model` (`Ctrl+L`) picker that prompts inline for missing API keys.

## 0.1.1

### Patch Changes

- Updated dependencies [e307434]
- Updated dependencies [885111c]
  - @ai-patterns/agent-loop@0.3.0
