# @ai-patterns/resilience

## 0.1.2

### Patch Changes

- f5dca4c: Add native wall-clock `--timeout <duration>` with clean `AbortSignal` cancellation, MCP/observer teardown, and exit code `124` in `@ai-patterns/cli`, and guard `withRollback` against aborted requests in `@ai-patterns/resilience`:
  
  - **CLI flag & strict duration parser (`@ai-patterns/cli`):** Add `--timeout <duration>` (`parseTimeoutDuration()`, `formatTimeoutDuration()`, `MAX_TIMEOUT_MS = 2_147_483_647`, `EXIT_CODE_TIMEOUT = 124`) accepting positive decimals with optional lowercase suffixes (`ms`, `s`, `m`, `h`, `d`; bare numbers default to seconds) bounded to `[1 ms, 2_147_483_647 ms]`, failing fast with exit `1` on invalid values, `--mode rpc`, or inspection flags before spawning subprocesses.
  - **Whole-lifecycle deadline & clean teardown (`@ai-patterns/cli`):** Share one disarmable `RunDeadline` and continuous signal latch (`createRunDeadline()`) across `--tool-server` startup and `runPrint()` execution (including forwarding `signal` into `Runner.pendingApproval(signal?)`), start `--observer` monitors before `startConfiguredTools()` without direct `process.exit()` leaks, keep teardown (`disposeTools()`, `observer.dispose()`, post-turn termination) on its own bounded cleanup policies, disarm immediately after `drainStream()` (and on non-expired completed-resume fast paths) to avoid false `124` exits, and send `reason: "timed out"` in MCP `notifications/cancelled`.
  - **Structured output & failover isolation (`@ai-patterns/cli`):** Extend `PrintResult` / `PrintRunEndEvent` with optional `reason?: "timeout"` under `status: "aborted"` alongside `error: "timed out after <duration>"` (including on startup timeout and already-expired completed-resume fast paths), and exclude the dedicated `RunTimeoutError` sentinel from `isFailoverError()` while keeping genuine provider/network timeouts eligible for `--fallback`.
  - **Aborted rollback guard (`@ai-patterns/resilience`):** Widen `withRollback()`'s request constraint to include optional `signal?: AbortSignal` and skip transcript rollback whenever `request.signal?.aborted` is true.

## 0.1.1

### Patch Changes

- Updated dependencies [09da703]
  - @ai-patterns/conversation@0.3.0
