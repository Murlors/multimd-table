import type { MarkdownIt } from "markdown-it";
import { TableScanner, type Options } from "./core.js";
import { createMarkdownItPlugin } from "./internal/markdown-it.js";

/**
 * Replace markdown-it's built-in table rule while preserving host enable state and rendering pipeline.
 * The CommonMark preset disables table by default; call `md.enable("table")` explicitly when using it.
 */
const markdownItMultimdTable: (md: MarkdownIt, options?: Options) => void =
  createMarkdownItPlugin(TableScanner);

export default markdownItMultimdTable;
