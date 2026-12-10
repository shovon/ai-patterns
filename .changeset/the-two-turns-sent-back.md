---
"@ai-patterns/provider-gemini": patch
---

The Gemini provider's README says that the turns of a reply longer than one request go back to Google as they are.

It was listed as not tried. The two turns of the one real reply were since sent back as a history, with a next question, and Google took them: the model answered from both. Only the README changes.
