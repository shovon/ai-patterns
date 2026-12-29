# @ai-patterns/catalog

Multi-provider model catalog, `models.json` overlay, cross-vendor `cleaned()`, and usage costing (`addUsage`, `createMeter`) for [`@ai-patterns/conversation`](https://shovon.github.io/ai-patterns/).

The main entry (`@ai-patterns/catalog`) has zero provider SDK or filesystem dependencies; Node disk loading (`loadCatalogConfig`) and built-in provider bindings (`defaultProtocols`) live on `@ai-patterns/catalog/defaults`.

## Usage

```ts
import { homedir } from "node:os";
import { join } from "node:path";
import { buildCatalog, createMeter } from "@ai-patterns/catalog";
import { defaultProtocols, loadCatalogConfig } from "@ai-patterns/catalog/defaults";

const { config } = loadCatalogConfig(
  join(homedir(), ".config", "ai-patterns", "models.json"),
);
const catalog = buildCatalog(config, await defaultProtocols(), process.env);
const entry = catalog.resolve("openai/gpt-6-astra:high");
const meter = createMeter(entry.price);
```

## For Coding Agents

This package ships an `AGENTS.md` file inside its npm tarball. Start from `node_modules/@ai-patterns/conversation/AGENTS.md` (or install the repository skill with `npx skills add shovon/ai-patterns`).
