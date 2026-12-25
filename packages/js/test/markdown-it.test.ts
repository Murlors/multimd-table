import { expect, test } from "vite-plus/test";
import MarkdownIt from "markdown-it";
import markdownItMultimdTable from "../src/markdown-it.js";
import { TableScanner, type Options } from "../src/core.js";
import { normalizeHtml, registerAdapterCases, registerHostParityCases } from "./helpers.js";

const render = (source: string, options?: Options) =>
  new MarkdownIt().use(markdownItMultimdTable, options).render(source);

registerAdapterCases("markdown-it", render);
registerHostParityCases("markdown-it", {
  render,
  baseline: (source) => new MarkdownIt().render(source),
  makeReusable: (options) => {
    const md = new MarkdownIt().use(markdownItMultimdTable, options);
    return (source) => md.render(source);
  },
});

test("markdown-it renderer overrides and inline/core plugins receive native table tokens", () => {
  const md = new MarkdownIt().use(markdownItMultimdTable, { multiline: true });
  md.inline.ruler.before("link", "custom_inline", (state, silent) => {
    if (!state.src.startsWith("[[custom]]", state.pos)) return false;
    if (!silent) state.push("custom_inline", "mark", 0).content = "custom";
    state.pos += "[[custom]]".length;
    return true;
  });
  md.renderer.rules.custom_inline = (tokens, index) => `<mark>${tokens[index]!.content}</mark>`;
  md.renderer.rules.td_open = (tokens, index, options, _env, renderer) => {
    tokens[index]!.attrJoin("class", "host-cell");
    return renderer.renderToken(tokens, index, options);
  };
  let inlineBlocks = 0;
  md.core.ruler.after("inline", "host_transform", (state) => {
    for (const token of state.tokens) {
      if (token.type !== "inline") continue;
      inlineBlocks++;
      for (const child of token.children || [])
        if (child.type === "text") child.content = child.content.replace(/before/g, "after");
    }
  });
  const html = md.render(
    "[before [[custom]]]\nA|B\n-|-\n[[custom]]|before\n- [[custom]]|before|\\\n- **bold**|before|",
  );
  expect(html.match(/<mark>custom<\/mark>/g)).toHaveLength(3);
  expect(html.match(/class="host-cell"/g)).toHaveLength(4);
  expect(html).not.toContain(">before");
  expect(html).toContain("<strong>bold</strong>");
  expect(inlineBlocks).toBe(8);
});

test("markdown-it preserves host env scope and CommonMark table rule toggles", () => {
  const md = new MarkdownIt().use(markdownItMultimdTable, { multiline: true });
  const env = {};
  md.render("A|B\n-|-\n[x]: /shared|plain|\\\n|plain|", env);
  expect(md.render("A|B\n-|-\n[x]|plain", env)).toContain('href="/shared"');
  expect(md.render("A|B\n-|-\n[x]|plain", {})).toContain("<td>[x]</td>");

  const source = "A|B\n-|-\nx||\n^^||";
  const commonmark = new MarkdownIt("commonmark").use(markdownItMultimdTable, { rowspan: true });
  expect(commonmark.render(source)).toBe(new MarkdownIt("commonmark").render(source));
  expect(commonmark.enable("table").render(source)).toContain('rowspan="2"');
  expect(commonmark.disable("table").render(source)).not.toContain("<table>");
  expect(
    new MarkdownIt().disable("table").use(markdownItMultimdTable).render(source),
  ).not.toContain("<table>");
});

test("markdown-it container boundaries, source maps and token levels stay balanced", () => {
  const source =
    "before\n\n> - list\n>\n>   [title]\n>   A|B\n>   -|-\n>   - one|first|\\\n>   - two|second|\n>\n>   x|y\n\nafter";
  const md = new MarkdownIt().use(markdownItMultimdTable, { multiline: true });
  expect(normalizeHtml(md.render(source))).toEqual(
    normalizeHtml(
      '<p>before</p><blockquote><ul><li><p>list</p><table><caption id="title">title</caption>' +
        "<thead><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td><ul><li>one</li><li>two</li></ul></td>" +
        "<td><p>first\nsecond</p></td></tr></tbody><tbody><tr><td>x</td><td>y</td></tr></tbody>" +
        "</table></li></ul></blockquote><p>after</p>",
    ),
  );
  const tokens = md.parse(source, {});
  expect(tokens.find((token) => token.type === "table_open")?.map).toEqual([4, 11]);
  expect(tokens.find((token) => token.type === "caption_open")?.map).toEqual([4, 5]);
  expect(tokens.filter((token) => token.type === "tbody_open").map((token) => token.map)).toEqual([
    [7, 9],
    [10, 11],
  ]);
  expect(tokens.find((token) => token.type === "inline" && token.content === "one")?.map).toEqual([
    7, 8,
  ]);
  let level = 0;
  for (const token of tokens) {
    if (token.nesting === -1) level--;
    expect(token.level).toBe(level);
    if (token.nesting === 1) level++;
  }
  expect(level).toBe(0);
  const tabList = "- item\n\n\tA|B\n\t-|-\n\tx|y";
  expect(normalizeHtml(md.render(tabList))).toEqual(
    normalizeHtml(new MarkdownIt().render(tabList)),
  );
});

test("markdown-it preserves Tab code indentation and pipe-bearing fence/HTML openers", () => {
  const md = new MarkdownIt({ html: true }).use(markdownItMultimdTable);
  const base = new MarkdownIt({ html: true });
  for (const prefix of ["", " ", "  ", "   "]) {
    const source = `${prefix}\tA|B\n-|-\nx|y`;
    expect(md.render(source)).toBe(base.render(source));
    expect(md.render(source)).toContain("<pre><code>");
    const middle = `A|B\n${prefix}\tC|D\n-|-\nx|y`;
    expect(md.render(middle)).toBe(base.render(middle));
    expect(md.render(middle)).not.toContain("<table>");
    for (const nested of [
      `> ${prefix}\tA|B\n> -|-\n> x|y`,
      `- item\n\n  ${prefix}\tA|B\n  -|-\n  x|y`,
    ]) {
      const html = md.render(nested);
      expect(html).toBe(base.render(nested));
      expect(html).toContain(prefix.length < 2 ? "<table>" : "<pre><code>");
    }
    if (prefix.length >= 2)
      for (const nested of [
        `> A|B\n> ${prefix}\tC|D\n> -|-\n> x|y`,
        `- item\n\n  A|B\n  ${prefix}\tC|D\n  -|-\n  x|y`,
      ]) {
        expect(md.render(nested)).toBe(base.render(nested));
        expect(md.render(nested)).not.toContain("<table>");
      }
  }
  for (const source of [
    ">   \tA|B\n> -|-\n> x|y",
    "- item\n\n  \t\tA|B\n  -|-\n  x|y",
    "> - item\n>\n>     \tA|B\n>   -|-\n>   x|y",
    "```md|x\nA|B\n-|-\nx|y\n```",
    "> ```md|x\n> A|B\n> -|-\n> x|y\n> ```",
    "- item\n\n  ```md|x\n  A|B\n  -|-\n  x|y\n  ```",
    "<div>header|pipe\nA|B\n-|-\nx|y\n</div>",
  ]) {
    expect(md.render(source)).toBe(base.render(source));
    expect(md.parse(source, {}).some((token) => token.type === "table_open")).toBe(false);
  }
  expect(md.render("    A|B\n-|-\nx|y")).toContain("<table>");
  expect(md.render("A|B\n    C|D\n-|-\nx|y")).toContain("<table>");
  expect(md.render("-   item\n\n\t    A|B\n\t-|-\n\tx|y")).toContain("<table>");
  expect(render("<div>header|pipe\n-|-\nx|y")).toContain("<table>");
  expect(render("A|B\n-|-\nx|y\n```md\noutside|pipe\n```\n\n# Heading")).toContain(
    '<pre><code class="language-md">outside|pipe\n</code></pre>',
  );
  for (const header of ["# heading", "- list"])
    expect(normalizeHtml(md.render(`${header}|B\n-|-\nx|y`))).toEqual(
      normalizeHtml(
        `<table><thead><tr><th>${header}</th><th>B</th></tr></thead><tbody><tr><td>x</td><td>y</td></tr></tbody></table>`,
      ),
    );
  const multiline = new MarkdownIt().use(markdownItMultimdTable, { multiline: true });
  for (const source of ["A|B|\\\n\tC|D|\n-|-\nx|y", "\tcode|note|\\\n\tmore|rest|\n-|-\nx|y"]) {
    const html = multiline.render(source);
    expect(html).toContain("<table>");
    expect(html).not.toContain("\\");
  }
  expect(multiline.render("\tcode|note|\\\n\tmore|rest|\n-|-\nx|y")).toContain(
    "<pre><code>code\nmore\n</code></pre>",
  );
});

test("markdown-it silent mode, endLine bounds and linear invalid-paragraph scans", () => {
  const md = new MarkdownIt().use(markdownItMultimdTable, { multiline: true });
  const env = {};
  const source = "A|B\n-|-\n[r]: /target|plain|\\\n|plain|\n\nOutside [r]";
  const state = new md.block.State(source, md, env, []);
  state.parentType = "paragraph";
  const rule = md.block.ruler.getRules("")[0]!;
  expect(rule(state, 0, 1, true)).toBe(false);
  expect(rule(state, 0, state.lineMax, true)).toBe(true);
  expect(state.tokens).toEqual([]);
  expect([state.line, state.level, state.parentType]).toEqual([0, 0, "paragraph"]);
  expect(env).toEqual({});
  const limited = new md.block.State("A|B\n-|-\nx|y\nnext|row", md, {}, []);
  expect(rule(limited, 0, 3, false)).toBe(true);
  expect(limited.line).toBe(3);
  expect(limited.tokens.find((token) => token.type === "table_open")?.map).toEqual([0, 3]);
  expect(md.renderer.render(limited.tokens, md.options, {})).not.toContain("next");
  const lookahead = new md.block.State("A|B\nC|D\n-|-\nx|y", md, {}, []);
  expect(rule(lookahead, 0, 2, true)).toBe(false);
  expect(rule(lookahead, 0, lookahead.lineMax, true)).toBe(true);

  const probe = new MarkdownIt().use(markdownItMultimdTable);
  let reads = 0;
  probe.block.State = class extends probe.block.State {
    override getLines(begin: number, end: number, indent: number, keepLastLF: boolean): string {
      reads += end - begin;
      return super.getLines(begin, end, indent, keepLastLF);
    }
  };
  const lines = 1000;
  const invalid = Array.from({ length: lines }, (_, index) => `row ${index}|literal`).join("\n");
  expect(probe.render(invalid)).toBe(new MarkdownIt().render(invalid));
  expect(reads).toBeLessThanOrEqual(lines * 3);

  // oxlint-disable-next-line typescript/unbound-method -- Spy prototype method temporarily and restore in finally.
  const push = TableScanner.prototype.push;
  let calls = 0;
  TableScanner.prototype.push = function (value, offset) {
    calls++;
    return push.call(this, value, offset);
  };
  try {
    const prose = "# Title\n\nParagraph with [link](https://example.com).\n\n- item 1\n- item 2\n";
    expect(render(prose)).toBe(new MarkdownIt().render(prose));
    expect(calls).toBe(0);
  } finally {
    TableScanner.prototype.push = push;
  }
  expect(render("\u00a0[Cap]\nA|B\n-|-\nx|y")).toContain('<caption id="cap">Cap</caption>');
});
