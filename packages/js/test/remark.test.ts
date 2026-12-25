import { expect, test } from "vite-plus/test";
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import remarkBreaks from "remark-breaks";
import remarkRehype from "remark-rehype";
import rehypeRaw from "rehype-raw";
import rehypeSanitize from "rehype-sanitize";
import rehypeStringify from "rehype-stringify";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";
import remarkMultimdTable from "../src/remark.js";
import { TableScanner, type Options } from "../src/core.js";
import {
  astNodes,
  normalizeHtml,
  registerAdapterCases,
  registerHostParityCases,
} from "./helpers.js";

const baseProcessor = () =>
  unified().use(remarkParse).use(remarkGfm).use(remarkRehype).use(rehypeStringify);

const make = (options: Options = {}) =>
  unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(remarkMultimdTable, { ...options })
    .use(remarkRehype)
    .use(rehypeStringify);

const multilineProcessor = () => make({ multiline: true });

const mathParser = () =>
  unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(remarkMath)
    .use(remarkMultimdTable, { rowspan: true, multiline: true });

const render = (source: string, options?: Options) => String(make(options).processSync(source));

registerAdapterCases("remark", render);
registerHostParityCases("remark", {
  render,
  baseline: (source) => String(baseProcessor().processSync(source)),
  makeReusable: (options) => {
    const p = make(options);
    return (source) => String(p.processSync(source));
  },
});

test("zero-column separators integrate with GFM without changing fallback", () => {
  expect(render("A|B\n|\nx|y")).toBe(
    "<table><thead><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td>x</td><td>y</td></tr></tbody></table>",
  );
  for (const source of ["A|B\n---|---\nx|y", "A|B\n \t-| -\nx|y", "plain\n|\ntext"])
    expect(normalizeHtml(render(source))).toEqual(
      normalizeHtml(String(baseProcessor().processSync(source))),
    );
});

test("blockquote tables, ReactMarkdown and mdast source positions", () => {
  const quoted = "before\n\n> A|B\n> -|-\n> ~~old~~|[link][x]\n\nafter\n\n[x]: https://example.com";
  expect(normalizeHtml(render(quoted))).toEqual(
    normalizeHtml(
      "<p>before</p><blockquote><table><thead><tr><th>A</th><th>B</th></tr></thead>" +
        '<tbody><tr><td><del>old</del></td><td><a href="https://example.com">link</a></td></tr></tbody>' +
        "</table></blockquote><p>after</p>",
    ),
  );

  const reactHtml = renderToStaticMarkup(
    React.createElement(ReactMarkdown, {
      remarkPlugins: [remarkGfm, [remarkMultimdTable, { rowspan: true }]],
      children: "A|B\n-|-\nx||\n^^||",
    }),
  );
  expect(reactHtml).toContain('colSpan="2"');
  expect(reactHtml).toContain('rowSpan="2"');
  expect(reactHtml).not.toContain("^^");

  const positioned =
    "> A|B\r\n> -|-\r\n> 中文😀|**粗体**\r\n\r\nC|D\r\n-|-\r\nfirst|one|\\\r\nsecond|two|";
  const tree = unified()
    .use(remarkParse)
    .use(remarkMultimdTable, { multiline: true })
    .parse(positioned);
  for (const node of astNodes(tree as any, "text")) {
    if (["中文😀", "粗体", "first\nsecond", "one\ntwo"].includes(node.value)) {
      expect(node.position.start.offset).toBeGreaterThanOrEqual(0);
      if (!node.value.includes("\n"))
        expect(positioned.slice(node.position.start.offset, node.position.end.offset)).toBe(
          node.value,
        );
    }
  }
});

test("long invalid pipe paragraphs and caller option immutability", () => {
  const invalid = Array.from({ length: 2000 }, (_, i) => `row ${i}|value ${i}`).join("\n");
  const html = render(invalid);
  expect(html.startsWith("<p>row 0|value 0")).toBe(true);
  expect(html).not.toContain("<table>");
  expect(html).toContain("row 1999|value 1999");

  const options = { rowspan: false };
  const frozen = unified()
    .use(remarkParse)
    .use(remarkMultimdTable, options)
    .use(remarkRehype)
    .use(rehypeStringify)
    .freeze();
  options.rowspan = true;
  expect(String(frozen.processSync("A|B\n-|-\nx|y\n^^|z"))).toContain("<td>^^</td>");
});

test("references scale across many inline and multiline block cells", () => {
  const source = [
    "A|B",
    "-|-",
    ...Array.from({ length: 40 }, (_, i) => `|[label][r${i}]|[missing]|`),
    "- [first][r0]|~~old~~|\\",
    "- [last][r39]|[label][r20]",
    "",
    ...Array.from({ length: 40 }, (_, i) => `[r${i}]: /target/${i}`),
  ].join("\n");
  const html = String(multilineProcessor().processSync(source));
  for (let i = 0; i < 40; i++) expect(html).toContain(`<a href="/target/${i}">label</a>`);
  expect(html.match(/\[missing\]/g)).toHaveLength(40);
  expect(html).toContain('<li><a href="/target/0">first</a></li>');
  expect(html).toContain('<li><a href="/target/39">last</a></li>');
  expect(html).toContain("<del>old</del>");
});

test("GFM footnotes work before/after tables, in inline/block cells and across containers", () => {
  const p = multilineProcessor();
  for (const before of [true, false]) {
    for (const block of [true, false]) {
      const definitions = "[^n]: Note\n\n[target]: /safe";
      const table = block
        ? "A|B\n-|-\n- foot[^n]|[target]|\\\n- again[^n]|next"
        : "A|B\n-|-\nfoot[^n]|[target]";
      const source = before ? definitions + "\n\n" + table : table + "\n\n" + definitions;
      const tree = p.parse(source) as any;
      expect(astNodes(tree, "footnoteDefinition")).toHaveLength(1);
      const calls = astNodes(tree, "footnoteReference");
      expect(calls).toHaveLength(block ? 2 : 1);
      for (const call of calls) {
        expect(call.identifier).toBe("n");
        expect(source.slice(call.position.start.offset, call.position.end.offset)).toBe("[^n]");
      }
      expect(astNodes(tree, "definition").map((n) => n.identifier)).toEqual(["target"]);
      const html = String(p.processSync(source));
      expect(html).toContain('href="/safe"');
      expect(html).toContain("data-footnote-ref");
      expect(html).toContain("data-footnotes");
      expect(html).not.toContain('href="Note"');
    }
  }

  // Footnotes are shared across tables without leaking across runs; non-table GFM footnotes keep native behavior.
  const sharedTable = "A|B\n-|-\nx[^n]|[target]";
  const shared =
    sharedTable + "\n\nbetween\n\n" + sharedTable + "\n\n[^n]: Note\n\n[target]: /safe";
  const sharedTree = p.parse(shared) as any;
  expect(astNodes(sharedTree, "multimdTable")).toHaveLength(2);
  expect(astNodes(sharedTree, "footnoteReference")).toHaveLength(2);
  expect(astNodes(sharedTree, "footnoteDefinition")).toHaveLength(1);
  const isolated = p.parse(sharedTable) as any;
  expect(astNodes(isolated, "footnoteReference")).toHaveLength(0);
  expect(astNodes(isolated, "linkReference")).toHaveLength(0);
  expect(astNodes(p.parse(shared) as any, "footnoteReference")).toHaveLength(2);

  const nonTable = "before[^n] and [target]\n\n[^n]: A **note**\n\n[target]: /safe";
  expect(String(p.processSync(nonTable))).toBe(String(baseProcessor().processSync(nonTable)));

  for (const eol of ["\n", "\r\n", "\r"]) {
    for (const container of ["plain", "quote", "list"] as const) {
      const lines = ["A|B", "-|-", "foot[^n]|[target]", "[^n]: Note", "", "[target]: /safe"];
      const source = lines
        .map((line, i) =>
          container === "quote"
            ? "> " + line
            : container === "list"
              ? (i ? "  " : "- ") + line
              : line,
        )
        .join(eol);
      const tree = p.parse(source) as any;
      expect(astNodes(tree, "footnoteDefinition")).toHaveLength(1);
      const calls = astNodes(tree, "footnoteReference");
      expect(calls).toHaveLength(1);
      expect(source.slice(calls[0].position.start.offset, calls[0].position.end.offset)).toBe(
        "[^n]",
      );
      expect(astNodes(tree, "definition").map((n) => n.identifier)).toEqual(["target"]);
    }
  }
});

test("container boundaries, escaped lookahead, quotes and EOF keep exact mdast structure", () => {
  const p = multilineProcessor();
  const afterBlank = String(p.processSync("A|B\n-|-\nx|y\n\n- item\n\n> quote"));
  expect(afterBlank).toContain("<ul>");
  expect(afterBlank).toContain("<li>item</li>");
  expect(afterBlank).toContain("<blockquote>");

  for (const quote of [false, true]) {
    const lines = ["A|B", "-|-", "x|y", "", "- literal|x", "> literal|y"];
    const source = lines.map((line) => (quote ? "> " + line : line)).join("\r\n");
    const tree = p.parse(source) as any;
    expect(astNodes(tree, "multimdTable")).toHaveLength(1);
    expect(astNodes(tree, "multimdSection").filter((n) => n.data.hName === "tbody")).toHaveLength(
      2,
    );
    expect(astNodes(tree, "list")).toHaveLength(0);
    expect(astNodes(tree, "blockquote")).toHaveLength(quote ? 1 : 0);
    const texts = astNodes(tree, "text");
    for (const value of ["- literal", "> literal"]) {
      const text = texts.find((n) => n.value === value);
      expect(text).toBeDefined();
      expect(source.slice(text.position.start.offset, text.position.end.offset)).toBe(value);
    }
  }

  const escaped = p.parse("A|B\n-|-\nx|y\n- escaped \\|\n\n> code `|`") as any;
  expect(astNodes(escaped, "multimdRow")).toHaveLength(2);
  expect(astNodes(escaped, "list")).toHaveLength(1);
  expect(astNodes(escaped, "blockquote")).toHaveLength(1);

  const quoteEnd = p.parse("> A|B\n> -|-\n> x[^n]|y\n[^n]: Note") as any;
  expect(astNodes(quoteEnd, "footnoteReference")).toHaveLength(1);
  expect(quoteEnd.children.map((n: any) => n.type)).toEqual(["blockquote", "footnoteDefinition"]);
  expect(astNodes(quoteEnd.children[0], "multimdTable")).toHaveLength(1);

  for (const eol of ["\n", "\r\n", "\r"]) {
    for (const ending of ["", eol, eol + eol]) {
      const source = ["A|B", "-|-", "x| ", "", "y|z"].join(eol) + ending;
      const tree = p.parse(source) as any;
      const tables = astNodes(tree, "multimdTable");
      expect(tables).toHaveLength(1);
      expect(tables[0].model.sections).toHaveLength(3);
      expect(astNodes(tree, "text").map((n) => n.value)).toEqual(["A", "B", "x", "y", "z"]);
      for (const cell of astNodes(tree, "multimdCell")) {
        expect(cell.position.start.offset).toBeGreaterThanOrEqual(0);
        expect(cell.position.end.offset).toBeLessThanOrEqual(source.length);
      }
    }
  }
});

test("duplicate, nested and namespaced cell definitions preserve source precedence", () => {
  const p = multilineProcessor();
  const table = "A|B\n-|-\n[r]: /cell|[r]|\\\ntext|two|";
  for (const outerFirst of [true, false]) {
    const source =
      (outerFirst ? "[r]: /outer\n\n" + table : table + "\n\n[r]: /outer") + "\n\nOutside [r]";
    const preferred = outerFirst ? "outer" : "cell";
    expect(
      String(p.processSync(source)).match(new RegExp(`href="/${preferred}"`, "g")),
    ).toHaveLength(2);
  }

  const sibling = String(
    p.processSync("A|B\n-|-\n[r]: /first|[r]: /second|\\\n[r]|[r]|\n\nOutside [r]"),
  );
  expect(sibling.match(/href="\/first"/g)).toHaveLength(3);
  expect(sibling).not.toContain('href="/second"');

  // The host interprets block content in cell order, so left-cell definitions take precedence over right-cell ones regardless of physical line order.
  expect(
    String(p.processSync("A|B\n-|-\n |[r]: /first|\\\n[r]: /second|text|\n\nOutside [r]")),
  ).toContain('<p>Outside <a href="/second">r</a></p>');

  const namespaced =
    "A|B\n-|-\n[r]: /safe|[r] [^r]|\\\n[^r]: Note|more|\\\ntail|end|\n\nOutside [r] [^r]";
  const nsTree = p.parse(namespaced) as any;
  expect(astNodes(nsTree, "definition")).toHaveLength(1);
  expect(astNodes(nsTree, "footnoteDefinition")).toHaveLength(1);
  expect(astNodes(nsTree, "linkReference")).toHaveLength(2);
  expect(astNodes(nsTree, "footnoteReference")).toHaveLength(2);
  const nsHtml = String(p.processSync(namespaced));
  expect(nsHtml.match(/href="\/safe"/g)).toHaveLength(2);
  expect(nsHtml).toContain("data-footnotes");
  expect(astNodes(p.parse("Outside [r] [^r]") as any, "linkReference")).toHaveLength(0);
  expect(astNodes(p.parse("Outside [r] [^r]") as any, "footnoteReference")).toHaveLength(0);
});

test("only new cell definitions trigger a second parse, overrides and exceptions stay clean", () => {
  const parsed = multilineProcessor().parse("A|B\n-|-\nx[^n]|y\n[^n]: Note");
  const overridden = multilineProcessor().use(function () {
    this.parser = () => parsed;
  });
  expect(overridden.parse("worker result")).toBe(parsed);
  expect(String(overridden.processSync("worker result"))).toContain("data-footnote-ref");

  let calls = 0;
  let failAt = 0;
  const p = unified()
    .use(remarkParse)
    .use(function () {
      const parse = this.parser!;
      this.parser = (source, file) => {
        calls++;
        if (calls === failAt) throw new Error("host parser failure");
        return parse(source, file);
      };
    })
    .use(remarkGfm)
    .use(remarkMultimdTable, { multiline: true });
  p.parse("A|B\n-|-\nx|y");
  expect(calls).toBe(1);
  const source = "A|B\n-|-\n[r]: /safe|[r]|\\\ntext|two|";
  p.parse(source);
  expect(calls).toBe(3);
  failAt = calls + 2;
  expect(() => p.parse(source)).toThrow("host parser failure");
  expect(calls).toBe(5);
  expect(astNodes(p.parse("Outside [r]") as any, "linkReference")).toHaveLength(0);
  expect(calls).toBe(6);
  expect(astNodes(p.parse(source) as any, "linkReference")).toHaveLength(1);
  expect(calls).toBe(8);
  p.parse("[r]: /outer\n\n" + source);
  expect(calls).toBe(9);
});

test("host math, breaks, sanitize and worker-cloned trees survive extended tables", () => {
  const mathSource =
    "| Math | Note |\n| --- | --- |\n| $x^2$ | ~~old~~ www.example.com |\n| ^^ | - first |\\\n| | - $y$ |";
  const tree = mathParser().parse(mathSource) as any;
  expect(astNodes(tree, "inlineMath")).toHaveLength(2);
  expect(astNodes(tree, "delete")).toHaveLength(1);
  expect(astNodes(tree, "link")).toHaveLength(1);
  expect(astNodes(tree, "list")).toHaveLength(1);
  expect(tree.children[0]?.type).toBe("multimdTable");

  const clonedSource = "before\nafter\n\nA|B\n-|-\n**one**||\n^^|two\n\n$z$";
  const withBreaks = mathParser().use(remarkBreaks).use(remarkRehype).use(rehypeStringify);
  const fromWorker = String(
    withBreaks.stringify(withBreaks.runSync(structuredClone(withBreaks.parse(clonedSource)))),
  );
  expect(fromWorker).toBe(String(withBreaks.processSync(clonedSource)));
  expect(fromWorker).toContain("<br>");
  expect(fromWorker).toContain('colspan="2"');
  expect(fromWorker).toContain('rowspan="2"');
  expect(fromWorker).toContain("math-inline");

  const unsafe =
    "A|B\n-|-\n<b onclick=alert(1)>safe</b>|<img src=javascript:alert(1) onerror=alert(1)>\n<script>alert(1)</script>|[bad](javascript:alert(1))";
  const sanitized = String(
    mathParser()
      .use(remarkRehype, { allowDangerousHtml: true })
      .use(rehypeRaw)
      .use(rehypeSanitize)
      .use(rehypeStringify)
      .processSync(unsafe),
  );
  expect(sanitized).toContain("<b>safe</b>");
  expect(sanitized).toContain("<table>");
  expect(sanitized).not.toMatch(/onclick|onerror|javascript:|<script/);

  const defSource =
    "A|B\n-|-\n[r]: /safe|[r] [^n]|\\\n[^n]: Note|$x$|\\\nend|two|\n\nOutside [r] [^n]";
  const defProc = mathParser().use(remarkRehype).use(rehypeStringify);
  const clonedDef = String(
    defProc.stringify(defProc.runSync(structuredClone(defProc.parse(defSource)))),
  );
  expect(clonedDef).toBe(String(defProc.processSync(defSource)));
  expect(clonedDef.match(/href="\/safe"/g)).toHaveLength(2);
  expect(clonedDef).toContain("data-footnotes");
  expect(clonedDef).toContain("math-inline");
});

test("parseCells: false keeps table models and positions while skipping cell hydration", () => {
  const source = [
    "# Report",
    "",
    "[**Totals**]",
    "| A | B |",
    "| - | - |",
    "| **one** ||",
    "| ^^ | [r]: /cell |\\",
    "| | tail |",
    "",
    "between",
    "",
    "> | C | D |",
    "> | - | - |",
    "> | x | y |",
    "",
    "Outside [r]",
  ].join("\n");
  let parseCalls = 0;
  const p = unified()
    .use(remarkParse)
    .use(function () {
      const parse = this.parser!;
      this.parser = (value, file) => {
        parseCalls++;
        return parse(value, file);
      };
    })
    .use(remarkGfm)
    .use(remarkMultimdTable, { rowspan: true, multiline: true, parseCells: false });
  const tree = p.parse(source) as any;
  expect(parseCalls).toBe(1);
  const tables = astNodes(tree, "multimdTable");
  expect(tables).toHaveLength(2);
  for (const table of tables) {
    expect(table.children).toEqual([]);
    expect(table.model).toBeDefined();
    expect(table.position.start.offset).toBe(table.model.range.start);
    expect(table.position.end.offset).toBeGreaterThanOrEqual(table.model.range.end);
  }
  expect(source.slice(tables[0].model.range.start, tables[0].model.range.end)).toBe(
    "[**Totals**]\n| A | B |\n| - | - |\n| **one** ||\n| ^^ | [r]: /cell |\\\n| | tail |",
  );
  expect(tables[0].model.caption.value).toBe("**Totals**");
  expect(tables[0].model.sections[1].rows[0].cells[0]).toMatchObject({
    colspan: 2,
    rowspan: 2,
    value: "**one**",
  });
  expect(astNodes(tree, "heading")).toHaveLength(1);
  expect(astNodes(tree, "blockquote")).toHaveLength(1);
  expect(astNodes(tree, "linkReference")).toHaveLength(0);
});

test("accept filter delegates rejected tables to native GFM in one pass and cleans up on throw", () => {
  const seen: { raw: string; accepted: boolean }[] = [];
  const isExtended = (table: any, raw: string) => {
    const ok =
      Boolean(table.caption) ||
      table.sections.some((section: any) =>
        section.rows.some((row: any) =>
          row.cells.some((cell: any) => cell.colspan > 1 || cell.rowspan > 1 || cell.block),
        ),
      ) ||
      /(?:^|\n)[\t >]*\|?\s*:?=+:?\+?\s*(?:\||$)/u.test(raw);
    seen.push({ raw, accepted: ok });
    return ok;
  };
  const source = [
    "| Plain | Value |",
    "| --- | --- |",
    "| a | b |",
    "",
    "between 1",
    "",
    "  Indented | GFM",
    "  --- | ---",
    "  c | d",
    "",
    "between 2",
    "",
    "| Merged ||",
    "| --- | --- |",
    "| wide ||",
    "",
    "between 3",
    "",
    "| Eq | Header |",
    "| === | === |",
    "| 1 | 2 |",
  ].join("\n");
  const p = unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(remarkMultimdTable, { rowspan: true, accept: isExtended })
    .use(remarkRehype)
    .use(rehypeStringify);
  const tree = p.parse(source) as any;
  // Filter each candidate table once; even with leading indentation it must not re-fire across flowInitial -> flow.
  expect(seen).toHaveLength(4);
  expect(seen.map((entry) => entry.accepted)).toEqual([false, false, true, true]);
  expect(astNodes(tree, "table")).toHaveLength(2);
  expect(astNodes(tree, "multimdTable")).toHaveLength(2);
  const html = String(p.processSync(source));
  expect(html.match(/<table>/g)).toHaveLength(4);
  expect(html).toContain('colspan="2"');

  const failing = unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(remarkMultimdTable, {
      accept() {
        throw new Error("reject budget");
      },
    });
  expect(() => failing.parse("A|B\n-|-\nx|y")).toThrow("reject budget");
});

test("prose without pipes skips scanner allocation and captions with Unicode whitespace still parse", () => {
  // oxlint-disable-next-line typescript/unbound-method -- Spy prototype method temporarily and restore in finally.
  const push = TableScanner.prototype.push;
  let calls = 0;
  TableScanner.prototype.push = function (value, offset) {
    calls++;
    return push.call(this, value, offset);
  };
  try {
    const prose =
      "# Title\n\nFirst paragraph with [link](https://example.com).\n\n- item 1\n- item 2\n";
    expect(render(prose)).toBe(String(baseProcessor().processSync(prose)));
    expect(calls).toBe(0);
  } finally {
    TableScanner.prototype.push = push;
  }
  const unicodeCaption = "\u00a0[Cap]\nA|B\n-|-\nx|y";
  expect(render(unicodeCaption)).toContain('<caption id="cap">Cap</caption>');
});
