import { runtime } from "./internal/backend.js";
import { expandSection as expand } from "./internal/wasm.mjs";
import type { Options, Section, ExpandedCell } from "./types.js";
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
} from "./types.js";

// Expose [Symbol.dispose] when ESNext.Disposable or Node types are active, while staying compatible with pure ES2022 libs.
type ScannerDisposable = SymbolConstructor extends { readonly dispose: infer S extends symbol }
  ? { [K in S]: () => void }
  : unknown;

/** Incremental table scanner; `finish()` returns an independent snapshot, and native memory must be released when done. */
export type TableScanner = {
  readonly options: Required<Options>;
  readonly accepted: boolean;
  readonly committed: boolean;
  readonly finished: boolean;
  /** Feed a single source line without line endings; `offset` is a nonnegative safe integer in UTF-16 code units. */
  push(source: string, offset: number): boolean;
  finish(): import("./types.js").Table | null;
  /** Reset scanner state for a new table while preserving allocated native buffers; throws if already disposed. */
  reset(): void;
  /** Idempotently release native state; subsequent `push`, `finish`, or `reset` calls throw, while existing snapshots remain valid. */
  dispose(): void;
} & ScannerDisposable;

export const TableScanner: {
  new (options?: Options): TableScanner;
  readonly prototype: TableScanner;
} = runtime.TableScanner;

/** Default parser options: preserve separate body sections and auto-generate caption IDs. */
export const defaults = runtime.defaults;
/** Parse a table starting at the beginning of a string; the first rejected physical line and everything after belong to the caller. */
export const parseTable = runtime.parseTable;
/** Return pipe boundary positions not masked by escapes or code spans, in UTF-16 code units. */
export const cellBounds = runtime.cellBounds;

/** Expand merged cell spans across a section grid, leaving gaps as `null`; `origin` references the input cell. */
export const expandSection: (section: Section) => (ExpandedCell | null)[][] = expand;
