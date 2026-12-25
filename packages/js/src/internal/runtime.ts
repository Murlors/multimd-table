import type { Options, Table, WriteTable } from "../types.js";
import type { TableScanner } from "../core.js";
import { createCore } from "./wasm.mjs";

export interface Runtime {
  readonly defaults: Readonly<Required<Options>>;
  readonly TableScanner: {
    new (options?: Options): TableScanner;
    readonly prototype: TableScanner;
  };
  parseTable(this: void, source: string, options?: Options): Table | null;
  cellBounds(this: void, source: string): number[];
  stringifyTable(this: void, table: WriteTable): string;
  disposeScanners(this: void): void;
  activeScanners(this: void): number;
  memoryBytes(this: void): number;
}

interface HostBuffer {
  from(
    buffer: ArrayBuffer,
    offset: number,
    length: number,
  ): {
    write(source: string, offset: number, length: number, encoding: "utf16le"): number;
  };
}
const buffer = (globalThis as typeof globalThis & { Buffer?: HostBuffer }).Buffer;

/** Build the unified core runtime, automatically enabling the large-text UTF-16 fast path when Node Buffer is available. */
export function createRuntime(instance: WebAssembly.Instance): Runtime {
  return createCore(instance, {
    copyUtf16: buffer
      ? (source, memory, pointer) => {
          const length = source.length * 2;
          return buffer.from(memory, pointer, length).write(source, 0, length, "utf16le");
        }
      : undefined,
  });
}
