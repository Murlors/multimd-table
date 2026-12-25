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
   * 是否将单元格与标题内容交回宿主解析为 mdast 子树；默认 `true`。
   * 设为 `false` 时保留 `multimdTable` 节点的完整 `model` 与 `position`，
   * 跳过单元格 Markdown 子解析（适合切片、索引、结构提取等非渲染场景）。
   */
  parseCells?: boolean;
  /**
   * 表格识别完成后的可选筛选回调；返回 `false` 时放弃当前表格并交回宿主规则（如原生 GFM table）。
   * 回调接收已解析模型与对应源文片段；调用前扫描器已释放，回调抛出异常不会泄漏原生资源。
   */
  accept?: (table: Table, source: string) => boolean;
}

/** 安装到 remark-parse；放在 remark-gfm 之后，使扩展表格拥有语法优先级。 */
const remarkMultimdTable: Plugin<[RemarkOptions?], Root> = createRemarkPlugin({
  cellBounds,
  TableScanner,
});

export default remarkMultimdTable;
