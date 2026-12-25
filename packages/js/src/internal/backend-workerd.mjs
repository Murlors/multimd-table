import wasmModule from "./core.wasm";
import { createRuntime } from "./runtime.js";

// Cloudflare Workers / workerd 禁止动态字节编译，须直接实例化静态导入的 WebAssembly.Module。
export const runtime = createRuntime(await WebAssembly.instantiate(wasmModule));
