import { afterEach, expect, test } from "vite-plus/test";
import { cellBounds, expandSection, parseTable, TableScanner } from "../src/core.js";
import { runtime } from "../src/internal/backend.js";

afterEach(() => runtime.disposeScanners());

test("pipe scanning distinguishes escape parity, matched tick runs and literal ticks", () => {
  const values: [string, string[]][] = [
    ["name|value", ["name", "value"]],
    ["|name||value|", ["name", "", "value"]],
    [" |value|", [" ", "value"]],
    ["name\\|part|value", ["name\\|part", "value"]],
    ["name\\\\|value", ["name\\\\", "value"]],
    ["`name|part`|value", ["`name|part`", "value"]],
    ["``name`|part``|value", ["``name`|part``", "value"]],
    ["`unclosed|value", ["`unclosed", "value"]],
    ["\\`name|value`", ["\\`name", "value`"]],
    ["\\``part|text`|tail", ["\\``part|text`", "tail"]],
    ["\\```part|text``|tail", ["\\```part|text``", "tail"]],
    [
      "`unclosed|``a ```inner``|```b|c```|tail",
      ["`unclosed", "``a ```inner``", "```b|c```", "tail"],
    ],
  ];
  for (const [source, expected] of values) {
    const bounds = cellBounds(source);
    expect(bounds.slice(1).map((end, index) => source.slice(bounds[index]! + 1, end))).toEqual(
      expected,
    );
  }
  expect(cellBounds("`one|two`")).toEqual([]);
  expect(cellBounds("literal\\|pipe")).toEqual([]);
});

test("model ranges and UTF-16 segments remain exact across Unicode, surrogates and mixed EOLs", () => {
  const source =
    "[**清单**][List-7]\r\n|Category|Count|\r\n|:---|---:+|\r\n|青瓷😀|one|\\\r\n|碗|two|\r\n|^^|next|";
  const table = parseTable(source, { multiline: true, rowspan: true })!;
  expect(table.caption).toMatchObject({ id: "list7", value: "**清单**", side: "top" });
  expect(source.slice(table.caption!.contentRange.start, table.caption!.contentRange.end)).toBe(
    "**清单**",
  );
  expect(table.columns).toEqual([
    { align: "left", wrap: false },
    { align: "right", wrap: true },
  ]);
  const body = table.sections[1]!;
  expect(body.rows).toHaveLength(2);
  expect(body.rows[0]!.cells[0]).toMatchObject({ value: "青瓷😀\n碗", rowspan: 2, block: true });
  expect(expandSection(body)[1]![0]!.origin).toBe(body.rows[0]!.cells[0]!);
  for (const section of table.sections)
    for (const row of section.rows)
      for (const cell of row.cells)
        expect(cell.segments.map(({ start, end }) => source.slice(start, end)).join("\n")).toBe(
          cell.value,
        );

  for (const eol of ["\n", "\r\n", "\r"]) {
    const unicode = [
      "[标题😀]",
      "| 名称 | 值 |",
      "|---|---|",
      "| 华东😀\ud800 | e\u0301 |",
      "| ^^ | \udfff |",
    ].join(eol);
    const parsed = parseTable(unicode, { rowspan: true })!;
    for (const section of parsed.sections)
      for (const row of section.rows)
        for (const cell of row.cells)
          expect(cell.segments.map(({ start, end }) => unicode.slice(start, end)).join("\n")).toBe(
            cell.value,
          );
  }

  const mixed = "A|B\r\n-|-\r😀|\ud800\nnot a table\r\nx|y";
  const stopped = parseTable(mixed)!;
  const cells = stopped.sections[1]!.rows[0]!.cells;
  expect(cells.map((cell) => cell.value)).toEqual(["😀", "\ud800"]);
  for (const cell of cells)
    expect(mixed.slice(cell.segments[0]!.start, cell.segments[0]!.end)).toBe(cell.value);
  expect(stopped.range.end).toBe(mixed.indexOf("\nnot a table"));
});

test("captions balance nested links and reject partial or empty bracket lines", () => {
  const table = parseTable("[[catalog](/shop) and \\[note\\]]\nItem|Count\n-|-\nCup|2")!;
  expect(table.caption!.value).toBe("[catalog](/shop) and \\[note\\]");
  for (const value of [
    "Use `[` here",
    "Use `]` here",
    "Use ``[`]`` here",
    "Use \\``[` here",
    "`unclosed ``a ```inner`` ```]```",
  ])
    expect(parseTable(`[${value}]\nItem|Count\n-|-\nCup|2`)!.caption!.value).toBe(value);
  for (const prefix of ["[]", "[unfinished", "[label] extra"])
    expect(parseTable(`${prefix}\nItem|Count\n-|-\nCup|2`)).toBeNull();
});

test("unfinished and ragged continuations preserve physical boundaries and scale to long inputs", () => {
  const source = "Item|Qty|\\\n---|---|\nCup|2|\\\nPlate|4|\\";
  const table = parseTable(source, { multiline: true })!;
  expect(
    table.sections.map((section) => section.rows.map((row) => row.cells.map((cell) => cell.value))),
  ).toEqual([
    [["Item", "Qty"]],
    [
      ["Cup", "2"],
      ["Plate", "4"],
    ],
  ]);
  for (const section of table.sections)
    for (const row of section.rows)
      for (const cell of row.cells) {
        expect(cell.block).toBe(false);
        expect(cell.segments.map(({ start, end }) => source.slice(start, end)).join("\n")).toBe(
          cell.value,
        );
      }

  const ragged = "A|B\n-|-\n| a | b |\\\n| tail |";
  const cell = parseTable(ragged, { multiline: true })!.sections[1]!.rows[0]!.cells[1]!;
  expect(cell.range).toEqual({ start: ragged.indexOf(" b "), end: ragged.length });
  expect(cell.segments.map(({ start, end }) => ragged.slice(start, end))).toEqual([" b"]);

  const unfinished = "A|B\n-|-\n|  unfinished  | x |\\";
  const pending = parseTable(unfinished, { multiline: true })!.sections[1]!.rows[0]!.cells[0]!;
  expect(pending.block).toBe(false);
  expect(unfinished.slice(pending.range.start, pending.range.end)).toBe("  unfinished  ");
  expect(pending.value).toBe("unfinished");

  const longUnfinished = "A|B\n-|-\n" + Array.from({ length: 2000 }, () => "x|y|\\").join("\n");
  expect(parseTable(longUnfinished, { multiline: true })!.sections[1]!.rows).toHaveLength(2000);
});

test("bare outer pipes, section gaps and trailing blanks do not mutate state or range", () => {
  expect(parseTable("|---|---|\n|", { headerless: true })).toBeNull();
  const scanner = new TableScanner({ headerless: true });
  expect(scanner.push("|---|---|", 0)).toBe(true);
  expect(scanner.push("|", 10)).toBe(false);
  expect(scanner.accepted).toBe(false);
  expect(scanner.finish()).toBeNull();
  expect(scanner.push("", 11)).toBe(false);
  expect(scanner.push("Cup|2", 12)).toBe(true);
  const snapshot = scanner.finish()!;
  expect(snapshot.sections[0]!.kind).toBe("body");
  expect(scanner.push("|", 18)).toBe(false);
  expect(scanner.finish()).toEqual(snapshot);

  const source = "Item|Count\n-|-\nCup|2";
  expect(parseTable(source + "\n\n\nOutside")!.range.end).toBe(source.length);
  expect(parseTable("Item|Count\n-|-\n\nCup|2")!.sections.map(({ kind }) => kind)).toEqual([
    "head",
  ]);
});

test("rowspan markers extend each origin once per row and stop at uncovered columns", () => {
  const repeated = parseTable("Left|Right\n-|-\nshared||\n^^|^^\n^^||", { rowspan: true })!;
  const body = repeated.sections[1]!;
  expect(body.rows[0]!.cells[0]).toMatchObject({ colspan: 2, rowspan: 3 });
  expect(body.rows[1]!.cells).toEqual([]);
  expect(body.rows[2]!.cells).toEqual([]);
  expect(
    expandSection(body)
      .flat()
      .every((cell) => cell?.value === "shared"),
  ).toBe(true);

  const gapped = parseTable("A|B|C\n-|-|-\na|b|c\n||fresh\n^^|^^|^^", { rowspan: true })!;
  const gappedBody = gapped.sections[1]!;
  expect(gappedBody.rows[0]!.cells.map((cell) => cell.rowspan)).toEqual([1, 1, 1]);
  expect(gappedBody.rows[1]!.cells[0]).toMatchObject({ column: 1, value: "fresh", rowspan: 2 });
  expect(gappedBody.rows[2]!.cells.map((cell) => [cell.column, cell.value])).toEqual([
    [0, "^^"],
    [2, "^^"],
  ]);
  expect(expandSection(gappedBody)[2]!.map((cell) => cell?.value)).toEqual(["^^", "fresh", "^^"]);
});

test("inline and multiline cell ranges retain raw padding while segments stay precise", () => {
  for (const eol of ["\n", "\r\n", "\r"]) {
    const inline = ["| H😀 | H2 |", "| --- | --- |", "|  x😀  |  y  |"].join(eol);
    const cell = parseTable(inline)!.sections[1]!.rows[0]!.cells[0]!;
    const start = inline.indexOf("  x😀  ");
    expect(cell.range).toEqual({ start, end: start + "  x😀  ".length });
    expect(cell.segments).toEqual([{ start: start + 2, end: start + 2 + "x😀".length }]);
    expect(inline.slice(cell.range.start, cell.range.end)).toBe("  x😀  ");

    const multi = ["A|B", "-|-", "|  one  |  x  |\\", "|  two  |  y  |"].join(eol);
    const blockCell = parseTable(multi, { multiline: true })!.sections[1]!.rows[0]!.cells[0]!;
    const mStart = multi.indexOf("  one  ");
    const mEnd = multi.lastIndexOf("  two  ") + "  two  ".length;
    expect(blockCell.range).toEqual({ start: mStart, end: mEnd });
    expect(blockCell.block).toBe(true);
    expect(blockCell.value).toBe("  one\n  two");
    expect(blockCell.segments.map(({ start, end }) => multi.slice(start, end))).toEqual([
      "  one",
      "  two",
    ]);
    expect(blockCell.segments[1]!.end).toBeLessThan(blockCell.range.end);
  }
  const bare = "A|B\n-|-\n  left  | right  ";
  // Without outer pipes, trailing line whitespace is excluded from the last cell's bounds.
  expect(
    parseTable(bare)!.sections[1]!.rows[0]!.cells.map(({ range }) =>
      bare.slice(range.start, range.end),
    ),
  ).toEqual(["  left  ", " right"]);

  const merged = "A|B\n-|-\n|  origin  ||\n| ^^ ||";
  const mergedCell = parseTable(merged, { rowspan: true })!.sections[1]!.rows[0]!.cells[0]!;
  expect(mergedCell).toMatchObject({ colspan: 2, rowspan: 2 });
  expect(merged.slice(mergedCell.range.start, mergedCell.range.end)).toBe("  origin  ");
});

test("Unicode whitespace, ragged continuations and slash validation preserve source", () => {
  const source = "A|B\n-|-\n\u00a0\u2003x\u202f\ufeff| \t |\n first | second |\\\n last \n";
  // Continuation lines without pipes must be rejected without consuming the line.
  const scanner = new TableScanner({ multiline: true });
  let offset = 0;
  for (const line of source.split("\n")) {
    if (!scanner.push(line, offset)) break;
    offset += line.length + 1;
  }
  const table = scanner.finish()!;
  const cells = table.sections[1]!.rows[0]!.cells;
  expect(cells.map((cell) => cell.value)).toEqual(["x", ""]);
  expect(cells[1]!.segments[0]!.start).toBe(cells[1]!.segments[0]!.end);
  for (const cell of cells)
    expect(source.slice(cell.segments[0]!.start, cell.segments[0]!.end)).toBe(cell.value);
  const snapshot = structuredClone(table);
  expect(scanner.push("plain rejected line", offset)).toBe(false);
  expect(scanner.finish()).toEqual(snapshot);
  expect([scanner.accepted, scanner.committed, scanner.finished]).toEqual([true, true, false]);

  const blockSource = "A|B\n-|-\n first | second |\\\n last |\n";
  const block = parseTable(blockSource, { multiline: true })!.sections[1]!.rows[0]!;
  expect(block.cells.map((cell) => cell.value)).toEqual([" first\n last", " second"]);
  for (const cell of block.cells) {
    expect(cell.block).toBe(true);
    expect(cell.segments.map(({ start, end }) => blockSource.slice(start, end)).join("\n")).toBe(
      cell.value,
    );
  }

  const mergedSource = "A|B\n-|-\nfirst|second\n\u2003^^\u00a0|\ufeff😀\u202f";
  const merged = parseTable(mergedSource, { rowspan: true })!.sections[1]!;
  expect(merged.rows[0]!.cells[0]!.rowspan).toBe(2);
  expect(merged.rows[1]!.cells.map((cell) => cell.value)).toEqual(["😀"]);
  const seg = merged.rows[1]!.cells[0]!.segments[0]!;
  expect(mergedSource.slice(seg.start, seg.end)).toBe("😀");

  const slashValidated = parseTable("A|B\n-|-\n|\\\nx|y", { multiline: true })!;
  expect(slashValidated.sections[1]!.rows).toHaveLength(1);
  expect(slashValidated.sections[1]!.rows[0]!.cells).toEqual([]);
});

test("finish returns independent snapshots across normal growth and continuations", () => {
  const scanner = new TableScanner({ rowspan: true });
  for (const [line, offset] of [
    ["[title]", 0],
    ["A|B", 8],
    [":-| -", 12],
    ["x|y", 18],
  ] as const)
    expect(scanner.push(line, offset)).toBe(true);
  const first = scanner.finish()!;
  const expected = structuredClone(first);
  first.columns[0]!.align = "right";
  first.columns.push({ align: "center", wrap: true });
  first.caption!.value = "changed";
  first.caption!.range.start = 1000;
  first.caption!.contentRange.end = 1000;
  first.sections[1]!.rows[0]!.cells[0]!.rowspan = 100;
  expect(scanner.finish()).toEqual(expected);
  expect(scanner.finished).toBe(false);
  expect(scanner.push("^^|z", 22)).toBe(true);
  const next = scanner.finish()!;
  expect(next.sections[1]!.rows[0]!.cells[0]!.rowspan).toBe(2);
  expect(next.columns).toEqual(expected.columns);
  expect(expected.sections[1]!.rows[0]!.cells[0]!.rowspan).toBe(1);

  const multi = new TableScanner({ multiline: true });
  const lines = ["A|B", "-|-", "|first|x|\\", "|second|y|\\", "|last|z|"];
  let offset = 0;
  const push = (line: string) => {
    expect(multi.push(line, offset)).toBe(true);
    offset += line.length + 1;
  };
  lines.slice(0, 3).forEach(push);
  const mFirst = multi.finish()!;
  const mExpected = structuredClone(mFirst);
  expect(mFirst.sections[1]!.rows.map((row) => row.cells[0]!.value)).toEqual(["first"]);
  push(lines[3]!);
  const pending = multi.finish()!;
  expect(pending.sections[1]!.rows.map((row) => row.cells[0]!.value)).toEqual(["first", "second"]);
  pending.sections[1]!.rows[0]!.cells[0]!.value = "changed";
  push(lines[4]!);
  const completed = multi.finish()!.sections[1]!.rows;
  expect(completed).toHaveLength(1);
  expect(completed[0]!.cells.map((cell) => [cell.block, cell.value])).toEqual([
    [true, "first\nsecond\nlast"],
    [true, "x\ny\nz"],
  ]);
  expect(mFirst).toEqual(mExpected);
});

test("rejection preserves each scanner phase and its source ranges", () => {
  const scanner = new TableScanner({ headerless: true });
  const reject = () => {
    const model = scanner.finish();
    const flags = [scanner.accepted, scanner.committed, scanner.finished];
    expect(scanner.push("rejected", 999)).toBe(false);
    expect(scanner.finish()).toEqual(model);
    expect([scanner.accepted, scanner.committed, scanner.finished]).toEqual(flags);
  };
  reject();
  expect(scanner.push("-|-", 10)).toBe(true);
  expect([scanner.committed, scanner.accepted]).toEqual([true, false]);
  reject();
  expect(scanner.push("a|b", 14)).toBe(true);
  reject();
  expect(scanner.push("", 18)).toBe(true);
  reject();
  expect(scanner.push("c|d", 19)).toBe(true);
  expect(scanner.push("[bottom]", 23)).toBe(true);
  expect(scanner.finished).toBe(true);
  reject();
  expect(scanner.push("x|y", 32)).toBe(false);
  expect(scanner.finish()!.range).toEqual({ start: 10, end: 31 });

  const captioned = new TableScanner();
  captioned.push("[top]", 0);
  expect(captioned.push("no pipe", 6)).toBe(false);
  captioned.push("A|B", 6);
  expect(captioned.push("no pipe", 10)).toBe(false);
  captioned.push("-|-", 10);
  const before = captioned.finish();
  expect(captioned.push("[second]", 14)).toBe(false);
  expect(captioned.finish()).toEqual(before);
});

test("separator indentation and zero-column single-pipe separators follow spec", () => {
  for (const indent of ["\t", " \t", "  \t", "   \t", "    "])
    expect(parseTable(`A|B\n${indent}-|-\nx|y`)).toBeNull();
  for (const indent of ["", " ", "  ", "   "])
    expect(parseTable(`A|B\n${indent}-|-\nx|y`)).not.toBeNull();

  const table = parseTable("A|B\n|\nx|y")!;
  expect(table.columns).toEqual([]);
  expect(table.sections.map((section) => section.rows[0]!.cells.map((cell) => cell.value))).toEqual(
    [
      ["A", "B"],
      ["x", "y"],
    ],
  );
  expect(parseTable("|", { headerless: true })).toBeNull();
  expect(parseTable("|\nx|y", { headerless: true })!.sections[0]!.kind).toBe("body");
});

test("expanded sections preserve origin identity, holes and section boundaries", () => {
  const table = parseTable("A|B|C\n-|-|-\nx||z\n^^||w\n\n||tail\nshort|", {
    rowspan: true,
  })!;
  const body = table.sections[1]!;
  const snapshot = structuredClone(body);
  const grid = expandSection(body);
  expect(grid.map((row) => row.map((cell) => cell?.value))).toEqual([
    ["x", "x", "z"],
    ["x", "x", "w"],
  ]);
  expect(grid[0]![0]!.inherited).toBe(false);
  for (const [r, c] of [
    [0, 1],
    [1, 0],
    [1, 1],
  ]) {
    expect(grid[r]![c]!.origin).toBe(body.rows[0]!.cells[0]!);
    expect(grid[r]![c]!.inherited).toBe(true);
    expect(grid[r]![c]).not.toBe(grid[0]![0]);
  }
  expect(body).toEqual(snapshot);
  const ragged = expandSection(table.sections[2]!);
  expect(ragged.map((row) => row.map((cell) => cell?.value ?? null))).toEqual([
    [null, "tail"],
    ["short", null],
  ]);
  expect(expandSection({ kind: "body", rows: [], range: { start: 0, end: 0 } })).toEqual([]);
  expect(() =>
    expandSection({
      kind: "body",
      range: { start: 0, end: 0 },
      rows: [
        {
          range: { start: 0, end: 0 },
          cells: [
            {
              column: -1,
              colspan: 1,
              rowspan: 1,
              align: null,
              wrap: false,
              block: false,
              value: "bad",
              range: { start: 0, end: 0 },
              segments: [{ start: 0, end: 0 }],
            },
          ],
        },
      ],
    }),
  ).toThrow(RangeError);
});

test("scanner reset reuses native state across tables while preserving snapshots", () => {
  const scanner = new TableScanner({ rowspan: true, multiline: true });
  try {
    scanner.reset();
    expect(scanner.finish()).toBeNull();

    const base = 0x1_0000_0000;
    for (const [line, offset] of [
      ["[First]", base],
      ["A|B", base + 8],
      ["-|-", base + 12],
      ["x|y", base + 16],
      ["^^|z", base + 20],
    ] as const)
      expect(scanner.push(line, offset)).toBe(true);
    const first = scanner.finish()!;
    const firstSnapshot = structuredClone(first);
    expect(first.caption?.value).toBe("First");
    expect(first.sections[1]!.rows[0]!.cells[0]!.rowspan).toBe(2);
    expect(first.range.start).toBe(base);

    scanner.reset();
    expect([scanner.accepted, scanner.committed, scanner.finished]).toEqual([false, false, false]);
    expect(scanner.finish()).toBeNull();

    scanner.options.rowspan = false;
    scanner.options.headerless = true;
    for (const [line, offset] of [
      ["-|-", 10],
      ["p|q", 14],
      ["^^|r", 18],
      ["[Bottom]", 23],
    ] as const)
      expect(scanner.push(line, offset)).toBe(true);
    expect(scanner.finished).toBe(true);
    const second = scanner.finish()!;
    expect(second.caption).toMatchObject({ value: "Bottom", side: "bottom" });
    expect(second.sections).toHaveLength(1);
    expect(second.sections[0]!.rows[1]!.cells[0]!.value).toBe("^^");
    expect(second.range).toEqual({ start: 10, end: 31 });

    // Resetting a closed scanner reopens it for another table without touching prior snapshots.
    scanner.reset();
    expect([scanner.accepted, scanner.committed, scanner.finished]).toEqual([false, false, false]);
    expect(scanner.push("H|V", 0)).toBe(true);
    expect(scanner.push("-|-", 4)).toBe(true);
    expect(scanner.push("1|2", 8)).toBe(true);
    const third = scanner.finish()!;
    expect(third.sections[1]!.rows[0]!.cells.map((cell) => cell.value)).toEqual(["1", "2"]);
    expect(first).toEqual(firstSnapshot);
  } finally {
    scanner.dispose();
  }
  expect(() => scanner.reset()).toThrow("Scanner is disposed");
});
