import { runtime } from "../internal/backend-workerd.mjs";
import { expandSection as expand } from "../internal/wasm.mjs";
import type { Options, Section, ExpandedCell } from "../types.js";
import type { TableScanner as ScannerInstance } from "../core.js";
export type {
  Options,
  Alignment,
  Range,
  Cell,
  Row,
  Section,
  Caption,
  Table,
  ExpandedCell,
} from "../types.js";
export type TableScanner = ScannerInstance;

export const TableScanner: {
  new (options?: Options): ScannerInstance;
  readonly prototype: ScannerInstance;
} = runtime.TableScanner;
export const defaults = runtime.defaults;
export const parseTable = runtime.parseTable;
export const cellBounds = runtime.cellBounds;
export const expandSection: (section: Section) => (ExpandedCell | null)[][] = expand;
