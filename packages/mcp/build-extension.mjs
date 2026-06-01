// Bundle the Rumo MCP server + @rumo/core into a single self-contained
// ESM file for the .mcpb desktop extension. Claude Desktop runs this with its
// bundled Node — no pnpm install on the user's machine. Run `pnpm --filter
// @rumo/core build` first so esbuild can resolve core's dist.
import { build } from "esbuild";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

await build({
  entryPoints: [join(here, "src/cli.ts")],
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node18",
  outfile: join(here, "extension/server/index.mjs"),
  legalComments: "none",
  // ESM output that still references CJS-isms (require/__dirname) from bundled
  // deps needs these shimmed at the top.
  banner: {
    js: [
      "import { createRequire } from 'node:module';",
      "import { fileURLToPath as __f } from 'node:url';",
      "import { dirname as __d } from 'node:path';",
      "const require = createRequire(import.meta.url);",
      "const __filename = __f(import.meta.url);",
      "const __dirname = __d(__filename);"
    ].join("\n")
  }
});

console.log("bundled → packages/mcp/extension/server/index.mjs");
