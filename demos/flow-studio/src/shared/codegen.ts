// Generates clean, idiomatic standalone TypeScript code using @ai-patterns/*
// directly from a visual FlowGraph so hackathon judges can inspect the exact
// code behind the drag-and-drop architecture.

import type { AnyFlowNode, FlowGraph } from "./graph.ts";

const ident = (raw: string, used: Set<string>): string => {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .replace(/^(\d)/, "n_$1");
  let candidate = cleaned || "node";
  let i = 2;
  while (used.has(candidate)) {
    candidate = `${cleaned || "node"}_${i++}`;
  }
  used.add(candidate);
  return candidate;
};

const quote = (s: string): string => JSON.stringify(s);

export function generateTypeScript(graph: FlowGraph): string {
  const byId = new Map<string, AnyFlowNode>(graph.nodes.map((n) => [n.id, n]));
  const endpoint = graph.nodes.find((n) => n.kind === "endpoint_anthropic");
  if (!endpoint) {
    return "// Connect a Provider graph to an Anthropic API (/v1/messages) node to generate runnable code.\n";
  }

  const incoming = (nodeId: string, portId: string): AnyFlowNode[] =>
    graph.edges
      .filter((e) => e.toNode === nodeId && e.toPort === portId)
      .map((e) => byId.get(e.fromNode))
      .filter((n): n is AnyFlowNode => n !== undefined);

  const imports = new Set<string>();
  const convImports = new Set<string>(["type AnyMessage", "type Part", "type Provider"]);
  const loopImports = new Set<string>();
  const lines: string[] = [];
  const varNames = new Map<string, string>();
  const usedNames = new Set<string>([
    "handler",
    "request",
    "server",
    "anthropic",
    "openai",
    "gemini",
    "fallback",
    "traced",
    "agentLoop",
    "tool",
    "text",
    "textPart",
    "user",
  ]);
  const visiting = new Set<string>();

  const emitNode = (node: AnyFlowNode): string => {
    const existing = varNames.get(node.id);
    if (existing) return existing;
    if (visiting.has(node.id)) return "/* cycle */";
    visiting.add(node.id);

    const name = ident(node.label, usedNames);
    varNames.set(node.id, name);

    switch (node.kind) {
      case "llm_anthropic": {
        imports.add('import Anthropic from "@anthropic-ai/sdk";');
        imports.add(
          'import { anthropic, cleaned as cleanAnthropic } from "@ai-patterns/provider-anthropic";',
        );
        lines.push(
          `const ${name}Base = anthropic(new Anthropic());`,
          `const ${name}: Provider<AnyMessage, Part> = (request) =>`,
          `  ${name}Base({`,
          `    ...request,`,
          `    messages: cleanAnthropic(request.messages),`,
          `    settings: {`,
          `      model: ${quote(node.config.model)},`,
          `      max_tokens: ${node.config.maxTokens},`,
          ...(node.config.thinking ? [`      thinking: { type: "adaptive" },`] : []),
          `    },`,
          `  });`,
          "",
        );
        break;
      }
      case "llm_openai": {
        imports.add('import OpenAI from "openai";');
        imports.add(
          'import { openai, cleaned as cleanOpenAI } from "@ai-patterns/provider-openai";',
        );
        lines.push(
          `const ${name}Base = openai(new OpenAI());`,
          `const ${name}: Provider<AnyMessage, Part> = (request) =>`,
          `  ${name}Base({`,
          `    ...request,`,
          `    messages: cleanOpenAI(request.messages),`,
          `    settings: {`,
          `      model: ${quote(node.config.model)},`,
          `      max_output_tokens: ${node.config.maxOutputTokens},`,
          ...(node.config.reasoningEffort !== "none"
            ? [`      reasoning: { effort: ${quote(node.config.reasoningEffort)} },`]
            : []),
          `    },`,
          `  });`,
          "",
        );
        break;
      }
      case "llm_gemini": {
        imports.add('import { GoogleGenAI } from "@google/genai";');
        imports.add(
          'import { gemini, cleaned as cleanGemini } from "@ai-patterns/provider-gemini";',
        );
        lines.push(
          `const ${name}Base = gemini(new GoogleGenAI());`,
          `const ${name}: Provider<AnyMessage, Part> = (request) =>`,
          `  ${name}Base({`,
          `    ...request,`,
          `    messages: cleanGemini(request.messages),`,
          `    settings: { model: ${quote(node.config.model)} },`,
          `  });`,
          "",
        );
        break;
      }
      case "llm_chat_completions": {
        imports.add('import OpenAI from "openai";');
        imports.add(
          'import { named as chatNamed } from "@ai-patterns/provider-chat-completions";',
        );
        const keyExpr = node.config.apiKeyEnv
          ? `process.env[${quote(node.config.apiKeyEnv)}] ?? "unused"`
          : '"unused"';
        lines.push(
          `const ${name}Compat = chatNamed(${quote(node.config.vendorName || "compat")});`,
          `const ${name}Base = ${name}Compat.provider(`,
          `  new OpenAI({ baseURL: ${quote(node.config.baseURL)}, apiKey: ${keyExpr} }),`,
          `);`,
          `const ${name}: Provider<AnyMessage, Part> = (request) =>`,
          `  ${name}Base({`,
          `    ...request,`,
          `    messages: ${name}Compat.cleaned(request.messages),`,
          `    settings: { model: ${quote(node.config.model)} },`,
          `  });`,
          "",
        );
        break;
      }
      case "fallback": {
        imports.add('import { fallback } from "@ai-patterns/fallback";');
        const primary = incoming(node.id, "primary")[0];
        const backup = incoming(node.id, "backup")[0];
        const pVar = primary ? emitNode(primary) : "/* connect primary */";
        const bVar = backup ? emitNode(backup) : "/* connect backup */";
        lines.push(`const ${name} = fallback(${pVar}, ${bVar});`, "");
        break;
      }
      case "system_prompt": {
        convImports.add("textPart");
        const inner = incoming(node.id, "provider")[0];
        const innerVar = inner ? emitNode(inner) : "/* connect provider */";
        const merged =
          node.config.position === "append"
            ? `[...(request.system ?? []), textPart(${quote(node.config.prompt)})]`
            : `[textPart(${quote(node.config.prompt)}), ...(request.system ?? [])]`;
        lines.push(
          `const ${name}: Provider<AnyMessage, Part> = (request) =>`,
          `  ${innerVar}({ ...request, system: ${merged} });`,
          "",
        );
        break;
      }
      case "tracer": {
        imports.add('import { traced } from "@ai-patterns/observer";');
        const inner = incoming(node.id, "provider")[0];
        const innerVar = inner ? emitNode(inner) : "/* connect provider */";
        lines.push(
          `const ${name} = traced(${innerVar}, (event) => {`,
          `  console.log("[${node.config.tag || "trace"}]", event.type);`,
          `});`,
          "",
        );
        break;
      }
      case "tool_clock": {
        convImports.add("textPart");
        loopImports.add("tool");
        lines.push(
          `const ${name} = tool(`,
          `  {`,
          `    name: ${quote(node.config.name)},`,
          `    description: ${quote(node.config.description)},`,
          `    schema: { type: "object", properties: {} },`,
          `  },`,
          `  async () => [textPart(new Date().toISOString())],`,
          `);`,
          "",
        );
        break;
      }
      case "tool_calculator": {
        convImports.add("textPart");
        loopImports.add("tool");
        lines.push(
          `const ${name} = tool(`,
          `  {`,
          `    name: ${quote(node.config.name)},`,
          `    description: ${quote(node.config.description)},`,
          `    schema: {`,
          `      type: "object",`,
          `      properties: { expression: { type: "string" } },`,
          `      required: ["expression"],`,
          `    },`,
          `  },`,
          `  async ({ expression }) => [textPart(String(evaluateMath(expression)))],`,
          `);`,
          "",
        );
        break;
      }
      case "tool_http_fetch": {
        convImports.add("textPart");
        loopImports.add("tool");
        lines.push(
          `const ${name} = tool(`,
          `  {`,
          `    name: ${quote(node.config.name)},`,
          `    description: ${quote(node.config.description)},`,
          `    schema: {`,
          `      type: "object",`,
          `      properties: { url: { type: "string" } },`,
          `      required: ["url"],`,
          `    },`,
          `  },`,
          `  async ({ url }, { signal }) => {`,
          `    const res = await fetch(url, { signal });`,
          `    return [textPart((await res.text()).slice(0, ${node.config.maxChars}))];`,
          `  },`,
          `);`,
          "",
        );
        break;
      }
      case "tool_custom_js": {
        convImports.add("textPart");
        loopImports.add("tool");
        lines.push(
          `const ${name} = tool(`,
          `  {`,
          `    name: ${quote(node.config.name)},`,
          `    description: ${quote(node.config.description)},`,
          `    schema: ${node.config.schemaJson.trim() || "{ type: 'object', properties: {} }"},`,
          `  },`,
          `  async (input) => {`,
          ...node.config.code.split("\n").map((l) => `    ${l}`),
          `  },`,
          `);`,
          "",
        );
        break;
      }
      case "tool_sub_agent": {
        convImports.add("text");
        convImports.add("textPart");
        convImports.add("user");
        loopImports.add("tool");
        const agent = incoming(node.id, "agent")[0];
        const agentVar = agent ? emitNode(agent) : "/* connect sub-agent */";
        lines.push(
          `const ${name} = tool(`,
          `  {`,
          `    name: ${quote(node.config.name)},`,
          `    description: ${quote(node.config.description)},`,
          `    schema: {`,
          `      type: "object",`,
          `      properties: { task: { type: "string" } },`,
          `      required: ["task"],`,
          `    },`,
          `  },`,
          `  async ({ task }, { signal }) => {`,
          `    const reply = await text(`,
          `      ${agentVar}({`,
          ...(node.config.systemPrompt
            ? [`        system: [textPart(${quote(node.config.systemPrompt)})],`]
            : []),
          `        messages: [user(textPart(task))],`,
          `        signal,`,
          `      }),`,
          `    );`,
          `    return [textPart(reply)];`,
          `  },`,
          `);`,
          "",
        );
        break;
      }
      case "agent_loop": {
        loopImports.add("agentLoop");
        const model = incoming(node.id, "model")[0];
        const tools = incoming(node.id, "tools");
        const modelVar = model ? emitNode(model) : "/* connect provider */";
        const toolVars = tools.map((t) => emitNode(t));
        if (node.config.systemPrompt.trim()) {
          convImports.add("textPart");
          lines.push(
            `const ${name}Inner = agentLoop(${modelVar}, [${toolVars.join(", ")}]);`,
            `const ${name}: Provider<AnyMessage, Part> = (request) =>`,
            `  ${name}Inner({`,
            `    ...request,`,
            `    system: [textPart(${quote(node.config.systemPrompt)}), ...(request.system ?? [])],`,
            `  });`,
            "",
          );
        } else {
          lines.push(
            `const ${name} = agentLoop(${modelVar}, [${toolVars.join(", ")}]);`,
            "",
          );
        }
        break;
      }
      case "endpoint_anthropic": {
        break;
      }
    }

    visiting.delete(node.id);
    return name;
  };

  const rootProvider = incoming(endpoint.id, "provider")[0];
  const rootVar = rootProvider ? emitNode(rootProvider) : "/* connect a Provider */";

  imports.add(
    `import { ${Array.from(convImports).sort().join(", ")} } from "@ai-patterns/conversation";`,
  );
  if (loopImports.size > 0) {
    imports.add(
      `import { ${Array.from(loopImports).sort().join(", ")} } from "@ai-patterns/agent-loop";`,
    );
  }
  imports.add(
    'import { anthropicEndpoint } from "@ai-patterns/endpoint-anthropic";',
  );

  const turnsOpt =
    endpoint.config.turns !== "auto"
      ? `, { turns: ${quote(endpoint.config.turns)} }`
      : "";

  return [
    `// Generated by ai-patterns Flow Studio — "${graph.name}"`,
    ...Array.from(imports),
    "",
    ...lines,
    `// Expose the composed provider graph as a live Anthropic /v1/messages endpoint:`,
    `export const handleMessages = anthropicEndpoint(${rootVar}${turnsOpt});`,
    "",
  ].join("\n");
}
