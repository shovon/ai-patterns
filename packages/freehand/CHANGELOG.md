# @ai-patterns/freehand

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
