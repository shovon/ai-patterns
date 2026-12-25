#!/usr/bin/env node

import { assertSupportedPlatform, main } from "./cli.ts";

if (!assertSupportedPlatform(process.platform, process.stderr)) {
  process.exit(1);
}

await main();
