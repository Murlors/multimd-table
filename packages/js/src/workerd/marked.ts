import type { MarkedExtension } from "marked";
import { TableScanner, type Options } from "./core.js";
import { createMarkedPlugin } from "../internal/marked.js";
export type { MarkedMultimdTableToken } from "../marked.js";

export const markedMultimdTable: (options?: Options) => MarkedExtension =
  createMarkedPlugin(TableScanner);

export default markedMultimdTable;
