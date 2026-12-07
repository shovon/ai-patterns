---
"@ai-patterns/gemini-provider": patch
---

The Gemini provider's README says what a long run of Deep Research showed. Nothing in the code changes.

- The longest stream read is now one of 587 seconds, which was not cut. The README said the longest run was three minutes. The cut Google names at 600 seconds has still not been met.
- An agent sent nothing for up to 108 seconds at a time, and its whole answer came as one event at the end, of 58,272 characters with 330 citations after it.
- Of that cut, the README now says the one way of its coming that `joined` does not take: an `error` event, which it gives on and `read` throws on.
