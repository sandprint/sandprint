#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const here = dirname(fileURLToPath(import.meta.url));
const cli = join(here, "../../packages/sandprint/dist/cli/index.js");
const work = process.env.SANDPRINT_HARNESS_DIR ?? join(here, ".work");
const resultsDir = join(here, "results");

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { update: { type: "boolean" }, help: { type: "boolean", short: "h" } },
});

if (values.help) {
  console.log(`node harness/public-schemas/run.mjs [name...] [--update]

Runs "sandprint init --json" on pinned public projects and compares the result with the reviewed file in results/.
  name       Run only these targets
  --update   Save the new results instead of comparing. Review the diff before you commit it.`);
  process.exit(0);
}

if (!existsSync(cli)) {
  console.error("Build Sandprint first: pnpm build");
  process.exit(1);
}

const all = JSON.parse(readFileSync(join(here, "targets.json"), "utf8"));
const unknown = positionals.filter((p) => !all.some((t) => t.name === p));
if (unknown.length > 0) {
  console.error(`Unknown target: ${unknown.join(", ")}`);
  process.exit(1);
}
const targets = positionals.length > 0 ? all.filter((t) => positionals.includes(t.name)) : all;

function sh(command, cwd, env = {}) {
  return spawnSync("bash", ["-c", command], {
    cwd,
    env: { ...process.env, CI: "true", ...env },
    encoding: "utf8",
    maxBuffer: 1 << 28,
  });
}

function must(command, cwd) {
  const r = sh(command, cwd);
  if (r.status !== 0) throw new Error(`"${command}" failed:\n${(r.stderr || r.stdout).trim().split("\n").slice(-15).join("\n")}`);
}

function checkout(target) {
  const dir = join(work, `${target.repo.replace("/", "_")}@${target.commit.slice(0, 12)}${target.sparse ? "-sparse" : ""}`);
  if (!existsSync(join(dir, ".git"))) {
    mkdirSync(dir, { recursive: true });
    must("git init -q", dir);
    if (target.sparse) must(`git sparse-checkout set --no-cone ${target.sparse.map((p) => JSON.stringify(p)).join(" ")}`, dir);
    must(`git fetch -q --depth 1 ${target.sparse ? "--filter=blob:none " : ""}https://github.com/${target.repo} ${target.commit}`, dir);
    must("git -c advice.detachedHead=false checkout -q FETCH_HEAD", dir);
  }
  return dir;
}

function setup(target, cwd) {
  const steps = target.setup ?? [];
  const marker = join(cwd, `.sandprint-setup-${createHash("sha256").update(JSON.stringify(steps)).digest("hex").slice(0, 12)}`);
  if (existsSync(marker)) return;
  for (const step of steps) must(step, cwd);
  writeFileSync(marker, "");
}

function analyze(target) {
  const cwd = join(checkout(target), target.dir ?? ".");
  setup(target, cwd);
  const node = [...(target.node ?? []), JSON.stringify(cli), "init", "--json", ...target.args.map((a) => JSON.stringify(a))].join(" ");
  const r = sh(`node ${node}`, cwd, target.env);
  const lines = r.stdout.split("\n");
  const start = lines.indexOf("{");
  if (r.status === 0 && start >= 0) return JSON.parse(lines.slice(start).join("\n"));
  return { error: (r.stderr || r.stdout).trim().split("\n")[0] };
}

function record(target, result) {
  return { repo: `https://github.com/${target.repo}`, commit: target.commit, license: target.license, dir: target.dir ?? ".", result };
}

function diff(saved, fresh) {
  const tmp = mkdtempSync(join(tmpdir(), "sandprint-harness-"));
  writeFileSync(join(tmp, "reviewed.json"), saved);
  writeFileSync(join(tmp, "new.json"), fresh);
  return sh("git diff --no-index --no-color reviewed.json new.json", tmp).stdout;
}

mkdirSync(resultsDir, { recursive: true });
let failed = 0;

for (const target of targets) {
  const file = join(resultsDir, `${target.name}.json`);
  let fresh;
  try {
    fresh = `${JSON.stringify(record(target, analyze(target)), null, 2)}\n`;
  } catch (error) {
    failed++;
    console.log(`FAIL  ${target.name}: setup failed\n${error.message}\n`);
    continue;
  }
  if (values.update) {
    writeFileSync(file, fresh);
    console.log(`saved ${target.name}`);
    continue;
  }
  if (!existsSync(file)) {
    failed++;
    console.log(`FAIL  ${target.name}: no reviewed result yet. Run with --update and review it\n`);
    continue;
  }
  const saved = readFileSync(file, "utf8");
  if (saved === fresh) {
    console.log(`ok    ${target.name}`);
  } else {
    failed++;
    console.log(`FAIL  ${target.name}: result changed\n${diff(saved, fresh)}`);
  }
}

if (failed > 0) {
  console.log(`${failed} of ${targets.length} targets changed or failed. If a change is right, run with --update and commit the reviewed result.`);
  process.exit(1);
}
