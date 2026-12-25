import { readFileSync } from "node:fs";
import { Buffer } from "node:buffer";
import { createCore } from "./wasm.mjs";
import { createProfiler } from "./profile.mjs";

const bytes = readFileSync(new URL("../../../packages/js/src/internal/core.wasm", import.meta.url));
const instance = new WebAssembly.Instance(new WebAssembly.Module(bytes));
const transport = {
  copyUtf16(source, buffer, pointer) {
    const length = source.length * 2;
    return Buffer.from(buffer, pointer, length).write(source, 0, length, "utf16le");
  },
};
const core = createCore(instance, transport);
export const profiler = createProfiler(instance, core, transport);
