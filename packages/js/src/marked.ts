import type { MarkedExtension, Token, Tokens } from "marked";
import { TableScanner, type Options, type Table } from "./core.js";
import { createMarkedPlugin } from "./internal/marked.js";

/** 原生表格 token；子 token 由同一 Marked lexer 解析并交给宿主遍历、渲染。 */
export interface MarkedMultimdTableToken extends Tokens.Generic {
  type: "multimdTable";
  model: Table;
  cellTokens: Token[][];
  captionTokens: Token[];
}

/** 安装 MultiMarkdown 原生块扩展；可传给 new Marked(...) 或 instance.use(...)。 */
export const markedMultimdTable: (options?: Options) => MarkedExtension =
  createMarkedPlugin(TableScanner);

export default markedMultimdTable;
