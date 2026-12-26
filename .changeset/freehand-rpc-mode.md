---
"@ai-patterns/freehand": minor
---

Replace ACP v1 server (`freehand acp` / `--acp` and `@agentclientprotocol/sdk`) with a single-session bidirectional LF-delimited JSONL RPC mode (`freehand --mode rpc`) streaming `RunnerEvent`s directly over `stdin`/`stdout` with stop-and-resume approval commands (`prompt`, `resume`, `cancel_pending`, `abort`, session/model management).
