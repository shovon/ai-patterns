---
"@ai-patterns/provider-gemini": patch
---

A reply that Google writes across several requests is read whole, as a turn for each request.

Google writes at most 65,536 tokens in one request. With a higher `max_output_tokens`, on a request that is not in the background, the SDK makes further requests by itself and gives the events of all of them on one stream. The provider read the first request and left the rest: the turn ended as `pause` with the first 65,536 tokens, and nothing in the library carried it on.

- **`read` goes on after a request that closes as `requires_continuation`.** That request is a turn that ends as `pause`, and the next request's events are the next turn. Each turn has its own id, its own usage and its own `details`, as Google gave them. `text` reads the answer across them.
- **`joined` goes on too,** and a stream that ends after such a request has not broken.
- **A stream that ends there is one paused turn,** as it was.

The README has a section for it, "A reply longer than one request", with what one real reply of 130,000 tokens showed.
