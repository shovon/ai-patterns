---
"@ai-patterns/provider-gemini": patch
"@ai-patterns/conversation": patch
---

The Gemini provider puts a source where its passage ends, when Google tells of the citation before its text. One of Google's agents tells of every citation in its answer at once, part of the way through it. Each of those sources followed the whole piece of text its passage was in, so `supported` gave the passage and everything written after it: 2,719 characters for a marker of 12, in the run that was read. The text is now cut where the passage ends, and `supported` gives the passage.

- The text parts joined are the text Google sent. A turn has more text parts than it had, with the sources between them.
- No source is put inside the passage of a citation that is still to come. One whose passage ends there waits for that passage's end.
- A citation told of after its text is as it was: its `span` reaches to the end of the text so far.

It also puts right what a citation's `end_index` is. It is the byte after the passage, and not the passage's last byte, as the README said. Two replies asked for to tell the two apart showed it, and Google's SDK says the same. No `span` was wrong for it, since a span counts from where the passage begins. A citation whose passage closed the text so far waited for the next text or the step's end, and is now told at once.

In `@ai-patterns/conversation` only the README changes: the note for someone writing a provider says to cut the text where such a passage ends.
