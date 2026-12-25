const alignments = [null, "left", "center", "right"];
const TABLE_FORMAT = 1;
const littleEndian = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;
// Non-streaming decode makes each call independent and safe to reuse even after a fatal decode error.
const utf16 = new TextDecoder("utf-16le", { fatal: true, ignoreBOM: true });

/** Decode borrowed wire bytes into a full model; the caller owns and frees the underlying buffer. */
export class Reader {
  constructor(buffer, pointer, length) {
    this.view = new DataView(buffer, pointer, length);
    this.offset = 0;
  }

  number() {
    const value = this.view.getUint32(this.offset, true);
    this.offset += 4;
    return value;
  }

  text() {
    const length = this.number();
    if (length > (this.view.byteLength - this.offset) / 2)
      throw new RangeError("Truncated response text");
    if (length >= 64) {
      const bytes = new Uint8Array(
        this.view.buffer,
        this.view.byteOffset + this.offset,
        length * 2,
      );
      try {
        const value = utf16.decode(bytes);
        this.offset += length * 2;
        return value;
      } catch {
        // Lone surrogates must be reconstructed as raw UTF-16 code units rather than replaced with U+FFFD.
      }
    }
    const units = new Uint16Array(length);
    for (let i = 0; i < length; i++) {
      units[i] = this.view.getUint16(this.offset, true);
      this.offset += 2;
    }
    let value = "";
    for (let i = 0; i < length; i += 8192)
      value += String.fromCharCode(...units.subarray(i, i + 8192));
    return value;
  }

  bounds() {
    const bounds = Array(this.number());
    for (let i = 0; i < bounds.length; i++) bounds[i] = this.number() | 0;
    return bounds;
  }

  range() {
    return { start: this.number(), end: this.number() };
  }

  /** Decode table, section, row, and cell records in wire order; slice supplies source text for UTF-16 ranges. */
  table(slice) {
    const format = this.number();
    if (!format) return null;
    if (format !== TABLE_FORMAT) throw new Error("Unsupported compact table format");
    // Wire lengths are unsigned integers; preallocate arrays to avoid repeated growth on the hot path.
    const columns = Array(this.number());
    for (let i = 0; i < columns.length; i++)
      columns[i] = { align: alignments[this.number()], wrap: !!this.number() };
    let caption = null;
    if (this.number()) {
      const id = this.number() ? this.text() : null,
        side = this.number() ? "bottom" : "top";
      const range = this.range(),
        contentRange = this.range();
      caption = {
        value: slice(contentRange.start, contentRange.end),
        id,
        side,
        range,
        contentRange,
      };
    }
    // Hoist view and offset into locals in the hot loop to cut property lookups while supporting arbitrary alignment.
    const view = this.view;
    let offset = this.offset;
    const sectionCount = view.getUint32(offset, true);
    offset += 4;
    const sections = Array(sectionCount);
    for (let s = 0; s < sectionCount; s++) {
      const kind = view.getUint32(offset, true) ? "body" : "head",
        sStart = view.getUint32(offset + 4, true),
        sEnd = view.getUint32(offset + 8, true),
        rowCount = view.getUint32(offset + 12, true);
      offset += 16;
      const rows = Array(rowCount);
      for (let r = 0; r < rowCount; r++) {
        const rStart = view.getUint32(offset, true),
          rEnd = view.getUint32(offset + 4, true),
          cellCount = view.getUint32(offset + 8, true);
        offset += 12;
        const cells = Array(cellCount);
        for (let c = 0; c < cellCount; c++) {
          const column = view.getUint32(offset, true),
            colspan = view.getUint32(offset + 4, true),
            rowspan = view.getUint32(offset + 8, true),
            block = !!view.getUint32(offset + 12, true),
            cStart = view.getUint32(offset + 16, true),
            cEnd = view.getUint32(offset + 20, true),
            count = view.getUint32(offset + 24, true);
          offset += 28;
          let segments, value;
          if (count === 1) {
            const pStart = view.getUint32(offset, true),
              pEnd = view.getUint32(offset + 4, true);
            offset += 8;
            segments = [{ start: pStart, end: pEnd }];
            value = slice(pStart, pEnd);
          } else {
            segments = Array(count);
            value = "";
            for (let part = 0; part < count; part++) {
              const pStart = view.getUint32(offset, true),
                pEnd = view.getUint32(offset + 4, true);
              offset += 8;
              segments[part] = { start: pStart, end: pEnd };
              if (part) value += "\n";
              value += slice(pStart, pEnd);
            }
          }
          const col = columns[column];
          cells[c] = {
            column,
            colspan,
            rowspan,
            align: col ? col.align : null,
            wrap: col ? col.wrap : false,
            block,
            range: { start: cStart, end: cEnd },
            segments,
            value,
          };
        }
        rows[r] = { range: { start: rStart, end: rEnd }, cells };
      }
      sections[s] = { kind, range: { start: sStart, end: sEnd }, rows };
    }
    const tStart = view.getUint32(offset, true),
      tEnd = view.getUint32(offset + 4, true);
    this.offset = offset + 8;
    return {
      type: "multimdTable",
      columns,
      caption,
      sections,
      range: { start: tStart, end: tEnd },
    };
  }

  writeResult() {
    const failed = this.number(),
      value = this.text();
    if (failed) throw new RangeError(value);
    return value;
  }

  complete(value) {
    if (this.offset !== this.view.byteLength) throw new Error("Trailing response bytes");
    return value;
  }
}

const checkNumber = (n) => {
  if (!Number.isInteger(n) || n < 0 || n > 0xffffffff)
    throw new RangeError("Invalid or out-of-range writer number");
  return n;
};
const checkString = (value) => {
  if (typeof value !== "string")
    throw new RangeError("Cell and caption values must be Markdown strings");
  return value;
};

/** Encode writer input with distinct tags for omitted vs explicit null values; reject out-of-range numbers without truncation. */
export function encodeWrite(table) {
  // Compute the exact byte size upfront for a single allocation, avoiding resizing and trailing copies.
  let size = 4 + table.columns.length * 8 + 4;
  for (const section of table.sections) {
    size += 8;
    for (const row of section.rows) {
      size += 4;
      for (const cell of row.cells) {
        size += 20 + checkString(cell.value).length * 2;
      }
    }
  }
  size += 4;
  if (table.caption) {
    size += 12 + checkString(table.caption.value).length * 2;
    if (table.caption.id !== undefined && table.caption.id !== null)
      size += 4 + checkString(table.caption.id).length * 2;
  }

  const bytes = new Uint8Array(size);
  const view = new DataView(bytes.buffer);
  const u16 = littleEndian ? new Uint16Array(bytes.buffer) : null;
  let offset = 0;
  const number = (n) => {
    view.setUint32(offset, checkNumber(n), true);
    offset += 4;
  };
  const text = (value) => {
    const length = value.length;
    number(length);
    if (u16) {
      const base = offset >>> 1;
      for (let i = 0; i < length; i++) u16[base + i] = value.charCodeAt(i);
      offset += length * 2;
    } else {
      for (let i = 0; i < length; i++) {
        view.setUint16(offset, value.charCodeAt(i), true);
        offset += 2;
      }
    }
  };
  number(table.columns.length);
  for (const column of table.columns) {
    const align = alignments.indexOf(column.align);
    if (align < 0) throw new RangeError("Invalid alignment");
    number(align);
    number(+!!column.wrap);
  }
  number(table.sections.length);
  for (const section of table.sections) {
    if (section.kind !== "head" && section.kind !== "body")
      throw new RangeError("Invalid section kind");
    number(section.kind === "head" ? 0 : 1);
    number(section.rows.length);
    for (const row of section.rows) {
      number(row.cells.length);
      for (const cell of row.cells) {
        number(cell.column);
        number(cell.colspan ?? 1);
        number(cell.rowspan ?? 1);
        number(+!!cell.block);
        text(cell.value);
      }
    }
  }
  number(+!!table.caption);
  if (table.caption) {
    const caption = table.caption;
    text(caption.value);
    number(caption.id === undefined ? 0 : caption.id === null ? 1 : 2);
    if (caption.id !== undefined && caption.id !== null) text(caption.id);
    if (caption.side !== "top" && caption.side !== "bottom")
      throw new RangeError("Invalid caption side");
    number(caption.side === "bottom" ? 1 : 0);
  }
  return bytes;
}
