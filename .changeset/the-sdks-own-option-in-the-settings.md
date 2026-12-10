---
"@ai-patterns/provider-gemini": patch
---

A request's settings take `automatic_continuation`, the SDK's own option for whether it carries on a reply longer than one request.

The README says the settings are everything `interactions.create` takes, and the SDK's call takes this option. The type refused it, since the SDK keeps it in a type of its own beside the request's. A caller had to write a client of their own to say it, for every request through that client.

- **`GeminiBody`, and so `GeminiSettings`, take the option.** Nothing changes at run time: the settings were sent as they are already, and the SDK reads the option from what it is given.
- **With `automatic_continuation: false` the stream ends on a paused turn,** which `resumed` carries on. `resumed` keeps the settings, so that request is one request too.
- **The README shows the setting,** in place of the client of the caller's own.
