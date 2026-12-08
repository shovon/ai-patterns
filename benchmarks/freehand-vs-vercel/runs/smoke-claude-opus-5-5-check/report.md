# SDK Benchmark Report — smoke-claude-opus-5-5-check

Generated: 2026-12-08T04:08:10.913Z

## Summary by Harness & Category

| Harness | Model | Category | Score | Total In | Cache Hit % | Total Out | Spend ($) | Avg Turns | Edits (ok/rev) | Avg Time (s) |
| --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- | ---: |
| ai-patterns | anthropic/claude-opus-5-5 | terminal | 1/1 (100%) | 17,384 | 72.3% | 2,099 | $0.2667 | 5.0 | 0/0 | 18.9 |
| ai-patterns | anthropic/claude-opus-5-5 | desktop | 1/1 (100%) | 12,434 | 57.9% | 1,034 | $0.1865 | 5.0 | 1/0 | 15.5 |

## Per-Task Breakdown

| Task | Cat | Harness | Model | Pass | Turns | In (Cached%) | Out | Peak Ctx | Spend ($) | Edits (ok/parse/zod/400) | Sec | Error |
| --- | --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- | ---: | --- |
| term-01-log-forensics | terminal | ai-patterns | claude-opus-5-5 | PASS | 5 | 17,384 (72%) | 2,099 | 5,775 | $0.2667 | 0/0/0/0 | 18.9 |  |
| desk-01-visual-badge-window | desktop | ai-patterns | claude-opus-5-5 | PASS | 5 | 12,434 (58%) | 1,034 | 4,094 | $0.1865 | 1/0/0/0 | 15.5 |  |
