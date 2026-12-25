import { loadWasm } from "./loader.js";
import { createRuntime, type Runtime } from "./runtime.js";

// Node/Bun 从包内读取；浏览器与模块 Worker 从模块相邻的资源自动加载。
export const runtime: Runtime = createRuntime(
  await loadWasm(new URL("./core.wasm", import.meta.url)),
);
