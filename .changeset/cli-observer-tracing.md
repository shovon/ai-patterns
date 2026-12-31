---
"@ai-patterns/cli": minor
---

Add Unix-composable observability and distributed tracing seams to `@ai-patterns/cli` (`aip`) with zero observability SDK dependencies:

- **Persistent stdio monitor (`--observer <cmd>`, `AIP_OBSERVER`, `--no-observer`):** Repeatable read-only monitor receiving the full LF-delimited NDJSON event stream on `stdin` without touching `stdout`, with fail-soft bounded queuing, `2s` EOF flush grace on shutdown, automatic `AIP_OBSERVER` propagation to `--tool-server` and `--post-turn` children (plain string for 1 observer, JSON array for >1), and recursion-safe stripping inside observer subprocesses.
- **Event timestamps & W3C `TRACEPARENT` correlation:** Stamps monotonic epoch-ms `ts`, `traceId`, `spanId`, and `parentSpanId` across `--emit-events`, `--mode rpc`, and `--observer` events, includes sanitized prompt `input` on `run_start` (omitting raw base64 `FilePart.data`), preserves `{ traceId, runSpanId }` across RPC `approval_needed` → `resume` (with optional per-prompt `traceparent`), and forwards `traceparent` via `--tool-server` `params._meta.aip.traceparent` and `--post-turn` `TRACEPARENT` env / JSON.
