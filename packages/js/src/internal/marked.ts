import type { MarkedExtension, Token, TokenizerThis } from "marked";
import type { Options, Table, TableScanner as ScannerInstance } from "../core.js";
import type { MarkedMultimdTableToken } from "../marked.js";

type ScannerCtor = typeof import("../core.js").TableScanner;

interface FailedHeaders {
  lengths: Set<number>;
  endLength: number;
  nextStartLength?: number | null;
}

interface LexingFrame {
  failedHeaders: WeakMap<Token[], FailedHeaders>;
  startHint?: { length: number; from: number; failed: FailedHeaders };
  /** Upper bound on suffix lengths within this blockTokens frame already proven to contain no later table. */
  noStartFromLength?: number;
  /** Cached next `|` position within the shrinking suffix of this blockTokens frame (`tailLength === 0` means none). */
  pipeScan?: { checkedLength: number; tailLength: number };
}

/** Return whether `source[start..end)` contains `|` or `[` (the only characters that can start a MultiMarkdown table line). */
function lineCanStartTable(source: string, start: number, end: number): boolean {
  for (let i = start; i < end; i++) {
    const code = source.charCodeAt(i);
    if (code === 124 || code === 91) return true;
  }
  return false;
}

/** Find the first `|` in `source` in amortized O(1) across shrinking suffixes of the same blockTokens frame. */
function nextPipeIndex(frame: LexingFrame, source: string): number {
  const cached = frame.pipeScan;
  if (cached && source.length <= cached.checkedLength) {
    if (cached.tailLength === 0) return -1;
    if (source.length >= cached.tailLength) return source.length - cached.tailLength;
  }
  const index = source.indexOf("|");
  frame.pipeScan = {
    checkedLength: source.length,
    tailLength: index < 0 ? 0 : source.length - index,
  };
  return index;
}

/** Preserve host block-syntax boundaries; 4-space indented headers are still decided by the core separator rules. */
function startsHostBlock(value: string, lexer: TokenizerThis["lexer"], continued = false): boolean {
  const rules = lexer.options.tokenizer!.rules.block;
  const line = value + "\n";
  return (
    // Tabs on explicit multiline continuations belong to block cells; other leading tabs yield to host code blocks.
    (!continued && /^ *\t/.test(value)) ||
    rules.fences.test(line) ||
    rules.heading.test(line) ||
    rules.hr.test(line) ||
    rules.blockquote.test(line) ||
    rules.list.test(line) ||
    rules.html.test(line) ||
    rules.def.test(line)
  );
}

/** Scan candidate lines forward at most once instead of retrying every line of failed pipe text as a new table. */
function nextTableStart(
  TableScanner: ScannerCtor,
  source: string,
  options: Options,
  lexer: TokenizerThis["lexer"],
  from = 0,
): number | undefined {
  // Marked passes the source suffix after dropping the first character, so the first line is not a full physical line.
  let offset = source.indexOf("\n");
  if (offset < 0) return;
  offset = Math.max(offset + 1, from);
  let scanner: ScannerInstance | undefined;
  let hasLines = false;
  let start = offset;
  let previousContinued = false;
  try {
    while (offset < source.length) {
      const newline = source.indexOf("\n", offset);
      const end = newline < 0 ? source.length : newline;
      if (!hasLines && !lineCanStartTable(source, offset, end)) {
        if (newline < 0) break;
        offset = newline + 1;
        continue;
      }
      const value = source.slice(offset, end);
      const continued = !!options.multiline && (previousContinued || value.endsWith("\\"));
      const hostBlock =
        !(hasLines && scanner?.committed) && startsHostBlock(value, lexer, continued);
      if (hostBlock) {
        if (hasLines) {
          scanner!.reset();
          hasLines = false;
        }
        previousContinued = false;
      } else {
        if (hasLines && !scanner!.push(value, offset)) {
          scanner!.reset();
          hasLines = false;
        }
        if (!hasLines && lineCanStartTable(source, offset, end)) {
          // Reuse one native scanner across rejected candidate lines via reset() instead of reallocating native state.
          scanner ||= new TableScanner(options);
          start = offset;
          hasLines = scanner.push(value, offset);
        }
        previousContinued = hasLines && !!options.multiline && value.endsWith("\\");
        if (hasLines && scanner!.accepted) return start;
      }
      if (newline < 0) break;
      offset = newline + 1;
    }
  } finally {
    scanner?.dispose();
  }
}

/** Block cells share document reference definitions; restore the outer lexer state after nested lexing. */
function blockContents(value: string, lexer: TokenizerThis["lexer"]): Token[] {
  const previous = { ...lexer.state };
  try {
    lexer.state.top = true;
    return lexer.blockTokens(value, []);
  } finally {
    Object.assign(lexer.state, previous);
  }
}

/** Create the shared Marked extension implementation for the default runtime and workerd entry points. */
export function createMarkedPlugin(
  TableScanner: ScannerCtor,
): (options?: Options) => MarkedExtension {
  return function markedMultimdTable(options: Options = {}): MarkedExtension {
    const settings = { ...options };
    const scopes = new WeakMap<TokenizerThis["lexer"], { frame: LexingFrame }>();

    /**
     * Failed scans belong to a single blockTokens call rather than a tokens array reused across blockquote segments.
     * The outer call is already active on first entry; subsequent calls transparently preserve the host method, this, and all arguments.
     */
    function lexingFrame(lexer: TokenizerThis["lexer"]): LexingFrame {
      let scope = scopes.get(lexer);
      if (!scope) {
        scope = { frame: { failedHeaders: new WeakMap() } };
        scopes.set(lexer, scope);
        const currentScope = scope;
        // oxlint-disable-next-line typescript/unbound-method -- Save the original method; the wrapper forwards the active lexer via Reflect.apply.
        const blockTokens = lexer.blockTokens;
        lexer.blockTokens = function (
          this: TokenizerThis["lexer"],
          ...args: Parameters<typeof blockTokens>
        ) {
          const previous = currentScope.frame;
          currentScope.frame = { failedHeaders: new WeakMap() };
          try {
            return Reflect.apply(blockTokens, this, args);
          } finally {
            currentScope.frame = previous;
          }
        } as typeof blockTokens;
      }
      return scope.frame;
    }
    return {
      extensions: [
        {
          name: "multimdTable",
          level: "block",
          childTokens: ["cellTokens", "captionTokens"],
          start(source) {
            const frame = lexingFrame(this.lexer);
            // Plain paragraphs may lack even a single candidate header; still reuse the negative scan result across the suffix.
            if (frame.noStartFromLength !== undefined && source.length <= frame.noStartFromLength)
              return;
            if (nextPipeIndex(frame, source) < 0) {
              frame.noStartFromLength = Math.max(frame.noStartFromLength ?? 0, source.length);
              return;
            }
            const hint = frame.startHint;
            const active = hint?.length === source.length ? hint : undefined;
            if (active?.failed.nextStartLength !== undefined)
              return active.failed.nextStartLength === null
                ? undefined
                : source.length - active.failed.nextStartLength;
            const start = nextTableStart(TableScanner, source, settings, this.lexer, active?.from);
            if (start === undefined)
              frame.noStartFromLength = Math.max(frame.noStartFromLength ?? 0, source.length);
            // Scan past a failed run at most once so per-line text tokens in lists can reuse the result.
            if (active)
              active.failed.nextStartLength = start === undefined ? null : source.length - start;
            return start;
          },
          tokenizer(source, tokens): MarkedMultimdTableToken | undefined {
            const frame = lexingFrame(this.lexer);
            delete frame.startHint;
            const firstPipe = nextPipeIndex(frame, source);
            if (firstPipe < 0) {
              frame.noStartFromLength = Math.max(frame.noStartFromLength ?? 0, source.length);
              return;
            }
            const failed = frame.failedHeaders.get(tokens);
            if (failed?.lengths.has(source.length)) {
              frame.startHint = {
                length: source.length - 1,
                from: Math.max(0, source.length - failed.endLength - 1),
                failed,
              };
              return;
            }
            frame.failedHeaders.delete(tokens);
            const firstNewline = source.indexOf("\n");
            const firstEnd = firstNewline < 0 ? source.length : firstNewline;
            if (firstPipe >= firstEnd && !lineCanStartTable(source, 0, firstEnd)) return;
            const scanner = new TableScanner(settings);
            let offset = 0;
            let scannedEnd = 0;
            let previousContinued = false;
            const failedLengths: number[] = [];
            let model: Table | null;
            try {
              while (offset < source.length) {
                const newline = source.indexOf("\n", offset);
                const end = newline < 0 ? source.length : newline;
                const value = source.slice(offset, end);
                const continued =
                  !!settings.multiline && (previousContinued || value.endsWith("\\"));
                if (!scanner.committed && startsHostBlock(value, this.lexer, continued)) break;
                if (!scanner.push(value, offset)) break;
                previousContinued = !!settings.multiline && value.endsWith("\\");
                if (!scanner.committed) {
                  failedLengths.push(source.length - offset);
                  // Built-in text does not consume the trailing newline, so the following space callback stays inside the same rejected run.
                  if (newline >= 0) failedLengths.push(source.length - end);
                }
                scannedEnd = newline < 0 ? end : end + 1;
                if (scanner.finished) break;
                if (newline < 0) break;
                offset = newline + 1;
              }
              model = scanner.finish();
            } finally {
              scanner.dispose();
            }
            if (!model) {
              if (!scanner.committed && failedLengths.length) {
                const failed: FailedHeaders = {
                  lengths: new Set(failedLengths),
                  endLength: source.length - scannedEnd,
                };
                frame.failedHeaders.set(tokens, failed);
                frame.startHint = {
                  length: source.length - 1,
                  from: scannedEnd - 1,
                  failed,
                };
              }
              return;
            }
            const cellTokens = model.sections.flatMap((section) =>
              section.rows.flatMap((row) =>
                row.cells.map((cell) =>
                  cell.block
                    ? blockContents(cell.value, this.lexer)
                    : this.lexer.inline(cell.value),
                ),
              ),
            );
            const captionTokens = model.caption ? this.lexer.inline(model.caption.value) : [];
            return {
              type: "multimdTable",
              raw: source.slice(0, model.range.end),
              model,
              cellTokens,
              captionTokens,
            };
          },
          renderer(generic) {
            const token = generic as MarkedMultimdTableToken;
            let html = "<table>\n";
            const caption = token.model.caption;
            if (caption) {
              const id = caption.id === null ? "" : ` id="${caption.id}"`;
              const side = caption.side === "bottom" ? ' style="caption-side: bottom"' : "";
              html += `<caption${id}${side}>${this.parser.parseInline(token.captionTokens)}</caption>\n`;
            }
            let index = 0;
            for (const section of token.model.sections) {
              const sectionTag = section.kind === "head" ? "thead" : "tbody";
              const cellTag = section.kind === "head" ? "th" : "td";
              html += `<${sectionTag}>\n`;
              for (const row of section.rows) {
                html += "<tr>\n";
                for (const cell of row.cells) {
                  const children = token.cellTokens[index++]!;
                  const contents = cell.block
                    ? this.parser.parse(children)
                    : this.parser.parseInline(children);
                  const attrs =
                    (cell.align ? ` style="text-align:${cell.align}"` : "") +
                    (cell.wrap ? ' class="extend"' : "") +
                    (cell.colspan > 1 ? ` colspan="${cell.colspan}"` : "") +
                    (cell.rowspan > 1 ? ` rowspan="${cell.rowspan}"` : "");
                  html += `<${cellTag}${attrs}>${contents}</${cellTag}>\n`;
                }
                html += "</tr>\n";
              }
              html += `</${sectionTag}>\n`;
            }
            return html + "</table>\n";
          },
        },
      ],
    };
  };
}
