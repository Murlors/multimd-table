import MarkdownIt from "markdown-it";
import { parseTable, type Table } from "multimd-table-release";
import { stringifyTable } from "multimd-table-release/writer";
import multimd from "multimd-table-release/markdown-it";
import type { Settings } from "./examples.ts";
import { inputLimit } from "./limits.ts";

export interface Result {
  html: string;
  table: Table | null;
  written: string | null;
  writeError: string | null;
}

const renderers = new Map<string, InstanceType<typeof MarkdownIt>>();

function rendererFor(options: Settings): InstanceType<typeof MarkdownIt> {
  const key = `${+options.multiline}${+options.rowspan}${+options.headerless}${+options.multibody}${+options.autolabel}`;
  let renderer = renderers.get(key);
  if (!renderer) {
    renderer = new MarkdownIt({ html: false }).use(multimd, options);
    renderers.set(key, renderer);
  }
  return renderer;
}

/** The model parses only a leading table, while the preview renders the full document via host rules. */
export function evaluate(source: string, options: Settings): Result {
  if (source.length > inputLimit)
    throw new RangeError("This example is too large. Keep the input under 100,000 characters.");
  const table = parseTable(source, options);
  let written = null,
    writeError = null;
  if (table) {
    try {
      written = stringifyTable(table);
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      writeError = error.message;
    }
  }
  return { html: rendererFor(options).render(source), table, written, writeError };
}
