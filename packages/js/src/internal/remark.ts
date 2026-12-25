import { fromMarkdown } from "mdast-util-from-markdown";
import type {
  Extension as MdastExtension,
  Options as FromMarkdownOptions,
} from "mdast-util-from-markdown";
import type {
  Construct,
  Extension,
  Point,
  ParseContext,
  State,
  Token,
  Tokenizer,
} from "micromark-util-types";
import type { Root, RootContent } from "mdast";
import type { Point as UnistPoint, Position } from "unist";
import type { Plugin } from "unified";
import type {
  Options,
  Table,
  Range,
  TableScanner as ScannerInstance,
  cellBounds,
} from "../core.js";
import type { MultimdNode, RemarkOptions } from "../remark.js";

type RemarkCore = {
  cellBounds: typeof cellBounds;
  TableScanner: typeof import("../core.js").TableScanner;
};

interface TableToken extends Token {
  table?: Table;
  lineStarts?: Point[];
}
interface PendingTableNode extends MultimdNode {
  sourceLineStarts?: Point[];
}

const isEol = (code: number | null) => code === -3 || code === -4 || code === -5;
const isFencedOpener = (value: string) => /^ {0,3}(?:`{3,}[^`]*|~{3,}.*)$/.test(value);

/** Return whether the physical line starting at `start` contains `|` or `[` without scanning past the line ending. */
function lineCanStartTable(source: string, start: number): boolean {
  for (let i = start; i < source.length; i++) {
    const code = source.charCodeAt(i);
    if (code === 10 || code === 13) return false;
    if (code === 124 || code === 91) return true;
  }
  return false;
}

/** Native flow extension: consume only lines accepted by the core scanner and yield back to the host parser on failure. */
function multimdSyntax(
  core: RemarkCore,
  options: Options,
  acceptTable: ((table: Table, source: string) => boolean) | undefined,
  getSource: () => string | undefined,
  getHasPipe: () => boolean,
  initialize: (parser: ParseContext) => void,
  track: (scanner: ScannerInstance) => () => void,
): Extension {
  const failedHeaders = new WeakMap<object, Set<number>>();
  const tokenize: Tokenizer = function (effects, ok, nok) {
    // oxlint-disable-next-line typescript/no-this-alias -- Nested tokenizers bind their own this; preserve the outer host context.
    const context = this;
    if (!getHasPipe()) return nok;
    const source = getSource();
    const startOffset = context.now().offset;
    // A valid MultiMarkdown table always starts with a line containing '|' or '[' (caption); skip prose lines in O(line) before touching WASM.
    if (source !== undefined && !lineCanStartTable(source, startOffset)) return nok;
    const failed = failedHeaders.get(context.parser) || new Set<number>();
    failedHeaders.set(context.parser, failed);
    if (failed.has(startOffset)) return nok;
    initialize(context.parser);
    const scanner = new core.TableScanner(options);
    const release = track(scanner);
    const lineStarts: Point[] = [];
    let table: TableToken;
    let concrete = false;
    const line: Construct = {
      partial: true,
      tokenize(effects, yes, no) {
        let token: Token;
        return start;
        function start(code: number | null): State | undefined {
          // Blank lines must still reach the scanner for section breaks, but micromark forbids empty tokens.
          if (code === null || isEol(code)) return accept("", context.now(), code);
          token = effects.enter("multimdLine");
          return consume(code);
        }
        function consume(code: number | null): State | undefined {
          if (code === null || isEol(code)) {
            effects.exit("multimdLine");
            return accept(context.sliceSerialize(token), token.start, code);
          }
          effects.consume(code);
          return consume;
        }
        function accept(value: string, point: Point, code: number | null) {
          if (context.parser.lazy[point.line]) return no(code);
          // Yield valid fenced code openers to host codeFenced before commit so `|` in an info string is not treated as a table header.
          if (!scanner.committed && isFencedOpener(value)) return no(code);
          if (!scanner.push(value, point.offset)) return no(code);
          lineStarts.push({ ...point });
          return yes(code);
        }
      },
    };
    const continuation: Construct = {
      partial: true,
      tokenize(effects, yes, no) {
        return (code) => {
          if (!isEol(code)) return no(code);
          effects.enter("lineEnding");
          effects.consume(code);
          effects.exit("lineEnding");
          return effects.attempt(line, yes, no);
        };
      },
    };
    return start;
    function start(code: number | null): State | undefined {
      table = effects.enter("multimdTable") as TableToken;
      return effects.attempt(line, afterLine, fail)(code);
    }
    function afterLine(code: number | null): State | undefined {
      // Document tokenization decides containers before flow sees the next line, so release non-table lines upfront.
      // Use core boundary rules to keep in-table list/blockquote literals; each following physical line is scanned forward once.
      let nextConcrete = scanner.committed;
      if (nextConcrete && source !== undefined) {
        let start = context.now().offset;
        if (source[start] === "\r") start++;
        if (source[start] === "\n") start++;
        let end = start;
        while (end < source.length && source[end] !== "\r" && source[end] !== "\n") end++;
        nextConcrete = end > start && core.cellBounds(source.slice(start, end)).length >= 2;
      }
      if (concrete !== nextConcrete) {
        concrete = nextConcrete;
        context.currentConstruct = { ...construct, concrete };
      }
      if (scanner.finished || code === null) return finish(code);
      return effects.attempt(continuation, afterLine, finish)(code);
    }
    function finish(code: number | null): State | undefined {
      let model: Table | null;
      try {
        model = scanner.finish();
      } finally {
        release();
      }
      if (!model) return fail(code);
      if (acceptTable) {
        const raw = source !== undefined ? source.slice(model.range.start, model.range.end) : "";
        if (!acceptTable(model, raw)) {
          // Cache the first line offset (including after leading indentation) to avoid re-scanning on flowInitial -> flow before yielding to the host.
          if (lineStarts.length) {
            const firstOffset = lineStarts[0]!.offset;
            failed.add(firstOffset);
            if (source !== undefined) {
              let trimmed = firstOffset;
              while (source[trimmed] === " " || source[trimmed] === "\t") trimmed++;
              if (trimmed !== firstOffset) failed.add(trimmed);
            }
          }
          return nok(code);
        }
      }
      table.table = model;
      table.lineStarts = lineStarts;
      effects.exit("multimdTable");
      return ok(code);
    }
    function fail(code: number | null): State | undefined {
      // Cache rejected first-line offsets (including immediate first-line failures) so flowInitial -> flow never rescans the same line.
      if (!scanner.committed) {
        failed.add(startOffset);
        for (const point of lineStarts) failed.add(point.offset);
      }
      release();
      return nok(code);
    }
  };
  const construct: Construct = { name: "multimdTable", tokenize };
  // flowInitial preserves 4-space indented headers; flow allows tables to interrupt paragraphs.
  return {
    flowInitial: { null: construct, 32: construct, [-2]: construct },
    flow: { null: construct },
  };
}

interface References {
  links: string[];
  footnotes: string[];
}
interface ParseState extends References {
  depth: number;
  hasTableDefinitions: boolean;
}

/** Retry only with definition identifiers introduced inside tables; URLs, content, and duplicate precedence stay governed by the native AST. */
function tableReferenceSeeds(tree: Root): References {
  const outer = { links: new Set<string>(), footnotes: new Set<string>() };
  const inner = { links: new Set<string>(), footnotes: new Set<string>() };
  function collect(node: any, inTable: boolean) {
    const scope = inTable ? inner : outer;
    if (node.type === "definition") scope.links.add(node.identifier.toUpperCase());
    if (node.type === "footnoteDefinition") scope.footnotes.add(node.identifier.toUpperCase());
    for (const child of node.children || [])
      collect(child, inTable || node.type === "multimdTable");
  }
  collect(tree, false);
  return {
    links: [...inner.links].filter((identifier) => !outer.links.has(identifier)),
    footnotes: [...inner.footnotes].filter((identifier) => !outer.footnotes.has(identifier)),
  };
}

/** Share host document reference identifiers with sub-parsers; link definitions and GFM footnotes use separate namespaces. */
function initializeReferences(references: References) {
  const initialized = new WeakSet<object>();
  return (parser: ParseContext & { gfmFootnotes?: string[] }) => {
    if (initialized.has(parser)) return;
    initialized.add(parser);
    for (const identifier of references.links) parser.defined.push(identifier);
    if (references.footnotes.length) {
      const footnotes = (parser.gfmFootnotes ||= []);
      for (const identifier of references.footnotes) footnotes.push(identifier);
    }
  };
}

/** Cells are inline syntax containers and must not parse leading '-', '#', etc. as block constructs. */
function inlineSyntax(references: References): Extension {
  const initialize = initializeReferences(references);
  const tokenize: Tokenizer = function (effects, ok) {
    // Batched inline parsing invokes the tokenizer per cell, so inject definitions only once.
    initialize(this.parser);
    return start;
    function start(code: number | null): State | undefined {
      if (code === null) return ok(code);
      effects.enter("multimdInline");
      // The per-line prefix preserves empty cells and prevents outer block constructs like lists from matching first.
      effects.enter("multimdSentinel");
      effects.consume(code);
      effects.exit("multimdSentinel");
      return content;
    }
    function content(code: number | null): State | undefined {
      if (code === null || isEol(code)) {
        effects.exit("multimdInline");
        return ok(code);
      }
      effects.enter("chunkText", { contentType: "text" });
      return consume(code);
    }
    function consume(code: number | null): State | undefined {
      if (code === null || isEol(code)) {
        effects.exit("chunkText");
        effects.exit("multimdInline");
        return ok(code);
      }
      effects.consume(code);
      return consume;
    }
  };
  return {
    // Inline cell contents are single-line; disable containers and tables to avoid spinning TableScanner on every cell in batch parsing.
    disable: { null: ["list", "blockQuote", "multimdTable"] },
    flowInitial: { null: { tokenize }, 32: { tokenize }, [-2]: { tokenize } },
  };
}
function definitionSyntax(references: References): Extension {
  const initialize = initializeReferences(references);
  return {
    flowInitial: {
      null: {
        tokenize(_effects, _ok, nok) {
          // flowInitial may probe the same block repeatedly; guard against duplicating definitions on each line.
          initialize(this.parser);
          return nok;
        },
      },
    },
  };
}

/** Bridge core table models into mdast while parsing cell contents with the host's Markdown extensions. */
function multimdFromMarkdown(
  getExtensions: () => {
    syntax: Extension[];
    mdast: (MdastExtension | MdastExtension[])[];
  },
  withSource: <T>(source: string, parse: () => T) => T,
  state: ParseState,
  parseCells: boolean,
): MdastExtension {
  return {
    enter: {
      multimdTable(token) {
        const typed = token as TableToken;
        const node: PendingTableNode = {
          type: "multimdTable",
          children: [],
          model: typed.table!,
          ...(parseCells ? { sourceLineStarts: typed.lineStarts! } : {}),
          data: { hName: "table" },
        };
        this.enter(node, token);
      },
    },
    exit: {
      multimdTable(token) {
        this.exit(token);
      },
    },
    ...(parseCells
      ? {
          transforms: [
            (tree) => {
              const references: References = {
                links: [...state.links],
                footnotes: [...state.footnotes],
              };
              const tables: PendingTableNode[] = [];
              function collect(node: any) {
                if (node.type === "multimdTable" && node.sourceLineStarts) tables.push(node);
                if (node.type === "definition")
                  references.links.push(node.identifier.toUpperCase());
                if (node.type === "footnoteDefinition")
                  references.footnotes.push(node.identifier.toUpperCase());
                if (
                  state.depth > 1 &&
                  (node.type === "definition" || node.type === "footnoteDefinition")
                )
                  state.hasTableDefinitions = true;
                for (const child of node.children || []) collect(child);
              }
              collect(tree);
              for (const node of tables) {
                hydrate(node, references, getExtensions(), withSource);
              }
            },
          ],
        }
      : {}),
  };
}

function hydrate(
  node: PendingTableNode,
  references: References,
  extensions: {
    syntax: Extension[];
    mdast: (MdastExtension | MdastExtension[])[];
  },
  withSource: <T>(source: string, parse: () => T) => T,
) {
  const model = node.model!,
    lineStarts = node.sourceLineStarts!;
  let lineIndex = 0;
  const point = (offset: number) => {
    if (
      lineStarts[lineIndex]!.offset > offset ||
      (lineIndex + 1 < lineStarts.length && lineStarts[lineIndex + 1]!.offset <= offset)
    ) {
      let lo = 0,
        hi = lineStarts.length;
      while (lo + 1 < hi) {
        const mid = (lo + hi) >>> 1;
        if (lineStarts[mid]!.offset <= offset) lo = mid;
        else hi = mid;
      }
      lineIndex = lo;
    }
    const start = lineStarts[lineIndex]!;
    return {
      line: start.line,
      column: start.column + offset - start.offset,
      offset,
    };
  };
  const position = (range: Range): Position => ({
    start: point(range.start),
    end: point(range.end),
  });
  const remapTree = (child: any, mapPoint: (p: UnistPoint) => UnistPoint) => {
    if (child.position) {
      child.position.start = mapPoint(child.position.start);
      child.position.end = mapPoint(child.position.end);
    }
    for (const next of child.children || []) remapTree(next, mapPoint);
  };
  const pending: {
    value: string;
    segments: Range[];
    children: RootContent[];
  }[] = [];
  let blockOptions: FromMarkdownOptions | undefined;
  function contents(value: string, block: boolean, segments: Range[]) {
    if (!block) {
      const children: RootContent[] = [];
      pending.push({ value, segments, children });
      return children;
    }
    // The reference set is fixed per table; reuse extension options and skip the per-line initializer when empty.
    blockOptions ||= {
      extensions:
        references.links.length || references.footnotes.length
          ? [...extensions.syntax, definitionSyntax(references)]
          : extensions.syntax,
      mdastExtensions: extensions.mdast,
    };
    const parsed = withSource(value, () => fromMarkdown(value, blockOptions));
    // Sub-parsers emit local coordinates; remap per segment back to the source document so multiline cells preserve positions.
    const mapBlock = (p: UnistPoint) => {
      const segment = segments[Math.min(p.line - 1, segments.length - 1)];
      return segment ? point(Math.min(segment.end, segment.start + p.column - 1)) : p;
    };
    for (const child of parsed.children) remapTree(child, mapBlock);
    return parsed.children;
  }
  const children: MultimdNode[] = [];
  if (model.caption) {
    const cap = model.caption;
    children.push({
      type: "multimdCaption",
      position: position(cap.range),
      data: {
        hName: "caption",
        hProperties: {
          ...(cap.id !== null ? { id: cap.id } : {}),
          ...(cap.side === "bottom" ? { style: "caption-side: bottom" } : {}),
        },
      },
      children: contents(cap.value, false, [cap.contentRange]),
    });
  }
  for (const section of model.sections) {
    children.push({
      type: "multimdSection",
      position: position(section.range),
      data: { hName: section.kind === "head" ? "thead" : "tbody" },
      children: section.rows.map((row) => ({
        type: "multimdRow",
        position: position(row.range),
        data: { hName: "tr" },
        children: row.cells.map((cell) => ({
          type: "multimdCell",
          position: position(cell.range),
          data: {
            hName: section.kind === "head" ? "th" : "td",
            hProperties: {
              ...(cell.colspan > 1 ? { colSpan: cell.colspan } : {}),
              ...(cell.rowspan > 1 ? { rowSpan: cell.rowspan } : {}),
              ...(cell.align ? { style: `text-align:${cell.align}` } : {}),
              ...(cell.wrap ? { className: ["extend"] } : {}),
            },
          },
          children: contents(cell.value, cell.block, cell.segments),
        })),
      })),
    });
  }
  node.children = children;
  if (pending.length) {
    const inlineNodes: MdastExtension = {
      enter: {
        multimdInline(token) {
          this.enter({ type: "paragraph", children: [] }, token);
        },
      },
      exit: {
        multimdInline(token) {
          this.exit(token);
        },
      },
    };
    const value = pending.map((item) => "x" + item.value).join("\n");
    const parsed = withSource(value, () =>
      fromMarkdown(value, {
        extensions: [...extensions.syntax, inlineSyntax(references)],
        mdastExtensions: [...extensions.mdast, inlineNodes],
      }),
    );
    parsed.children.forEach((paragraph: any, index) => {
      const item = pending[index]!;
      const segment = item.segments[0]!;
      const mapInline = (p: UnistPoint) =>
        point(Math.min(segment.end, segment.start + p.column - 2));
      for (const child of paragraph.children || []) {
        remapTree(child, mapInline);
        item.children.push(child);
      }
    });
  }
  delete node.sourceLineStarts;
}

/** Create the shared remark plugin implementation for the default runtime and workerd entry points. */
export function createRemarkPlugin(core: RemarkCore): Plugin<[RemarkOptions?], Root> {
  return function remarkMultimdTable(options = {}) {
    const { parseCells = true, accept, ...coreOptions } = options;
    let source: string | undefined;
    let hasPipe = true;
    let scanners = new Set<ScannerInstance>();
    const track = (scanner: ScannerInstance) => {
      const scope = scanners;
      scope.add(scanner);
      return () => {
        scope.delete(scanner);
        scanner.dispose();
      };
    };
    const state: ParseState = {
      links: [],
      footnotes: [],
      depth: 0,
      hasTableDefinitions: false,
    };
    /** Give each synchronous parse an isolated source scope and restore the outer coordinate system after nested cell parses. */
    function withSource<T>(value: string, parse: () => T): T {
      const previous = source;
      const previousHasPipe = hasPipe;
      const previousDepth = state.depth;
      const previousScanners = scanners;
      scanners = new Set();
      source = value;
      hasPipe = value.includes("|");
      state.depth++;
      try {
        return parse();
      } finally {
        for (const scanner of scanners) scanner.dispose();
        scanners = previousScanners;
        source = previous;
        hasPipe = previousHasPipe;
        state.depth = previousDepth;
      }
    }
    const parser = this.parser;
    if (parser)
      this.parser = (value, file) => {
        const previous = { ...state };
        state.links = [];
        state.footnotes = [];
        state.depth = 0;
        state.hasTableDefinitions = false;
        try {
          return withSource(value, () => {
            const tree = parser(value, file) as Root;
            // Common inline tables contain no block definitions; avoid an extra full-tree walk in the common case.
            if (!state.hasTableDefinitions) return tree;
            const discovered = tableReferenceSeeds(tree);
            if (!discovered.links.length && !discovered.footnotes.length) return tree;
            // Block definitions inside cells only appear after initial hydration; re-run at most once
            // so references outside the table and in other cells go through the host inline tokenizer instead of rewriting text nodes.
            state.links = discovered.links;
            state.footnotes = discovered.footnotes;
            return parser(value, file);
          });
        } finally {
          Object.assign(state, previous);
        }
      };
    const data = this.data();
    const syntax = (data.micromarkExtensions ||= []);
    const mdast = (data.fromMarkdownExtensions ||= []);
    syntax.push(
      multimdSyntax(
        core,
        coreOptions,
        accept,
        () => source,
        () => hasPipe,
        initializeReferences(state),
        track,
      ),
    );
    mdast.push(multimdFromMarkdown(() => ({ syntax, mdast }), withSource, state, parseCells));
  };
}
