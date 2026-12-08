# SDK Benchmark Report — smoke-openai-mini

Generated: 2026-12-08T03:51:08.710Z

## Summary by Harness & Category

| Harness | Model | Category | Score | Total In | Cache Hit % | Total Out | Spend ($) | Avg Turns | Edits (ok/rev) | Avg Time (s) |
| --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- | ---: |
| ai-patterns | openai/gpt-5.4-mini | terminal | 0/1 (0%) | 15,911 | 62.7% | 2,175 | $0.0094 | 7.0 | 0/0 | 18.2 |
| vercel-freehand | openai/gpt-5.4-mini | terminal | 0/1 (0%) | 8,287 | 41.7% | 1,378 | $0.0064 | 6.0 | 0/0 | 11.7 |
| vercel-idiomatic | openai/gpt-5.4-mini | terminal | 0/1 (0%) | 23,931 | 74.9% | 1,536 | $0.0084 | 6.0 | 0/0 | 11.9 |
| ai-patterns | openai/gpt-5.4-mini | desktop | 0/1 (0%) | 1,150,712 | 78.5% | 2,030 | $0.2074 | 12.0 | 0/0 | 23.7 |
| vercel-freehand | openai/gpt-5.4-mini | desktop | 0/1 (0%) | 57,712 | 76.5% | 1,826 | $0.0152 | 12.0 | 0/0 | 22.4 |
| vercel-idiomatic | openai/gpt-5.4-mini | desktop | 1/1 (100%) | 3,898 | 36.1% | 140 | $0.0019 | 3.0 | 0/0 | 3.0 |

## Per-Task Breakdown

| Task | Cat | Harness | Model | Pass | Turns | In (Cached%) | Out | Peak Ctx | Spend ($) | Edits (ok/parse/zod/400) | Sec | Error |
| --- | --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- | ---: | --- |
| term-01-log-forensics | terminal | ai-patterns | gpt-5.4-mini | FAIL | 7 | 15,911 (63%) | 2,175 | 4,399 | $0.0094 | 0/0/0/0 | 18.2 |  |
| term-01-log-forensics | terminal | vercel-freehand | gpt-5.4-mini | FAIL | 6 | 8,287 (42%) | 1,378 | 3,007 | $0.0064 | 0/0/0/0 | 11.7 |  |
| term-01-log-forensics | terminal | vercel-idiomatic | gpt-5.4-mini | FAIL | 6 | 23,931 (75%) | 1,536 | 5,393 | $0.0084 | 0/0/0/0 | 11.9 |  |
| desk-01-visual-badge-window | desktop | ai-patterns | gpt-5.4-mini | FAIL | 12 | 1,150,712 (79%) | 2,030 | 244,984 | $0.2074 | 0/0/0/0 | 23.7 | maxTurns (12) reached |
| desk-01-visual-badge-window | desktop | vercel-freehand | gpt-5.4-mini | FAIL | 12 | 57,712 (77%) | 1,826 | 11,513 | $0.0152 | 0/0/0/0 | 22.4 | maxTurns (12) reached |
| desk-01-visual-badge-window | desktop | vercel-idiomatic | gpt-5.4-mini | PASS | 3 | 3,898 (36%) | 140 | 1,779 | $0.0019 | 0/0/0/0 | 3.0 |  |
