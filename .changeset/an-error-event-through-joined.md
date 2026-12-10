---
"@ai-patterns/provider-gemini": patch
---

`joined` ends once it has given an `error` event on, and the Gemini provider's README says what a caller can do about one.

- **`joined` ends with an `error` event.** It gave the event on and then, if the stream ended after it, asked to have the stream picked up, and threw "what Google sent again is not what it sent before", since Google does not send the event again. That was the wrong reason. Read through the provider nothing changes: `read` throws for the event, as it did.
- **An `error` event is no break,** so the function that picks up is not asked. The README says so.
- **A few lines of the caller's own have such an event taken for a break.** The README shows them. Whether Google ever cuts a stream with an `error` event has not been seen, so `joined` does not take one for a break itself.
