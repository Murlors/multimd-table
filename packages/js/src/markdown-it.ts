import type { MarkdownIt } from "markdown-it";
import { TableScanner, type Options } from "./core.js";
import { createMarkdownItPlugin } from "./internal/markdown-it.js";

/**
 * 替换 markdown-it 的原生 table 规则，保留宿主的启用状态和渲染流水线。
 * CommonMark preset 默认关闭 table；使用该 preset 时须显式 enable("table")。
 */
const markdownItMultimdTable: (md: MarkdownIt, options?: Options) => void =
  createMarkdownItPlugin(TableScanner);

export default markdownItMultimdTable;
