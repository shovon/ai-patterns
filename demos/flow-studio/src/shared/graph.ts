// Shared graph model, node catalog, port specs, trace events, and presets
// used by both the Flow Studio backend compiler and React canvas UI.

export type PortKind = "provider" | "tool";

export type PortDirection = "in" | "out";

export type PortDef = {
  readonly id: string;
  readonly label: string;
  readonly kind: PortKind;
  readonly multiple?: boolean;
};

export type NodeCategory = "llm" | "control" | "tool" | "endpoint";

export type NodeKind =
  | "llm_anthropic"
  | "llm_openai"
  | "llm_gemini"
  | "llm_chat_completions"
  | "agent_loop"
  | "fallback"
  | "system_prompt"
  | "tracer"
  | "tool_clock"
  | "tool_calculator"
  | "tool_http_fetch"
  | "tool_custom_js"
  | "tool_sub_agent"
  | "endpoint_anthropic";

export type NodeConfigMap = {
  llm_anthropic: {
    model: string;
    maxTokens: number;
    thinking: boolean;
    allowModelOverride: boolean;
    simulateOutage?: boolean;
  };
  llm_openai: {
    model: string;
    maxOutputTokens: number;
    reasoningEffort: "none" | "low" | "medium" | "high";
    allowModelOverride: boolean;
    simulateOutage?: boolean;
  };
  llm_gemini: {
    model: string;
    allowModelOverride: boolean;
    simulateOutage?: boolean;
  };
  llm_chat_completions: {
    vendorName: string;
    baseURL: string;
    apiKeyEnv: string;
    model: string;
    allowModelOverride: boolean;
    simulateOutage?: boolean;
  };
  agent_loop: {
    maxTurns: number;
    systemPrompt: string;
  };
  fallback: {
    note: string;
  };
  system_prompt: {
    prompt: string;
    position: "prepend" | "append";
  };
  tracer: {
    tag: string;
    logChunks: boolean;
  };
  tool_clock: {
    name: string;
    description: string;
    timezone: string;
  };
  tool_calculator: {
    name: string;
    description: string;
  };
  tool_http_fetch: {
    name: string;
    description: string;
    maxChars: number;
    timeoutMs: number;
  };
  tool_custom_js: {
    name: string;
    description: string;
    schemaJson: string;
    code: string;
  };
  tool_sub_agent: {
    name: string;
    description: string;
    systemPrompt: string;
  };
  endpoint_anthropic: {
    turns: "auto" | "stream" | "final" | "all";
    advertisedModel: string;
  };
};

export type FlowNode<K extends NodeKind = NodeKind> = {
  id: string;
  kind: K;
  label: string;
  x: number;
  y: number;
  config: NodeConfigMap[K];
};

export type AnyFlowNode = {
  [K in NodeKind]: FlowNode<K>;
}[NodeKind];

export type FlowEdge = {
  id: string;
  fromNode: string;
  fromPort: string;
  toNode: string;
  toPort: string;
};

export type FlowGraph = {
  id: string;
  name: string;
  description?: string;
  nodes: AnyFlowNode[];
  edges: FlowEdge[];
};

export type NodeSpec = {
  readonly kind: NodeKind;
  readonly category: NodeCategory;
  readonly title: string;
  readonly subtitle: string;
  readonly badge: string;
  readonly inputs: readonly PortDef[];
  readonly outputs: readonly PortDef[];
  readonly defaultConfig: () => NodeConfigMap[NodeKind];
};

export const NODE_SPECS: Record<NodeKind, NodeSpec> = {
  llm_anthropic: {
    kind: "llm_anthropic",
    category: "llm",
    title: "Anthropic LLM",
    subtitle: "@ai-patterns/provider-anthropic",
    badge: "CLAUDE",
    inputs: [],
    outputs: [{ id: "provider", label: "Provider", kind: "provider" }],
    defaultConfig: () => ({
      model: "claude-sonnet-4-6",
      maxTokens: 4096,
      thinking: false,
      allowModelOverride: false,
    }),
  },
  llm_openai: {
    kind: "llm_openai",
    category: "llm",
    title: "OpenAI LLM",
    subtitle: "@ai-patterns/provider-openai",
    badge: "OPENAI",
    inputs: [],
    outputs: [{ id: "provider", label: "Provider", kind: "provider" }],
    defaultConfig: () => ({
      model: "gpt-5.4-mini",
      maxOutputTokens: 4096,
      reasoningEffort: "none",
      allowModelOverride: false,
    }),
  },
  llm_gemini: {
    kind: "llm_gemini",
    category: "llm",
    title: "Gemini LLM",
    subtitle: "@ai-patterns/provider-gemini",
    badge: "GEMINI",
    inputs: [],
    outputs: [{ id: "provider", label: "Provider", kind: "provider" }],
    defaultConfig: () => ({
      model: "gemini-4-hydrogen",
      allowModelOverride: false,
    }),
  },
  llm_chat_completions: {
    kind: "llm_chat_completions",
    category: "llm",
    title: "OpenAI-Compat LLM",
    subtitle: "@ai-patterns/provider-chat-completions",
    badge: "COMPAT",
    inputs: [],
    outputs: [{ id: "provider", label: "Provider", kind: "provider" }],
    defaultConfig: () => ({
      vendorName: "ollama",
      baseURL: "http://localhost:11434/v1",
      apiKeyEnv: "",
      model: "qwen3",
      allowModelOverride: false,
      simulateOutage: false,
    }),
  },
  agent_loop: {
    kind: "agent_loop",
    category: "control",
    title: "Agent Loop",
    subtitle: "@ai-patterns/agent-loop",
    badge: "LOOP",
    inputs: [
      { id: "model", label: "Provider", kind: "provider" },
      { id: "tools", label: "Tools", kind: "tool", multiple: true },
    ],
    outputs: [{ id: "provider", label: "Provider", kind: "provider" }],
    defaultConfig: () => ({
      maxTurns: 8,
      systemPrompt: "",
    }),
  },
  fallback: {
    kind: "fallback",
    category: "control",
    title: "Fallback",
    subtitle: "@ai-patterns/fallback",
    badge: "FAILOVER",
    inputs: [
      { id: "primary", label: "Primary", kind: "provider" },
      { id: "backup", label: "Backup", kind: "provider" },
    ],
    outputs: [{ id: "provider", label: "Provider", kind: "provider" }],
    defaultConfig: () => ({
      note: "Fails over when Primary throws before yielding",
    }),
  },
  system_prompt: {
    kind: "system_prompt",
    category: "control",
    title: "System Prompt",
    subtitle: "Provider request middleware",
    badge: "PROMPT",
    inputs: [{ id: "provider", label: "Provider", kind: "provider" }],
    outputs: [{ id: "provider", label: "Provider", kind: "provider" }],
    defaultConfig: () => ({
      prompt:
        "You are a crisp, helpful assistant built with ai-patterns. Use available tools whenever they help answer accurately.",
      position: "prepend",
    }),
  },
  tracer: {
    kind: "tracer",
    category: "control",
    title: "Tracer",
    subtitle: "@ai-patterns/observer",
    badge: "TRACED",
    inputs: [{ id: "provider", label: "Provider", kind: "provider" }],
    outputs: [{ id: "provider", label: "Provider", kind: "provider" }],
    defaultConfig: () => ({
      tag: "main-flow",
      logChunks: false,
    }),
  },
  tool_clock: {
    kind: "tool_clock",
    category: "tool",
    title: "Clock Tool",
    subtitle: "Returns current ISO timestamp",
    badge: "TOOL",
    inputs: [],
    outputs: [{ id: "tool", label: "Tool", kind: "tool" }],
    defaultConfig: () => ({
      name: "clock",
      description:
        "Returns the current date and time in ISO 8601 format and human-readable local time.",
      timezone: "UTC",
    }),
  },
  tool_calculator: {
    kind: "tool_calculator",
    category: "tool",
    title: "Calculator Tool",
    subtitle: "Evaluates math expressions",
    badge: "TOOL",
    inputs: [],
    outputs: [{ id: "tool", label: "Tool", kind: "tool" }],
    defaultConfig: () => ({
      name: "calculator",
      description:
        "Evaluates an arithmetic expression (e.g. '(42 * 17) + sqrt(144)') and returns the numeric result.",
    }),
  },
  tool_http_fetch: {
    kind: "tool_http_fetch",
    category: "tool",
    title: "HTTP Fetch Tool",
    subtitle: "Fetches JSON or text from URLs",
    badge: "TOOL",
    inputs: [],
    outputs: [{ id: "tool", label: "Tool", kind: "tool" }],
    defaultConfig: () => ({
      name: "http_fetch",
      description:
        "Fetches the response body of an HTTP or HTTPS GET URL (truncated to maxChars).",
      maxChars: 4000,
      timeoutMs: 8000,
    }),
  },
  tool_custom_js: {
    kind: "tool_custom_js",
    category: "tool",
    title: "Custom JS Tool",
    subtitle: "User-defined typed tool()",
    badge: "JS TOOL",
    inputs: [],
    outputs: [{ id: "tool", label: "Tool", kind: "tool" }],
    defaultConfig: () => ({
      name: "project_facts",
      description:
        "Looks up key facts about ai-patterns packages (e.g. 'conversation', 'agent-loop', 'endpoint-anthropic', 'fallback').",
      schemaJson: JSON.stringify(
        {
          type: "object",
          properties: {
            topic: {
              type: "string",
              description: "Package or topic name to look up",
            },
          },
          required: ["topic"],
        },
        null,
        2,
      ),
      code: `const facts = {
  conversation: "Zero-dependency core: plain JSON messages, streaming parts, and the stateless Provider port.",
  "agent-loop": "Composes any Provider + typed tool() array into a standard Provider via agentLoop().",
  "endpoint-anthropic": "Exposes any Provider or Agent Loop as a stateless Anthropic /v1/messages Web Fetch handler.",
  fallback: "Automatic failover between providers with cleaned() cross-vendor history portability.",
  observer: "Non-invasive provider tracing with traced() without altering requests or streams."
};
const key = String(input.topic ?? "").toLowerCase();
const match = Object.entries(facts).find(([k]) => key.includes(k));
return match ? match[1] : "Known topics: " + Object.keys(facts).join(", ");`,
    }),
  },
  tool_sub_agent: {
    kind: "tool_sub_agent",
    category: "tool",
    title: "Sub-Agent Tool",
    subtitle: "Wrap any Provider as a tool()",
    badge: "SUB-AGENT",
    inputs: [{ id: "agent", label: "Agent", kind: "provider" }],
    outputs: [{ id: "tool", label: "Tool", kind: "tool" }],
    defaultConfig: () => ({
      name: "ask_specialist",
      description:
        "Delegates a sub-task to a connected specialist agent and returns its final text answer.",
      systemPrompt:
        "You are a focused specialist sub-agent. Answer the delegated task concisely and accurately.",
    }),
  },
  endpoint_anthropic: {
    kind: "endpoint_anthropic",
    category: "endpoint",
    title: "Anthropic API",
    subtitle: "@ai-patterns/endpoint-anthropic",
    badge: "/v1/messages",
    inputs: [{ id: "provider", label: "Provider", kind: "provider" }],
    outputs: [],
    defaultConfig: () => ({
      turns: "final",
      advertisedModel: "ai-patterns-flow",
    }),
  },
};

export const NODE_KIND_LIST: readonly NodeKind[] = Object.keys(
  NODE_SPECS,
) as NodeKind[];

export type EnvStatus = {
  readonly anthropic: boolean;
  readonly openai: boolean;
  readonly gemini: boolean;
  readonly geminiMode?: "vertex" | "apikey";
  readonly port: number;
};

export type CompileStatus = {
  readonly ok: boolean;
  readonly errors: readonly string[];
  readonly warnings: readonly string[];
  readonly endpointNodeId?: string;
  readonly activeNodeIds: readonly string[];
  readonly compiledAt: string;
};

export type TraceEvent = {
  readonly id: string;
  readonly runId: string;
  readonly timestamp: number;
  readonly nodeId: string;
  readonly nodeKind: NodeKind;
  readonly nodeLabel: string;
  readonly edgeId?: string;
  readonly phase:
    | "start"
    | "chunk"
    | "tool_call"
    | "tool_result"
    | "fallback"
    | "done"
    | "error";
  readonly detail?: string;
  readonly usage?: { input: number; output: number };
  readonly durationMs?: number;
};

export type GraphPreset = {
  readonly id: string;
  readonly name: string;
  readonly tagline: string;
  readonly graph: FlowGraph;
};

export const PRESETS: readonly GraphPreset[] = [
  {
    id: "resilient-agent",
    name: "Resilient Multi-Vendor Agent",
    tagline:
      "Anthropic -> OpenAI fallback + Agent Loop with tools -> Anthropic /v1/messages",
    graph: {
      id: "resilient-agent",
      name: "Resilient Multi-Vendor Agent",
      description:
        "Failover across vendors with live tools, exposed directly as an Anthropic /v1/messages endpoint.",
      nodes: [
        {
          id: "n_anthropic",
          kind: "llm_anthropic",
          label: "Claude Sonnet 4.6",
          x: 60,
          y: 70,
          config: {
            model: "claude-sonnet-4-6",
            maxTokens: 4096,
            thinking: false,
            allowModelOverride: false,
          },
        },
        {
          id: "n_openai",
          kind: "llm_openai",
          label: "GPT-5.4 Mini (Backup)",
          x: 60,
          y: 230,
          config: {
            model: "gpt-5.4-mini",
            maxOutputTokens: 4096,
            reasoningEffort: "none",
            allowModelOverride: false,
          },
        },
        {
          id: "n_fallback",
          kind: "fallback",
          label: "Multi-Vendor Fallback",
          x: 340,
          y: 140,
          config: {
            note: "Automatic failover with cleaned() history",
          },
        },
        {
          id: "n_clock",
          kind: "tool_clock",
          label: "Clock",
          x: 340,
          y: 315,
          config: {
            name: "clock",
            description: "Returns the current UTC date and time in ISO 8601 format.",
            timezone: "UTC",
          },
        },
        {
          id: "n_calc",
          kind: "tool_calculator",
          label: "Calculator",
          x: 340,
          y: 445,
          config: {
            name: "calculator",
            description:
              "Evaluates a math expression accurately (e.g. '(128 * 64) + sqrt(144)').",
          },
        },
        {
          id: "n_facts",
          kind: "tool_custom_js",
          label: "Project Facts (JS)",
          x: 340,
          y: 575,
          config: NODE_SPECS.tool_custom_js.defaultConfig() as NodeConfigMap["tool_custom_js"],
        },
        {
          id: "n_loop",
          kind: "agent_loop",
          label: "Tool-Using Agent Loop",
          x: 640,
          y: 230,
          config: {
            maxTurns: 8,
            systemPrompt:
              "You are an autonomous ai-patterns demo agent. Always use your connected tools (clock, calculator, project_facts) when relevant and explain concisely.",
          },
        },
        {
          id: "n_tracer",
          kind: "tracer",
          label: "Live Observer",
          x: 920,
          y: 230,
          config: {
            tag: "resilient-agent",
            logChunks: false,
          },
        },
        {
          id: "n_endpoint",
          kind: "endpoint_anthropic",
          label: "Anthropic /v1/messages",
          x: 1185,
          y: 230,
          config: {
            turns: "final",
            advertisedModel: "resilient-agent",
          },
        },
      ],
      edges: [
        {
          id: "e_1",
          fromNode: "n_anthropic",
          fromPort: "provider",
          toNode: "n_fallback",
          toPort: "primary",
        },
        {
          id: "e_2",
          fromNode: "n_openai",
          fromPort: "provider",
          toNode: "n_fallback",
          toPort: "backup",
        },
        {
          id: "e_3",
          fromNode: "n_fallback",
          fromPort: "provider",
          toNode: "n_loop",
          toPort: "model",
        },
        {
          id: "e_4",
          fromNode: "n_clock",
          fromPort: "tool",
          toNode: "n_loop",
          toPort: "tools",
        },
        {
          id: "e_5",
          fromNode: "n_calc",
          fromPort: "tool",
          toNode: "n_loop",
          toPort: "tools",
        },
        {
          id: "e_6",
          fromNode: "n_facts",
          fromPort: "tool",
          toNode: "n_loop",
          toPort: "tools",
        },
        {
          id: "e_7",
          fromNode: "n_loop",
          fromPort: "provider",
          toNode: "n_tracer",
          toPort: "provider",
        },
        {
          id: "e_8",
          fromNode: "n_tracer",
          fromPort: "provider",
          toNode: "n_endpoint",
          toPort: "provider",
        },
      ],
    },
  },
  {
    id: "claude-gemini-failover",
    name: "Claude -> Gemini Failover Loop",
    tagline:
      "Real .env Anthropic primary -> Gemini backup + Clock & Calculator tools -> /v1/messages",
    graph: {
      id: "claude-gemini-failover",
      name: "Claude -> Gemini Failover Loop",
      description:
        "Toggle 'Simulate Outage' on Claude Sonnet 4.6 to watch Fallback fail over live to Gemini using cleaned() history.",
      nodes: [
        {
          id: "n_claude_p",
          kind: "llm_anthropic",
          label: "Claude Sonnet 4.6 (Primary)",
          x: 50,
          y: 80,
          config: {
            model: "claude-sonnet-4-6",
            maxTokens: 4096,
            thinking: false,
            allowModelOverride: false,
            simulateOutage: false,
          },
        },
        {
          id: "n_gemini_b",
          kind: "llm_gemini",
          label: "Gemini 4 Hydrogen (Backup)",
          x: 50,
          y: 250,
          config: {
            model: "gemini-4-hydrogen",
            allowModelOverride: false,
            simulateOutage: false,
          },
        },
        {
          id: "n_fb",
          kind: "fallback",
          label: "Cross-Vendor Fallback",
          x: 340,
          y: 160,
          config: {
            note: "Automatic failover with cleaned() history",
          },
        },
        {
          id: "n_clock",
          kind: "tool_clock",
          label: "Clock Tool",
          x: 340,
          y: 340,
          config: {
            name: "clock",
            description: "Returns the current UTC timestamp.",
            timezone: "UTC",
          },
        },
        {
          id: "n_calc",
          kind: "tool_calculator",
          label: "Calculator Tool",
          x: 340,
          y: 470,
          config: {
            name: "calculator",
            description: "Evaluates math expressions.",
          },
        },
        {
          id: "n_loop",
          kind: "agent_loop",
          label: "Agent Loop",
          x: 640,
          y: 230,
          config: {
            maxTurns: 6,
            systemPrompt:
              "You are a concise assistant. Use your connected tools when helpful.",
          },
        },
        {
          id: "n_tracer",
          kind: "tracer",
          label: "Observer Trace",
          x: 920,
          y: 230,
          config: {
            tag: "claude-gemini",
            logChunks: false,
          },
        },
        {
          id: "n_ep",
          kind: "endpoint_anthropic",
          label: "Anthropic /v1/messages",
          x: 1185,
          y: 230,
          config: {
            turns: "final",
            advertisedModel: "claude-gemini-agent",
          },
        },
      ],
      edges: [
        {
          id: "e_fb_1",
          fromNode: "n_claude_p",
          fromPort: "provider",
          toNode: "n_fb",
          toPort: "primary",
        },
        {
          id: "e_fb_2",
          fromNode: "n_gemini_b",
          fromPort: "provider",
          toNode: "n_fb",
          toPort: "backup",
        },
        {
          id: "e_fb_3",
          fromNode: "n_fb",
          fromPort: "provider",
          toNode: "n_loop",
          toPort: "model",
        },
        {
          id: "e_fb_4",
          fromNode: "n_clock",
          fromPort: "tool",
          toNode: "n_loop",
          toPort: "tools",
        },
        {
          id: "e_fb_5",
          fromNode: "n_calc",
          fromPort: "tool",
          toNode: "n_loop",
          toPort: "tools",
        },
        {
          id: "e_fb_6",
          fromNode: "n_loop",
          fromPort: "provider",
          toNode: "n_tracer",
          toPort: "provider",
        },
        {
          id: "e_fb_7",
          fromNode: "n_tracer",
          fromPort: "provider",
          toNode: "n_ep",
          toPort: "provider",
        },
      ],
    },
  },
  {
    id: "nested-agents",
    name: "Nested Multi-Agent (Provider Closure)",
    tagline:
      "A Specialist Agent Loop wrapped as a Sub-Agent Tool inside an Orchestrator Loop!",
    graph: {
      id: "nested-agents",
      name: "Nested Multi-Agent (Provider Closure)",
      description:
        "Demonstrates true Provider closure: an inner Agent Loop with tools becomes a tool() for an outer Orchestrator Agent Loop, exposed as a single Anthropic /v1/messages endpoint.",
      nodes: [
        {
          id: "n_spec_llm",
          kind: "llm_gemini",
          label: "Gemini Specialist",
          x: 40,
          y: 260,
          config: {
            model: "gemini-4-hydrogen",
            allowModelOverride: false,
          },
        },
        {
          id: "n_spec_calc",
          kind: "tool_calculator",
          label: "Calculator",
          x: 40,
          y: 420,
          config: {
            name: "calculator",
            description: "Evaluates arithmetic expressions.",
          },
        },
        {
          id: "n_spec_loop",
          kind: "agent_loop",
          label: "Math Specialist Loop",
          x: 310,
          y: 310,
          config: {
            maxTurns: 5,
            systemPrompt:
              "You are a math specialist. Always use calculator to verify arithmetic.",
          },
        },
        {
          id: "n_sub_tool",
          kind: "tool_sub_agent",
          label: "Delegate to Math Agent",
          x: 590,
          y: 310,
          config: {
            name: "ask_math_specialist",
            description:
              "Delegates math and quantitative computation to a specialist Gemini agent equipped with a calculator.",
            systemPrompt:
              "Solve the delegated calculation accurately using your calculator tool.",
          },
        },
        {
          id: "n_orch_llm",
          kind: "llm_anthropic",
          label: "Claude Orchestrator",
          x: 590,
          y: 110,
          config: {
            model: "claude-sonnet-4-6",
            maxTokens: 4096,
            thinking: false,
            allowModelOverride: false,
          },
        },
        {
          id: "n_orch_loop",
          kind: "agent_loop",
          label: "Orchestrator Agent Loop",
          x: 890,
          y: 190,
          config: {
            maxTurns: 6,
            systemPrompt:
              "You are an orchestrator. Delegate any math calculations to ask_math_specialist.",
          },
        },
        {
          id: "n_ep",
          kind: "endpoint_anthropic",
          label: "Anthropic /v1/messages",
          x: 1185,
          y: 190,
          config: {
            turns: "final",
            advertisedModel: "nested-orchestrator",
          },
        },
      ],
      edges: [
        {
          id: "e_na_1",
          fromNode: "n_spec_llm",
          fromPort: "provider",
          toNode: "n_spec_loop",
          toPort: "model",
        },
        {
          id: "e_na_2",
          fromNode: "n_spec_calc",
          fromPort: "tool",
          toNode: "n_spec_loop",
          toPort: "tools",
        },
        {
          id: "e_na_3",
          fromNode: "n_spec_loop",
          fromPort: "provider",
          toNode: "n_sub_tool",
          toPort: "agent",
        },
        {
          id: "e_na_4",
          fromNode: "n_orch_llm",
          fromPort: "provider",
          toNode: "n_orch_loop",
          toPort: "model",
        },
        {
          id: "e_na_5",
          fromNode: "n_sub_tool",
          fromPort: "tool",
          toNode: "n_orch_loop",
          toPort: "tools",
        },
        {
          id: "e_na_6",
          fromNode: "n_orch_loop",
          fromPort: "provider",
          toNode: "n_ep",
          toPort: "provider",
        },
      ],
    },
  },
  {
    id: "gpt-behind-anthropic",
    name: "OpenAI behind Anthropic API",
    tagline:
      "Expose GPT-5.4 Mini with a System Prompt through /v1/messages (works with Claude Code!)",
    graph: {
      id: "gpt-behind-anthropic",
      name: "OpenAI behind Anthropic API",
      description:
        "Point any Anthropic SDK client or Claude Code at this endpoint and run OpenAI Responses API underneath.",
      nodes: [
        {
          id: "n_gpt",
          kind: "llm_openai",
          label: "OpenAI GPT-5.4 Mini",
          x: 100,
          y: 200,
          config: {
            model: "gpt-5.4-mini",
            maxOutputTokens: 4096,
            reasoningEffort: "medium",
            allowModelOverride: false,
          },
        },
        {
          id: "n_sys",
          kind: "system_prompt",
          label: "Persona Middleware",
          x: 410,
          y: 200,
          config: {
            prompt:
              "You are served through an Anthropic /v1/messages endpoint powered by OpenAI via ai-patterns.",
            position: "prepend",
          },
        },
        {
          id: "n_tr",
          kind: "tracer",
          label: "Stream Tracer",
          x: 720,
          y: 200,
          config: {
            tag: "openai-proxy",
            logChunks: false,
          },
        },
        {
          id: "n_ep",
          kind: "endpoint_anthropic",
          label: "Anthropic /v1/messages",
          x: 1020,
          y: 200,
          config: {
            turns: "auto",
            advertisedModel: "gpt-via-anthropic",
          },
        },
      ],
      edges: [
        {
          id: "e_p1",
          fromNode: "n_gpt",
          fromPort: "provider",
          toNode: "n_sys",
          toPort: "provider",
        },
        {
          id: "e_p2",
          fromNode: "n_sys",
          fromPort: "provider",
          toNode: "n_tr",
          toPort: "provider",
        },
        {
          id: "e_p3",
          fromNode: "n_tr",
          fromPort: "provider",
          toNode: "n_ep",
          toPort: "provider",
        },
      ],
    },
  },
];

export function createNode<K extends NodeKind>(
  kind: K,
  x: number,
  y: number,
  idSuffix?: string,
): AnyFlowNode {
  const spec = NODE_SPECS[kind];
  const suffix = idSuffix ?? Math.random().toString(36).slice(2, 8);
  return {
    id: `n_${kind}_${suffix}`,
    kind,
    label: spec.title,
    x: Math.round(x),
    y: Math.round(y),
    config: spec.defaultConfig() as NodeConfigMap[K],
  } as AnyFlowNode;
}
