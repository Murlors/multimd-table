import { expect, test } from "vite-plus/test";
import { Marked, type Token, type Tokens } from "marked";
import markedMultimdTable, { type MarkedMultimdTableToken } from "../src/marked.js";
import { TableScanner, type Options } from "../src/core.js";
import { normalizeHtml, registerAdapterCases, registerHostParityCases } from "./helpers.js";

const render = (source: string, options: Options = {}) =>
  new Marked(markedMultimdTable(options)).parse(source, { async: false });

function countScan(source: string, options: Options = {}) {
  // oxlint-disable-next-line typescript/unbound-method -- Save prototype method; probe invokes it via call to preserve scanner context.
  const push = TableScanner.prototype.push;
  let calls = 0;
  TableScanner.prototype.push = function (value, offset) {
    calls++;
    return push.call(this, value, offset);
  };
  try {
    return { html: render(source, options), calls };
  } finally {
    TableScanner.prototype.push = push;
  }
}

registerAdapterCases("Marked", render);
registerHostParityCases("Marked", {
  render,
  baseline: (source) => new Marked().parse(source, { async: false }),
  makeReusable: (options) => {
    const marked = new Marked(markedMultimdTable(options));
    return (source) => marked.parse(source, { async: false });
  },
});

test("Marked exposes merged cells as a custom block token with native children", () => {
  const marked = new Marked(markedMultimdTable({ rowspan: true }));
  const tokens = marked.lexer("[**Caption**]\nA|B\n-|-\n[link](/safe)||\n^^||");
  const table = tokens[0] as MarkedMultimdTableToken;
  expect(table.type).toBe("multimdTable");
  expect(table.model.sections[1]!.rows[0]!.cells[0]).toMatchObject({ colspan: 2, rowspan: 2 });
  expect(table.cellTokens[2]![0]!.type).toBe("link");
  expect(table.captionTokens[0]!.type).toBe("strong");
  const visited: string[] = [];
  void marked.walkTokens(tokens, (token) => {
    visited.push(token.type);
  });
  expect(visited.filter((type) => type === "link")).toHaveLength(1);
  expect(visited.filter((type) => type === "strong")).toHaveLength(1);
});

test("Marked custom inline/block extensions, renderers and sync/async walkTokens", async () => {
  const inlineMarked = new Marked(markedMultimdTable({ multiline: true }), {
    extensions: [
      {
        name: "mention",
        level: "inline",
        start(source) {
          return source.indexOf("@");
        },
        tokenizer(source) {
          const match = /^@([a-z]+)/.exec(source);
          if (match) return { type: "mention", raw: match[0], text: match[1] };
        },
        renderer(token) {
          return `<mark>${token.text}</mark>`;
        },
      },
    ],
    renderer: {
      strong({ tokens }) {
        return `<b>${this.parser.parseInline(tokens)}</b>`;
      },
      paragraph({ tokens }) {
        return `<p class="host">${this.parser.parseInline(tokens)}</p>\n`;
      },
    },
  });
  const inlineHtml = inlineMarked.parse(
    "[@caption]\nA|B\n-|-\n@inline|**strong**\n- @block|one|\\\n- two|next|",
    { async: false },
  );
  expect(inlineHtml).toContain('<caption id="caption"><mark>caption</mark></caption>');
  expect(inlineHtml).toContain("<td><mark>inline</mark></td>");
  expect(inlineHtml).toContain("<td><b>strong</b></td>");
  expect(inlineHtml).toContain("<li><mark>block</mark></li>");
  expect(inlineHtml).toContain('<p class="host">one\nnext</p>');

  let visited = 0;
  const blockMarked = new Marked(markedMultimdTable({ multiline: true }), {
    extensions: [
      {
        name: "notice",
        level: "block",
        tokenizer(source) {
          const match = /^!note ([^\n]+)(?:\n|$)/.exec(source);
          if (match) return { type: "notice", raw: match[0], tokens: this.lexer.inline(match[1]!) };
        },
        renderer(token) {
          return `<aside>${this.parser.parseInline(token.tokens!)}</aside>\n`;
        },
      },
    ],
    async: true,
    async walkTokens(token) {
      if (token.type !== "link") return;
      await Promise.resolve();
      (token as Tokens.Link).href = "/walked";
      visited++;
    },
  });
  const blockHtml = await blockMarked.parse(
    "A|B\n-|-\n!note [ref][r]|one|\\\nfollowing|two|\n\n[r]: /safe",
  );
  expect(visited).toBe(1);
  expect(blockHtml).toContain('<aside><a href="/walked">ref</a></aside>');
  expect(blockHtml).toContain("<p>following</p>");

  for (const async of [false, true]) {
    const links: string[] = [];
    const mutate = (token: Token) => {
      if (token.type !== "link") return;
      const link = token as Tokens.Link;
      links.push(link.href);
      link.href += "/walked";
    };
    const walked = new Marked(markedMultimdTable({ multiline: true }), {
      async,
      walkTokens: async
        ? async (token) => {
            await Promise.resolve();
            mutate(token);
          }
        : mutate,
    });
    const html = await walked.parse(
      "[[caption](/caption)]\n[head](/head)|B\n-|-\n[inline](/inline)|[block](/block)|\\\nnext|[tail](/tail)|",
    );
    expect(links.sort()).toEqual(["/block", "/caption", "/head", "/inline", "/tail"]);
    for (const href of links) expect(html).toContain(`href="${href}/walked"`);
  }
});

test("Marked definition precedence, caller option immutability and multi-size reuse", () => {
  const table = "[[caption][r]]\nA|B\n-|-\n[r]|first\n- [r]|[r]|\\\n- [r]|next|";
  for (const before of [false, true]) {
    const source = before ? "[r]: /safe\n\n" + table : table + "\n\n[r]: /safe";
    expect(render(source, { multiline: true }).match(/href="\/safe"/g)).toHaveLength(5);
  }

  const defTable = "A|B\n-|-\n[r]: /cell|[r]|\\\ntext|two|";
  for (const outerFirst of [false, true]) {
    const source =
      (outerFirst ? "[r]: /outer\n\n" + defTable : defTable + "\n\n[r]: /outer") +
      "\n\nOutside [r]";
    const target = outerFirst ? "outer" : "cell";
    expect(
      render(source, { multiline: true }).match(new RegExp(`href="/${target}"`, "g")),
    ).toHaveLength(2);
  }

  const options = { rowspan: true };
  const marked = new Marked().use(markedMultimdTable(options));
  options.rowspan = false;
  expect(marked.parse("A|B\n-|-\n[r]|x\n^^|y", { async: false })).toContain('rowspan="2">[r]</td>');

  const multi = new Marked(markedMultimdTable({ multiline: true }));
  for (const size of [32, 4, 80, 1]) {
    const invalid = Array.from({ length: size }, (_, i) => `row ${i}|invalid`).join("\n");
    const source =
      invalid + "\n\nA|B\n-|-\n[r]|one\n\nbetween\n\nA|B\n-|-\n[r]: /safe|[r]|\\\ntail|two|";
    const html = multi.parse(source, { async: false });
    expect(html.match(/<table>/g)).toHaveLength(2);
    expect(html.match(/href="\/safe"/g)).toHaveLength(2);
    expect(html).toContain(`row ${size - 1}|invalid`);
    expect(multi.parse("A|B\n-|-\n[r]|plain", { async: false })).not.toContain("<a ");
  }
});

test("Marked containers, list state restoration and immediate paragraph boundaries", () => {
  const listSource =
    "- A|B\n  -|-\n  - one|first|\\\n  - two|second|\n\n  after\n\n# Heading\n\n> quote\n\n- next";
  const listHtml = render(listSource, { multiline: true });
  expect(listHtml).toContain("<li>one</li>");
  expect(listHtml).toContain("<li>two</li>");
  expect(listHtml).toContain("<p>after</p>");
  expect(listHtml).toContain("<h1>Heading</h1>");
  expect(listHtml).toContain("<blockquote>");
  expect(listHtml).toContain("<li>next</li>");

  for (const eol of ["\n", "\r\n", "\r"]) {
    const source = [
      "before",
      "[Caption]",
      "A|B",
      "C|D",
      "-|-",
      "x|y",
      "",
      "after",
      "",
      "> A|B",
      "> -|-",
      "> x|y",
    ].join(eol);
    const html = render(source);
    expect(html.startsWith("<p>before</p>\n<table>")).toBe(true);
    expect(html.match(/<table>/g)).toHaveLength(2);
    expect(html.match(/<th>/g)).toHaveLength(6);
    expect(html).toContain("<p>after</p>");
  }

  // The host owns outer container splitting; Marked 18.4 only breaks blockquote lazy continuations for its built-in table token,
  // so the extension must still end at the last table row without swallowing outer lines.
  expect(normalizeHtml(render("- A|B\n  -|-\n  x|y\noutside|row"))).toEqual(
    normalizeHtml(new Marked().parse("- A|B\n  -|-\n  x|y\noutside|row", { async: false })),
  );
  const quoted = render("> A|B\n> -|-\n> x|y\noutside|row");
  expect(quoted).toContain("<td>x</td>");
  expect(quoted).toContain("<p>outside|row</p>");
  expect(quoted).not.toContain("<td>outside</td>");
});

test("Marked Tab and space header indentation preserve code, containers and multiline headers", () => {
  for (const spaces of [0, 1, 2, 3]) {
    const indent = " ".repeat(spaces) + "\t";
    const table = indent + "A|B\n-|-\nx|y";
    for (const source of [table, "before\n" + table, "before\n\n" + table])
      for (const options of [{}, { multiline: true }])
        expect(render(source, options)).toBe(new Marked().parse(source, { async: false }));

    for (const options of [{}, { multiline: true }]) {
      // Marked 18.4 expands tabs to spaces along tab stops before a top-level blockquote enters blockTokens,
      // so the expanded space-indented header delegates to core per the indented-header contract below; nested list quotes keep tabs as code blocks.
      const nested = `- > before\n  >\n  > ${indent}A|B\n  > -|-\n  > x|y`;
      const nestedHtml = render(nested, options);
      expect(nestedHtml).toBe(new Marked().parse(nested, { async: false }));
      expect(nestedHtml).not.toContain("<table>");
      expect(nestedHtml).toContain("<pre><code>");

      const quoted = `> before\n>\n> ${indent}A|B\n> -|-\n> x|y`;
      const quotedHtml = render(quoted, options);
      expect(quotedHtml).toContain("<table>");
      expect(quotedHtml).toContain("<p>before</p>");
    }

    for (const gap of ["", "\n"]) {
      const html = render(`A|B\n-|-\nx|y\n${gap}${indent}cell|value`);
      expect(html.match(/<table>/g)).toHaveLength(1);
      expect(html).toContain("<td>cell</td>");
      expect(html).toContain("<td>value</td>");
    }
  }

  for (const source of ["- item\n\n  \tA|B\n  -|-\n  x|y", "- item\n\n   \tA|B\n  -|-\n  x|y"]) {
    expect(normalizeHtml(render(source))).toEqual(
      normalizeHtml(new Marked().parse(source, { async: false })),
    );
    expect(render(source)).toContain("<table>");
  }
  expect(render("- \tA|B\n  -|-\n  x|y")).toContain("<table>");

  const plainTable =
    "<table><thead><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td>x</td><td>y</td></tr></tbody></table>";
  for (const [source, html] of [
    ["    A|B\n-|-\nx|y", plainTable],
    [">     A|B\n> -|-\n> x|y", `<blockquote>${plainTable}</blockquote>`],
    ["- item\n\n      A|B\n  -|-\n  x|y", `<ul><li><p>item</p>${plainTable}</li></ul>`],
  ])
    expect(normalizeHtml(render(source!))).toEqual(normalizeHtml(html!));

  for (const table of [
    "    code|description|\\\n\tprint()|text|\n-|-\nx|y",
    "\tcode|description|\\\n\tprint()|text|\n-|-\nx|y",
    "\tcode|description|\\\nprint()|text|\n-|-\nx|y",
  ]) {
    const code = table.includes("\n\tprint()") ? "code\nprint()\n" : "code\n";
    const rest = code === "code\n" ? "<p>print()</p>" : "";
    const expected = `<table><thead><tr><th><pre><code>${code}</code></pre>${rest}</th><th><p>description\ntext</p></th></tr></thead><tbody><tr><td>x</td><td>y</td></tr></tbody></table>`;
    // Marked 18.4 expands `> \t` per CommonMark tab stops (only 2 columns of indentation), so 4-space indented code in quotes uses four spaces.
    const quoted = "> " + table.replaceAll("\t", "    ").replaceAll("\n", "\n> ");
    for (const source of [table, quoted]) {
      const html = render(source, { multiline: true });
      expect(normalizeHtml(html)).toEqual(
        normalizeHtml(source.startsWith("> ") ? `<blockquote>${expected}</blockquote>` : expected),
      );
      expect(html).toContain("<thead>");
      expect(html).toContain("<pre><code>code");
    }
    expect(normalizeHtml(render("before\n" + table, { multiline: true }))).toEqual(
      normalizeHtml("<p>before</p>" + expected),
    );
  }

  for (const source of [
    "header|text|\\\n```md|other|\n-|-\nx|y\n```",
    "header|text|\\\n<div>|other|\n-|-\nx|y",
    "a|b\n```md\nc|d\n-|-\nx|y\n```",
  ])
    expect(render(source, { multiline: true })).toBe(new Marked().parse(source, { async: false }));
});

test("Marked lookahead scales linearly across paragraphs, invalid pipes and lists", () => {
  const longInvalid = Array.from({ length: 2500 }, (_, i) => `row ${i}|value`).join("\n");
  const marked = new Marked(markedMultimdTable());
  const tokens = marked.lexer(longInvalid);
  expect(tokens).toHaveLength(1);
  expect(tokens[0]!.type).toBe("paragraph");
  expect(marked.parser(tokens)).toBe(new Marked().parse(longInvalid, { async: false }));

  for (const quote of [false, true]) {
    let previousCalls: number | undefined;
    for (const size of [20, 40, 80]) {
      const paragraphs = Array.from(
        { length: size },
        (_, i) => `Paragraph ${i} with **text**.`,
      ).join("\n\n");
      const source = quote ? "> " + paragraphs.replaceAll("\n", "\n> ") : paragraphs;
      const result = countScan(source);
      expect(result.html).toBe(new Marked().parse(source, { async: false }));
      if (previousCalls !== undefined)
        expect(result.calls).toBeLessThanOrEqual(previousCalls * 2.5);
      previousCalls = result.calls;
    }
  }

  for (const size of [40, 4, 80, 1]) {
    const prose = Array.from({ length: size }, (_, i) => `Paragraph ${i}.`).join("\n\n");
    expect(marked.parse(prose, { async: false })).toBe(new Marked().parse(prose, { async: false }));
    const html = marked.parse(prose + "\n\nA|B\n-|-\nx|y\n\n\n> C|D\n> -|-\n> z|w", {
      async: false,
    });
    expect(html.match(/<table>/g)).toHaveLength(2);
    expect(html).toContain("<th>C</th>");
    expect(html).toContain("<td>z</td>");
  }

  const invalidList = Array.from({ length: 300 }, (_, i) => `  row ${i}|value`).join("\n");
  const listHtml = render("- intro\n" + invalidList + "\n\n  A|B\n  -|-\n  x|y\n\nOutside");
  expect(listHtml.match(/<table>/g)).toHaveLength(1);
  expect(listHtml).toContain("row 0|value");
  expect(listHtml).toContain("row 299|value");
  expect(listHtml).toContain("</ul>\n<p>Outside</p>");

  for (const tail of [
    "",
    "\n  \t\n  A|B\n  -|-\n  x|y\n\nOutside",
    "\n  \n  A|B\n  -|-\n  [r]: /safe|[r]|\\\n  tail|next|\n\nOutside [r]",
  ]) {
    let previousCalls: number | undefined;
    for (const size of [30, 60, 120]) {
      const invalid = Array.from({ length: size }, (_, i) => `  row ${i}|value`).join("\n");
      const result = countScan("- intro\n" + invalid + tail, { multiline: true });
      expect(result.html).toContain(`row ${size - 1}|value`);
      expect(result.html.match(/<table>/g) || []).toHaveLength(tail ? 1 : 0);
      if (tail.includes("/safe")) expect(result.html.match(/href="\/safe"/g)).toHaveLength(2);
      if (previousCalls !== undefined)
        expect(result.calls).toBeLessThanOrEqual(previousCalls * 2.5);
      previousCalls = result.calls;
    }
  }
});

test("Marked quote frames isolate failure hints, overrides and nested exceptions", () => {
  const crossChunks = render(
    "> a|b\n> c|d\nunquoted\n> A|B\n> -|-\n> x|y\n\nA|B\n-|-\na|b|\\\nc|d|\n\n\nC|D\n-|-\nx|y",
    { multiline: true },
  );
  expect(crossChunks.match(/<table>/g)).toHaveLength(3);
  expect(crossChunks).toContain("a|b\nc|d");
  expect(crossChunks).toContain("<td><p>a\nc</p>");

  for (const length of [22, 23, 24]) {
    for (const nested of [false, true]) {
      const source = nested
        ? `- > a|b\n  > ${"x".repeat(length)}|q\n  [caption]\n  > A|B\n  > C|D\n  > -|-\n  > x|y`
        : `> a|b\n> ${"x".repeat(length)}|q\n[caption]\n> A|B\n> C|D\n> -|-\n> x|y`;
      const html = render(source);
      expect(html.match(/<table>/g)).toHaveLength(1);
      expect(html).toContain('<caption id="caption">caption</caption>');
      expect(html).toContain("<th>A</th>");
      expect(html).toContain("<th>C</th>");
      expect(html).toContain(`${"x".repeat(length)}|q`);
    }
  }

  const overrideMarked = new Marked(markedMultimdTable({ multiline: true }));
  const overrideLexer = new overrideMarked.Lexer(overrideMarked.defaults);
  // oxlint-disable-next-line typescript/unbound-method -- Wrapper passes lexer explicitly as this and restores the same method after the test.
  const origBlockTokens = overrideLexer.blockTokens;
  const calls: { source: string; clipped?: boolean }[] = [];
  overrideLexer.blockTokens = function (
    this: typeof overrideLexer,
    ...args: Parameters<typeof origBlockTokens>
  ) {
    expect(this).toBe(overrideLexer);
    calls.push({ source: args[0], clipped: args[2] });
    const output = origBlockTokens.call(
      this,
      args[0].replace("HOST_VALUE", "host value"),
      args[1],
      args[2],
    );
    if (args[1]) expect(output).toBe(args[1]);
    return output;
  } as typeof origBlockTokens;
  const overrideHtml = overrideMarked.parser(
    overrideLexer.lex("> A|B\n> -|-\n> HOST_VALUE|first|\\\n> following|second|"),
  );
  expect(overrideHtml).toContain("<p>host value\nfollowing</p>");
  expect(calls.some(({ clipped }) => clipped === true)).toBe(true);
  expect(calls.some(({ source }) => source === "host value\nfollowing")).toBe(true);

  let failures = 0;
  const recoverMarked = new Marked(markedMultimdTable({ multiline: true }), {
    extensions: [
      {
        name: "recover",
        level: "block",
        tokenizer(source) {
          if (!source.startsWith("RECOVER\n")) return;
          try {
            this.lexer.blockTokens("FAIL");
          } catch (error) {
            expect((error as Error).message).toBe("host failure");
            failures++;
          }
          const tokens = this.lexer.blockTokens("[caption]\nA|B\nC|D\n-|-\n[r]|y", [], true);
          return { type: "recover", raw: "RECOVER\n", tokens };
        },
        renderer(token) {
          return this.parser.parse(token.tokens!);
        },
      },
    ],
  });
  const recoverLexer = new recoverMarked.Lexer(recoverMarked.defaults);
  // oxlint-disable-next-line typescript/unbound-method -- Wrapper passes lexer explicitly as this and restores the same method after the test.
  const recoverBlockTokens = recoverLexer.blockTokens;
  recoverLexer.blockTokens = function (
    this: typeof recoverLexer,
    ...args: Parameters<typeof recoverBlockTokens>
  ) {
    if (args[0] === "FAIL") throw new Error("host failure");
    return Reflect.apply(recoverBlockTokens, this, args);
  } as typeof recoverBlockTokens;
  const recoverHtml = recoverMarked.parser(
    recoverLexer.lex(
      "A|B\n-|-\nRECOVER|one|\\\nfollowing|two|\n\nbetween\n\nC|D\n-|-\n[r]|plain\n\n[r]: /safe",
    ),
  );
  expect(failures).toBe(1);
  expect(recoverHtml.match(/<table>/g)).toHaveLength(3);
  expect(recoverHtml).toContain('<caption id="caption">caption</caption>');
  expect(recoverHtml.match(/href="\/safe"/g)).toHaveLength(2);
  const previousCount = recoverLexer.tokens.length;
  const next = recoverMarked.parser(recoverLexer.lex("A|B\n-|-\n[r]|next").slice(previousCount));
  // Reusing a Lexer preserves host links; the adapter must not alter reference scoping when the host manually reuses a lexer.
  expect(next).toContain('href="/safe"');
  expect(next.match(/<table>/g)).toHaveLength(1);
});

test("Marked prose without pipes skips scanner work and Unicode whitespace captions still parse", () => {
  const prose = "# Title\n\nParagraph with [link](https://example.com).\n\n- item 1\n- item 2\n";
  const result = countScan(prose);
  expect(result.html).toBe(new Marked().parse(prose, { async: false }));
  expect(result.calls).toBe(0);

  const unicodeCaption = "\u00a0[Cap]\nA|B\n-|-\nx|y";
  expect(render(unicodeCaption)).toContain('<caption id="cap">Cap</caption>');
});
