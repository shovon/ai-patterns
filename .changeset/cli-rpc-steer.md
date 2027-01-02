---
"@ai-patterns/cli": patch
---

Add mid-run `steer` and `clear_steer` commands in `--mode rpc` (backed by a turn-boundary steering queue on `Runner`), emitting run-scoped `steer_applied` events, exposing `queuedSteers` in `get_state`, reporting `droppedSteers` on `run_end` when undelivered steers are cleared on exit, auto-continuing on final non-tool turns within `maxTurns` / `maxDollars`, and preserving HTTP `400` transcript rollback notices behind trailing steered user turns.
