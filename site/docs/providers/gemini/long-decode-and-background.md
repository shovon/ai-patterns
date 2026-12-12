# Gemini Long Decode & Background Runs

This page covers multi-request outputs exceeding 65,536 tokens (`resumed()`), background execution with automatic stream reconnection (`joined()`), and running Google-hosted agents such as Deep Research.

## Long Decode & Continuation (`resumed`)

Gemini writes at most 65,536 tokens in a single Interactions API request. When a model supports a higher `generation_config.max_output_tokens`, Google splits the answer across consecutive continuation requests ("long decode").

### Automatic Continuation (Default)

For foreground requests (`background` unset or `false`), `@google/genai` automatically issues follow-up requests and streams all events as one combined stream:

```ts
import { GoogleGenAI } from "@google/genai";
import { collect, textPart, user } from "@ai-patterns/conversation";
import { gemini } from "@ai-patterns/provider-gemini";

const flash = gemini(new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY }));

const turns = await collect(
  flash({
    messages: [user(textPart("Count from 1 to 25000, one number per line."))],
    settings: {
      model: "gemini-4-hydrogen",
      generation_config: { max_output_tokens: 130_000 },
    },
  }),
);
// Returns multiple model turns: every turn except the last has end: "pause";
// the final turn ends as "stop" (or "length" if max_output_tokens was reached).
```

- **One turn per API request:** Each underlying continuation request produces its own model turn with its own `id`, `usage`, and `details`. Every intermediate turn ends with `end: "pause"` (`status: "requires_continuation"`).
- **Single logical answer:** Text continues across turn boundaries without gaps (even mid-line). `text()` concatenates text across `pause` turns automatically; `collect()` returns every turn.
- **Re-counted input tokens:** Each continuation request counts the original prompt plus all previously generated tokens as input. `totalUsage(turns)` sums Google's reported usage across all turns.
- **Replaying completed multi-turn replies:** Completed continuation turns can be sent back to Google directly in `request.messages` followed by a new `user` message (continuation tokens live in `details` and are never re-sent).
- **Large continuation tokens in storage:** `turn.details.gemini.continuation_token` can exceed 200,000–350,000 characters. Strip it before persisting histories if you do not plan to resume a paused turn.

### Manual Continuation (`automatic_continuation: false` & `resumed`)

To control each continuation request yourself (for example, to inspect usage, enforce budgets, or drive an agent loop one request at a time), set `automatic_continuation: false` in `request.settings` and transform follow-up requests with `resumed()`:

```ts
import { GoogleGenAI } from "@google/genai";
import { collect, textPart, user } from "@ai-patterns/conversation";
import { gemini, resumed, type GeminiMessage, type GeminiRequest } from "@ai-patterns/provider-gemini";

const flash = gemini(new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY }));
const settings = {
  model: "gemini-4-hydrogen",
  automatic_continuation: false,
  generation_config: { max_output_tokens: 70_000 },
};

const messages: GeminiMessage[] = [
  user(textPart("Count from 1 to 25000, one number per line.")),
];

// First request pauses at 65,536 tokens (end: "pause").
messages.push(...(await collect(flash({ messages, settings }))));

// resumed() attaches continuation_token (and previous_interaction_id if stored).
messages.push(...(await collect(flash(resumed({ messages, settings })))));
```

Because `resumed()` returns non-paused requests unchanged, wrap `gemini()` with `resumed()` so standard agent loops (such as [`@ai-patterns/agent-loop`](/packages/agent-loop)) handle Gemini `pause` turns automatically:

```ts
import { GoogleGenAI } from "@google/genai";
import { gemini, resumed, type GeminiRequest } from "@ai-patterns/provider-gemini";

const flash = gemini(new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY }));

const resumableFlash = (request: GeminiRequest) => flash(resumed(request));
```

#### `resumed()` Behavior & Edge Cases

- **Why `resumed()` is required:** Unlike Anthropic, Google rejects any history ending with a model turn (`"Requests ending with a model turn are not supported."`). Resuming requires sending the `continuation_token` from the paused turn's `details.gemini` while omitting the paused model turns from `messages`.
- **When `store` is enabled (default):** `resumed()` sets `settings.continuation_token` and `settings.previous_interaction_id` (from the paused turn's `id`) and sends an empty `messages` array.
- **When `store: false`:** `resumed()` sets `settings.continuation_token` with no `previous_interaction_id` and resends the messages preceding the paused model turns.
- **Preserved settings & cumulative token limit:** `system`, `tools`, and all other `settings` (including `automatic_continuation: false`) are preserved. Google counts `max_output_tokens` cumulatively across continuation requests—setting a lower `max_output_tokens` on the resumed request caps total output across the whole sequence.
- **Token reusability:** Continuation tokens are not invalidated after a single use.
- **Incompatibility with `background: true`:** `@google/genai` rejects `automatic_continuation: false` when `background: true` is set, because Google handles continuation server-side in background mode.
- **Idempotent & scoped:** Requests not ending in a paused Gemini turn with a token (or already carrying `continuation_token`) are returned unchanged. `named(vendor).resumed` checks `details[vendor]`.
- **SDK mid-continuation errors:** When `automatic_continuation` is enabled and a subsequent SDK-initiated request fails, `@google/genai` throws its own error carrying a continuation token.

### Long Decode in Background Mode

With `background: true`, Google performs continuation server-side inside a single interaction:

```ts
import { GoogleGenAI } from "@google/genai";
import { collect, textPart, user } from "@ai-patterns/conversation";
import { gemini } from "@ai-patterns/provider-gemini";

const flash = gemini(new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY }));

const turns = await collect(
  flash({
    messages: [user(textPart("Count from 1 to 25000, one number per line."))],
    settings: {
      model: "gemini-4-hydrogen",
      background: true,
      generation_config: { max_output_tokens: 70_000 },
    },
  }),
);
// Returns a single model turn containing multiple thought/text pairs; never ends as "pause".
```

- **Single turn, no `pause`:** Google emits subsequent thought and text segments inside the same interaction. `turn.end` is never `"pause"`, so `resumed()` is not needed (even though the closing event still includes a token in `details.gemini`).
- **Stream silence during server continuation:** While Google runs its internal continuation pass, the stream can pause silently for tens of seconds before delivering the next segment.
- **Same input token billing:** Google still re-counts the prompt and prior output tokens as input on internal continuations, so background long decode has the same input token count as foreground long decode.
- **Reconnectable:** Unlike foreground long decode, a background long decode stream can be resumed after network drops via `joined()`.
- **Replayable history:** The single multi-segment turn can be passed back to Google verbatim on follow-up questions.

## Background Runs & Stream Reconnection (`joined`)

When `background: true` is set (optional for models; required for Google-hosted agents), execution continues on Google's servers independently of your HTTP connection.

- **Stopping a background run:** Aborting `request.signal` only stops local reading. To terminate server-side execution and stop billing, call `ai.interactions.cancel(id)`. You can read `id` from `turn.id` (once finished) or from the initial `interaction.created` event via a client wrapper.
- **600-second reconnect stream timeout:** Streams opened via `ai.interactions.get(id, { stream: true, last_event_id })` expire after ~600 seconds and close silently without a closing event or error.
- **Why `read()` rejects resumed streams directly:** Google attaches `event_id` only to content delta events—never to step-start or step-end events. A resumed stream therefore starts mid-step without the step type or tool call ID/name, which `read()` refuses (`"a piece of step 0 came, and the step's beginning did not."`).

Use `joined(firstStream, pickUp)` inside a thin `GeminiClient` wrapper so all reconnected legs are stitched together cleanly before `read()` processes them:

```ts
import { GoogleGenAI } from "@google/genai";
import { gemini, joined, type GeminiClient } from "@ai-patterns/provider-gemini";

const kept = (ai: GoogleGenAI): GeminiClient => ({
  interactions: {
    create: async (body, options) => {
      let stalledRetries = 0;
      let lastProgressId: string | undefined;

      return joined(
        await ai.interactions.create(body, options),
        ({ id, after, error }) => {
          // Reset retry counter whenever the previous leg advanced to a new event ID.
          stalledRetries = after === lastProgressId ? stalledRetries + 1 : 1;
          lastProgressId = after;

          if (options?.signal?.aborted || stalledRetries > 3) {
            throw error ?? new Error("stream ended repeatedly without making progress");
          }
          return ai.interactions.get(id, { stream: true, last_event_id: after }, options);
        },
      );
    },
  },
});

const flash = gemini(kept(new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY })));
```

### Reconnection & Deduplication Rules

- **Break detection:** `joined()` invokes `pickUp({ id, after, error })` whenever a stream throws or ends before `interaction.completed` (a foreground `requires_continuation` turn does not close `joined()`). `id` is the interaction ID, `after` is the last received `event_id` (if any), and `error` is the thrown exception (absent on silent stream closure).
- **Count zero-progress retries, not total reconnects:** Because healthy long runs legitimately hit Google's 600-second `get` timeout multiple times, reset the retry counter whenever `after` advances (as shown above). `joined()` retries indefinitely until `pickUp` throws.
- **Deduplication and integrity check:** Google replays events emitted after `last_event_id`. `joined()` compares replayed events against previously yielded events (ignoring object key order and array element order differences) and suppresses duplicates. If a replayed event conflicts with what was already yielded, `joined()` throws `"what Google sent again is not what it sent before"`.
- **Re-chunked completed runs:** Once a background run finishes, Google may re-chunk previously streamed deltas into larger single chunks. Because re-chunking occurs after the resumed `last_event_id` boundary (and step boundaries are preserved), `joined()` stitches finished runs accurately.
- **Memory retention:** `joined()` buffers only events yielded since the most recent `event_id` for the duration of the stream. Note that Google-hosted agents emit no `event_id` on answer chunks, so the answer text is held in that buffer until completion.
- **Ignored status updates:** Google's transient status updates are stripped because Google does not replay them deterministically and `read()` ignores them.
- **Requires server storage (`store`):** Interactions created with `store: false` have no `id` and cannot be reconnected; `joined()` passes their stream through as-is.
- **Foreground streams cannot be retrieved:** Calling `ai.interactions.get(id, { stream: true })` on a non-background interaction is rejected by Google (`"Streaming retrieval of interactions is not supported for this model"`).
- **Cold-start recovery in another process:** A separate process with no prior events can pass `await ai.interactions.get(id, { stream: true })` directly to `read()` to replay from the beginning.

### Treating `error` Events as Reconnectable Breaks

By default, `joined()` treats an SSE `error` event as terminal—it yields the event (causing `read()` to throw) without calling `pickUp`, because Vertex AI delivers invalid-request errors and cancelled runs as `error` events where reconnecting cannot help.

If you encounter transient disconnects delivered as SSE `error` events, wrap each stream leg so `error` events throw and trigger `pickUp` (and inspect `error` inside `pickUp` to avoid retrying permanent failures):

```ts
import { GoogleGenAI } from "@google/genai";
import { joined, type GeminiClient, type GeminiStream } from "@ai-patterns/provider-gemini";

const throwOnErrorEvent = async function* (stream: GeminiStream): GeminiStream {
  for await (const event of stream) {
    if (event.event_type === "error") {
      throw new Error(event.error?.message ?? "stream emitted an error event", { cause: event });
    }
    yield event;
  }
};

const strictKept = (ai: GoogleGenAI): GeminiClient => ({
  interactions: {
    create: async (body, options) =>
      joined(
        throwOnErrorEvent(await ai.interactions.create(body, options)),
        async ({ id, after }) =>
          throwOnErrorEvent(
            await ai.interactions.get(id, { stream: true, last_event_id: after }, options),
          ),
      ),
  },
});
```

## Google-Hosted Agents (Deep Research)

Google's Interactions API also runs autonomous hosted agents (such as Deep Research) using `agent` and `agent_config` in place of `model` and `generation_config`:

```ts
import { GoogleGenAI } from "@google/genai";
import { collect, textPart, user } from "@ai-patterns/conversation";
import { gemini, joined, type GeminiClient } from "@ai-patterns/provider-gemini";

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

const kept = (client: GoogleGenAI): GeminiClient => ({
  interactions: {
    create: async (body, options) =>
      joined(await client.interactions.create(body, options), ({ id, after }) =>
        client.interactions.get(id, { stream: true, last_event_id: after }, options),
      ),
  },
});

const researcher = gemini(kept(ai));

const turns = await collect(
  researcher({
    messages: [
      user(textPart("Who laid the first transatlantic telegraph cable, and why did it fail?")),
    ],
    settings: {
      api_version: "v1beta",
      agent: "deep-research-preview-04-2026",
      background: true,
      store: true,
      agent_config: { type: "deep-research", thinking_summaries: "auto" },
    },
  }),
);
```

### Deep Research Operational Rules

- **`background: true` is mandatory:** Omitting it is rejected by Google (`"background=true is required for agent interactions."`). Always pair hosted agents with `joined()` and enforce your own time/cost cap via `ai.interactions.cancel(id)`—runs can exceed Google's documented 60-minute target and consume millions of tokens.
- **API version (`v1beta` vs. Vertex AI):** On the Gemini API, `agent_config: { type: "deep-research", ... }` requires `api_version: "v1beta"`. On Vertex AI, `api_version: "v1beta"` returns a 404 HTML page; omit `api_version` and `agent_config` to start Deep Research on Vertex AI's default version.
- **Thought & output structure:** Agent thoughts stream as `reasoning` summaries with no signature. The final answer may include text, `source` parts, and unsolicited model-generated images (`file` parts). Empty heartbeat chunks arrive periodically while the agent works and are ignored.
- **Citation markers:** Deep Research embeds inline markers such as `[cite: 1, 2]` and appends a numbered reference list. Each `source` part points at the inline marker rather than the surrounding claim sentence.
- **Long idle windows:** Agents can pause silently for over two minutes between events and deliver the entire report and citations at the very end. Configure HTTP/reader idle timeouts accordingly.
- **Follow-up turns:**
  - Continuing via `previous_interaction_id` works with the same agent (preserving its report and generated images with cached input), but is rejected by standard models (`"belongs to an agent and cannot be continued with a model interaction"`).
  - Sending the collected agent turn inside `request.messages` to a regular Gemini model works directly.
- **Collaborative planning:** Setting `agent_config: { type: "deep-research", collaborative_planning: true }` returns the proposed research plan on turn 1 (`end: "stop"`), allowing you to revise or confirm it on turn 2 via `previous_interaction_id`.
- **Cross-version stream retrieval:** An agent interaction started with `api_version: "v1beta"` can be retrieved via `ai.interactions.get` using the SDK's default API version.
- **Search usage:** `usage.input` includes tokens retrieved by the agent's searches.

## Live API Verification Notes

<details>
<summary>Empirical Long-Decode, Background & Deep Research Test Observations (2026-12-06 to 2026-12-07)</summary>

- **Foreground long decode (2026-12-07, `gemini-4-hydrogen`, `max_output_tokens: 130_000`):**
  - Completed in 2 requests. Request 1 wrote 102,116 characters across 2,637 chunks and paused mid-line at `"4315 squared is"` (201,344-character continuation token). Request 2 resumed 18 seconds later with `" 18619225"`, delivering text in 13 chunks ~14 seconds apart (347,316-character final token).
  - Replaying both turns in `request.messages` with a follow-up question succeeded; the model accurately recalled `"4315 squared is 18619225"`.
  - Manually resuming the paused turn (equivalent to `resumed()`) with `max_output_tokens: 70_000` reproduced `" 18619225"` character-for-character and stopped after 4,464 additional tokens (`70,000 - 65,536`), confirming cumulative token counting and token reusability even after the SDK had already consumed the token once.
- **Stateless manual long decode (`store: false`, `automatic_continuation: false`, 2026-12-07, `gemini-4-hydrogen`, `max_output_tokens: 70_000`):**
  - Request 1 paused at 65,536 tokens (`requires_continuation`, no `id`, 141,500-character token). `resumed()` resent the original user message with the token and no `previous_interaction_id`; Google resumed seamlessly from `"12541\n"` to `"12542\n"` and closed as `incomplete` (`end: "length"`) at 70,000 tokens.
- **Model-turn-ending histories rejected (2026-12-07, `gemini-3.8-flash` & `gemini-4-hydrogen`):**
  - Sending a history ending on a partial or completed model turn without a continuation token failed with HTTP 400 in ~0.1s across all 8 attempts (3 partial + 1 complete per model).
- **Background long decode (2026-12-07, `gemini-4-hydrogen`, `background: true`, `max_output_tokens: 70_000`, via `joined()`):**
  - Produced 1 turn with two thought/text segments (65,339 chars + 4,464 chars) ending as `incomplete` (`end: "length"`). Segment 1 streamed in 230 chunks (~1s apart), followed by a 31-second silence while Google continued internally, then Segment 2 arrived in a single chunk.
  - Input tokens reported: `65,834` for a 149-token prompt (`149 * 2 + 65,536`).
  - Replaying the single multi-segment turn with a follow-up question succeeded; the model read across the segment seam.
  - Note: An earlier attempt asking for a table of squares self-terminated early at 25,454 tokens when the model noticed arithmetic errors; counting succeeded to the limit.
- **Deep Research runs (`deep-research-preview-04-2026`, 2026-12-06, Gemini API + Vertex AI):**
  - 5 completed runs on the Gemini API:
    - Run 1 (~3 minutes): Streamed 1 unsigned thought + answer with inline `[cite: ...]` markers, sources, and an unsolicited generated image. Empty heartbeat chunks arrived ~23 seconds apart. Re-fetching from start and from mid-stream worked.
    - 2 runs read via `joined()` with intentional connection cuts at 4 points (before first event ID, mid-thinking after an ID-less event, during silence, and after the first answer chunk—where no answer chunk had an `event_id`, so reconnect resumed from the last thinking ID and replayed cleanly). Reconnecting during silence stayed open for 18s and 24s until the next event arrived.
    - 9.8-minute run (29 searches, 330 sources): Silent for up to 126 seconds at a time; delivered 58,272 answer characters in one event followed by 330 citations in one chunk.
    - 73-minute run (337 searches, 5.4M tokens, 271 sources, 63,854 answer chars; 85 of 271 citations pre-announced): The initial `create` stream stayed open for 3,534 seconds without dropping. Reconnected `get` streams were cut by Google twice at **600.7s** and **600.5s** with silent stream EOF (no error/event); `joined()` stitched across both cuts cleanly and matched full-stream replay.
  - Follow-ups verified: `previous_interaction_id` worked for Deep Research follow-up and collaborative planning (`collaborative_planning: true`) and failed for a regular model; passing collected messages to `gemini-3.8-flash` worked. On Vertex AI, `api_version: "v1beta"` returned a 404 HTML page, while the default version without `agent_config` started streaming thoughts with event IDs and cancelled cleanly.
- **Background model stream reconnection:** Verified cutting connections up to 3 times before and after the first `event_id`, plus replaying completed runs from start, from an `event_id`, and after an ID-less step end (observing 7 streamed text chunks coalesced into 1 chunk on post-completion replay, and closing-event usage arrays reordered).
- **Not tested live:** Reconnecting a background long-decode stream, background long decode continuing more than once, `background: true` with `store: false` on an agent, full Deep Research completion on Vertex AI, `throwOnErrorEvent` against a real Google `error`-event disconnect (verified with synthetic stream tests only), and whether an initial `create` stream ever hits the 600s timeout.

</details>
