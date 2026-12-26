---
"@ai-patterns/freehand": minor
---

Generalize the internal `Runner` seam and decouple Views and `--mode rpc` from Freehand/`bash`-specific types:

- Rename internal `FreehandRunner` -> `Runner` (keeping `createFreehandRunner(): Runner` as the concrete implementation).
- Replace `bash_output` on `RunnerEvent` / `--mode rpc` with flat `tool_output` (`{ type: "tool_output", callId, stream?, text }`).
- Rename `yolo` / `setYolo` / `set_yolo` -> `autoApprove` / `setAutoApprove` / `set_auto_approve` on `Runner`, `RunnerSnapshot`, and `--mode rpc` (keeping `--yolo` as a CLI alias for `--auto-approve` and `/yolo` as a TUI alias for `/auto-approve`, with the `StatusBar` badge updated to `AUTO`).
- Decouple CLI/TUI tool label formatting from `bash.ts` via `formatToolCall()` and derive per-prompt `maxTurns` directly from `messages` so turn limits persist across restarts.
