# CLAUDE.md

## Documentation Architecture

- Canonical documentation lives in `site/docs/` and is built with VitePress (`cd site && npm run build`).
- Package `README.md` files (`packages/*/README.md`) and the root `README.md` are thin, scannable entrypoints for npm and GitHub (install, one concise example, and links to the full documentation site). Do not duplicate full reference pages in package READMEs.
- Keep `site/docs/` examples runnable and verified by `site/docs/**/*.test.ts` where applicable (`cd site && npm test` and `cd site && npm run typecheck`).

## Documentation Style Guide

Follow these rules for all documentation, headings, and READMEs:

1. **Front-loaded, keyword-first headings:** Start headings with the technical noun, concept, or API symbol (`Streaming & Folding`, `Pending Tool Calls (pendingToolCalls)`, `Long Decode & Continuation`, `History Cleanup (cleaned)`, `Invariants`). Never use storybook or clause titles starting with `A ... that ...`, `What ...`, or `Which ...`.
2. **Plain, direct technical English:** Use standard engineering terminology (`stateless`, `idempotent`, `throws`, `returns`, `forwards`, `if`/`when`). Avoid archaic or faux-folksy phrasing such as `where` as a conditional, `meet` for catching errors, `would sooner`, `cut otherwise`, `given back`, or overloading `says`/`asks`/`holds` for *configures*/*calls*/*contains*.
3. **Explicit referents over pronoun chains:** Repeat concrete type, parameter, and function names (`Provider`, `request.settings`, `cleaned()`) instead of chaining `it`, `one`, `that`, `what`, and `its own`.
4. **Mental model and code first, caveats second, live-test logs last:**
   - Lead each page and section with a 1–2 sentence explanation plus the TypeScript signature or a self-contained runnable example.
   - Make every code example self-contained (do not reference undeclared variables from other pages).
   - Group edge cases and behavioral rules under descriptive subheadings or tables.
   - Put empirical live-API test logs (dates, token counts, disconnect timings) in a dedicated `Live API Verification Notes` section or collapsed `<details>` block so they do not interrupt usage instructions.
5. **No flat walls of bullets:** Any list longer than ~6 items should be split under clear subheadings or converted into a table.
6. **Consistent provider template:** Every provider guide follows the same section order:
   1. Setup, Settings & Hosts
   2. Capabilities (Tools, Structured Outputs, Files, Sources, Reasoning/Thinking, Turn Endings & Cancellation)
   3. Compatibility & Vendor Helpers (`cleaned`, schema fitting, vendor-specific utilities)
   4. Live API Verification Notes
7. **Placement rule for new idioms:** When documenting a newly discovered idiom or recipe, add it under `site/docs/patterns/` or as a subsection of an existing guide — do not create ad-hoc top-level sidebar pages for one-off discoveries.
