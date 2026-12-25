import { loadWasm } from "./loader.js";
import { createRuntime, type Runtime } from "./runtime.js";

// Node/Bun reads from the package on disk; browsers and module workers load the sibling asset via URL.
export const runtime: Runtime = createRuntime(
  await loadWasm(new URL("./core.wasm", import.meta.url)),
);
