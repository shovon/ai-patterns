---
"@ai-patterns/cli": patch
---

Add `--schema <json|@file>` for schema-validated structured final output (`request.shape`):

- Add `--schema <json|@file>`, `resolveSchemaArg(raw, cwd)`, and `defaultSchemaName()` supporting inline `{...}` JSON, `@path`, and bare file paths (resolved relative to `--cwd` with `~/` expansion), accepting either raw JSON Schema objects or exact `ShapeSpec` envelopes (`{ schema, settings?, details? }`) and failing fast at startup before spawning `--tool-server` or `--observer` subprocesses.
- Plumb `shape` and `shapeDefaultName` through `createRunner()` across `run()`, `resume()`, and `continue()`, synthesizing `shape.settings[providerId].name` right before each model call (including across mid-session RPC `set_model` swaps) while respecting explicit other-provider `settings` and keeping schema forwarding verbatim.
- Buffer plain-mode `stdout` under `--schema` until completion so intermediate tool-turn prose or invalid JSON never leaks into pipes, validate final output (including idempotent `--resume`/`--continue` replays) via `end.reason === "stop"`, `JSON.parse()`, and `@ai-patterns/conversation`'s `parse()`, and populate parsed `output` on successful `--emit-result`, `--emit-events`, `--observer`, and `--mode rpc` `run_end` payloads while preserving error precedence for aborts, `HookStopError`, `TurnLimitError`, budget errors, and `approval_needed`.
