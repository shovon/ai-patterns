---
"@ai-patterns/freehand": patch
---

Replace `@ai-patterns/freehand` with a forwarding shim that prints a deprecation notice to `stderr` and delegates to `@ai-patterns/cli` (`aip`). Run `npx @ai-patterns/cli` instead.
