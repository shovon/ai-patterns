// Compiles a visual FlowGraph into a real, live @ai-patterns/* Provider tree
// and mounts it onto @ai-patterns/endpoint-anthropic (`anthropicEndpoint`).
// Every active node is wrapped with `@ai-patterns/observer` (`traced`) so
// live execution events animate the browser canvas in real time.

import { AsyncLocalStorage } from "node:async_hooks";
import Anthropic from "@anthropic-ai/sdk";
import { GoogleGenAI } from "@google/genai";
import OpenAI from "openai";
import {
  isEnd,
  isReasoning,
  isText,
  isToolCall,
  textPart,
  type AnyMessage,
  type Part,
  type Provider,
} from "@ai-patterns/conversation";
import { answerWith, loop } from "@ai-patterns/agent-loop";
import {
  anthropicEndpoint,
  type AnthropicEndpointOptions,
  type FetchHandler,
} from "@ai-patterns/endpoint-anthropic";
import { fallback } from "@ai-patterns/fallback";
import { traced } from "@ai-patterns/observer";
import { createSpans, type SpanEvent } from "@ai-patterns/spans";
import { nodeAmbient } from "@ai-patterns/spans/node";
import {
  anthropic,
  cleaned as cleanAnthropic,
  type AnthropicRequest,
  type AnthropicSettings,
} from "@ai-patterns/provider-anthropic";
import {
  named as chatNamed,
  type ChatCompletionsClient,
  type ChatCompletionsRequest,
} from "@ai-patterns/provider-chat-completions";
import {
  gemini,
  cleaned as cleanGemini,
  type GeminiRequest,
  type GeminiSettings,
} from "@ai-patterns/provider-gemini";
import {
  openai,
  cleaned as cleanOpenAI,
  type OpenAIClient,
  type OpenAIRequest,
  type OpenAISettings,
} from "@ai-patterns/provider-openai";
import type {
  AnyFlowNode,
  CompileStatus,
  FlowGraph,
  TraceEvent,
} from "../shared/graph.ts";
import {
  buildCalculatorTool,
  buildClockTool,
  buildCustomJsTool,
  buildHttpFetchTool,
  buildSubAgentTool,
  type RuntimeTool,
  type ToolTraceHooks,
} from "./tools.ts";

export type CompiledFlow = {
  readonly status: CompileStatus;
  readonly provider?: Provider<AnyMessage, Part>;
  readonly handler?: FetchHandler;
};

export type SpanMetaDetail = {
  readonly nodeId?: string;
  readonly nodeKind?: AnyFlowNode["kind"];
  readonly note?: string;
};

export type CompileOptions = {
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Optional nodeId -> Provider overrides for deterministic unit tests. */
  readonly providerOverrides?: Readonly<Record<string, Provider<AnyMessage, Part>>>;
  /** Optional receiver for live @ai-patterns/spans Rose Tree events. */
  readonly onSpan?: (event: SpanEvent<SpanMetaDetail>) => void;
};

type RunContext = {
  readonly runId: string;
};

const runContext = new AsyncLocalStorage<RunContext>();

let eventSeq = 1;
const nextEventId = () => `ev_${Date.now()}_${eventSeq++}`;
const nextRunId = () => `run_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;

const truncate = (s: string, max = 160): string =>
  s.length > max ? `${s.slice(0, max)}…` : s;

export function compileGraph(
  graph: FlowGraph,
  emitTrace: (event: TraceEvent) => void,
  optionsOrEnv: CompileOptions | Readonly<Record<string, string | undefined>> = {},
): CompiledFlow {
  const isOptions =
    "env" in optionsOrEnv ||
    "providerOverrides" in optionsOrEnv ||
    "onSpan" in optionsOrEnv;
  const env = isOptions
    ? ((optionsOrEnv as CompileOptions).env ?? process.env)
    : (optionsOrEnv as Readonly<Record<string, string | undefined>>);
  const providerOverrides = isOptions
    ? ((optionsOrEnv as CompileOptions).providerOverrides ?? {})
    : {};
  const onSpan = isOptions ? (optionsOrEnv as CompileOptions).onSpan : undefined;
  const spans = createSpans<SpanMetaDetail>(
    nodeAmbient(),
    (event) => {
      onSpan?.(event);
    },
  );
  const errors: string[] = [];
  const warnings: string[] = [];
  const byId = new Map<string, AnyFlowNode>(graph.nodes.map((n) => [n.id, n]));
  const activeNodeIds = new Set<string>();

  const emit = (
    node: AnyFlowNode,
    phase: TraceEvent["phase"],
    extra: Partial<Pick<TraceEvent, "detail" | "edgeId" | "usage" | "durationMs">> = {},
  ) => {
    const runId = runContext.getStore()?.runId ?? "adhoc";
    emitTrace({
      id: nextEventId(),
      runId,
      timestamp: Date.now(),
      nodeId: node.id,
      nodeKind: node.kind,
      nodeLabel: node.label,
      phase,
      ...extra,
    });
  };

  const incomingEdges = (nodeId: string, portId: string) =>
    graph.edges.filter((e) => e.toNode === nodeId && e.toPort === portId);

  const incomingNodes = (nodeId: string, portId: string): AnyFlowNode[] =>
    incomingEdges(nodeId, portId)
      .map((e) => byId.get(e.fromNode))
      .filter((n): n is AnyFlowNode => n !== undefined);

  const toolHooks: ToolTraceHooks = {
    onCall: (node, input) =>
      emit(node, "tool_call", {
        detail: truncate(JSON.stringify(input)),
      }),
    onResult: (node, outputText, durationMs) =>
      emit(node, "tool_result", {
        detail: truncate(outputText),
        durationMs,
      }),
    onError: (node, message, durationMs) =>
      emit(node, "error", {
        detail: truncate(message),
        durationMs,
      }),
  };

  // Instrument any Provider node using BOTH @ai-patterns/observer (`traced`)
  // and @ai-patterns/spans (`spans.provider` for leaf LLMs, `spans.scope` for composites).
  const instrumentProvider = (
    node: AnyFlowNode,
    inner: Provider<AnyMessage, Part>,
    options: { logChunks?: boolean; tag?: string; leaf?: boolean } = {},
  ): Provider<AnyMessage, Part> => {
    let startedAt = 0;
    let totalIn = 0;
    let totalOut = 0;
    let chunkCount = 0;
    let lastChunkEmit = 0;

    const observed = traced(inner, (seen) => {
      if (seen.type === "asked") {
        startedAt = Date.now();
        totalIn = 0;
        totalOut = 0;
        chunkCount = 0;
        lastChunkEmit = 0;
        spans.emit({
          nodeId: node.id,
          nodeKind: node.kind,
          ...(options.tag ? { note: `tag: ${options.tag}` } : {}),
        });
        emit(node, "start", {
          detail: options.tag ? `[${options.tag}] request started` : undefined,
        });
      } else if (seen.type === "chunk") {
        const chunk = seen.chunk;
        if (isEnd(chunk)) {
          if (chunk.usage) {
            totalIn += chunk.usage.input;
            totalOut += chunk.usage.output;
          }
        } else if (isToolCall(chunk)) {
          emit(node, "tool_call", {
            detail: `${chunk.name}(${truncate(JSON.stringify(chunk.input), 90)})`,
          });
        } else if (isText(chunk) || isReasoning(chunk)) {
          chunkCount++;
          const now = Date.now();
          if (options.logChunks || chunkCount === 1 || now - lastChunkEmit >= 160) {
            lastChunkEmit = now;
            emit(node, "chunk", {
              detail: truncate(chunk.text, 80),
            });
          }
        }
      } else if (seen.type === "finished") {
        emit(node, "done", {
          durationMs: Date.now() - startedAt,
          ...(totalIn > 0 || totalOut > 0
            ? { usage: { input: totalIn, output: totalOut } }
            : {}),
        });
      } else if (seen.type === "failed") {
        const msg =
          seen.error instanceof Error ? seen.error.message : String(seen.error);
        emit(node, "error", {
          detail: truncate(msg, 180),
          durationMs: Date.now() - startedAt,
        });
      } else if (seen.type === "left") {
        emit(node, "done", {
          detail: "cancelled",
          durationMs: Date.now() - startedAt,
        });
      }
    });

    return options.leaf
      ? spans.provider(node.label, observed)
      : spans.scope(node.label, observed);
  };

  // Lazy client cache per compiled graph
  let anthropicClient: Anthropic | undefined;
  let openaiClient: OpenAI | undefined;
  let geminiClient: GoogleGenAI | undefined;

  const compiledProviders = new Map<string, Provider<AnyMessage, Part>>();
  const compiledTools = new Map<string, RuntimeTool>();
  const visiting = new Set<string>();

  const compileToolNode = (node: AnyFlowNode): RuntimeTool | undefined => {
    const cached = compiledTools.get(node.id);
    if (cached) return cached;
    if (visiting.has(node.id)) {
      errors.push(`Cycle detected involving tool "${node.label}".`);
      return undefined;
    }
    visiting.add(node.id);
    activeNodeIds.add(node.id);

    let built: RuntimeTool | undefined;
    try {
      switch (node.kind) {
        case "tool_clock":
          built = buildClockTool(node, toolHooks);
          break;
        case "tool_calculator":
          built = buildCalculatorTool(node, toolHooks);
          break;
        case "tool_http_fetch":
          built = buildHttpFetchTool(node, toolHooks);
          break;
        case "tool_custom_js":
          built = buildCustomJsTool(node, toolHooks);
          break;
        case "tool_sub_agent": {
          const upstream = incomingNodes(node.id, "agent")[0];
          if (!upstream) {
            errors.push(`Sub-Agent Tool "${node.label}" needs a Provider connected to its "Agent" port.`);
          } else {
            const subProv = compileProviderNode(upstream);
            if (subProv) {
              built = buildSubAgentTool(node, subProv, toolHooks);
            }
          }
          break;
        }
        default:
          errors.push(`Node "${node.label}" (${node.kind}) is not a Tool node.`);
      }
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    } finally {
      visiting.delete(node.id);
    }

    if (built) compiledTools.set(node.id, built);
    return built;
  };

  const compileProviderNode = (
    node: AnyFlowNode,
  ): Provider<AnyMessage, Part> | undefined => {
    const cached = compiledProviders.get(node.id);
    if (cached) return cached;
    if (visiting.has(node.id)) {
      errors.push(`Cycle detected involving "${node.label}".`);
      return undefined;
    }
    visiting.add(node.id);
    activeNodeIds.add(node.id);

    let built: Provider<AnyMessage, Part> | undefined;

    try {
      if (node.id in providerOverrides) {
        const override = providerOverrides[node.id];
        const simulateOutage =
          "simulateOutage" in node.config && Boolean(node.config.simulateOutage);
        const wrapped: Provider<AnyMessage, Part> = simulateOutage
          ? async function* () {
              throw new Error(`Simulated outage enabled on "${node.label}"`);
            }
          : override;
        built = instrumentProvider(node, wrapped, { leaf: true });
      } else switch (node.kind) {
        case "llm_anthropic": {
          if (!env.ANTHROPIC_API_KEY) {
            warnings.push(
              `"${node.label}" needs ANTHROPIC_API_KEY in .env (will error unless a Backup Fallback handles it).`,
            );
          }
          const cfg = node.config;
          const raw: Provider<AnyMessage, Part> = async function* (request) {
            if (cfg.simulateOutage) {
              throw new Error(`Simulated outage enabled on "${node.label}"`);
            }
            const apiKey = env.ANTHROPIC_API_KEY;
            if (!apiKey) {
              throw new Error(
                `ANTHROPIC_API_KEY is not set in .env for "${node.label}".`,
              );
            }
            anthropicClient ??= new Anthropic({ apiKey });
            const base = anthropic(anthropicClient);
            const reqModel =
              cfg.allowModelOverride &&
              typeof (request as { settings?: { model?: unknown } }).settings?.model === "string"
                ? ((request as { settings?: { model?: string } }).settings?.model ?? cfg.model)
                : cfg.model;
            const settings: AnthropicSettings = {
              model: reqModel,
              max_tokens: cfg.maxTokens || 4096,
              ...(cfg.thinking ? { thinking: { type: "adaptive" } } : {}),
            };
            const cleanTools = request.tools?.map(({ name, description, schema }) => ({
              name,
              description,
              schema,
            }));
            yield* base({
              ...request,
              ...(cleanTools ? { tools: cleanTools } : {}),
              messages: cleanAnthropic(
                request.messages,
              ) as AnthropicRequest["messages"],
              settings,
            });
          };
          built = instrumentProvider(node, raw, { leaf: true });
          break;
        }

        case "llm_openai": {
          if (!env.OPENAI_API_KEY) {
            warnings.push(
              `"${node.label}" needs OPENAI_API_KEY in .env (will error unless a Backup Fallback handles it).`,
            );
          }
          const cfg = node.config;
          const raw: Provider<AnyMessage, Part> = async function* (request) {
            if (cfg.simulateOutage) {
              throw new Error(`Simulated outage enabled on "${node.label}"`);
            }
            const apiKey = env.OPENAI_API_KEY;
            if (!apiKey) {
              throw new Error(
                `OPENAI_API_KEY is not set in .env for "${node.label}".`,
              );
            }
            openaiClient ??= new OpenAI({ apiKey });
            const base = openai(openaiClient as unknown as OpenAIClient);
            const reqModel =
              cfg.allowModelOverride &&
              typeof (request as { settings?: { model?: unknown } }).settings?.model === "string"
                ? ((request as { settings?: { model?: string } }).settings?.model ?? cfg.model)
                : cfg.model;
            const settings: OpenAISettings = {
              model: reqModel,
              store: false,
              max_output_tokens: cfg.maxOutputTokens || 4096,
              ...(cfg.reasoningEffort !== "none"
                ? { reasoning: { effort: cfg.reasoningEffort } }
                : {}),
            };
            yield* base({
              ...request,
              messages: cleanOpenAI(request.messages) as OpenAIRequest["messages"],
              settings,
            });
          };
          built = instrumentProvider(node, raw, { leaf: true });
          break;
        }

        case "llm_gemini": {
          const useVertex = env.GOOGLE_GENAI_USE_VERTEXAI === "true";
          if (!env.GEMINI_API_KEY && !useVertex) {
            warnings.push(
              `"${node.label}" needs GEMINI_API_KEY (or GOOGLE_GENAI_USE_VERTEXAI=true) in .env.`,
            );
          }
          const cfg = node.config;
          const raw: Provider<AnyMessage, Part> = async function* (request) {
            if (cfg.simulateOutage) {
              throw new Error(`Simulated outage enabled on "${node.label}"`);
            }
            const apiKey = env.GEMINI_API_KEY;
            if (!apiKey && !useVertex) {
              throw new Error(
                `GEMINI_API_KEY or GOOGLE_GENAI_USE_VERTEXAI is not set in .env for "${node.label}".`,
              );
            }
            geminiClient ??= useVertex
              ? new GoogleGenAI({
                  vertexai: true,
                  project: env.GOOGLE_CLOUD_PROJECT,
                  location: env.GOOGLE_CLOUD_LOCATION ?? "global",
                })
              : new GoogleGenAI({ apiKey });
            const base = gemini(geminiClient);
            const reqModel =
              cfg.allowModelOverride &&
              typeof (request as { settings?: { model?: unknown } }).settings?.model === "string"
                ? ((request as { settings?: { model?: string } }).settings?.model ?? cfg.model)
                : cfg.model;
            const settings: GeminiSettings = {
              model: reqModel,
            };
            yield* base({
              ...request,
              messages: cleanGemini(request.messages) as GeminiRequest["messages"],
              settings,
            });
          };
          built = instrumentProvider(node, raw, { leaf: true });
          break;
        }

        case "llm_chat_completions": {
          const cfg = node.config;
          const vendor = cfg.vendorName.trim() || "compat";
          const compat = chatNamed(vendor);
          const raw: Provider<AnyMessage, Part> = async function* (request) {
            if (cfg.simulateOutage) {
              throw new Error(`Simulated outage enabled on "${node.label}"`);
            }
            const apiKey = cfg.apiKeyEnv.trim()
              ? (env[cfg.apiKeyEnv.trim()] ?? "unused")
              : "unused";
            const client = new OpenAI({
              baseURL: cfg.baseURL.trim() || "http://localhost:11434/v1",
              apiKey,
            });
            const base = compat.provider(client as unknown as ChatCompletionsClient);
            const reqModel =
              cfg.allowModelOverride &&
              typeof (request as { settings?: { model?: unknown } }).settings?.model === "string"
                ? ((request as { settings?: { model?: string } }).settings?.model ?? cfg.model)
                : cfg.model;
            yield* base({
              ...request,
              messages: compat.cleaned(
                request.messages,
              ) as ChatCompletionsRequest<string>["messages"],
              settings: {
                model: reqModel,
                stream_options: { include_usage: true },
              },
            });
          };
          built = instrumentProvider(node, raw, { leaf: true });
          break;
        }

        case "fallback": {
          const primaryNode = incomingNodes(node.id, "primary")[0];
          const backupNode = incomingNodes(node.id, "backup")[0];
          if (!primaryNode) {
            errors.push(`Fallback "${node.label}" needs a Primary provider.`);
          }
          if (!backupNode) {
            errors.push(`Fallback "${node.label}" needs a Backup provider.`);
          }
          if (primaryNode && backupNode) {
            const p = compileProviderNode(primaryNode);
            const b = compileProviderNode(backupNode);
            if (p && b) {
              // Wrap backup with trace + span detail announcing that failover fired!
              const announcingBackup: Provider<AnyMessage, Part> = async function* (req) {
                const note = `Failed over: ${primaryNode.label} -> ${backupNode.label}`;
                spans.emit({ nodeId: node.id, nodeKind: node.kind, note });
                emit(node, "fallback", { detail: note });
                yield* b(req);
              };
              const combined = fallback(p, announcingBackup);
              built = instrumentProvider(node, combined);
            }
          }
          break;
        }

        case "system_prompt": {
          const upstream = incomingNodes(node.id, "provider")[0];
          if (!upstream) {
            errors.push(`System Prompt "${node.label}" needs an input Provider.`);
          } else {
            const inner = compileProviderNode(upstream);
            if (inner) {
              const promptText = node.config.prompt.trim();
              const position = node.config.position;
              const wrapped: Provider<AnyMessage, Part> = (request) => {
                if (!promptText) return inner(request);
                const part = textPart(promptText);
                const system =
                  position === "append"
                    ? [...(request.system ?? []), part]
                    : [part, ...(request.system ?? [])];
                return inner({ ...request, system });
              };
              built = instrumentProvider(node, wrapped);
            }
          }
          break;
        }

        case "tracer": {
          const upstream = incomingNodes(node.id, "provider")[0];
          if (!upstream) {
            errors.push(`Tracer "${node.label}" needs an input Provider.`);
          } else {
            const inner = compileProviderNode(upstream);
            if (inner) {
              built = instrumentProvider(node, inner, {
                logChunks: node.config.logChunks,
                tag: node.config.tag || node.label,
              });
            }
          }
          break;
        }

        case "agent_loop": {
          const modelNode = incomingNodes(node.id, "model")[0];
          const toolNodes = incomingNodes(node.id, "tools");
          if (!modelNode) {
            errors.push(`Agent Loop "${node.label}" needs a Provider connected to its "Provider" port.`);
          } else {
            const innerModel = compileProviderNode(modelNode);
            const tools: RuntimeTool[] = [];
            const seenNames = new Set<string>();
            for (const tn of toolNodes) {
              const t = compileToolNode(tn);
              if (t) {
                if (seenNames.has(t.spec.name)) {
                  errors.push(
                    `Agent Loop "${node.label}" has duplicate tool name "${t.spec.name}". Rename one of the tools.`,
                  );
                } else {
                  seenNames.add(t.spec.name);
                  tools.push(t);
                }
              }
            }
            if (innerModel && errors.length === 0) {
              const maxTurns = Math.max(1, Math.min(node.config.maxTurns || 8, 30));
              const loopSystem = node.config.systemPrompt.trim();
              const ownSpecs = tools.map((t) => t.spec);
              const ownNames = new Set(ownSpecs.map((s) => s.name));
              // Wrap answerWith(tools) in spans.answer() so every tool invocation
              // (including nested Sub-Agent Tools!) becomes a child node in the Rose Tree.
              const spannedAnswer = spans.answer(answerWith(tools));

              const loopedProvider: Provider<AnyMessage, Part> = async function* (request) {
                const shared = request.tools?.find((t) => ownNames.has(t.name));
                if (shared) {
                  throw new Error(
                    `the request has a tool named ${shared.name}, and so does the agent loop`,
                  );
                }
                let turn = 0;
                const cappedModel: Provider<AnyMessage, Part> = async function* (req) {
                  turn++;
                  if (turn > maxTurns) {
                    yield textPart(
                      `\n[Agent Loop "${node.label}" stopped after reaching maxTurns=${maxTurns}.]`,
                    );
                    yield { type: "end", reason: "stop" };
                    return;
                  }
                  yield* innerModel(req);
                };

                const composed = loop(cappedModel, spannedAnswer);
                const mergedSystem = loopSystem
                  ? [textPart(loopSystem), ...(request.system ?? [])]
                  : request.system;

                yield* composed({
                  ...request,
                  tools: [...ownSpecs, ...(request.tools ?? [])],
                  ...(mergedSystem ? { system: mergedSystem } : {}),
                });
              };
              built = instrumentProvider(node, loopedProvider);
            }
          }
          break;
        }

        default:
          errors.push(`Node "${node.label}" (${node.kind}) does not output a Provider.`);
      }
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    } finally {
      visiting.delete(node.id);
    }

    if (built) compiledProviders.set(node.id, built);
    return built;
  };

  // Locate Anthropic Endpoint output node
  const endpointNodes = graph.nodes.filter((n) => n.kind === "endpoint_anthropic");
  if (endpointNodes.length === 0) {
    errors.push('Add an "Anthropic API (/v1/messages)" node to expose your flow.');
  } else if (endpointNodes.length > 1) {
    warnings.push(
      `Multiple Anthropic API nodes found; using "${endpointNodes[0].label}".`,
    );
  }

  const endpointNode = endpointNodes[0];
  let rootProvider: Provider<AnyMessage, Part> | undefined;

  if (endpointNode) {
    activeNodeIds.add(endpointNode.id);
    const upstream = incomingNodes(endpointNode.id, "provider")[0];
    if (!upstream) {
      errors.push(
        `Connect a Provider (LLM, Fallback, or Agent Loop) into "${endpointNode.label}".`,
      );
    } else {
      rootProvider = compileProviderNode(upstream);
    }
  }

  if (errors.length > 0 || !endpointNode || !rootProvider) {
    return {
      status: {
        ok: false,
        errors,
        warnings,
        endpointNodeId: endpointNode?.id,
        activeNodeIds: Array.from(activeNodeIds),
        compiledAt: new Date().toISOString(),
      },
    };
  }

  const tracedRoot = instrumentProvider(endpointNode, rootProvider);

  const endpointOptions: AnthropicEndpointOptions = {
    ...(endpointNode.config.turns !== "auto"
      ? { turns: endpointNode.config.turns }
      : {}),
  };

  const baseHandler = anthropicEndpoint(tracedRoot, endpointOptions);

  const handler: FetchHandler = (httpRequest) =>
    runContext.run({ runId: nextRunId() }, () => baseHandler(httpRequest));

  return {
    status: {
      ok: true,
      errors: [],
      warnings,
      endpointNodeId: endpointNode.id,
      activeNodeIds: Array.from(activeNodeIds),
      compiledAt: new Date().toISOString(),
    },
    provider: tracedRoot,
    handler,
  };
}
