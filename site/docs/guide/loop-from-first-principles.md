# Agent Loop from First Principles

An agent loop over text follows directly from two constraints of language models: a model keeps no state between requests, and a model can only write output. Every core primitive in `@ai-patterns/conversation`—a plain `messages` array, a stateless `Provider` function, plain-data `ToolSpec` definitions, and an explicit `for` loop—falls out of those two facts.

This page derives the loop step by step for text-based tool calling, maps every branch of one user message onto a flowchart, and separates loop invariants from caller choices. Full-duplex voice and live audio models use a different transport model and are outside this scope.

## Six Steps Behind the Loop

Each step follows from the previous one:

### 1. Stateless Text Generation

A language model performs one operation: given a conversation history, it generates the next turn and stops. It retains nothing in memory between calls and cannot read files, query databases, or call APIs on its own.

### 2. History as Complete State (`messages[]`)

Because the model keeps no state across calls, a multi-turn conversation consists of sending the full history again with new turns appended. That constraint makes the `messages` array the entire state of a conversation—which is why `@ai-patterns/conversation` represents history as a plain JSON array that your code owns, persists, and reloads directly.

### 3. Tool Calls as Requests (`ToolCall`)

A tool call is the model *asking* for an action, not performing it. The model writes a tool name and JSON arguments (`ToolCall`) into its turn and yields control. At the end of that turn, nothing outside the model has executed.

### 4. Caller-Owned Execution (`ToolSpec` & `ToolResult`)

Your code owns execution: it validates arguments against the tool's JSON Schema (`ToolSpec`), runs the side effect, and records the outcome as a `ToolResult` in a `"tool"` message. Because the model only ever sees the schema and the returned content, tools are plain data and running them stays ordinary application code.

### 5. Re-Invoking the Model (The Loop)

The model never observes the outcome of a tool call unless you invoke the `Provider` again with the extended `messages` array. Repeating the same provider call over a growing history is the entire agent loop.

### 6. Termination & Completion Checks (`pause`, `pendingToolCalls`, `End`)

Each completed turn falls into one of four branches:

- **Paused turn (`end === "pause"`):** The model yielded control mid-reply with nothing for your code to execute. Send the updated history back immediately.
- **Pending tool calls (`pendingToolCalls(messages).length > 0`):** The turn requested one or more local tools. Run them, append all `ToolResult` entries in one `"tool"` message, and call the provider again.
- **Completed answer (`end === "stop"` with no pending calls):** The loop exits with a final answer.
- **Non-answer ending (`"length"`, `"refusal"`, or `"unknown"` with no pending calls):** The loop exits without a completed answer, which is why callers check `final.end === "stop"` after the loop.

## Single-Message Loop Diagram

The flowchart below traces one user message from entry through the loop in [Tool Calling & Agent Loop](/guide/tools-and-loop#writing-an-agent-loop) until the run terminates:

```mermaid
flowchart TD
    user(["A message from the user"]) --> send["Send the whole history to the provider"]
    send --> reply["Collect the reply, and add it to the history"]
    reply --> paused{"Did the turn end with pause?"}
    paused -- Yes --> send
    paused -- No --> pending{"pendingToolCalls: is any call waiting?"}
    pending -- Yes --> run["Run each call: every call gives one result"]
    run --> results["Put all of those results in one tool message, and add it to the history"]
    results --> send
    pending -- No --> ended{"Did the turn end with stop?"}
    ended -- Yes --> answer(["An answer"])
    ended -- No --> none(["Not an answer: cut off, refused, or unknown"])
```

## Diagram-to-Code Mapping

Every box in the diagram corresponds to a single line in the loop from [Tool Calling & Agent Loop](/guide/tools-and-loop#writing-an-agent-loop) (or the reusable [`loop()`](/packages/agent-loop) helper in `@ai-patterns/agent-loop`):

| Diagram Box | Loop Code (`tools-and-loop.md`) |
|---|---|
| Send the whole history to the provider | `claude({ messages, tools, settings })` |
| Collect the reply, and add it to the history | `messages.push(...(await collect(...)))` |
| Did the turn end with `pause`? | `if (last?.from === "model" && last.end === "pause") continue;` |
| `pendingToolCalls`: is any call waiting? | `const calls = pendingToolCalls(messages);` and `if (calls.length === 0) break;` |
| Run each call: every call gives one result | `await Promise.all(calls.map(answerCall))` |
| Put all of those results in one tool message, and add it to the history | `messages.push({ from: "tool", content: ... })` |
| Did the turn end with `stop`? | `final?.from !== "model" \|\| final.end !== "stop"` |

### Omissions from the Diagram

Several real-world paths are omitted from the flowchart so the core control flow stays readable:

| Concern | Why It Is Omitted | Where It Is Documented |
|---|---|---|
| Stream errors and retries | Transport or HTTP errors throw before a turn closes, aborting the current `collect()` call. | [Handling Stream Errors and Retries](/guide/streaming#handling-stream-errors-and-retries) |
| Turn limits and approval prompts | These are caller policy choices layered onto the loop, not structural requirements of the protocol. | [Customizing the Loop](/guide/tools-and-loop#customizing-the-loop) |
| How `pendingToolCalls()` decides | Checking trailing turns, partial replies, and matching result IDs has edge cases of its own. | [Pending Tool Calls](/guide/pending-tool-calls) |
| Vendor-executed server tools | Provider-managed tools (such as web search or hosted code execution) execute inside a single provider call without altering the outer loop. | [Anthropic Provider](/providers/anthropic/), [OpenAI Provider](/providers/openai/) |
| Failed tool execution | Tool failures are encoded as `toolFailure()` results inside the `"tool"` message, so they follow the exact same result path as successes. | [Errors as Values & Boundary Parsing](/foundations/errors-as-values) |

## Invariants and Caller Choices

Understanding why the loop has six steps separates the **invariants** every variation must preserve from the **policy choices** you are free to change:

| Loop Invariants (Must Hold) | Caller Policy Choices (Change Freely) |
|---|---|
| Resend the history (`messages`) on every turn so the model sees prior context. | Stream chunks incrementally to a UI with [`append()`](/guide/streaming#folding-streams-with-append-and-collect) instead of buffering with `collect()`. |
| Answer every pending `ToolCall` in a single `"tool"` message before calling the model again. | Run tool calls concurrently (`Promise.all`) or sequentially (`for...of`). |
| Re-invoke the provider when a turn ends with `end === "pause"`. | Enforce a maximum turn count or token/dollar budget ([Turn Limits](/guide/tools-and-loop#turn-limits), [Resource Meter](/patterns/freehand/meter-and-budgets)). |
| Verify `final.end === "stop"` before treating the final turn as a completed answer. | Require human approval before executing risky calls ([Approval & Sequential Execution](/guide/tools-and-loop#human-in-the-loop-approval-sequential-execution)). |
| Leave the `messages` array consistent when interrupted or rolled back. | Persist history in memory, SQLite, or a disk file ([Freehand Agent Harness](/patterns/freehand/)). |

## Modern Variations as Single-Step Edits

Most agent architectures are the same six-step loop with one step modified:

| Pattern | Loop Step Modified | Reference |
|---|---|---|
| **History compaction & pruning** | **Step 2 (history sent):** Summarize or trim older messages before calling the provider while keeping the loop itself unchanged. | [Hardening the Transcript](/patterns/freehand/hardening) |
| **Sub-agents** | **Step 4 (tool execution):** A tool handler runs a nested agent loop on its own private `messages` array and returns its final text as a `ToolResult`. | [Sub-Agents](/patterns/sub-agents) |
| **Shell-first / code-execution harnesses** | **Steps 3–4 (tool interface):** Replace many narrow tools with one general `bash` or code-execution tool; the model writes scripts inside tool input instead of chaining fine-grained calls. | [Freehand Agent Harness](/patterns/freehand/) |
| **Deferred / asynchronous tool results** | **Step 5 (re-invocation):** Persist `messages` with pending tool calls, exit the process, and resume the loop later once external results arrive. | [Resuming Partially Answered Histories](/guide/tools-and-loop#resuming-partially-answered-histories) |
| **Vendor-managed loops** | **Steps 4–5 (server-side):** The provider executes server tools and continues internally; long vendor runs surface to the caller as `end === "pause"` continuations. | [Long Decode & Background Runs](/providers/gemini/long-decode-and-background) |

## Next Steps

- Write and customize the runnable loop in [Tool Calling & Agent Loop](/guide/tools-and-loop).
- Use the ready-made reusable loop in [`@ai-patterns/agent-loop`](/packages/agent-loop) or [Custom Agent Loop](/patterns/agent-loop).
- Explore how `pendingToolCalls()` handles partial, interrupted, and multi-call histories in [Pending Tool Calls](/guide/pending-tool-calls).
