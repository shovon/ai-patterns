// Runnable examples for `errors-as-values.md`. Each `#region` is included on
// the page and verified by `cd site && npm test`.

import assert from "node:assert/strict";
import {
  collect,
  isSchemaError,
  isToolCall,
  parse,
  textPart,
  toolFailure,
  user,
  type AnyMessage,
  type ToolSpec,
} from "@ai-patterns/conversation";
import { answerWith, runnersOf, specsOf, tool } from "@ai-patterns/agent";
import { traced, type Seen } from "@ai-patterns/observer";
import type { Model } from "../patterns/stand-ins.ts";

// #region error-boundary
const divide = tool(
  {
    name: "divide",
    description: "Divide a by b.",
    schema: {
      type: "object",
      properties: { a: { type: "number" }, b: { type: "number" } },
      required: ["a", "b"],
    },
  },
  // Input is already parsed and typed as `{ a: number; b: number }`—no defensive `typeof` checks.
  async ({ a, b }) => {
    if (b === 0) throw new Error("cannot divide by zero");
    return [textPart(String(a / b))];
  },
);

const tools = [divide] as const;
const answer = answerWith(specsOf(tools), runnersOf(tools));

// 1. Expected runtime tool failure -> value (`ToolResult` with `error: true`) for the model.
const zeroResult = await answer({
  type: "tool_call",
  id: "call-1",
  name: "divide",
  input: { a: 10, b: 0 },
});
assert.equal(zeroResult?.error, true);
assert.equal(zeroResult?.content[0]?.type, "text");

// 2. Invalid arguments from the model -> value (`ToolResult` with `error: true`) so it can retry.
const badInputResult = await answer({
  type: "tool_call",
  id: "call-2",
  name: "divide",
  input: { a: "ten", b: 2 },
});
assert.equal(badInputResult?.error, true);

// 3. Cancellation -> thrown exception (not a value for the model).
const aborted = new AbortController();
aborted.abort(new Error("user cancelled"));
const slowTool = tool(
  {
    name: "slow",
    description: "Wait until cancelled.",
    schema: { type: "object", properties: {} },
  },
  async (_input, signal) => {
    signal?.throwIfAborted();
    return [textPart("done")];
  },
);
const slowAnswer = answerWith(specsOf([slowTool]), runnersOf([slowTool]));
await assert.rejects(
  Promise.resolve(
    slowAnswer({ type: "tool_call", id: "call-3", name: "slow", input: {} }, aborted.signal),
  ),
  /user cancelled/,
);

// 4. Bug in your own tool schema -> thrown `SchemaError` (developer bug, never sent to the model).
const brokenSpec: ToolSpec = {
  name: "broken",
  description: "Invalid schema.",
  schema: { type: "not-a-json-schema-type" },
};
assert.throws(
  () => parse(brokenSpec.schema, {}),
  (error) => isSchemaError(error),
);
// #endregion error-boundary

// #region tagged-outcomes
const cutOff: Model = async function* () {
  yield textPart("Partial answer...");
  yield { type: "end", reason: "length" };
};

const lifecycle: Seen<unknown, never>["type"][] = [];
const watched = traced(cutOff, (seen) => void lifecycle.push(seen.type));
const reply = await collect(watched({ messages: [user(textPart("Write an essay"))] }));

// Terminal turn state is a plain discriminated field on the folded message—no try/catch needed.
const lastTurn = reply.at(-1);
assert.equal(lastTurn?.from, "model");
assert.equal(lastTurn.end, "length");
assert.deepEqual(lifecycle, ["asked", "chunk", "chunk", "finished"]);
// #endregion tagged-outcomes

// #region parse-history
type ParseResult<T> = { ok: true; value: T } | { ok: false; reason: string };

/** Checks that every tool result matches an unanswered tool call without duplicates. */
const hasValidToolPairs = (messages: readonly AnyMessage[]): boolean => {
  const open = new Set<string>();
  for (const message of messages) {
    if (message.from === "model") {
      for (const part of message.content) {
        if (isToolCall(part)) open.add(part.id);
      }
    } else if (message.from === "tool") {
      for (const result of message.content) {
        if (!open.delete(result.id)) return false;
      }
    }
  }
  return true;
};

/** Parse, don't validate: turns untrusted JSON text into a verified history or tagged failure. */
const parseHistory = (raw: string): ParseResult<readonly AnyMessage[]> => {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch (error) {
    return { ok: false, reason: `invalid JSON: ${(error as Error).message}` };
  }
  if (!Array.isArray(data)) {
    return { ok: false, reason: "history must be a JSON array" };
  }
  const messages = data as AnyMessage[];
  if (!hasValidToolPairs(messages)) {
    return { ok: false, reason: "orphaned or duplicate tool_result" };
  }
  return { ok: true, value: messages };
};

const ok = parseHistory(JSON.stringify([user(textPart("Hello"))]));
assert.equal(ok.ok, true);

const orphaned = parseHistory(
  JSON.stringify([{ from: "tool", content: [toolFailure({ type: "tool_call", id: "missing", name: "x", input: {} }, "boom")] }]),
);
assert.deepEqual(orphaned, {
  ok: false,
  reason: "orphaned or duplicate tool_result",
});
// #endregion parse-history
