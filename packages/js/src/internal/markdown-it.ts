import type { MarkdownIt, StateBlock, Token } from "markdown-it";
import type { Options, Range } from "../core.js";

/** Return whether `source[start..end)` contains `|` or `[` (the only characters that can start a MultiMarkdown table line). */
function lineCanStartTable(source: string, start: number, end: number): boolean {
  for (let i = start; i < end; i++) {
    const code = source.charCodeAt(i);
    if (code === 124 || code === 91) return true;
  }
  return false;
}

/** Create the shared markdown-it plugin implementation for the default runtime and workerd entry points. */
export function createMarkdownItPlugin(
  TableScanner: typeof import("../core.js").TableScanner,
): (md: MarkdownIt, options?: Options) => void {
  return function markdownItMultimdTable(md: MarkdownIt, options: Options = {}): void {
    const settings = { ...options };
    const failures = new WeakMap<
      StateBlock,
      { source: string; hasPipe: boolean; lines: Set<string> }
    >();
    const context = (state: StateBlock, line: number, endLine: number): string =>
      [
        line,
        endLine,
        state.blkIndent,
        state.listIndent,
        state.bMarks[line],
        state.eMarks[line],
        state.tShift[line],
        state.sCount[line],
        state.bsCount[line],
      ].join(":");
    const tabCodeIndent = (state: StateBlock, line: number): boolean => {
      if (state.sCount[line]! - state.blkIndent < 4) return false;
      let indent = 0;
      const begin = state.bMarks[line]!;
      for (let pos = begin; pos < begin + state.tShift[line]!; pos++) {
        if (state.src.charCodeAt(pos) === 9) {
          indent += 4 - ((indent + state.bsCount[line]!) % 4);
          // Tabs entirely inside container indentation do not affect headers; tabs crossing into content keep code-indent semantics.
          if (indent > state.blkIndent) return true;
        } else indent++;
      }
      return false;
    };

    function hasTerminator(state: StateBlock, line: number, endLine: number): boolean {
      for (const rule of state.md.block.ruler.getRules("paragraph")) {
        if (rule !== tableRule && rule(state, line, endLine, true)) return true;
      }
      return false;
    }

    function tableRule(
      state: StateBlock,
      startLine: number,
      endLine: number,
      silent: boolean,
    ): boolean {
      if (startLine + 2 > endLine) return false;
      let cache = failures.get(state);
      if (!cache || cache.source !== state.src) {
        cache = { source: state.src, hasPipe: state.src.includes("|"), lines: new Set() };
        failures.set(state, cache);
      }
      if (!cache.hasPipe) return false;
      const pos = state.bMarks[startLine]! + state.tShift[startLine]!;
      const lineEnd = state.eMarks[startLine]!;
      if (!lineCanStartTable(state.src, pos, lineEnd)) return false;
      const first = state.src[pos];
      // Defer only fenced code and HTML openers to the host; lists, headings, etc. remain valid pipe table headers.
      if (
        (first === "`" || first === "~" || first === "<") &&
        hasTerminator(state, startLine, endLine)
      )
        return false;
      if (cache.lines.has(context(state, startLine, endLine))) return false;

      const scanner = new TableScanner(settings);
      try {
        const lineOffsets: number[] = [];
        let offset = 0;
        let continued = false;
        const parentType = state.parentType;
        // getLines handles blockquote/list prefixes and tabs; strip only container indentation while preserving block-cell indentation.
        state.parentType = "table";
        try {
          for (let line = startLine; line < endLine; line++) {
            if (!state.isEmpty(line) && state.sCount[line]! < state.blkIndent) break;
            const value = state.getLines(line, line + 1, state.blkIndent, false);
            const nextContinued = scanner.options.multiline && value.endsWith("\\");
            if (!scanner.committed && !continued && !nextContinued && tabCodeIndent(state, line))
              break;
            // Valid pipe lines after commit belong to the table; before commit, yield outer block syntax back to the host.
            if (
              line > startLine &&
              !scanner.committed &&
              !continued &&
              !nextContinued &&
              hasTerminator(state, line, endLine)
            )
              break;
            if (!scanner.push(value, offset)) break;
            if (silent && scanner.accepted) return true;
            lineOffsets.push(offset);
            offset += value.length + 1;
            continued = nextContinued;
            if (scanner.finished) break;
          }
        } finally {
          state.parentType = parentType;
        }

        if (!scanner.accepted) {
          if (!scanner.committed && lineOffsets.length) {
            // Suffixes of a scanned run without a separator cannot form a table either; re-evaluate if a container changes line markers.
            for (let index = 0; index < lineOffsets.length; index++)
              cache.lines.add(context(state, startLine + index, endLine));
          }
          return false;
        }
        if (silent) return true;
        const table = scanner.finish()!;

        // The model uses prefix-stripped UTF-16 offsets; map them back to actual document line numbers.
        const lineAt = (position: number): number => {
          let low = 0;
          let high = lineOffsets.length;
          while (low + 1 < high) {
            const middle = (low + high) >>> 1;
            if (lineOffsets[middle]! <= position) low = middle;
            else high = middle;
          }
          return startLine + low;
        };
        const map = (range: Range): [number, number] => [
          lineAt(range.start),
          lineAt(Math.max(range.start, range.end - 1)) + 1,
        ];
        const inline = (content: string, range: Range): void => {
          const token = state.push("inline", "", 0);
          token.content = content;
          token.map = map(range);
          token.children = [];
        };

        state.push("table_open", "table", 1).map = map(table.range);
        if (table.caption) {
          const caption = table.caption;
          const token = state.push("caption_open", "caption", 1);
          token.map = map(caption.range);
          if (caption.id !== null) token.attrSet("id", caption.id);
          if (caption.side === "bottom") token.attrSet("style", "caption-side: bottom");
          inline(caption.value, caption.contentRange);
          state.push("caption_close", "caption", -1);
        }
        for (const section of table.sections) {
          const sectionTag = section.kind === "head" ? "thead" : "tbody";
          const cellTag = section.kind === "head" ? "th" : "td";
          state.push(`${sectionTag}_open`, sectionTag, 1).map = map(section.range);
          for (const row of section.rows) {
            state.push("tr_open", "tr", 1).map = map(row.range);
            for (const cell of row.cells) {
              const token = state.push(`${cellTag}_open`, cellTag, 1);
              token.map = map(cell.range);
              if (cell.align) token.attrSet("style", `text-align:${cell.align}`);
              if (cell.wrap) token.attrSet("class", "extend");
              if (cell.colspan > 1) token.attrSet("colspan", cell.colspan);
              if (cell.rowspan > 1) token.attrSet("rowspan", cell.rowspan);
              if (cell.block) {
                const tokens: Token[] = [];
                // Share env to collect definitions; leave inline parsing to the host core pass for forward references and plugins.
                state.md.block.parse(cell.value, state.md, state.env, tokens);
                for (const nested of tokens) {
                  nested.level += state.level;
                  if (nested.map) {
                    const [begin, end] = nested.map;
                    const last = Math.max(begin, Math.min(end, cell.segments.length) - 1);
                    nested.map = [
                      lineAt(cell.segments[begin]?.start ?? cell.range.start),
                      lineAt(cell.segments[last]?.start ?? cell.range.end) + 1,
                    ];
                  }
                  state.tokens.push(nested);
                }
              } else inline(cell.value, cell.range);
              state.push(`${cellTag}_close`, cellTag, -1);
            }
            state.push("tr_close", "tr", -1);
          }
          state.push(`${sectionTag}_close`, sectionTag, -1);
        }
        state.push("table_close", "table", -1);
        state.line = map(table.range)[1];
        return true;
      } finally {
        scanner.dispose();
      }
    }

    md.block.ruler.at("table", tableRule, { alt: ["paragraph", "reference"] });
  };
}
