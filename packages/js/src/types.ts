/** Table parser options; rowspan, multiline cells, and headerless tables are opt-in. */
export interface Options {
  multiline?: boolean;
  rowspan?: boolean;
  headerless?: boolean;
  multibody?: boolean;
  autolabel?: boolean;
}

export type Alignment = "left" | "center" | "right" | null;
/** Half-open UTF-16 code unit range `[start, end)`, directly usable with `String.prototype.slice`. */
export interface Range {
  start: number;
  end: number;
}
export interface Cell {
  column: number;
  colspan: number;
  rowspan: number;
  align: Alignment;
  wrap: boolean;
  /** Unparsed Markdown source; inline and block semantics are handled by the host. */
  value: string;
  block: boolean;
  /** Source ranges for each physical content line; joining their slices with `"\n"` reproduces `value`. */
  segments: Range[];
  /** Raw cell bounds from the first to last physical line, including surrounding whitespace. */
  range: Range;
}
export interface Row {
  cells: Cell[];
  range: Range;
}
export interface Section {
  kind: "head" | "body";
  rows: Row[];
  range: Range;
}
export interface Caption {
  value: string;
  id: string | null;
  side: "top" | "bottom";
  range: Range;
  contentRange: Range;
}
export interface Table {
  type: "multimdTable";
  columns: { align: Alignment; wrap: boolean }[];
  caption: Caption | null;
  sections: Section[];
  range: Range;
}
export interface ExpandedCell {
  value: string;
  origin: Cell;
  inherited: boolean;
}

/** Writable cell without source positions; the host serializes cell content to Markdown first. */
export interface WriteCell {
  column: number;
  colspan?: number;
  rowspan?: number;
  value: string;
  block?: boolean;
}
export interface WriteRow {
  cells: readonly WriteCell[];
}
export interface WriteSection {
  kind: "head" | "body";
  rows: readonly WriteRow[];
}
export interface WriteCaption {
  value: string;
  /** `undefined` auto-generates a caption ID; `null` omits the ID (requires `autolabel: false` when parsing back). */
  id?: string | null;
  side: "top" | "bottom";
}
export interface WriteTable {
  columns: readonly { align: Alignment; wrap?: boolean }[];
  sections: readonly WriteSection[];
  caption?: WriteCaption | null;
}
