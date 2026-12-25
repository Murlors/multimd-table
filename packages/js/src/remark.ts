import type { Extension as MdastExtension } from "mdast-util-from-markdown";
import type { Extension } from "micromark-util-types";
import type { Root, RootContent, PhrasingContent, Data } from "mdast";
import type { Parent } from "unist";
import type { Plugin } from "unified";
import { cellBounds, TableScanner, type Options, type Table } from "./core.js";
import { createRemarkPlugin } from "./internal/remark.js";

export interface MultimdNode extends Parent {
  type: "multimdTable" | "multimdSection" | "multimdRow" | "multimdCell" | "multimdCaption";
  children: (RootContent | PhrasingContent | MultimdNode)[];
  data?: Data;
  model?: Table;
}
declare module "mdast" {
  interface BlockContentMap {
    multimdTable: MultimdNode;
  }
  interface RootContentMap {
    multimdTable: MultimdNode;
  }
}
declare module "unified" {
  interface Data {
    micromarkExtensions?: Extension[];
    fromMarkdownExtensions?: (MdastExtension | MdastExtension[])[];
  }
}
declare module "micromark-util-types" {
  interface TokenTypeMap {
    multimdTable: "multimdTable";
    multimdLine: "multimdLine";
    multimdInline: "multimdInline";
    multimdSentinel: "multimdSentinel";
  }
}

export interface RemarkOptions extends Options {
  /**
   * Whether to parse cell and caption contents into mdast subtrees via the host parser; defaults to `true`.
   * When `false`, `multimdTable` nodes keep their full `model` and `position` while skipping nested cell parsing
   * (useful for slicing, indexing, and structure extraction without rendering).
   */
  parseCells?: boolean;
  /**
   * Optional filter invoked after a table is recognized; return `false` to reject it and yield back to host rules (such as built-in GFM tables).
   * Receives the parsed model and matched source slice; the scanner is released beforehand so throwing does not leak native resources.
   */
  accept?: (table: Table, source: string) => boolean;
}

/** remark-parse plugin; register after `remark-gfm` so extended table syntax takes precedence. */
const remarkMultimdTable: Plugin<[RemarkOptions?], Root> = createRemarkPlugin({
  cellBounds,
  TableScanner,
});

export default remarkMultimdTable;
