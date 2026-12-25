import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Share the locked Rust build and wasm-opt -O3 post-optimization across test and pack, updating the standalone WASM only when bytes change. */
export default async function prepareWasm(): Promise<void> {
  const root = fileURLToPath(new URL("../", import.meta.url));
  execFileSync(
    "cargo",
    [
      "build",
      "--locked",
      "--release",
      "--target",
      "wasm32-unknown-unknown",
      "--manifest-path",
      resolve(root, "crates/core/Cargo.toml"),
    ],
    { cwd: root, stdio: "inherit" },
  );
  const rawPath = resolve(
    root,
    "crates/core/target/wasm32-unknown-unknown/release/multimd_table_core.wasm",
  );
  // Use a unique temporary output path to avoid overwrite races when multiple test projects run concurrently.
  const optPath = resolve(
    root,
    `crates/core/target/wasm32-unknown-unknown/release/multimd_table_core.${randomUUID()}.opt.wasm`,
  );
  let bytes: Buffer;
  try {
    try {
      execFileSync(
        "wasm-opt",
        [
          "-O3",
          "--enable-bulk-memory",
          "--enable-sign-ext",
          "--enable-nontrapping-float-to-int",
          "--enable-multivalue",
          rawPath,
          "-o",
          optPath,
        ],
        { cwd: root, stdio: "inherit" },
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        throw new Error(
          "wasm-opt (Binaryen) is required to build core.wasm; install binaryen (e.g. `brew install binaryen` or `apt install binaryen`).",
          { cause: error },
        );
      }
      throw error;
    }
    bytes = await readFile(optPath);
  } finally {
    await rm(optPath, { force: true });
  }
  const path = resolve(root, "packages/js/src/internal/core.wasm");
  const previous = await readFile(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return Buffer.alloc(0);
  });
  if (!bytes.equals(previous)) {
    const staged = `${path}.${randomUUID()}.tmp`;
    try {
      await writeFile(staged, bytes);
      await rename(staged, path);
    } catch (error) {
      await rm(staged, { force: true });
      throw error;
    }
  }
  console.log(`Rust/WASM: ${bytes.length} bytes`);
}

if (import.meta.main) await prepareWasm();
