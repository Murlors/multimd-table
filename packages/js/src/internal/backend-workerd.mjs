import wasmModule from "./core.wasm";
import { createRuntime } from "./runtime.js";

// Cloudflare Workers / workerd forbids dynamic byte compilation; instantiate the statically imported WebAssembly.Module directly.
export const runtime = createRuntime(await WebAssembly.instantiate(wasmModule));
