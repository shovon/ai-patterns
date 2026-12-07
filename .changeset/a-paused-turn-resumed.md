---
"@ai-patterns/gemini-provider": patch
---

`resumed` changes a request so that Google carries on a turn it paused, and the Gemini provider's README says how a paused turn is carried on.

Google writes a long reply across several requests, and each but the last is a turn that ends as `pause`. Where a stream ends on such a turn, sending the history back does not carry it on at Google, as the core says of a paused turn: Google carries on from a token, with the paused turn left out. The README said to give the token and no more.

- **`resumed(request)` is exported.** Where the request's messages end on a paused turn of Google's, it puts the turn's token in the settings. Where Google kept the interaction it puts the turn's id there too and sends no message, and where it did not it sends the messages before the paused turns. Any other request is given back as it is.
- **Put before the provider, it lets a loop carry a paused turn on:** `(request) => flash(resumed(request))`. The provider does none of it itself.
- **`named(name)` gives one too,** for a provider under another name.
- **The README has a part for it,** "A paused turn with none after it", with what was tried: one paused turn carried on, on a reply Google had kept.
