import { fileURLToPath } from "node:url";
import { defineConfig, type DefaultTheme } from "vitepress";
import { katex } from "@mdit/plugin-katex";
import { writeLlmsArtifacts } from "./llms.ts";

const coreAgentGuidePath = fileURLToPath(
  new URL("../../packages/conversation/AGENTS.md", import.meta.url),
);

export const sidebar: DefaultTheme.SidebarItem[] = [
  { text: "Start", link: "/" },
  {
    text: "Guide",
    collapsed: false,
    items: [
      { text: "Overview & Core Model", link: "/guide/" },
      { text: "Quickstart & Setup", link: "/guide/quickstart" },
      { text: "Coding Agents & Skills", link: "/guide/coding-agents" },
      { text: "Streaming & Folding", link: "/guide/streaming" },
      { text: "Agent Loop from First Principles", link: "/guide/loop-from-first-principles" },
      { text: "Tool Calling & Agent Loop", link: "/guide/tools-and-loop" },
      { text: "Pending Tool Calls", link: "/guide/pending-tool-calls" },
      { text: "Structured Outputs & Partial JSON", link: "/guide/structured-outputs" },
      { text: "Files, Sources & Usage", link: "/guide/files-sources-usage" },
      { text: "Settings & History Cleanup", link: "/guide/settings-and-history" },
      { text: "Writing a Custom Provider", link: "/guide/custom-provider" },
    ],
  },
  {
    text: "Packages",
    collapsed: false,
    items: [
      { text: "@ai-patterns/agent-loop", link: "/packages/agent-loop" },
      { text: "@ai-patterns/resilience", link: "/packages/resilience" },
      { text: "@ai-patterns/catalog", link: "/packages/catalog" },
      { text: "@ai-patterns/observer", link: "/packages/observer" },
      { text: "@ai-patterns/spans", link: "/packages/spans" },
      { text: "@ai-patterns/fallback", link: "/packages/fallback" },
      { text: "@ai-patterns/cli", link: "/packages/cli" },
    ],
  },
  {
    text: "Providers",
    collapsed: false,
    items: [
      {
        text: "Anthropic",
        collapsed: true,
        items: [
          { text: "Overview, Setup & Cloud Hosts", link: "/providers/anthropic/" },
          { text: "Tools, Caching & Compatibility", link: "/providers/anthropic/tools-and-compatibility" },
          { text: "Betas, Request Options & Headers", link: "/providers/anthropic/betas-and-options" },
        ],
      },
      {
        text: "OpenAI",
        collapsed: true,
        items: [
          { text: "Overview & Capabilities", link: "/providers/openai/" },
          { text: "Compatibility, Azure & Hosts", link: "/providers/openai/compatibility-and-hosts" },
        ],
      },
      {
        text: "Chat Completions",
        collapsed: true,
        items: [
          { text: "Overview, Naming & Capabilities", link: "/providers/chat-completions/" },
          { text: "Multi-Vendor History & Compatibility", link: "/providers/chat-completions/compatibility" },
        ],
      },
      {
        text: "Gemini",
        collapsed: true,
        items: [
          { text: "Overview & Capabilities", link: "/providers/gemini/" },
          { text: "Long Decode & Background Runs", link: "/providers/gemini/long-decode-and-background" },
          { text: "Vertex AI, Hosts & Compatibility", link: "/providers/gemini/vertex-and-compatibility" },
        ],
      },
      {
        text: "Cohere",
        collapsed: true,
        items: [
          { text: "Overview & Capabilities", link: "/providers/cohere/" },
        ],
      },
    ],
  },
  {
    text: "Endpoints",
    collapsed: false,
    items: [
      { text: "Anthropic (/v1/messages)", link: "/endpoints/anthropic/" },
      { text: "OpenAI (/v1/responses)", link: "/endpoints/openai/" },
      { text: "Chat Completions (/v1/chat/completions)", link: "/endpoints/chat-completions/" },
      { text: "Vercel AI SDK useChat", link: "/endpoints/vercel-ui/" },
    ],
  },
  {
    text: "Functional Foundations",
    collapsed: false,
    items: [
      { text: "Overview: Plain Data & Functions", link: "/foundations/" },
      { text: "Decorators & Middleware", link: "/foundations/decorators-and-middleware" },
      { text: "Combinators", link: "/foundations/combinators" },
      { text: "Deferred Wiring & Capability Passing", link: "/foundations/deferred-wiring" },
      { text: "Functional Core, Imperative Shell", link: "/foundations/functional-core" },
      { text: "Inversion of Control with Functions", link: "/foundations/inversion-of-control" },
      { text: "Errors as Values & Boundary Parsing", link: "/foundations/errors-as-values" },
      { text: "Composition Roots & Anti-Patterns", link: "/foundations/composition-roots-and-anti-patterns" },
      { text: "Mathematical Model & Architecture", link: "/foundations/mathematical-model" },
    ],
  },
  {
    text: "Patterns & Idioms",
    collapsed: false,
    items: [
      { text: "Overview & Test Stand-Ins", link: "/patterns/" },
      { text: "Custom Agent Loop", link: "/patterns/agent-loop" },
      { text: "Sharing Agents as Plain Data", link: "/patterns/sharing-an-agent" },
      { text: "Pluggable Model Catalogs", link: "/patterns/model-catalog" },
      { text: "Middleware Around an Agent", link: "/patterns/middleware" },
      { text: "Sub-Agents", link: "/patterns/sub-agents" },
      { text: "Observing Sub-Agents", link: "/patterns/observing-sub-agents" },
      { text: "Nested Agents & Span Trees", link: "/patterns/nested-agents" },
      { text: "Pipelines & Routers", link: "/patterns/pipelines-and-routers" },
      { text: "Fallbacks & Multi-Vendor Routing", link: "/patterns/fallbacks" },
      { text: "Tracing Providers", link: "/patterns/tracing" },
      { text: "OpenTelemetry & Observability", link: "/patterns/opentelemetry" },
      { text: "Durable Workflows", link: "/patterns/durable-workflows" },
      { text: "Effect-ts Integration", link: "/patterns/effect" },
      { text: "Evaluation & Regression Testing", link: "/patterns/evaluation" },
      {
        text: "Freehand Agent Harness",
        collapsed: false,
        items: [
          { text: "1. Overview & Single-Turn Call", link: "/patterns/freehand/" },
          { text: "2. Shell Tool & Agent Loop", link: "/patterns/freehand/shell-and-loop" },
          { text: "3. Disk-Backed History", link: "/patterns/freehand/disk-history" },
          { text: "4. Prompt Rules & Boundary Parsing", link: "/patterns/freehand/boundary-parsing" },
          { text: "5. Hardening the Transcript", link: "/patterns/freehand/hardening" },
          { text: "6. Resource Meter & Budgets", link: "/patterns/freehand/meter-and-budgets" },
          { text: "7. Complete Code & Deployment", link: "/patterns/freehand/complete-and-deploy" },
        ],
      },
    ],
  },
];

export default defineConfig({
  title: "ai-patterns",
  description: "Plain values and functions for talking to AI models in TypeScript.",
  // GitHub Pages serves a repo's site under the repo's name.
  base: "/ai-patterns/",
  srcDir: "docs",
  buildEnd(siteConfig) {
    writeLlmsArtifacts(siteConfig, sidebar, coreAgentGuidePath);
  },
  markdown: {
    config(md) {
      katex(md as unknown as Parameters<typeof katex>[0], { output: "html" });
      const fence = md.renderer.rules.fence!;
      md.renderer.rules.fence = (tokens, idx, options, env, self) => {
        const token = tokens[idx]!;
        if (token.info.trim() === "mermaid") {
          const code = encodeURIComponent(token.content.trim());
          return `<Mermaid code="${code}" />`;
        }
        return fence(tokens, idx, options, env, self);
      };
    },
  },
  themeConfig: {
    search: { provider: "local" },
    outline: [2, 3],
    nav: [
      { text: "Guide", link: "/guide/" },
      { text: "Packages", link: "/packages/agent-loop" },
      { text: "Providers", link: "/providers/anthropic/" },
      { text: "Endpoints", link: "/endpoints/anthropic/" },
      { text: "Foundations", link: "/foundations/" },
      { text: "Patterns", link: "/patterns/" },
    ],
    sidebar,
    socialLinks: [{ icon: "github", link: "https://github.com/shovon/ai-patterns" }],
  },
});
