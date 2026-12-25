import type { MarkdownIt } from "markdown-it";
import { TableScanner, type Options } from "./core.js";
import { createMarkdownItPlugin } from "../internal/markdown-it.js";

const markdownItMultimdTable: (md: MarkdownIt, options?: Options) => void =
  createMarkdownItPlugin(TableScanner);

export default markdownItMultimdTable;
