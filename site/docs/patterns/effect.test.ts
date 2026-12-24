// The examples on the page beside this file. The page shows each one by the
// name of its `#region`, and `npm test` runs them all.

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  append,
  collect,
  isEnd,
  isText,
  isToolResult,
  pendingToolCalls,
  textPart,
  toolFailure,
  toolResult,
  user,
  type AnyMessage,
  type End,
  type Output,
  type Part,
  type ToolCall,
  type ToolResult,
  type ToolSpec,
} from "@ai-patterns/conversation";
import { vercelUiEndpoint } from "@ai-patterns/endpoint-vercel-ui";
import {
  Cause,
  Context,
  Data,
  Deferred,
  Effect,
  Exit,
  Fiber,
  JSONSchema,
  Layer,
  Option,
  ParseResult,
  type Predicate,
  Ref,
  Runtime,
  Schema,
  Stream,
  Tracer,
} from "effect";
import { calls, lastAsked, scripted, standIn, toldSince, type Model } from "./stand-ins.ts";

// #region from-provider
/** Typed error wrapping untyped failures thrown by a leaf `Provider` or vendor SDK. */
class ProviderError extends Data.TaggedError("ProviderError")<{
  readonly cause: unknown;
}> {}

/** Effect-native Kleisli provider: streams `Out` chunks with typed errors `E` and services `R`. */
type EffectProvider<RReq, Out extends Part, E = never, R = never> = (
  request: RReq,
) => Stream.Stream<Out, E, R>;

/**
 * Lifts any `@ai-patterns/provider-*` (`Request -> AsyncIterable<C>`) into an
 * `EffectProvider`. Aborts the underlying `AbortController` *before* calling
 * `iterator.return()` so fiber interruption never deadlocks behind an
 * in-flight `iterator.next()`.
 */
const fromProvider =
  <RReq extends { signal?: AbortSignal }, C extends Part>(
    provider: (request: RReq) => AsyncIterable<C>,
  ): EffectProvider<RReq, C, ProviderError> =>
  (request) =>
    Stream.unwrapScoped(
      Effect.gen(function* () {
        const controller = new AbortController();
        const signal = request.signal
          ? AbortSignal.any([request.signal, controller.signal])
          : controller.signal;

        const iterator = yield* Effect.try({
          try: () => provider({ ...request, signal })[Symbol.asyncIterator](),
          catch: (cause) => new ProviderError({ cause }),
        });

        // Single finalizer: abort first, then close the generator.
        yield* Effect.addFinalizer(() =>
          Effect.promise(async () => {
            controller.abort();
            try {
              await iterator.return?.();
            } catch {
              // Aborting the request may cause the generator's cleanup to throw.
            }
          }),
        );

        return Stream.repeatEffectOption(
          Effect.tryPromise({
            try: () => iterator.next(),
            catch: (cause) => new ProviderError({ cause }),
          }).pipe(
            Effect.mapError(Option.some),
            Effect.flatMap((step) =>
              step.done ? Effect.fail(Option.none()) : Effect.succeed(step.value),
            ),
          ),
        );
      }),
    );
// #endregion from-provider

// #region effect-tool
type EffectTool<Name extends string = string, E = never, R = never> = {
  readonly spec: ToolSpec & { readonly name: Name };
  readonly run: (call: ToolCall) => Effect.Effect<ToolResult, E, R>;
};

type AnyEffectTool = {
  readonly spec: ToolSpec;
  readonly run: (call: ToolCall) => Effect.Effect<ToolResult, unknown, unknown>;
};

type ToolErrorOf<T extends AnyEffectTool> = Effect.Effect.Error<ReturnType<T["run"]>>;
type ToolEnvOf<T extends AnyEffectTool> = Effect.Effect.Context<ReturnType<T["run"]>>;

/**
 * Pairs an `effect/Schema` with an `Effect` runner.
 *
 * - `JSONSchema.make(schema)` builds `spec.schema` at construction time.
 * - `Schema.decodeUnknown` failures convert into model-readable `toolFailure()`
 *   results (matching `answerWith()`), while runner `E` errors stay typed.
 */
const effectTool = <const Name extends string, A, I, E, R>(
  name: Name,
  description: string,
  schema: Schema.Schema<A, I>,
  run: (input: A, call: ToolCall) => Effect.Effect<Output, E, R>,
): EffectTool<Name, E, R> => {
  const decode = Schema.decodeUnknown(schema);
  return {
    spec: { name, description, schema: JSONSchema.make(schema) },
    run: (call) =>
      decode(call.input).pipe(
        Effect.matchEffect({
          onFailure: (parseError) =>
            Effect.succeed(
              toolFailure(call, ParseResult.TreeFormatter.formatErrorSync(parseError)),
            ),
          onSuccess: (input) =>
            run(input, call).pipe(Effect.map((output) => toolResult(call, output))),
        }),
      ),
  };
};

type EffectAnswer<E, R> = (call: ToolCall) => Effect.Effect<ToolResult | null, E, R>;

/**
 * Builds an Effect-native tool-answering callback from a list of `EffectTool`s.
 * Pass a `Refinement` as `isRecoverable` to fold expected domain errors into
 * model-readable `toolFailure()` results and subtract them from the `E` channel
 * while letting fatal errors, `Cause.Die`, and `Cause.Interrupt` propagate.
 */
function answerEffect<const T extends readonly AnyEffectTool[]>(
  tools: T,
): EffectAnswer<ToolErrorOf<T[number]>, ToolEnvOf<T[number]>>;
function answerEffect<
  const T extends readonly AnyEffectTool[],
  Rec extends ToolErrorOf<T[number]>,
>(
  tools: T,
  isRecoverable: Predicate.Refinement<ToolErrorOf<T[number]>, Rec>,
): EffectAnswer<Exclude<ToolErrorOf<T[number]>, Rec>, ToolEnvOf<T[number]>>;
function answerEffect(
  tools: readonly AnyEffectTool[],
  isRecoverable?: Predicate.Refinement<unknown, unknown>,
): EffectAnswer<unknown, unknown> {
  return (call) => {
    const found = tools.find((known) => known.spec.name === call.name);
    if (!found) return Effect.succeed(null);
    const ran = found.run(call);
    return isRecoverable
      ? ran.pipe(
          Effect.catchIf(isRecoverable, (error) =>
            Effect.succeed(toolFailure(call, error)),
          ),
        )
      : ran;
  };
}
// #endregion effect-tool

// #region effect-loop
type EffectLoopRequest = {
  readonly messages: readonly AnyMessage[];
  readonly tools?: readonly ToolSpec[];
};

const isPaused = (message: AnyMessage | undefined): boolean =>
  message?.from === "model" && message.end === "pause";

/**
 * Effect-native agent loop over `append()`, `pendingToolCalls()`, and
 * `Effect.forEach`. Preserves re-runnability, entry pending-call resumption,
 * `null` unowned-tool exit, `end === "pause"` auto-continuation, and automatic
 * sibling interruption on fatal errors or cancellation.
 */
const effectLoop =
  <RReq extends EffectLoopRequest, C extends Part, ME, MR, AE, AR>(
    model: EffectProvider<RReq, C, ME, MR>,
    answer: EffectAnswer<AE, AR>,
    options?: { readonly concurrency?: number | "unbounded" },
  ): EffectProvider<RReq, C | ToolResult, ME | AE, MR | AR> =>
  (request) => {
    const step = (
      messages: readonly AnyMessage[],
    ): Stream.Stream<C | ToolResult, ME | AE, MR | AR> =>
      Stream.suspend(() => {
        const calls = pendingToolCalls(messages);
        return Stream.unwrap(
          Effect.gen(function* () {
            const answered = yield* Effect.forEach(calls, answer, {
              concurrency: options?.concurrency ?? "unbounded",
            });
            const results = answered.filter((r): r is ToolResult => r !== null);
            const afterTools = results.reduce(append, messages);

            // An unowned call (`null`) stays pending for the caller to answer.
            if (results.length < calls.length) {
              return Stream.fromIterable(results);
            }

            const historyRef = yield* Ref.make(afterTools);
            const turn = model({ ...request, messages: afterTools }).pipe(
              Stream.tap((chunk) => Ref.update(historyRef, (ms) => append(ms, chunk))),
            );
            const next = Stream.unwrap(
              Ref.get(historyRef).pipe(
                Effect.map((afterModel) =>
                  isPaused(afterModel.at(-1)) || pendingToolCalls(afterModel).length > 0
                    ? step(afterModel)
                    : Stream.empty,
                ),
              ),
            );

            return Stream.fromIterable(results).pipe(
              Stream.concat(turn),
              Stream.concat(next),
            );
          }),
        );
      });

    return step(request.messages);
  };

const repeatedName = (specs: readonly ToolSpec[]): string | undefined =>
  specs
    .map((spec) => spec.name)
    .find((name, index, names) => names.indexOf(name) !== index);

/**
 * Bundles `model`, `tools`, and `effectLoop()` into one `EffectProvider`,
 * merging owned tool specs with caller-supplied `request.tools` and checking
 * for duplicate tool names up front.
 */
function effectAgentLoop<
  RReq extends EffectLoopRequest,
  C extends Part,
  ME,
  MR,
  const T extends readonly AnyEffectTool[],
>(
  model: EffectProvider<RReq, C, ME, MR>,
  tools: T,
  options?: { readonly concurrency?: number | "unbounded" },
): EffectProvider<RReq, C | ToolResult, ME | ToolErrorOf<T[number]>, MR | ToolEnvOf<T[number]>>;
function effectAgentLoop<
  RReq extends EffectLoopRequest,
  C extends Part,
  ME,
  MR,
  const T extends readonly AnyEffectTool[],
  Rec extends ToolErrorOf<T[number]>,
>(
  model: EffectProvider<RReq, C, ME, MR>,
  tools: T,
  options: {
    readonly concurrency?: number | "unbounded";
    readonly isRecoverable: Predicate.Refinement<ToolErrorOf<T[number]>, Rec>;
  },
): EffectProvider<
  RReq,
  C | ToolResult,
  ME | Exclude<ToolErrorOf<T[number]>, Rec>,
  MR | ToolEnvOf<T[number]>
>;
function effectAgentLoop(
  model: EffectProvider<EffectLoopRequest, Part, unknown, unknown>,
  tools: readonly AnyEffectTool[],
  options?: {
    readonly concurrency?: number | "unbounded";
    readonly isRecoverable?: Predicate.Refinement<unknown, unknown>;
  },
): EffectProvider<EffectLoopRequest, Part | ToolResult, unknown, unknown> {
  const specs = tools.map((known) => known.spec);
  const duplicate = repeatedName(specs);
  if (duplicate !== undefined) {
    throw new Error(
      `two tools are named ${duplicate}: each tool in an agent loop needs a name of its own`,
    );
  }
  const own = new Set(specs.map((spec) => spec.name));
  const answer = options?.isRecoverable
    ? answerEffect(tools, options.isRecoverable)
    : answerEffect(tools);
  const looped = effectLoop(model, answer, options);

  return (request) =>
    Stream.suspend(() => {
      const collision = request.tools?.find((spec) => own.has(spec.name));
      if (collision) {
        return Stream.dieMessage(
          `the request has a tool named ${collision.name}, and so does the agent loop`,
        );
      }
      return looped({
        ...request,
        tools: [...specs, ...(request.tools ?? [])],
      });
    });
}

/** Collects an `EffectProvider` stream into its final text answer (for sub-agent tools). */
const collectText = <C extends Part, E, R>(
  stream: Stream.Stream<C, E, R>,
): Effect.Effect<string, E, R> =>
  Stream.runFold(stream, [] as readonly AnyMessage[], append).pipe(
    Effect.flatMap((reply) => {
      const last = reply.at(-1);
      if (last?.from !== "model" || last.end !== "stop") {
        return Effect.dieMessage("sub-agent ended without a final stop turn");
      }
      if (pendingToolCalls(reply).length > 0) {
        return Effect.dieMessage("sub-agent ended with pending tool calls");
      }
      let first = reply.length - 1;
      while (isPaused(reply[first - 1])) first--;
      const text = reply
        .slice(first)
        .flatMap((message): readonly Part[] => message.content)
        .filter(isText)
        .map((part) => part.text)
        .join("");
      return Effect.succeed(text);
    }),
  );
// #endregion effect-loop

// #region fallback
/**
 * Fails over from `first` to `second` only if `first` fails with a typed `E`
 * error *before* emitting any chunk. Mid-stream failures, defects (`Cause.Die`),
 * and fiber interruptions propagate without splicing a second response.
 */
const fallbackBeforeFirstChunk =
  <RReq, C1 extends Part, E1, R1, C2 extends Part, E2, R2>(
    first: EffectProvider<RReq, C1, E1, R1>,
    second: EffectProvider<RReq, C2, E2, R2>,
  ): EffectProvider<RReq, C1 | C2, E1 | E2, R1 | R2> =>
  (request) =>
    Stream.suspend(() => {
      let emitted = false;
      return first(request).pipe(
        Stream.tap(() =>
          Effect.sync(() => {
            emitted = true;
          }),
        ),
        Stream.catchAll(
          (error): Stream.Stream<C2, E1 | E2, R2> =>
            emitted ? Stream.fail(error) : second(request),
        ),
      );
    });
// #endregion fallback

// #region to-provider
/**
 * Lowers an `EffectProvider` back into a standard `@ai-patterns/conversation`
 * `Provider` for HTTP endpoints (`@ai-patterns/endpoint-*`).
 *
 * - Aborting `request.signal` interrupts the fiber immediately (even before
 *   the first chunk) and re-throws the abort reason per `conversation.ts`.
 * - Early consumer `break` interrupts the fiber cleanly without throwing.
 */
const toProvider =
  <RReq extends { signal?: AbortSignal }, Out extends Part, E, R>(
    provider: EffectProvider<RReq, Out, E, R>,
    runtime: Runtime.Runtime<R>,
  ): ((request: RReq) => AsyncIterable<Out>) =>
  async function* (request) {
    const { signal } = request;
    signal?.throwIfAborted();

    const onAbort = signal
      ? Effect.async<void>((resume) => {
          if (signal.aborted) {
            resume(Effect.void);
            return;
          }
          const listener = () => resume(Effect.void);
          signal.addEventListener("abort", listener, { once: true });
          return Effect.sync(() => signal.removeEventListener("abort", listener));
        })
      : Effect.never;

    const stream = provider(request).pipe(Stream.interruptWhen(onAbort));
    for await (const chunk of Stream.toAsyncIterableRuntime(stream, runtime)) {
      yield chunk;
    }

    signal?.throwIfAborted();
  };
// #endregion to-provider

// #region composition
class OrderNotFound extends Data.TaggedError("OrderNotFound")<{
  readonly orderId: string;
}> {
  override get message() {
    return `order ${this.orderId} not found`;
  }
}

class DatabaseDown extends Data.TaggedError("DatabaseDown")<{
  readonly reason: string;
}> {}

class OrderRepo extends Context.Tag("OrderRepo")<
  OrderRepo,
  {
    readonly find: (
      orderId: string,
    ) => Effect.Effect<{ readonly id: string; readonly status: string }, OrderNotFound | DatabaseDown>;
  }
>() {}

const isOrderNotFound = (
  error: OrderNotFound | DatabaseDown,
): error is OrderNotFound => error._tag === "OrderNotFound";

const lookupOrder = effectTool(
  "lookup_order",
  "Look up an order status by ID.",
  Schema.Struct({ orderId: Schema.String }),
  ({ orderId }) =>
    Effect.gen(function* () {
      const repo = yield* OrderRepo;
      const order = yield* repo.find(orderId);
      return [textPart(`${order.id}: ${order.status}`)];
    }).pipe(Effect.withSpan("tool:lookup_order")),
);

// Worker sub-agent: `OrderRepo` requirement and `DatabaseDown` error bubble up automatically.
const workerModel = fromProvider(
  standIn((messages) => {
    const [found] = toldSince(messages);
    const asked = lastAsked(messages);
    return found === undefined
      ? [calls(`ord-${asked}`, "lookup_order", { orderId: asked })]
      : [textPart(found)];
  }),
);

const worker = effectAgentLoop(workerModel, [lookupOrder], {
  isRecoverable: isOrderNotFound,
});

// Lead agent delegates two order lookups in parallel to `worker`.
const delegateOrder = effectTool(
  "check_order",
  "Delegate an order check to the worker sub-agent.",
  Schema.Struct({ orderId: Schema.String }),
  ({ orderId }) =>
    collectText(worker({ messages: [user(textPart(orderId))] })).pipe(
      Effect.map((answer) => [textPart(answer)]),
      Effect.withSpan("subagent:worker", { attributes: { orderId } }),
    ),
);

const leadOrderModel = fromProvider(
  standIn((messages) => {
    const found = toldSince(messages);
    return found.length === 0
      ? [
          calls("c-1", "check_order", { orderId: "ORD-1" }),
          calls("c-2", "check_order", { orderId: "ORD-2" }),
        ]
      : [textPart(found.join(" | "))];
  }),
);

// `lead` requires `OrderRepo` and can only fail with `ProviderError | DatabaseDown`
// (`OrderNotFound` was already folded into `toolFailure` inside `worker`).
const lead = effectAgentLoop(leadOrderModel, [delegateOrder]);

const OrderRepoLive = Layer.succeed(OrderRepo, {
  find: (orderId) =>
    orderId === "ORD-1"
      ? Effect.succeed({ id: "ORD-1", status: "shipped" })
      : orderId === "ORD-2"
        ? Effect.fail(new OrderNotFound({ orderId }))
        : Effect.fail(new DatabaseDown({ reason: "connection refused" })),
});
// #endregion composition

// #region endpoint
const makeChatHandler = () =>
  Effect.gen(function* () {
    const runtime = yield* Effect.runtime<OrderRepo>();
    return vercelUiEndpoint(toProvider(lead, runtime));
  });
// #endregion endpoint

// ── Tests ───────────────────────────────────────────────────────────────────

test("composition: DI, effect/Schema, recoverable errors, nested parallel sub-agents, and spans", async () => {
  const spans: Array<{ name: string; parent?: string }> = [];

  const program = Effect.tracerWith((defaultTracer) => {
    const recordingTracer = Tracer.make({
      span(name, parent, context, links, startTime, kind, options) {
        const parentName =
          parent._tag === "Some" && parent.value._tag === "Span"
            ? parent.value.name
            : undefined;
        spans.push({ name, ...(parentName !== undefined && { parent: parentName }) });
        return defaultTracer.span(name, parent, context, links, startTime, kind, options);
      },
      context: (f, fiber) => defaultTracer.context(f, fiber),
    });

    return collectText(
      lead({ messages: [user(textPart("Check ORD-1 and ORD-2"))] }),
    ).pipe(
      Effect.withSpan("agent:lead"),
      Effect.withTracer(recordingTracer),
    );
  }).pipe(Effect.provide(OrderRepoLive));

  const answer = await Effect.runPromise(program);
  assert.equal(answer, "ORD-1: shipped | order ORD-2 not found");

  // Verify Effect spans parented automatically across nested sub-agent hops.
  const workerSpans = spans.filter((s) => s.name === "subagent:worker");
  const toolSpans = spans.filter((s) => s.name === "tool:lookup_order");
  assert.equal(workerSpans.length, 2);
  assert.ok(workerSpans.every((s) => s.parent === "agent:lead"));
  assert.equal(toolSpans.length, 2);
  assert.ok(toolSpans.every((s) => s.parent === "subagent:worker"));
});

test("effectTool: Schema ParseError converts to model-readable toolFailure", async () => {
  const model = fromProvider(
    scripted(
      [calls("bad-1", "lookup_order", { orderId: 42 })],
      [textPart("recovered after schema error")],
    ),
  );
  const seenErrors: string[] = [];
  const agent = effectAgentLoop(model, [lookupOrder], {
    isRecoverable: isOrderNotFound,
  });

  const reply = await Effect.runPromise(
    Stream.runFold(
      agent({ messages: [user(textPart("check"))] }).pipe(
        Stream.tap((chunk) =>
          Effect.sync(() => {
            if (isToolResult(chunk) && chunk.error) {
              seenErrors.push(
                chunk.content
                  .filter(isText)
                  .map((part) => part.text)
                  .join(""),
              );
            }
          }),
        ),
      ),
      [] as readonly AnyMessage[],
      append,
    ).pipe(Effect.provide(OrderRepoLive)),
  );

  assert.equal(seenErrors.length, 1);
  assert.match(seenErrors[0]!, /Expected string/);
  const last = reply.at(-1);
  assert.equal(last?.from, "model");
  assert.equal(
    last.content
      .filter(isText)
      .map((p) => p.text)
      .join(""),
    "recovered after schema error",
  );
});

test("effectLoop: fatal error interrupts parallel sibling tool/sub-agent immediately", async () => {
  let siblingInterrupted = false;
  const siblingStarted = Effect.runSync(Deferred.make<void>());

  const slowTool = effectTool(
    "slow",
    "Waits forever until interrupted.",
    Schema.Struct({}),
    () =>
      Deferred.succeed(siblingStarted, undefined).pipe(
        Effect.zipRight(Effect.never),
        Effect.onInterrupt(() =>
          Effect.sync(() => {
            siblingInterrupted = true;
          }),
        ),
      ),
  );

  const fatalTool = effectTool(
    "fail_fatal",
    "Fails with a fatal DatabaseDown error after sibling starts.",
    Schema.Struct({}),
    () =>
      Deferred.await(siblingStarted).pipe(
        Effect.zipRight(Effect.fail(new DatabaseDown({ reason: "disk full" }))),
      ),
  );

  const model = fromProvider(
    scripted([calls("s1", "slow", {}), calls("f1", "fail_fatal", {})]),
  );
  const agent = effectAgentLoop(model, [slowTool, fatalTool]);

  const exit = await Effect.runPromiseExit(
    Stream.runDrain(agent({ messages: [user(textPart("go"))] })),
  );

  assert.equal(Exit.isFailure(exit), true);
  assert.equal(siblingInterrupted, true);
  if (Exit.isFailure(exit)) {
    const failure = Cause.failureOption(exit.cause);
    assert.equal(Option.isSome(failure), true);
    if (Option.isSome(failure)) {
      assert.equal(failure.value._tag, "DatabaseDown");
    }
  }
});

test("fromProvider: fiber interruption aborts a hanging Provider without LIFO deadlock", async () => {
  let signalAborted = false;
  let generatorCleanedUp = false;
  let providerEntered!: () => void;
  const entered = new Promise<void>((resolve) => {
    providerEntered = resolve;
  });

  const hangingProvider: Model = async function* ({ signal }) {
    providerEntered();
    try {
      await new Promise<void>((_, reject) => {
        if (signal?.aborted) {
          signalAborted = true;
          reject(signal.reason ?? new Error("aborted"));
          return;
        }
        signal?.addEventListener(
          "abort",
          () => {
            signalAborted = true;
            reject(signal.reason ?? new Error("aborted"));
          },
          { once: true },
        );
      });
      yield textPart("unreachable");
    } finally {
      generatorCleanedUp = true;
    }
  };

  const lifted = fromProvider(hangingProvider);

  await Effect.runPromise(
    Effect.gen(function* () {
      const fiber = yield* Stream.runDrain(
        lifted({ messages: [user(textPart("hang"))] }),
      ).pipe(Effect.fork);

      yield* Effect.promise(() => entered);
      // Interrupt must complete immediately rather than deadlocking on `iterator.return()`.
      yield* Fiber.interrupt(fiber);
    }),
  );

  assert.equal(signalAborted, true);
  assert.equal(generatorCleanedUp, true);
});

test("effectLoop: entry pending calls, unowned tool deferral, pause continuation, and re-runnability", async () => {
  // 1. Entry pending call + unowned caller tool advertised in `request.tools`
  const observedToolNames: string[][] = [];
  const echoTool = effectTool(
    "echo",
    "Echo text.",
    Schema.Struct({ text: Schema.String }),
    ({ text }) => Effect.succeed([textPart(`echo:${text}`)]),
  );
  const approveSpec: ToolSpec = {
    name: "approve",
    description: "Ask human approval.",
    schema: { type: "object", properties: {} },
  };

  const model = fromProvider<
    { messages: readonly AnyMessage[]; tools?: readonly ToolSpec[]; signal?: AbortSignal },
    Part
  >(async function* (request) {
    observedToolNames.push((request.tools ?? []).map((t) => t.name));
    yield calls("c-approve", "approve", {});
    yield { type: "end", reason: "stop" } satisfies End;
  });

  const agent = effectAgentLoop(model, [echoTool]);
  const initialMessages: readonly AnyMessage[] = [
    user(textPart("run echo")),
    {
      from: "model",
      content: [calls("c-entry", "echo", { text: "resumed" })],
      end: "stop",
    },
  ];

  // Re-run the exact same Stream twice to verify no leaked state across runs.
  const stream = agent({ messages: initialMessages, tools: [approveSpec] });
  const run1 = await Effect.runPromise(
    Stream.runFold(stream, initialMessages, append),
  );
  const run2 = await Effect.runPromise(
    Stream.runFold(stream, initialMessages, append),
  );

  assert.deepEqual(run1, run2);
  assert.deepEqual(observedToolNames[0], ["echo", "approve"]);
  assert.equal(
    pendingToolCalls(run1).map((c) => c.name).join(","),
    "approve",
  );

  // 2. `end === "pause"` auto-continuation
  let turnCount = 0;
  const pausingModel = fromProvider(
    async function* (_request: EffectLoopRequest & { signal?: AbortSignal }) {
      turnCount++;
      if (turnCount === 1) {
        yield textPart("part 1 ");
        yield { type: "end", reason: "pause" } satisfies End;
      } else {
        yield textPart("part 2");
        yield { type: "end", reason: "stop" } satisfies End;
      }
    },
  );
  const pausedAgent = effectLoop(pausingModel, () => Effect.succeed(null));
  const pausedReply = await Effect.runPromise(
    Stream.runFold(
      pausedAgent({ messages: [user(textPart("continue"))] }),
      [] as readonly AnyMessage[],
      append,
    ),
  );
  assert.equal(turnCount, 2);
  assert.equal(pausedReply.length, 2);
  assert.equal(
    await Effect.runPromise(
      collectText(
        effectLoop(
          fromProvider(
            (() => {
              let n = 0;
              return async function* (_req: EffectLoopRequest & { signal?: AbortSignal }) {
                n++;
                yield textPart(n === 1 ? "part 1 " : "part 2");
                yield { type: "end", reason: n === 1 ? "pause" : "stop" } satisfies End;
              };
            })(),
          ),
          () => Effect.succeed(null),
        )({ messages: [user(textPart("continue"))] }),
      ),
    ),
    "part 1 part 2",
  );

  // 3. Duplicate tool names rejected at construction and on request collision.
  assert.throws(() => effectAgentLoop(model, [echoTool, echoTool]), /two tools are named echo/);
  const collisionExit = await Effect.runPromiseExit(
    Stream.runDrain(
      agent({
        messages: [user(textPart("hi"))],
        tools: [{ name: "echo", description: "dup", schema: { type: "object", properties: {} } }],
      }),
    ),
  );
  assert.equal(Exit.isFailure(collisionExit), true);
  if (Exit.isFailure(collisionExit)) {
    assert.equal(Cause.isDie(collisionExit.cause), true);
  }
});

test("fallbackBeforeFirstChunk: fails over only before first chunk and preserves re-runnability", async () => {
  let primaryCalls = 0;
  const preChunkFail: EffectProvider<{ messages: readonly AnyMessage[] }, Part, ProviderError> =
    () =>
      Stream.suspend(() => {
        primaryCalls++;
        return Stream.fail(new ProviderError({ cause: "503" }));
      });
  const backup = fromProvider(scripted([textPart("from backup")]));
  const combined = fallbackBeforeFirstChunk(preChunkFail, backup);
  const stream = combined({ messages: [user(textPart("hi"))] });

  // Run twice to confirm `Stream.suspend` resets `emitted` per run.
  assert.equal(await Effect.runPromise(collectText(stream)), "from backup");
  assert.equal(
    await Effect.runPromise(
      collectText(
        fallbackBeforeFirstChunk(
          preChunkFail,
          fromProvider(scripted([textPart("from backup 2")])),
        )({ messages: [user(textPart("hi"))] }),
      ),
    ),
    "from backup 2",
  );
  assert.equal(primaryCalls, 2);

  // Mid-stream failure must NOT splice backup output.
  const midStreamFail: EffectProvider<{ messages: readonly AnyMessage[] }, Part, ProviderError> =
    () =>
      Stream.concat(
        Stream.succeed(textPart("partial ")),
        Stream.fail(new ProviderError({ cause: "reset" })),
      );
  const exit = await Effect.runPromiseExit(
    Stream.runDrain(
      fallbackBeforeFirstChunk(
        midStreamFail,
        fromProvider(scripted([textPart("should not appear")])),
      )({ messages: [user(textPart("hi"))] }),
    ),
  );
  assert.equal(Exit.isFailure(exit), true);

  // Fiber interruption must NOT trigger failover to backup.
  let backupCalled = false;
  const trackedBackup: EffectProvider<{ messages: readonly AnyMessage[] }, Part> = () =>
    Stream.suspend(() => {
      backupCalled = true;
      return Stream.succeed(textPart("backup"));
    });
  const interruptedExit = await Effect.runPromiseExit(
    Stream.runDrain(
      fallbackBeforeFirstChunk(
        () => Stream.fromEffect(Effect.interrupt),
        trackedBackup,
      )({ messages: [user(textPart("hi"))] }),
    ),
  );
  assert.equal(Exit.isInterrupted(interruptedExit), true);
  assert.equal(backupCalled, false);
});

test("toProvider: aborts throw during TTFB, consumer break stays clean, and round-trips through endpoint-vercel-ui", async () => {
  const runtime = await Effect.runPromise(
    Effect.runtime<OrderRepo>().pipe(Effect.provide(OrderRepoLive)),
  );

  // 1. Abort during TTFB interrupts fiber immediately and throws AbortError.
  let interrupted = false;
  let fiberStarted!: () => void;
  const started = new Promise<void>((resolve) => {
    fiberStarted = resolve;
  });
  const neverEmits: EffectProvider<{ messages: readonly AnyMessage[]; signal?: AbortSignal }, Part> =
    () =>
      Stream.unwrap(
        Effect.sync(() => {
          fiberStarted();
          return Stream.fromEffect(Effect.never).pipe(
            Stream.onDone(() => Effect.void),
            Stream.ensuring(
              Effect.sync(() => {
                interrupted = true;
              }),
            ),
          );
        }),
      );

  const ac = new AbortController();
  const lowered = toProvider(neverEmits, runtime);
  const running = collect(lowered({ messages: [user(textPart("hi"))], signal: ac.signal }));
  await started;
  ac.abort(new DOMException("Client disconnected", "AbortError"));
  await assert.rejects(running, /Client disconnected/);
  assert.equal(interrupted, true);

  // 2. Early consumer `break` interrupts cleanly without throwing.
  let breakInterrupted = false;
  const multiChunk: EffectProvider<{ messages: readonly AnyMessage[]; signal?: AbortSignal }, Part> =
    () =>
      Stream.concat(
        Stream.succeed(textPart("first")),
        Stream.fromEffect(Effect.never),
      ).pipe(
        Stream.ensuring(
          Effect.sync(() => {
            breakInterrupted = true;
          }),
        ),
      );

  const chunks: Part[] = [];
  for await (const chunk of toProvider(multiChunk, runtime)({
    messages: [user(textPart("hi"))],
  })) {
    chunks.push(chunk);
    break;
  }
  assert.equal(chunks.length, 1);
  assert.equal(breakInterrupted, true);

  // 3. Round-trip through `@ai-patterns/endpoint-vercel-ui`.
  const handler = await Effect.runPromise(
    makeChatHandler().pipe(Effect.provide(OrderRepoLive)),
  );
  const response = await handler(
    new Request("http://localhost/api/chat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        messages: [
          {
            id: "m1",
            role: "user",
            parts: [{ type: "text", text: "Check ORD-1 and ORD-2" }],
          },
        ],
      }),
    }),
  );

  assert.equal(response.status, 200);
  assert.equal(response.headers.get("x-vercel-ai-ui-message-stream"), "v1");
  const body = await response.text();
  assert.match(body, /ORD-1: shipped \| order ORD-2 not found/);

  // 4. Verify `isEnd` usage annotation pattern compiles cleanly.
  const annotated = fromProvider(scripted([textPart("ok")]))({
    messages: [user(textPart("hi"))],
  }).pipe(
    Stream.tap((chunk) =>
      isEnd(chunk) && chunk.usage
        ? Effect.annotateCurrentSpan("gen_ai.usage.output_tokens", chunk.usage.output)
        : Effect.void,
    ),
  );
  assert.equal(await Effect.runPromise(collectText(annotated)), "ok");
});
