// Rose Tree execution spans and bi-directional interactive prompt channel for
// `@ai-patterns/conversation`. Zero Node-specific imports in this entry point;
// import `nodeAmbient` from `@ai-patterns/spans/node` in Node/Bun/Deno/Workers.

export {
  agentDepth,
  breadcrumb,
  foldSpan,
  spanEnd,
  spanResult,
  toRoseTree,
  type RoseNode,
  type SpanEvent,
  type SpanForest,
  type SpanKind,
  type SpanNode,
  type SpanStatus,
  type ToRoseTreeOptions,
} from "./tree.ts";

export {
  createSpans,
  type Ambient,
  type CreateSpansOptions,
  type SpanAnswer,
  type SpanScope,
} from "./instrument.ts";

export {
  askSchema,
  createAskChannel,
  type AskCancelCause,
  type AskChannel,
  type AskEvent,
  type CreateAskChannelOptions,
  type FormInteraction,
  type InteractionMap,
  type OpenAsk,
} from "./ask.ts";
