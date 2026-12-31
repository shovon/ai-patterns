---
"@ai-patterns/cli": minor
---

Remove the built-in interactive TUI (`tui.ts`, `tui-components.ts`, `@earendil-works/pi-tui`, `chalk`) and TUI-only `auth.json` / `settings.json` / `history.json` storage, making `@ai-patterns/cli` (`aip`) a strictly headless Unix agent runtime:

- **One-shot mode is now the default:** Run `aip "prompt"` or pipe `stdin` directly; the `-p` / `--print` flag is removed.
- **Env and `models.json` configuration only:** Credentials and default models resolve from environment variables, `./.env`, `AI_PATTERNS_MODEL`, `--model`, and `~/.config/ai-patterns/models.json`.
- **Enriched RPC `run_start` metadata:** `--mode rpc` now emits `{ type: "run_start", model, sessionId, sessionFile?, cwd }` (`sessionFile` omitted under `--no-session`), aligning with `--emit-events` for external TUIs, UIs, and observability wrappers.
