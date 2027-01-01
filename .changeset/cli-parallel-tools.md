---
"@ai-patterns/cli": patch
---

Add opt-in parallel tool-call execution via `aip/assess` (`parallel: true`):

- Extend `ToolAssessment` and `parseToolAssessmentResponse()` with `parallel?: boolean` (failing safe to sequential when omitted, invalid, or on static MCP annotations including `readOnlyHint: true`).
- Partition tool turns in `createRunner()` into contiguous parallel slices of allowed `parallel: true` calls (bounded by `maxToolConcurrency`, default `8`) separated by sequential/approval barriers, with lazy assessment on cold `resume()`/`continue()`, `allow_session` scope application before partitioning, as-completed WAL checkpointing (`checkpoint: "tool"`), single-server crash isolation, and sibling abort teardown.
- Upgrade `RunTrace` to per-`callId` `toolTraceparent(callId)` lookup (with span cleanup on abort/`endRun()` and synthetic empty `call.id` fallback), update `runPrint()` to buffer output per `callId` with `lastPrintedCallId` headers on interleaved output, and route overlapping MCP `notifications/message` frames once to `stderr` (respecting `-q`) and the rolling `stderr` buffer instead of duplicating across `tool_output`.
