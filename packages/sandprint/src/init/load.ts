import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, extname, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createJiti } from "jiti";
import type { SchemaSource } from "./analyze.js";
import { decoratorRequire } from "./decorators.js";

const CONFIG_FILES = ["drizzle.config.ts", "drizzle.config.mts", "drizzle.config.js", "drizzle.config.mjs"];
const CODE = new Set([".ts", ".mts", ".cts", ".js", ".mjs", ".cjs"]);

type PathsConfig = { baseUrl?: string; paths?: Record<string, string[]> };

function readPaths(cwd: string): { base: string; paths: Record<string, string[]> } | null {
  try {
    const ts = createRequire(join(cwd, "package.json"))("typescript") as {
      findConfigFile(dir: string, exists: (p: string) => boolean): string | undefined;
      readConfigFile(path: string, read: (p: string) => string | undefined): { config?: unknown };
      parseJsonConfigFileContent(config: unknown, host: unknown, dir: string): { options: PathsConfig & { pathsBasePath?: string } };
      sys: { fileExists(p: string): boolean; readFile(p: string): string | undefined };
    };
    const file = ts.findConfigFile(cwd, ts.sys.fileExists);
    if (file) {
      const { options } = ts.parseJsonConfigFileContent(ts.readConfigFile(file, ts.sys.readFile).config, ts.sys, dirname(file));
      if (options.paths) return { base: options.baseUrl ?? options.pathsBasePath ?? dirname(file), paths: options.paths };
      return null;
    }
  } catch {}
  const file = join(cwd, "tsconfig.json");
  if (!existsSync(file)) return null;
  try {
    const text = readFileSync(file, "utf8")
      .replace(/\/\*[\s\S]*?\*\/|(^|[^:"])\/\/.*$/gm, "$1")
      .replace(/,(\s*[}\]])/g, "$1");
    const options = (JSON.parse(text) as { compilerOptions?: PathsConfig }).compilerOptions;
    if (!options?.paths) return null;
    return { base: resolve(cwd, options.baseUrl ?? "."), paths: options.paths };
  } catch {
    return null;
  }
}

export function tsconfigAliases(cwd: string): Record<string, string> {
  const found = readPaths(cwd);
  if (!found) return {};
  const alias: Record<string, string> = {};
  for (const [pattern, targets] of Object.entries(found.paths)) {
    const target = targets[0];
    if (!target) continue;
    if (pattern.endsWith("/*") && target.endsWith("/*")) alias[pattern.slice(0, -2)] = resolve(found.base, target.slice(0, -2));
    else if (!pattern.includes("*")) alias[pattern] = resolve(found.base, target).replace(/\.(ts|tsx|mts|cts|js)$/, "");
  }
  return alias;
}

function jiti(cwd: string) {
  return createJiti(pathToFileURL(join(cwd, "sandprint-init.js")).href, { interopDefault: true, alias: tsconfigAliases(cwd) });
}

export async function findSchemaPaths(cwd: string, explicit?: string[]): Promise<string[]> {
  if (explicit && explicit.length > 0) return explicit.map((p) => resolve(cwd, p));

  const configFile = CONFIG_FILES.map((f) => join(cwd, f)).find(existsSync);
  if (!configFile) {
    throw new Error("Sandprint: no drizzle.config found. Pass your schema with --schema ./src/db/schema.ts");
  }
  const config = (await jiti(cwd).import(configFile, { default: true })) as { schema?: string | string[] };
  if (!config?.schema) throw new Error(`Sandprint: ${relative(cwd, configFile)} has no "schema" field`);

  const base = dirname(configFile);
  return (Array.isArray(config.schema) ? config.schema : [config.schema]).map((p) => resolve(base, p));
}

function expand(path: string): string[] {
  if (path.includes("*")) {
    throw new Error(`Sandprint: glob patterns are not supported yet (${path}). Pass files or a folder with --schema`);
  }
  if (!existsSync(path)) throw new Error(`Sandprint: schema not found at ${path}`);
  if (!statSync(path).isDirectory()) return [path];
  return readdirSync(path)
    .filter((f) => CODE.has(extname(f)) && !f.endsWith(".d.ts") && !/\.(test|spec)\./.test(f))
    .map((f) => join(path, f));
}

export async function loadSchemas(cwd: string, paths: string[]): Promise<{ file: string; module: Record<string, unknown> }[]> {
  const loader = jiti(cwd);
  const files = paths.flatMap(expand);
  const out = [];
  for (const file of files) {
    out.push({ file, module: (await loader.import(file)) as Record<string, unknown> });
  }
  return out;
}

export async function loadModule(cwd: string, file: string): Promise<Record<string, unknown>> {
  const load = decoratorRequire(cwd);
  if (load) return load(file) as Record<string, unknown>;
  return (await jiti(cwd).import(file)) as Record<string, unknown>;
}

export function importPath(fromFile: string, toFile: string): string {
  let rel = relative(dirname(fromFile), toFile)
    .replace(/\\/g, "/")
    .replace(/\.(ts|mts|cts)$/, "");
  if (!rel.startsWith(".")) rel = `./${rel}`;
  return rel;
}

export function toSources(outFile: string, loaded: { file: string; module: Record<string, unknown> }[]): SchemaSource[] {
  return loaded.map((l) => ({ importPath: importPath(outFile, l.file), module: l.module }));
}
