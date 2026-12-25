# multimd-table

[![npm version](https://img.shields.io/npm/v/multimd-table?logo=npm)](https://www.npmjs.com/package/multimd-table)
[![PyPI version](https://img.shields.io/pypi/v/multimd-table?logo=pypi&logoColor=white)](https://pypi.org/project/multimd-table/)
[![Playground: Try online](https://img.shields.io/badge/%E2%96%B6_Playground-Try_online-166e5b)](https://murlors.github.io/multimd-table/)

**Merged cells for your Markdown stack.**

MultiMarkdown tables with row spans, column spans, grouped bodies, captions, and
canonical write-back. Powered by a shared Rust core for JavaScript/TypeScript
(WASM), Cloudflare Workers (`workerd`), and Python (PyO3).

[Try the Playground](https://murlors.github.io/multimd-table/) · [Integrations](#integrations) · [API reference](docs/api.md) · [Python guide](packages/python/README.md)

## Example

`||` merges columns to the right; `^^` merges rows downward with `{ rowspan: true }`:

<table>
  <thead>
    <tr>
      <th>Markdown</th>
      <th>Rendered (<code>{ rowspan: true }</code>)</th>
    </tr>
  </thead>
  <tbody>
    <tr>
      <td valign="top"><pre><code>[Quarterly sales]
| Region | Team | Sales ||
| ^^     | ^^   | Q1 | Q2 |
| ------ | ---- | -- | -- |
| North  | A    | 12 | 15 |
| ^^     | B    |  8 | 10 |
&#10;| South  | C    |  9 | 11 |
| Total         ||| 65 |</code></pre></td>
      <td valign="top">
        <table>
          <caption id="quarterlysales">Quarterly sales</caption>
          <thead>
            <tr><th rowspan="2">Region</th><th rowspan="2">Team</th><th colspan="2">Sales</th></tr>
            <tr><th>Q1</th><th>Q2</th></tr>
          </thead>
          <tbody>
            <tr><td rowspan="2">North</td><td>A</td><td>12</td><td>15</td></tr>
            <tr><td>B</td><td>8</td><td>10</td></tr>
          </tbody>
          <tbody>
            <tr><td>South</td><td>C</td><td>9</td><td>11</td></tr>
            <tr><td colspan="3">Total</td><td>65</td></tr>
          </tbody>
        </table>
      </td>
    </tr>
  </tbody>
</table>

## Install

```sh
# JavaScript / TypeScript (ESM-only, bundled WASM, zero runtime deps)
bun add multimd-table

# Python (prebuilt wheels, no Rust toolchain required)
python -m pip install multimd-table
python -m pip install "multimd-table[markdown-it]" # optional adapter
```

## Quick start

```ts
import { parseTable } from "multimd-table";

const source = `| Region | Q1 | Q2 |
| ------ | -- | -- |
| North  | 12 | 15 |
| ^^     |  8 | 10 |
| Total      || 45 |
`;

const table = parseTable(source, { rowspan: true });
const body = table?.sections.find((s) => s.kind === "body");
console.log(body?.rows[0].cells[0].rowspan); // 2
console.log(body?.rows[2].cells[0].colspan); // 2
```

## Integrations

<a id="why-multimd-table"></a>

Use an adapter to render full Markdown documents, or call the core and writer
directly for structured data, UTF-16 source ranges, and canonical write-back:

| Use with                                      | Entry                       | Guide                                                 |
| --------------------------------------------- | --------------------------- | ----------------------------------------------------- |
| <a id="react-markdown"></a>react-markdown     | `multimd-table/remark`      | [React example](docs/api.md#react-markdown)           |
| <a id="remark--unified"></a>remark / unified  | `multimd-table/remark`      | [Render to HTML](docs/api.md#remark--unified)         |
| <a id="mdx"></a>MDX                           | `multimd-table/remark`      | [Compile MDX](docs/api.md#mdx)                        |
| <a id="marked"></a>Marked                     | `multimd-table/marked`      | [Marked example](docs/api.md#marked)                  |
| <a id="markdown-it"></a>markdown-it           | `multimd-table/markdown-it` | [markdown-it example](docs/api.md#markdown-it)        |
| <a id="standalone-core"></a>Structured data   | `multimd-table`             | [Parse and expand cells](docs/api.md#standalone-core) |
| <a id="standalone-writer"></a>Markdown output | `multimd-table/writer`      | [Write a table](docs/api.md#standalone-writer)        |
| Python / `markdown-it-py`                     | `multimd_table`             | [Python guide](packages/python/README.md)             |

## Syntax

<a id="options"></a>

| Write         | Result                        | Option            |
| ------------- | ----------------------------- | ----------------- |
| `Total\|\|45` | Merge adjacent columns        | Always enabled    |
| `^^`          | Continue the cell above       | `rowspan: true`   |
| `[Caption]`   | Label the table               | Always enabled    |
| Trailing `\`  | Multiline cell continuation   | `multiline: true` |
| Blank line    | Start a new `<tbody>` section | `multibody: true` |

See [syntax and options](docs/api.md#syntax) for escaping, headerless tables, and all defaults.

## Compatibility & Docs

<a id="compatibility"></a>
<a id="limitations"></a>
<a id="rendering-and-compatibility"></a>
<a id="api"></a>

- **Runtime:** ESM-only with top-level `await` WASM initialization (synchronous calls afterward); includes native `workerd` conditional exports for Cloudflare Workers. Custom renderers and sanitizers must preserve `rowSpan` and `colSpan`.
- **Docs:** [API reference](docs/api.md) · [Bundlers, SSR & Workers](docs/api.md#runtime-and-bundlers) · [Python guide](packages/python/README.md) · [Validation & benchmarks](docs/baselines.md) · [Playground setup](docs/baselines.md#playground)

## Development

```sh
git clone https://github.com/Murlors/multimd-table.git
cd multimd-table
vp install
vp run verify
```

Requires Vite+, Node.js LTS, Bun, Rust (`wasm32-unknown-unknown`), and Binaryen (`wasm-opt`). See [development & verification](docs/baselines.md#development) and the [Python development guide](packages/python/README.md#development).

## License

MIT — see [LICENSE](LICENSE). [Report an issue](https://github.com/Murlors/multimd-table/issues) with a [Playground](https://murlors.github.io/multimd-table/) share link.
