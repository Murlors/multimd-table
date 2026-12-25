import { defaults, flags, encodeWrite } from "./wasm.mjs";
import { Reader } from "./wire.mjs";

/** Diagnostic probe only; not shipped in the npm package. Preloaded resources remain valid until dispose(). */
export function createProfiler(instance, core, { copyUtf16 } = {}) {
  const api = instance.exports;
  const readBuffer = (pointer, decode) => {
    const reader = new Reader(
      api.memory.buffer,
      api.mm_result_ptr(pointer),
      api.mm_result_len(pointer),
    );
    return reader.complete(decode(reader));
  };
  const copyText = (source) => {
    const pointer = api.mm_alloc(source.length);
    try {
      if (copyUtf16 && source.length >= 16384) {
        const written = copyUtf16(source, api.memory.buffer, pointer);
        if (written !== source.length * 2) throw new RangeError("Invalid UTF-16 transport length");
      } else {
        const memory = new DataView(api.memory.buffer, pointer, source.length * 2);
        for (let i = 0; i < source.length; i++) memory.setUint16(i * 2, source.charCodeAt(i), true);
      }
      return source.length;
    } finally {
      api.mm_free(pointer, source.length);
    }
  };
  return {
    profileWrite(table) {
      const bytes = encodeWrite(table),
        units = bytes.length / 2,
        pointer = api.mm_alloc(units);
      new Uint8Array(api.memory.buffer, pointer, bytes.length).set(bytes);
      const model = api.mm_profile_write_new(pointer, units);
      const wire = api.mm_write(pointer, units);
      const decode = () => readBuffer(wire, (reader) => reader.writeResult());
      return {
        bytes: api.mm_result_len(wire),
        stages: {
          input: () => encodeWrite(table),
          copy: () => {
            const p = api.mm_alloc(units);
            new Uint8Array(api.memory.buffer, p, bytes.length).set(bytes);
            api.mm_free(p, units);
            return p;
          },
          decodeInput: () => {
            const m = api.mm_profile_write_new(pointer, units);
            api.mm_profile_write_free(m);
            return m;
          },
          rust: () => api.mm_profile_write_core(model),
          rustWire: () => {
            const b = api.mm_write(pointer, units);
            api.mm_result_free(b);
            return b;
          },
          decode,
          full: () => core.stringifyTable(table),
        },
        dispose() {
          api.mm_result_free(wire);
          api.mm_profile_write_free(model);
          api.mm_free(pointer, units);
        },
      };
    },
    profile(source, options = {}) {
      const bits = flags({ ...defaults, ...options });
      const pointer = api.mm_alloc(source.length);
      const units = new DataView(api.memory.buffer, pointer, source.length * 2);
      for (let i = 0; i < source.length; i++) units.setUint16(i * 2, source.charCodeAt(i), true);
      const scanner = api.mm_profile_scan(pointer, source.length, bits);
      const model = api.mm_profile_finish(scanner);
      const wire = api.mm_profile_encode(model);
      const decode = () =>
        readBuffer(wire, (reader) => reader.table((start, end) => source.slice(start, end)));
      return {
        bytes: api.mm_result_len(wire),
        stages: {
          input: () => copyText(source),
          scan: () => {
            const s = api.mm_profile_scan(pointer, source.length, bits);
            api.mm_scanner_free(s);
            return s;
          },
          model: () => {
            const m = api.mm_profile_finish(scanner);
            api.mm_profile_model_free(m);
            return m;
          },
          encode: () => {
            const b = api.mm_profile_encode(model);
            api.mm_result_free(b);
            return b;
          },
          rust: () => {
            const s = api.mm_profile_scan(pointer, source.length, bits);
            const m = api.mm_profile_finish(s);
            api.mm_profile_model_free(m);
            api.mm_scanner_free(s);
            return m;
          },
          rustWire: () => {
            const b = api.mm_parse_compact(pointer, source.length, bits);
            api.mm_result_free(b);
            return b;
          },
          decode,
          full: () => core.parseTable(source, options),
        },
        dispose() {
          api.mm_result_free(wire);
          api.mm_profile_model_free(model);
          api.mm_scanner_free(scanner);
          api.mm_free(pointer, source.length);
        },
      };
    },
  };
}
