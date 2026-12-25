import { expect, test } from "vite-plus/test";
import { parseFragment, type DefaultTreeAdapterTypes } from "parse5";
import type { Options } from "../src/core.js";
import { effectiveOptionCases, syntaxCases, upstreamCases, type AdapterCase } from "./cases.js";

/** Normalizes an HTML fragment to ignore attribute order and whitespace outside `<pre>` for cross-host contract comparisons. */
export function normalizeHtml(html: string): unknown {
  const walk = (node: DefaultTreeAdapterTypes.Node, pre = false): unknown => {
    if ("value" in node)
      return pre ? node.value : node.value.trim() ? node.value.replace(/\s+/g, " ").trim() : null;
    const tag = "tagName" in node ? node.tagName : node.nodeName;
    return {
      tag,
      attrs: "attrs" in node ? [...node.attrs].sort((a, b) => a.name.localeCompare(b.name)) : [],
      children:
        "childNodes" in node
          ? node.childNodes
              .map((child) => walk(child, pre || tag === "pre"))
              .filter((child) => child !== null)
          : [],
    };
  };
  return walk(parseFragment(html));
}

/** Recursively collects AST nodes matching `type`, shared by remark and MDX tests. */
export function astNodes<T extends { type: string; children?: T[] }>(node: T, type: string): T[] {
  return [
    ...(node.type === type ? [node] : []),
    ...(node.children ?? []).flatMap((child) => astNodes(child, type)),
  ];
}

function checkCases(
  cases: AdapterCase[],
  render: (source: string, options?: Options) => string,
): void {
  for (const { name, source, html, options } of cases) {
    expect(normalizeHtml(render(source, options)), name).toEqual(normalizeHtml(html));
  }
}

/** Registers shared HTML contracts grouped by syntax, upstream boundaries, and deduplicated options while pinpointing failures to individual cases. */
export function registerAdapterCases(
  host: string,
  render: (source: string, options?: Options) => string,
): void {
  test(`${host}: shared syntax contracts`, () => checkCases(syntaxCases, render));
  test(`${host}: upstream boundary contracts`, () => checkCases(upstreamCases, render));
  test(`${host}: effective option combinations`, () => checkCases(effectiveOptionCases, render));
}

/** Contracts shared across all three JS hosts for non-table fallbacks, block-cell definition isolation, and literal block markers in table bodies. */
export function registerHostParityCases(
  host: string,
  adapter: {
    render: (source: string, options?: Options) => string;
    baseline: (source: string) => string;
    makeReusable: (options?: Options) => (source: string) => string;
  },
): void {
  test(`${host}: non-table Markdown, fences and failed lookahead match native host`, () => {
    for (const source of [
      "# Heading\n\nparagraph | literal\n\n- item\n  - nested\n\n> quote\n\n---\n\n[link](https://example.com)",
      "```md\nA|B\n-|-\nx|y\n```",
      "```md|example\nA|B\n-|-\nx|y\n```",
      "~~~md|example\nA|B\n-|-\nx|y\n~~~",
      "    A|B\n    -|-\n    x|y",
      "text | pipe\n- list\n",
      "text | pipe\n> quote\n",
      "text | pipe\n# heading\n",
      "a|b\nc|d\n- list\n",
      "escaped \\| text\ncode `|` text\nordinary paragraph",
    ]) {
      expect(adapter.render(source), JSON.stringify(source)).toBe(adapter.baseline(source));
    }
  });

  test(`${host}: block-cell definitions resolve across tables and stay isolated on reuse`, () => {
    const run = adapter.makeReusable({ multiline: true });
    const cross =
      "A|B\n-|-\n[r]|first\n\nbetween\n\nA|B\n-|-\n> [r]: /safe|[r]|\\\n> text|two|\n\nOutside [r]";
    expect(run(cross).match(/href="\/safe"/g)).toHaveLength(3);
    const plain = run("A|B\n-|-\n[r]|plain");
    expect(plain).toContain("<td>[r]</td>");
    expect(plain).not.toContain("<a ");
    expect(run("A|B\n-|-\n[r]|plain\n\n[r]: /second")).toContain('href="/second"');
  });

  test(`${host}: committed body cells preserve literal block markers across gaps`, () => {
    const html = adapter.render("A|B\n-|-\nx|y\n- literal|> literal\n# literal|z\n\n- gap|> gap");
    expect(normalizeHtml(html)).toEqual(
      normalizeHtml(
        "<table><thead><tr><th>A</th><th>B</th></tr></thead>" +
          "<tbody><tr><td>x</td><td>y</td></tr><tr><td>- literal</td><td>&gt; literal</td></tr><tr><td># literal</td><td>z</td></tr></tbody>" +
          "<tbody><tr><td>- gap</td><td>&gt; gap</td></tr></tbody></table>",
      ),
    );
  });
}
