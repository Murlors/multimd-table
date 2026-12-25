# multimd-table Collaboration Rules

Parsing, canonical writing, and Markdown ecosystem adapters for MultiMarkdown tables. Public APIs, usage, and implementation status are documented in `README.md` and `docs/api.md`.

## Implementation & Layout

- Core table syntax and the writer are implemented in Rust under `crates/core/src/`, called from JavaScript via WASM; `packages/js/src/core.ts` and `packages/js/src/writer.ts` are the public entry points. Do not reintroduce a standalone TypeScript parser or writer.
- `packages/js/src/internal/` manages WASM loading, private wire transport, and host models; `packages/js/src/remark.ts`, `packages/js/src/marked.ts`, and `packages/js/src/markdown-it.ts` only adapt their respective hosts.
- `packages/python/src/multimd_table/` provides the Python API and `packages/python/rust/` only handles PyO3 bindings; the repo root is a private workspace and the published npm package lives in `packages/js/`.
- See `docs/api.md` and `crates/core/README.md` for API, source-range, and transport rules; see `docs/baselines.md` for testing and performance methodology. Read relevant sections before editing.

## Invariants to Preserve

- The npm package is ESM-only with multiple entry points, and public calls remain synchronous after module import; preserve `packages/js/package.json` exports, type declarations, and isolated consumer behavior.
- Source ranges and scanner offsets count UTF-16 code units, preserving lone surrogates, large offsets, and snapshot independence; never substitute UTF-8 byte offsets.
- Syntax belongs to the core, while cell Markdown and outer container semantics belong to the host; preserve each adapter's extensions, renderers, and option semantics without duplicating syntax in bindings.
- Native scanner state must be explicitly released on success, failure, and nested exception paths; call idempotent `dispose()` after the final snapshot read rather than relying on garbage collection.
- Preserve merged-cell origin identity, section boundaries, and valid source ranges; the writer must fail explicitly when input cannot be represented losslessly rather than silently truncating or dropping content.
- `contracts/core-contracts.json` is a frozen compatibility contract from the legacy implementation; do not auto-overwrite it with current output to silence failures. Explain compatibility impact first before reviewing any intentional contract change.

## Development & Verification

- Use Vite+ (`vp`) as the unified toolchain entry and Bun for dependencies and workspace scripts; core development requires Rust, the `wasm32-unknown-unknown` target, and Binaryen (`wasm-opt`). Keep Cargo `--locked`; generated WASM artifacts are managed by the existing scripts.
- Common commands: `vp install`, `vp check`, `vp test`, `vp pack`; for Playground use `vp dev`, `vp build`, `vp preview`. Full verification `vp run verify` includes isolated package consumer checks (also runnable via `vp run verify:package`). Tests and packaging prepare WASM automatically; pick checks proportional to change risk.
- Shared dev tools and `packageManager` are declared only at the root; JS host dependencies, package acceptance, and benchmarks live in `packages/js/`, while the root aggregates tests and cross-package verification. Subpackage `prepack` checks only that package; CI runs the repository gate.
- Run `vp run core:check` for cross-language full-model verification (requires Go and a native compiler); see `packages/python/README.md` for Python acceptance and explicitly report any skipped checks if the environment is unavailable.
- `vp run verify:python` verifies wheels, source installation, and frozen contracts in an isolated environment (requires a Python build environment with `maturin` and `mypy`); use a fresh `--out` directory on repeat runs.
- Benchmark with `vp run bench --out .performance/<new-prefix>` and `vp run bench:compare`; compare on the same machine, runtime, and workloads, separating public end-to-end cost, diagnostic phases, and cold start rather than carrying over old numbers.
- Generated benchmark reports and vectors live under ignored `.performance/`, and Rust build outputs under `crates/core/target/`; keep source, tests, docs, and generated artifacts cleanly separated.

## Commits, Comments & Releases

- Write repository commit messages as English Conventional Commits, and write code comments, JSDoc, and docstrings in English (preserving CJK strings in Unicode test fixtures).
- Verify package versions, Git tags, local builds, npm/PyPI releases, and downstream app updates independently; local source changes do not imply npm, PyPI, or downstream apps are on the new version.
- Only commit, push, or publish when explicitly requested by the user. Build forward from the current implementation and contracts rather than maintaining deprecated implementations in parallel.
