# SDK Benchmark Report — smoke-claude-opus-5-5

Generated: 2026-12-08T04:05:38.627Z

## Summary by Harness & Category

| Harness | Model | Category | Score | Total In | Cache Hit % | Total Out | Spend ($) | Avg Turns | Edits (ok/rev) | Avg Time (s) |
| --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- | ---: |
| ai-patterns | anthropic/claude-opus-5-5 | terminal | 1/1 (100%) | 33,632 | 32.3% | 2,040 | $0.5329 | 5.0 | 0/0 | 19.0 |
| vercel-freehand | anthropic/claude-opus-5-5 | terminal | 1/1 (100%) | 16,895 | 67.4% | 1,922 | $0.2643 | 5.0 | 0/0 | 18.6 |
| vercel-idiomatic | anthropic/claude-opus-5-5 | terminal | 1/1 (100%) | 18,852 | 62.3% | 2,461 | $0.3352 | 5.0 | 0/0 | 26.0 |
| ai-patterns | anthropic/claude-opus-5-5 | desktop | 0/1 (0%) | 5,018 | 21.2% | 310 | $0.0896 | 2.0 | 0/0 | 3.5 |
| vercel-freehand | anthropic/claude-opus-5-5 | desktop | 1/1 (100%) | 9,902 | 70.0% | 967 | $0.1387 | 5.0 | 1/0 | 10.4 |
| vercel-idiomatic | anthropic/claude-opus-5-5 | desktop | 1/1 (100%) | 7,205 | 57.8% | 353 | $0.0897 | 3.0 | 0/0 | 7.6 |

## Per-Task Breakdown

| Task | Cat | Harness | Model | Pass | Turns | In (Cached%) | Out | Peak Ctx | Spend ($) | Edits (ok/parse/zod/400) | Sec | Error |
| --- | --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- | ---: | --- |
| term-01-log-forensics | terminal | ai-patterns | claude-opus-5-5 | PASS | 5 | 33,632 (32%) | 2,040 | 11,874 | $0.5329 | 0/0/0/0 | 19.0 |  |
| term-01-log-forensics | terminal | vercel-freehand | claude-opus-5-5 | PASS | 5 | 16,895 (67%) | 1,922 | 5,490 | $0.2643 | 0/0/0/0 | 18.6 |  |
| term-01-log-forensics | terminal | vercel-idiomatic | claude-opus-5-5 | PASS | 5 | 18,852 (62%) | 2,461 | 7,088 | $0.3352 | 0/0/0/0 | 26.0 |  |
| desk-01-visual-badge-window | desktop | ai-patterns | claude-opus-5-5 | FAIL | 2 | 5,018 (21%) | 310 | 2,888 | $0.0896 | 0/0/0/0 | 3.5 | anthropic: cannot send a file in a model turn |
| desk-01-visual-badge-window | desktop | vercel-freehand | claude-opus-5-5 | PASS | 5 | 9,902 (70%) | 967 | 2,965 | $0.1387 | 1/0/0/0 | 10.4 |  |
| desk-01-visual-badge-window | desktop | vercel-idiomatic | claude-opus-5-5 | PASS | 3 | 7,205 (58%) | 353 | 3,036 | $0.0897 | 0/0/0/0 | 7.6 |  |
