#!/usr/bin/env node
/**
 * Dual build: ESM in dist/esm (with .d.ts in dist/types) and CommonJS in dist/cjs.
 *
 * The CJS output needs its own package.json with {"type": "commonjs"} because the
 * root package is ESM; without it Node would read dist/cjs/*.js as ES modules.
 */
import { mkdir, writeFile, rm } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const run = (args) => {
  const result = spawnSync(process.execPath, args, { cwd: root, stdio: "inherit" });
  if (result.status !== 0) process.exit(result.status ?? 1);
};

// `tsc` from the local install; fall back to the one on PATH.
const tscBin = join(root, "node_modules", "typescript", "bin", "tsc");
const tsc = (project) => {
  try {
    run([tscBin, "-p", project]);
  } catch {
    run([join(root, "node_modules", ".bin", "tsc"), "-p", project]);
  }
};

await rm(join(root, "dist"), { recursive: true, force: true });
await mkdir(join(root, "dist", "cjs"), { recursive: true });

tsc("tsconfig.esm.json");
tsc("tsconfig.cjs.json");

await writeFile(
  join(root, "dist", "cjs", "package.json"),
  `${JSON.stringify({ type: "commonjs" }, null, 2)}\n`,
  "utf8",
);

console.log("built dist/esm, dist/cjs and dist/types");
