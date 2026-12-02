import fs from "node:fs";
import path from "node:path";
import { defineConfig } from "tsup";

/**
 * One self-contained ESM bundle, `dist/mcp.mjs`. The MCP SDK v2 is ESM-only, so
 * unlike the setup CLI's CJS bundles this stays ESM; everything (SDK, zod, the
 * shared schemas, the setup package's spool/credentials) is inlined so it runs
 * from ~/.devpulse with no node_modules, started by Claude Code over stdio.
 */
export default defineConfig({
  entry: { mcp: "src/main.ts" },
  format: ["esm"],
  outExtension: () => ({ js: ".mjs" }),
  platform: "node",
  target: "node20",
  clean: true,
  noExternal: [/.*/],
  // The setup CLI's `install` copies mcp.mjs from its own dist/ (default
  // `mcpSourcePath`). setup-cli can't depend on this package (this one depends
  // on it — that'd be a cycle), so the copy is pushed from this side. Runs after
  // setup's build because of the ^build dependency order.
  onSuccess: async () => {
    const dest = path.resolve("../setup-cli/dist");
    if (fs.existsSync(dest)) {
      fs.copyFileSync("dist/mcp.mjs", path.join(dest, "mcp.mjs"));
      console.log("copied mcp.mjs → ../setup-cli/dist/mcp.mjs");
    }
  },
  banner: {
    js: [
      "#!/usr/bin/env node",
      // Some bundled CJS deps call require(); give them one in ESM output.
      'import { createRequire as __cr } from "node:module";',
      "const require = __cr(import.meta.url);",
    ].join("\n"),
  },
});
