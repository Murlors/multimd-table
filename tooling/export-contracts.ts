import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { contractVectors } from "../packages/js/test/contracts.js";
import { adapterCases } from "../packages/js/test/cases.js";

// 先核验旧实现的冻结摘要，再导出完整模型供原生语言绑定验收。
const vectors = contractVectors();
const path = resolve(process.argv[2] ?? ".performance/python/vectors.json");
await mkdir(dirname(path), { recursive: true });
await writeFile(path, JSON.stringify(vectors));
console.log(`Exported ${vectors.length} frozen parser/writer contracts to ${path}`);
// 复用共享手写 HTML 契约，避免 Python 适配器以自身输出作为验收依据。
await writeFile(resolve(dirname(path), "adapters.json"), JSON.stringify(adapterCases));
console.log(`Exported ${adapterCases.length} shared adapter HTML contracts`);
