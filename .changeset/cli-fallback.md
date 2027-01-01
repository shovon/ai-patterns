---
"@ai-patterns/cli": patch
---

Add repeatable `--fallback <model-ref>` (and comma-separated `AI_PATTERNS_FALLBACK`) for cross-provider failover backed by `@ai-patterns/fallback`:

- Add `@ai-patterns/fallback` to `@ai-patterns/cli` dependencies, repeatable `--fallback <ref>` CLI parsing, `parseFallbackEnv()` for comma-separated `AI_PATTERNS_FALLBACK` (overridden by explicit `--fallback`), and up-front `resolveStartupFallbacks()` validation before spawning `--tool-server` or `--observer` subprocesses (with `--doctor` reporting configured fallbacks while keeping inspection commands unblocked).
- Compose per-candidate `resolveShapeForModel()`, `retryTransient()`, and `retryEmpty()` with `@ai-patterns/fallback`'s `fallback()` and `isFailoverError()` gating (`429`, `5xx`, `408`, network/timeouts, and immediate `401`/`402`/`403`/`404` failover; HTTP `400`, `SchemaError`, `TypeError`, `AbortSignal`, and mid-stream errors never fail over, preserving `withRollback(session)` and `--schema` fail-fast semantics).
- Make failover sticky within a single run (and across `approval_needed` → `resume`) while resetting to the configured primary on subsequent runs/prompts, meter accepted and discarded `retryEmpty` usage against the `Price` of whichever model actually served each turn, update `AIP_MODEL` / `AIP_CONTEXT_WINDOW` and `makeCheck` to the serving model, emit `model_fallback` notices across `stderr` (unless `-q`), `--emit-events`, `--observer`, and `--mode rpc`, report `model` + optional `primaryModel` on `PrintResult` / `run_end` (and `fallbacks` on `run_start`), and preserve immutable startup fallbacks (deduplicated dynamically) across RPC `set_model`.
