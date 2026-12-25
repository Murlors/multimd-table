import { defineConfig } from "vite-plus";
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import prepareWasm from "../../tooling/prepare-wasm.ts";

// Aggregated by the root test config; also runnable standalone inside this package for both host conditions.
export const testProjects = ["production", "development"].map((condition) => ({
  root: fileURLToPath(new URL("./", import.meta.url)),
  resolve: { conditions: ["module", "node", condition] },
  ssr: { resolve: { conditions: ["module", "node", condition] } },
  test: {
    name: condition,
    include: ["test/**/*.test.ts", "../../crates/core/bindings/transport.test.js"],
    globalSetup: ["../../tooling/prepare-wasm.ts"],
    server: { deps: { inline: true as const } },
  },
}));

export default defineConfig({
  test: { projects: testProjects },
  pack: {
    entry: [
      "src/core.ts",
      "src/writer.ts",
      "src/remark.ts",
      "src/marked.ts",
      "src/markdown-it.ts",
      "src/types.ts",
      "src/workerd/core.ts",
      "src/workerd/writer.ts",
      "src/workerd/remark.ts",
      "src/workerd/marked.ts",
      "src/workerd/markdown-it.ts",
      "src/internal/backend.ts",
      "src/internal/backend-workerd.mjs",
      "src/internal/runtime.ts",
      "src/internal/loader.ts",
      "src/internal/remark.ts",
      "src/internal/marked.ts",
      "src/internal/markdown-it.ts",
      "src/internal/wasm.mjs",
      "src/internal/wire.mjs",
    ],
    unbundle: true,
    platform: "neutral",
    target: "es2022",
    // Preserve identifiers without emitting extra runtime naming helper modules to publish.
    minify: { mangle: false },
    failOnWarn: true,
    publint: true,
    attw: { profile: "esm-only", level: "error" },
    tsconfig: "tsconfig.build.json",
    deps: { neverBundle: [/\.wasm$/, /^node:/] },
    outputOptions: {
      entryFileNames: (chunk) =>
        chunk.facadeModuleId?.endsWith(".mjs") ? "[name].mjs" : "[name].js",
    },
    copy: {
      from: "src/internal/core.wasm",
      to: "dist/internal",
    },
    hooks: {
      async "build:prepare"() {
        await prepareWasm();
        // The repository README is the single source of truth; rewrite relative links for the published npm package.
        const readme = await readFile(new URL("../../README.md", import.meta.url), "utf8");
        await writeFile(
          new URL("./README.md", import.meta.url),
          readme.replace(
            /\]\((docs\/|packages\/|LICENSE\))/g,
            "](https://github.com/Murlors/multimd-table/blob/main/$1",
          ),
        );
      },
    },
  },
});
