# @ai-patterns/agent-loop

## 0.1.0

### Minor Changes

- f9c6913: Pass `ToolContext` (`{ readonly signal?: AbortSignal; readonly call?: ToolCall }`) as the second parameter to `Tool.run` instead of a bare `AbortSignal`.
  
  - `answerWith()` now invokes tool runners with `signal ? { call, signal } : { call }`, giving runners access to `call.id`, provider `details`/`settings` on `call`, and request cancellation without needing Node-only `AsyncLocalStorage` or custom `Answer` rewrites.
  - `tool(spec, run)` defaults `context = {}` on the returned `Tool.run`, so authors can destructure `async ({ command }, { signal, call }) => ...` directly while callers can still invoke `tool.run(input)` with one argument in unit tests.
  - `Tool -> Tool` middleware forwards `(input, context)` as one opaque parameter without dropping call metadata.
- ee1d561: `@ai-patterns/agent-loop` is new: a stateless tool-execution loop (`agentLoop` and `loop`) plus typed `tool()` and `answerWith()` for `@ai-patterns/conversation`.
  
  ```ts
  import { text, textPart, user } from "@ai-patterns/conversation";
  import { agentLoop, tool } from "@ai-patterns/agent-loop";
  
  const lookUp = tool(
    {
      name: "look_up",
      description: "The capital of a country.",
      schema: { type: "object", properties: { country: { type: "string" } }, required: ["country"] },
    },
    async ({ country }) => [textPart(capitals[country] ?? "not known")],
  );
  
  const researcher = agentLoop(model, [lookUp]);
  
  await text(
    researcher({
      system: [textPart("You are a researcher.")],
      messages: [user(textPart("What is the capital of Peru?"))],
    }),
  );
  ```
  
  - What `agentLoop` gives back is a provider, so it is called, streamed, and composed like any model, including nesting inside another `agentLoop`. It keeps no state between calls: the history is yours.
  - A tool is written whole with `tool(spec, run)`. Pass a list of tools to `answerWith(tools)` (and `tools.map((t) => t.spec)` for `request.tools`) when writing a loop of your own.
  - Caller-supplied `request.tools` are appended after the loop's own tools, and calls to those tools remain pending for the caller. All other request fields (`system`, `settings`, `shape`, `signal`, etc.) pass through to `model` untouched.
  - Every tool must have a unique name: duplicate names in `tools` throw when the loop is created, and a collision with `request.tools` throws on the first stream read.
  - `loop` and `answerWith` are exported too. They are everything `agentLoop` is built on, so a different rule is a copy of its few lines with one changed.
  
  `@ai-patterns/conversation` is as it was. Its README now points to this package where it says the loop and running a tool are yours to write.

### Patch Changes

- Updated dependencies [5d773f0]
- Updated dependencies [bf60ed9]
- Updated dependencies [a351f9d]
- Updated dependencies [d1e5762]
- Updated dependencies [85da5bb]
- Updated dependencies [ee1d561]
- Updated dependencies [d5a58b1]
- Updated dependencies [987f301]
- Updated dependencies [cfa3496]
- Updated dependencies [ecda1d8]
- Updated dependencies [58cbded]
- Updated dependencies [a5c95d8]
- Updated dependencies [0f212ae]
- Updated dependencies [a0610fb]
- Updated dependencies [3593cdc]
- Updated dependencies [d52ba10]
- Updated dependencies [964d22f]
- Updated dependencies [acb1f88]
- Updated dependencies [230df6c]
- Updated dependencies [6c7f01b]
- Updated dependencies [885b12d]
- Updated dependencies [e3571d3]
- Updated dependencies [7b48993]
  - @ai-patterns/conversation@0.3.0
