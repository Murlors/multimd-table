import type { Options, Table, WriteTable, Section, ExpandedCell } from "../types.js";
import type { TableScanner } from "../core.js";

interface Binding {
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

/** Private binding declarations; public model types do not depend on WebAssembly or Node types. */
export function createCore(
  instance: WebAssembly.Instance,
  transport?: {
    copyUtf16?: (source: string, buffer: ArrayBuffer, pointer: number) => number;
  },
): Binding;

export const defaults: Readonly<Required<Options>>;
export function flags(options: Required<Options>): number;
export function expandSection(section: Section): (ExpandedCell | null)[][];
