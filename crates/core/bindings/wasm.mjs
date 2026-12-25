// Diagnostic probes share the exact same binding implementation as the published entry to prevent codec drift.
export {
  createCore,
  defaults,
  flags,
  encodeWrite,
  expandSection,
} from "../../../packages/js/src/internal/wasm.mjs";
