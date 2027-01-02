# @ai-patterns/freehand

## 0.4.4

### Patch Changes

- Updated dependencies [e8e16dd]
- Updated dependencies [b32e9b0]
- Updated dependencies [fa3cbf8]
- Updated dependencies [25862c9]
- Updated dependencies [ae62fcd]
- Updated dependencies [cc5968a]
- Updated dependencies [729343c]
- Updated dependencies [f5dca4c]
- Updated dependencies [e787c06]
  - @ai-patterns/cli@0.7.0

## 0.4.3

### Patch Changes

- Updated dependencies [09da703]
  - @ai-patterns/cli@0.6.0

## 0.4.2

### Patch Changes

- f23854a: Replace `@ai-patterns/freehand` with a forwarding shim that prints a deprecation notice to `stderr` and delegates to `@ai-patterns/cli` (`aip`). Run `npx @ai-patterns/cli` instead.

## 0.4.1

### Patch Changes

- 6c0a57e: Add the minimal `Thread` primitive (`createThread(agent, session)`) and backwards-compatible `Execute<R>` request forwarding to `@ai-patterns/agent-loop`, and dogfood `createThread` inside `@ai-patterns/freehand`:
  
  - **`@ai-patterns/agent-loop`:**
    - Export `createThread(agent, session)` and `Thread` / `ThreadInput` / `ThreadOptions` (`send`, `resume`, `cancel`, `messages`) for interactive conversation transaction safety (`beforePrompt` rollback, teardown-awaiting `cancel()`, durable stop-and-resume, read-only `messages()`) over any stateful `(Provider, Session)`.
    - Extend `Execute<R extends LoopRequest = LoopRequest>` with an optional 3rd `request?: R` parameter and forward `request` from `loop()` and `loopWith()`, allowing per-call approval data (`Extra`) to flow into `execute` without mutable closure slots.
  - **`@ai-patterns/freehand`:**
    - Refactor `createFreehandRunner()` (`src/runner.ts`) onto `createThread(agent, boundSession)`, removing duplicated `beforePrompt` rollback plumbing and the mutable `pendingDecision` closure slot.
- Updated dependencies [6c0a57e]
  - @ai-patterns/agent-loop@0.4.0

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
