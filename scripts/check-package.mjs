#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const dir = join(dirname(fileURLToPath(import.meta.url)), "../packages/sandprint");
const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
const output = JSON.parse(execFileSync("npm", ["pack", "--dry-run", "--json"], { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }));
const packed = Array.isArray(output) ? output[0] : (output[pkg.name] ?? output);
const files = new Set(packed.files.map((f) => f.path));

const targets = (value) => (typeof value === "string" ? [value] : Object.values(value).flatMap(targets));
const needed = ["README.md", "LICENSE", "CHANGELOG.md", "package.json", pkg.bin.sandprint, pkg.main, pkg.module, pkg.types, ...targets(pkg.exports)];
const missing = [...new Set(needed.map((f) => f.replace(/^\.\//, "")))].filter((f) => !files.has(f));

if (missing.length > 0) {
  console.error(`The npm package is missing: ${missing.join(", ")}`);
  process.exit(1);
}
console.log(`The npm package has README, LICENSE, CHANGELOG and every entry point (${files.size} files).`);
