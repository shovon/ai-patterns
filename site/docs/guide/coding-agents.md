# Coding Agents & Skills

Coding agents (Claude Code, Codex, Antigravity, Cursor) have zero pre-training on `@ai-patterns/*` and default to closed options-bag SDKs. `ai-patterns` ships four layered guardrails—an installable Agent Skill, version-locked `AGENTS.md` files inside every npm package, web-hosted `llms.txt`/`.md` mirrors, and strict `.d.ts` JSDoc + self-correcting runtime errors.

## Installed npm Package (`AGENTS.md`)

Every `@ai-patterns/*` package ships an `AGENTS.md` file inside its npm tarball, version-locked to the exact release installed in `node_modules`. `@ai-patterns/conversation` ships the canonical guide plus focused slices in `agents/`:

- `node_modules/@ai-patterns/conversation/AGENTS.md` — Core invariants, package map, ❌/✅ anti-pattern pairs, and quick decision tree.
- `node_modules/@ai-patterns/conversation/agents/harness-shapes.md` — Piped `Provider` combinators + keyed `call.id` handles, `createThread()`, plain imperative runner, and multi-session single-flight registry.
- `node_modules/@ai-patterns/conversation/agents/multi-agent-and-fallbacks.md` — Sub-agents as `tool()`, `fallback()`, `traced()`, and `@ai-patterns/spans`.
- `node_modules/@ai-patterns/conversation/agents/testing-and-schemas.md` — Pure `standIn()` tests without API keys, `parse()`, `partial()`, `parseMessages()`, and `stripped()`.
- `node_modules/@ai-patterns/conversation/agents/providers-and-endpoints.md` — Closure-bound provider `settings`, `cleaned()`, and Web Fetch `endpoint-*` handlers.

Every sibling package (`@ai-patterns/agent-loop`, `@ai-patterns/provider-*`, `@ai-patterns/endpoint-*`, `@ai-patterns/fallback`, `@ai-patterns/observer`, `@ai-patterns/spans`) also ships its own short `AGENTS.md` covering package-specific exports and pitfalls.

Because coding agents skip `node_modules` by default, add one line to your project's `AGENTS.md` or `CLAUDE.md`:

```md
When using @ai-patterns/*, read node_modules/@ai-patterns/conversation/AGENTS.md first.
```

## Agent Skill (`skills/ai-patterns`)

Install the skill once so compatible coding agents (Claude Code, Codex, Antigravity, Cursor) load the rules automatically whenever you build or edit code importing `@ai-patterns/*`:

```sh
npx skills add shovon/ai-patterns
```

The skill lives at `skills/ai-patterns/SKILL.md` (with focused `references/` slices) and stays verified in CI against `packages/conversation/AGENTS.md` and the live test suite.

## Web Mirrors (`llms.txt` & `.md` Twins)

Every documentation build publishes clean Markdown mirrors alongside the HTML site with all live `<<< #region` TypeScript snippets expanded inline:

| URL | Contents |
|---|---|
| [`/llms.txt`](https://shovon.github.io/ai-patterns/llms.txt) | Structured Markdown index linking to every page's `.md` twin |
| [`/llms-full.txt`](https://shovon.github.io/ai-patterns/llms-full.txt) | Core agent guide plus the full documentation concatenated into one Markdown file |
| `<page-url>.md` (e.g. [`/foundations/composition-roots-and-anti-patterns.md`](https://shovon.github.io/ai-patterns/foundations/composition-roots-and-anti-patterns.md)) | Raw Markdown twin of any documentation page without HTML navigation chrome |

## Zero-Discovery Guardrails (`.d.ts` & Runtime Errors)

Even when no skill or `AGENTS.md` pointer is configured, two built-in guardrails guide coding agents automatically:

- **Strict `.d.ts` types and JSDoc:** Core exports (`Provider`, `append`, `collect`, `text`, `pendingToolCalls`, `parse`, `isSchemaError`, `tool`, `agentLoop`, `agentWith`, `Execute`, `attachTurn`) carry `@example` blocks and explicit anti-pattern warnings directly in their compiled TypeScript declarations.
- **Self-correcting runtime errors:** Passing an unsupported JSON Schema keyword to `parse()` throws a `SchemaError` listing the exact enforced keyword subset and pointing to runner-side validation, so failing tests guide the agent to the fix in one turn.
