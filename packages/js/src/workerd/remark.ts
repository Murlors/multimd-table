import type { Root } from "mdast";
import type { Plugin } from "unified";
import { cellBounds, TableScanner } from "./core.js";
import { createRemarkPlugin } from "../internal/remark.js";
import type { RemarkOptions } from "../remark.js";
export type { MultimdNode, RemarkOptions } from "../remark.js";

const remarkMultimdTable: Plugin<[RemarkOptions?], Root> = createRemarkPlugin({
  cellBounds,
  TableScanner,
});

export default remarkMultimdTable;
