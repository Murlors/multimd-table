import type { MarkedExtension, Token, Tokens } from "marked";
import { TableScanner, type Options, type Table } from "./core.js";
import { createMarkedPlugin } from "./internal/marked.js";

/** Native table token whose child tokens are lexed by the same Marked lexer and handed to the host for walking and rendering. */
export interface MarkedMultimdTableToken extends Tokens.Generic {
  type: "multimdTable";
  model: Table;
  cellTokens: Token[][];
  captionTokens: Token[];
}

/** Create the MultiMarkdown block table extension for `new Marked(...)` or `instance.use(...)`. */
export const markedMultimdTable: (options?: Options) => MarkedExtension =
  createMarkedPlugin(TableScanner);

export default markedMultimdTable;
