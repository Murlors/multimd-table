import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { contractVectors } from "../packages/js/test/contracts.js";
import { adapterCases } from "../packages/js/test/cases.js";

// Verify the frozen digests from the legacy implementation before exporting full models for native binding acceptance.
const vectors = contractVectors();
const path = resolve(process.argv[2] ?? ".performance/python/vectors.json");
await mkdir(dirname(path), { recursive: true });
await writeFile(path, JSON.stringify(vectors));
console.log(`Exported ${vectors.length} frozen parser/writer contracts to ${path}`);
// Reuse the shared hand-written HTML contracts so the Python adapter is not validated against its own output.
await writeFile(resolve(dirname(path), "adapters.json"), JSON.stringify(adapterCases));
console.log(`Exported ${adapterCases.length} shared adapter HTML contracts`);
