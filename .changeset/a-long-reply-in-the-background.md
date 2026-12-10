---
"@ai-patterns/provider-gemini": patch
---

The Gemini provider's README says what a long reply in the background is, as it was seen.

It said only what Google's page says: that Google makes the further requests itself there. One such reply was since read through the provider.

- **It is one interaction, and so one turn.** Where Google carries on, a second thought and a second text follow the first inside it. No turn ends as `pause`, so there is nothing to resume.
- **Nothing comes while Google carries on,** and what was written in that time then comes in one piece.
- **The input is counted again all the same,** so by Google's count it is no cheaper than outside the background.
- **One test more** holds what the provider gives for such a stream. The provider itself is unchanged.
