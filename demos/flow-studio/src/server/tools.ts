// Tool implementations built with @ai-patterns/agent-loop `tool()`.
// Each tool is wrapped with live trace callbacks so tool nodes animate
// on the canvas as the agent invokes them.

import vm from "node:vm";
import {
  text,
  textPart,
  user,
  type AnyMessage,
  type Output,
  type Part,
  type Provider,
  type ToolSpec,
} from "@ai-patterns/conversation";
import { tool, type ToolContext } from "@ai-patterns/agent-loop";
import type { AnyFlowNode, NodeConfigMap } from "../shared/graph.ts";

export type RuntimeTool = {
  spec: ToolSpec;
  run: (input: never, context?: ToolContext) => Promise<Output>;
};

export type ToolTraceHooks = {
  onCall: (node: AnyFlowNode, input: unknown) => void;
  onResult: (node: AnyFlowNode, outputText: string, durationMs: number) => void;
  onError: (node: AnyFlowNode, message: string, durationMs: number) => void;
};

// ── Safe recursive-descent arithmetic parser (no eval / Function) ───────────

type MathToken =
  | { type: "num"; value: number }
  | { type: "ident"; value: string }
  | { type: "op"; value: string }
  | { type: "lparen" }
  | { type: "rparen" }
  | { type: "comma" };

const tokenizeMath = (expr: string): MathToken[] => {
  const tokens: MathToken[] = [];
  let i = 0;
  while (i < expr.length) {
    const ch = expr[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (/[0-9.]/.test(ch)) {
      let start = i;
      while (i < expr.length && /[0-9._]/.test(expr[i])) i++;
      const num = Number(expr.slice(start, i).replace(/_/g, ""));
      if (!Number.isFinite(num)) throw new Error(`Invalid number near "${expr.slice(start, i)}"`);
      tokens.push({ type: "num", value: num });
      continue;
    }
    if (/[a-zA-Z_]/.test(ch)) {
      let start = i;
      while (i < expr.length && /[a-zA-Z0-9_]/.test(expr[i])) i++;
      tokens.push({ type: "ident", value: expr.slice(start, i).toLowerCase() });
      continue;
    }
    if (ch === "(") {
      tokens.push({ type: "lparen" });
      i++;
      continue;
    }
    if (ch === ")") {
      tokens.push({ type: "rparen" });
      i++;
      continue;
    }
    if (ch === ",") {
      tokens.push({ type: "comma" });
      i++;
      continue;
    }
    if ("+-*/%^".includes(ch)) {
      if (ch === "*" && expr[i + 1] === "*") {
        tokens.push({ type: "op", value: "^" });
        i += 2;
      } else {
        tokens.push({ type: "op", value: ch });
        i++;
      }
      continue;
    }
    throw new Error(`Unsupported character "${ch}" in expression`);
  }
  return tokens;
};

const MATH_FNS: Record<string, (...args: number[]) => number> = {
  sqrt: Math.sqrt,
  abs: Math.abs,
  sin: Math.sin,
  cos: Math.cos,
  tan: Math.tan,
  log: Math.log,
  log10: Math.log10,
  exp: Math.exp,
  round: Math.round,
  floor: Math.floor,
  ceil: Math.ceil,
  min: Math.min,
  max: Math.max,
  pow: Math.pow,
};

const MATH_CONSTS: Record<string, number> = {
  pi: Math.PI,
  e: Math.E,
};

export function evaluateMath(expression: string): number {
  const tokens = tokenizeMath(expression);
  if (tokens.length === 0) throw new Error("Empty expression");
  let pos = 0;

  const peek = () => tokens[pos];
  const consume = () => tokens[pos++];

  const parseAddSub = (): number => {
    let left = parseMulDiv();
    while (peek()?.type === "op" && (peek() as { value: string }).value.match(/^[+-]$/)) {
      const op = (consume() as { value: string }).value;
      const right = parseMulDiv();
      left = op === "+" ? left + right : left - right;
    }
    return left;
  };

  const parseMulDiv = (): number => {
    let left = parsePower();
    while (peek()?.type === "op" && "*/%".includes((peek() as { value: string }).value)) {
      const op = (consume() as { value: string }).value;
      const right = parsePower();
      if ((op === "/" || op === "%") && right === 0) {
        throw new Error("Division by zero");
      }
      left = op === "*" ? left * right : op === "/" ? left / right : left % right;
    }
    return left;
  };

  const parsePower = (): number => {
    const base = parseUnary();
    if (peek()?.type === "op" && (peek() as { value: string }).value === "^") {
      consume();
      const exp = parsePower();
      return Math.pow(base, exp);
    }
    return base;
  };

  const parseUnary = (): number => {
    if (peek()?.type === "op" && (peek() as { value: string }).value === "-") {
      consume();
      return -parseUnary();
    }
    if (peek()?.type === "op" && (peek() as { value: string }).value === "+") {
      consume();
      return parseUnary();
    }
    return parsePrimary();
  };

  const parsePrimary = (): number => {
    const tok = peek();
    if (!tok) throw new Error("Unexpected end of expression");

    if (tok.type === "num") {
      consume();
      return tok.value;
    }

    if (tok.type === "ident") {
      consume();
      if (peek()?.type === "lparen") {
        consume();
        const args: number[] = [];
        if (peek()?.type !== "rparen") {
          args.push(parseAddSub());
          while (peek()?.type === "comma") {
            consume();
            args.push(parseAddSub());
          }
        }
        if (peek()?.type !== "rparen") throw new Error(`Missing ")" after ${tok.value}(`);
        consume();
        const fn = MATH_FNS[tok.value];
        if (!fn) throw new Error(`Unknown function "${tok.value}"`);
        return fn(...args);
      }
      if (tok.value in MATH_CONSTS) return MATH_CONSTS[tok.value];
      throw new Error(`Unknown identifier "${tok.value}"`);
    }

    if (tok.type === "lparen") {
      consume();
      const val = parseAddSub();
      if (peek()?.type !== "rparen") throw new Error('Missing closing ")"');
      consume();
      return val;
    }

    throw new Error("Unexpected token in expression");
  };

  const result = parseAddSub();
  if (pos < tokens.length) throw new Error("Unexpected trailing tokens in expression");
  if (!Number.isFinite(result)) throw new Error("Result is not finite");
  return result;
}

// ── Traced tool builder ─────────────────────────────────────────────────────

const withToolTrace = <S extends ToolSpec>(
  node: AnyFlowNode,
  spec: S,
  hooks: ToolTraceHooks,
  fn: (input: Record<string, unknown>, context: ToolContext) => Promise<string>,
): RuntimeTool =>
  tool(spec, async (input, context) => {
    const startedAt = Date.now();
    hooks.onCall(node, input);
    try {
      const out = await fn(input as Record<string, unknown>, context);
      hooks.onResult(node, out, Date.now() - startedAt);
      return [textPart(out)];
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      hooks.onError(node, msg, Date.now() - startedAt);
      throw err;
    }
  }) as RuntimeTool;

export function buildClockTool(
  node: AnyFlowNode & { kind: "tool_clock" },
  hooks: ToolTraceHooks,
): RuntimeTool {
  const cfg: NodeConfigMap["tool_clock"] = node.config;
  return withToolTrace(
    node,
    {
      name: cfg.name.trim() || "clock",
      description: cfg.description.trim() || "Returns current time.",
      schema: { type: "object", properties: {} },
    },
    hooks,
    async () => {
      const now = new Date();
      const tz = cfg.timezone?.trim() || "UTC";
      let formatted = now.toISOString();
      try {
        const local = new Intl.DateTimeFormat("en-US", {
          timeZone: tz,
          dateStyle: "full",
          timeStyle: "long",
        }).format(now);
        formatted = `${now.toISOString()} (${tz}: ${local})`;
      } catch {
        // Fallback to ISO if timezone name is invalid
      }
      return formatted;
    },
  );
}

export function buildCalculatorTool(
  node: AnyFlowNode & { kind: "tool_calculator" },
  hooks: ToolTraceHooks,
): RuntimeTool {
  const cfg: NodeConfigMap["tool_calculator"] = node.config;
  return withToolTrace(
    node,
    {
      name: cfg.name.trim() || "calculator",
      description: cfg.description.trim() || "Evaluates a math expression.",
      schema: {
        type: "object",
        properties: {
          expression: {
            type: "string",
            description: "Arithmetic expression such as '(42 * 17) + sqrt(144)'",
          },
        },
        required: ["expression"],
      },
    },
    hooks,
    async (input) => {
      const expr = String(input.expression ?? "");
      const value = evaluateMath(expr);
      return `${expr} = ${value}`;
    },
  );
}

export function buildHttpFetchTool(
  node: AnyFlowNode & { kind: "tool_http_fetch" },
  hooks: ToolTraceHooks,
): RuntimeTool {
  const cfg: NodeConfigMap["tool_http_fetch"] = node.config;
  return withToolTrace(
    node,
    {
      name: cfg.name.trim() || "http_fetch",
      description: cfg.description.trim() || "Fetches text from an HTTP(S) URL.",
      schema: {
        type: "object",
        properties: {
          url: {
            type: "string",
            description: "The HTTP or HTTPS URL to fetch",
          },
        },
        required: ["url"],
      },
    },
    hooks,
    async (input, context) => {
      const rawUrl = String(input.url ?? "");
      const parsed = new URL(rawUrl);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        throw new Error(`Protocol "${parsed.protocol}" is not allowed; use http or https.`);
      }
      const timeoutMs = Math.max(500, Math.min(cfg.timeoutMs || 8000, 30_000));
      const timeout = AbortSignal.timeout(timeoutMs);
      const signal = context.signal
        ? AbortSignal.any([context.signal, timeout])
        : timeout;

      const res = await fetch(parsed, {
        signal,
        headers: { "user-agent": "ai-patterns-flow-studio/0.1" },
      });
      const body = await res.text();
      const limit = Math.max(200, Math.min(cfg.maxChars || 4000, 32_000));
      const trimmed =
        body.length > limit
          ? `${body.slice(0, limit)}\n... [truncated ${body.length - limit} chars]`
          : body;
      return `HTTP ${res.status} ${res.statusText}\n${trimmed}`;
    },
  );
}

export function buildCustomJsTool(
  node: AnyFlowNode & { kind: "tool_custom_js" },
  hooks: ToolTraceHooks,
): RuntimeTool {
  const cfg: NodeConfigMap["tool_custom_js"] = node.config;
  let parsedSchema: object;
  try {
    const raw = JSON.parse(cfg.schemaJson || '{"type":"object","properties":{}}');
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      throw new Error("Schema must be a JSON object");
    }
    parsedSchema = raw as object;
  } catch (err) {
    throw new Error(
      `Custom JS Tool "${node.label}" has invalid JSON schema: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  return withToolTrace(
    node,
    {
      name: cfg.name.trim() || "custom_tool",
      description: cfg.description.trim() || "Custom JavaScript tool.",
      schema: parsedSchema,
    },
    hooks,
    async (input) => {
      const sandbox = {
        input,
        Math,
        Date,
        JSON,
        Number,
        String,
        Boolean,
        Array,
        Object,
        RegExp,
      };
      const wrapped = `(async () => {\n${cfg.code}\n})()`;
      const script = new vm.Script(wrapped, {
        filename: `${cfg.name || "custom_tool"}.js`,
      });
      const result = await script.runInNewContext(sandbox, { timeout: 2000 });
      if (typeof result === "string") return result;
      if (result === undefined) return "(no return value)";
      return JSON.stringify(result, null, 2);
    },
  );
}

export function buildSubAgentTool(
  node: AnyFlowNode & { kind: "tool_sub_agent" },
  subProvider: Provider<AnyMessage, Part>,
  hooks: ToolTraceHooks,
): RuntimeTool {
  const cfg: NodeConfigMap["tool_sub_agent"] = node.config;
  return withToolTrace(
    node,
    {
      name: cfg.name.trim() || "ask_specialist",
      description:
        cfg.description.trim() ||
        "Delegates a focused task to a specialist sub-agent and returns its answer.",
      schema: {
        type: "object",
        properties: {
          task: {
            type: "string",
            description: "The self-contained task or question for the specialist agent.",
          },
        },
        required: ["task"],
      },
    },
    hooks,
    async (input, context) => {
      const task = String(input.task ?? "");
      const system = cfg.systemPrompt.trim()
        ? [textPart(cfg.systemPrompt.trim())]
        : undefined;
      const answer = await text(
        subProvider({
          ...(system ? { system } : {}),
          messages: [user(textPart(task))],
          signal: context.signal,
        }),
      );
      return answer || "(sub-agent returned empty response)";
    },
  );
}
