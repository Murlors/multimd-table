import { Reader, encodeWrite } from "./wire.mjs";
export { encodeWrite };

const littleEndian = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;
const DEFAULT_FLAGS = 24;

export const defaults = Object.freeze({
  multiline: false,
  rowspan: false,
  headerless: false,
  multibody: true,
  autolabel: true,
});
export const flags = (options) =>
  (options.multiline ? 1 : 0) |
  (options.rowspan ? 2 : 0) |
  (options.headerless ? 4 : 0) |
  (options.multibody ? 8 : 0) |
  (options.autolabel ? 16 : 0);

/** Transport binding for UTF-16 strings and table models only; performs no table syntax parsing. */
export function createCore(instance, { copyUtf16 } = {}) {
  const api = instance.exports;
  const live = new Set();
  let cachedBuffer = null;
  let cachedU8 = null;
  let cachedU16 = null;
  // WASM linear memory replaces its backing ArrayBuffer only on memory.grow; cache views to avoid per-line DataView allocation.
  const memoryViews = () => {
    const buffer = api.memory.buffer;
    if (buffer !== cachedBuffer) {
      cachedBuffer = buffer;
      cachedU8 = new Uint8Array(buffer);
      cachedU16 = littleEndian ? new Uint16Array(buffer) : null;
    }
    return { buffer, u8: cachedU8, u16: cachedU16 };
  };
  const release = (state) => {
    if (state.linePtr) {
      api.mm_free(state.linePtr, state.lineCap);
      state.linePtr = 0;
      state.lineCap = 0;
    }
    if (state.pointer) {
      api.mm_scanner_free(state.pointer);
      state.pointer = 0;
      live.delete(state);
    }
    state.disposed = true;
  };
  const finalizers = new FinalizationRegistry(release);
  const writeUtf16 = (source, pointer) => {
    const length = source.length;
    if (!length) return;
    const { buffer, u16 } = memoryViews();
    if (copyUtf16 && length >= 16384) {
      const written = copyUtf16(source, buffer, pointer);
      if (written !== length * 2) throw new RangeError("Invalid UTF-16 transport length");
    } else if (u16 && (pointer & 1) === 0) {
      const base = pointer >>> 1;
      for (let i = 0; i < length; i++) u16[base + i] = source.charCodeAt(i);
    } else {
      const memory = new DataView(buffer, pointer, length * 2);
      for (let i = 0; i < length; i++) memory.setUint16(i * 2, source.charCodeAt(i), true);
    }
  };
  const withText = (source, call) => {
    if (typeof source !== "string") throw new TypeError("Expected Markdown string");
    const length = source.length;
    const pointer = api.mm_alloc(length);
    try {
      writeUtf16(source, pointer);
      return call(pointer, length);
    } finally {
      api.mm_free(pointer, length);
    }
  };
  const readResult = (pointer, decode) => {
    try {
      const reader = new Reader(
        api.memory.buffer,
        api.mm_result_ptr(pointer),
        api.mm_result_len(pointer),
      );
      return reader.complete(decode(reader));
    } finally {
      api.mm_result_free(pointer);
    }
  };
  class TableScanner {
    constructor(options) {
      this.options = options ? { ...defaults, ...options } : { ...defaults };
      this.state = { pointer: 0, linePtr: 0, lineCap: 0, disposed: false, registered: false };
      this.bits = 0;
      this.position = 0;
      this.remap = false;
      this.optionBits = options ? flags(this.options) : DEFAULT_FLAGS;
      this.parts = [];
    }
    get accepted() {
      return !!(this.bits & 1);
    }
    get committed() {
      return !!(this.bits & 2);
    }
    get finished() {
      return !!(this.bits & 4);
    }
    configure() {
      const bits = flags(this.options);
      if (!this.state.pointer) {
        this.state.pointer = api.mm_scanner_new(bits);
        live.add(this.state);
        if (!this.state.registered) {
          finalizers.register(this, this.state, this);
          this.state.registered = true;
        }
      } else if (bits !== this.optionBits) api.mm_scanner_options(this.state.pointer, bits);
      this.optionBits = bits;
    }
    push(source, offset) {
      if (this.state.disposed) throw new Error("Scanner is disposed");
      if (this.finished) return false;
      if (typeof source !== "string") throw new TypeError("Expected Markdown string");
      if (
        !Number.isSafeInteger(offset) ||
        offset < 0 ||
        !Number.isSafeInteger(offset + source.length)
      )
        throw new RangeError("Expected a nonnegative safe UTF-16 offset");
      if (this.position + source.length > 0xffffffff)
        throw new RangeError("Table input exceeds the WASM address space");
      this.configure();
      const start = this.position;
      const length = source.length;
      let result;
      if (!length) {
        result = api.mm_scanner_push(this.state.pointer, 0, 0, start);
      } else {
        // Reuse a per-scanner line buffer that is deterministically freed alongside the native scanner in dispose().
        if (length > this.state.lineCap) {
          const nextCap = Math.max(length, this.state.lineCap * 2, 128);
          const nextPtr = api.mm_alloc(nextCap);
          if (this.state.linePtr) api.mm_free(this.state.linePtr, this.state.lineCap);
          this.state.linePtr = nextPtr;
          this.state.lineCap = nextCap;
        }
        writeUtf16(source, this.state.linePtr);
        result = api.mm_scanner_push(this.state.pointer, this.state.linePtr, length, start);
      }
      this.bits = result >>> 1;
      if (result & 1) {
        this.parts.push({ source, offset, start });
        this.position += source.length + 1;
        this.remap ||= start !== offset;
      }
      return !!(result & 1);
    }
    finish() {
      if (this.state.disposed) throw new Error("Scanner is disposed");
      if (!this.state.pointer || !this.accepted) return null;
      this.configure();
      const parts = this.parts;
      let index = 0;
      // Rust sees contiguous table-local positions; host offsets may have gaps, be non-monotonic, or exceed 32 bits.
      const partAt = (position) => {
        if (!parts[index] || position < parts[index].start || parts[index + 1]?.start <= position) {
          let low = 0,
            high = parts.length;
          while (low < high) {
            const middle = (low + high) >>> 1;
            if (parts[middle].start <= position) low = middle + 1;
            else high = middle;
          }
          index = Math.max(0, low - 1);
        }
        const part = parts[index];
        if (!part || position < part.start || position > part.start + part.source.length)
          throw new Error("Invalid source position");
        return part;
      };
      const slice = (start, end) => {
        const part = partAt(start);
        if (end > part.start + part.source.length) throw new Error("Invalid source segment");
        return part.source.slice(start - part.start, end - part.start);
      };
      const table = readResult(api.mm_scanner_finish_compact(this.state.pointer), (reader) =>
        reader.table(slice),
      );
      if (table && this.remap) {
        const translate = (position) => {
          const part = partAt(position);
          return part.offset + (position - part.start);
        };
        const range = (value) => {
          value.start = translate(value.start);
          value.end = translate(value.end);
        };
        range(table.range);
        if (table.caption) {
          range(table.caption.range);
          range(table.caption.contentRange);
        }
        for (const section of table.sections) {
          range(section.range);
          for (const row of section.rows) {
            range(row.range);
            for (const cell of row.cells) {
              range(cell.range);
              for (const segment of cell.segments) range(segment);
            }
          }
        }
      }
      return table;
    }
    reset() {
      if (this.state.disposed) throw new Error("Scanner is disposed");
      if (this.state.pointer) api.mm_scanner_reset(this.state.pointer);
      this.bits = 0;
      this.position = 0;
      this.remap = false;
      this.parts.length = 0;
    }
    dispose() {
      release(this.state);
      this.parts.length = 0;
      if (this.state.registered) {
        finalizers.unregister(this);
        this.state.registered = false;
      }
    }
  }
  // Support TC39 Explicit Resource Management (`using scanner = new TableScanner()`).
  if (typeof Symbol === "function" && typeof Symbol.dispose === "symbol") {
    TableScanner.prototype[Symbol.dispose] = function () {
      this.dispose();
    };
  }
  return {
    defaults,
    TableScanner,
    parseTable(source, options) {
      const bits = options === undefined ? DEFAULT_FLAGS : flags({ ...defaults, ...options });
      return withText(source, (p, n) =>
        readResult(api.mm_parse_compact(p, n, bits), (reader) =>
          reader.table((start, end) => source.slice(start, end)),
        ),
      );
    },
    cellBounds(source) {
      return withText(source, (p, n) =>
        readResult(api.mm_bounds(p, n), (reader) => reader.bounds()),
      );
    },
    stringifyTable(table) {
      const bytes = encodeWrite(table);
      const units = bytes.length / 2;
      const pointer = api.mm_alloc(units);
      try {
        memoryViews().u8.set(bytes, pointer);
        return readResult(api.mm_write(pointer, units), (reader) => reader.writeResult());
      } finally {
        api.mm_free(pointer, units);
      }
    },
    disposeScanners() {
      for (const state of live) release(state);
    },
    activeScanners() {
      return live.size;
    },
    memoryBytes() {
      return api.memory.buffer.byteLength;
    },
  };
}

// Expand an existing host model without reparsing, preserving JS object identity for origin.
export function expandSection(section) {
  let width = 0;
  for (const row of section.rows) {
    for (const cell of row.cells) {
      if (cell.column < 0) throw new RangeError("Column index must be nonnegative");
      const end = cell.column + cell.colspan;
      if (end > width) width = end;
    }
  }
  const grid = section.rows.map(() => Array(width).fill(null));
  section.rows.forEach((row, r) => {
    for (const cell of row.cells)
      for (let down = 0; down < cell.rowspan && r + down < grid.length; down++)
        for (let right = 0; right < cell.colspan; right++)
          grid[r + down][cell.column + right] = {
            value: cell.value,
            origin: cell,
            inherited: down > 0 || right > 0,
          };
  });
  return grid;
}
