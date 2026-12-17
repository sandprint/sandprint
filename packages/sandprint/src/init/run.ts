import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import type { DataSource } from "typeorm";
import { findSchemaPaths, importPath, loadModule, loadSchemas, toSources } from "./load.js";
import type { Analysis } from "./model.js";
import { analyzePrisma, findPrismaSchema, readPrismaSchema } from "./prisma.js";
import { renderConfig, reviewItems } from "./render.js";
import { analyzeTypeOrm, findDataSourcePath, loadMetadatas, pickDataSource } from "./typeorm.js";

export type Orm = "drizzle" | "typeorm" | "prisma";

export interface InitOptions {
  cwd: string;
  orm?: Orm;
  schema?: string[];
  dataSource?: string;
  users?: string;
  db?: string;
  dbExport?: string;
  out?: string;
  force?: boolean;
  print?: boolean;
}

export interface InitResult {
  orm: Orm;
  analysis: Analysis;
  config: string;
  outFile: string;
  written: boolean;
}

const DRIZZLE_CONFIGS = ["drizzle.config.ts", "drizzle.config.mts", "drizzle.config.js", "drizzle.config.mjs"];

function detectOrm(options: Pick<InitOptions, "cwd" | "orm" | "schema" | "dataSource">): Orm {
  if (options.orm) return options.orm;
  if (options.schema?.some((p) => p.endsWith(".prisma"))) return "prisma";
  if (options.schema?.length) return "drizzle";
  if (options.dataSource) return "typeorm";
  if (DRIZZLE_CONFIGS.some((f) => existsSync(join(options.cwd, f)))) return "drizzle";
  if (findPrismaSchema(options.cwd)) return "prisma";
  if (findDataSourcePath(options.cwd)) return "typeorm";
  throw new Error(
    "Sandprint: no drizzle.config, Prisma schema or TypeORM data source found. Pass --schema <path> (Drizzle or Prisma) or --data-source <path> (TypeORM)",
  );
}

const DB_FILES = ["db", "src/db", "lib/db", "src/lib/db", "server/db", "src/server/db", "app/db", "src/app/db", "utils/db", "src/utils/db"];
const PRISMA_FILES = [
  "lib/prisma",
  "src/lib/prisma",
  "prisma/client",
  "src/prisma",
  "server/prisma",
  "src/server/prisma",
  "utils/prisma",
  "src/utils/prisma",
  ...DB_FILES,
];
const EXTENSIONS = [".ts", ".mts", ".js", ".mjs"];

function findDbFile(cwd: string, candidates: string[]): string | undefined {
  for (const base of candidates) {
    for (const name of [base, `${base}/index`]) {
      for (const ext of EXTENSIONS) {
        const file = join(cwd, `${name}${ext}`);
        if (existsSync(file)) return file;
      }
    }
  }
  return undefined;
}

function dbImportFor(options: InitOptions, outFile: string, analysis: Analysis, candidates: string[]): string {
  if (options.db) return importPath(outFile, resolve(options.cwd, options.db));
  const found = findDbFile(options.cwd, candidates);
  if (found) return importPath(outFile, found).replace(/\.(ts|mts|js|mjs)$/, "");
  analysis.warnings.unshift(
    "could not find the file that exports your database client. Fix the import at the top of the config, or run init again with --db <path>",
  );
  return "./db";
}

export type ProjectOptions = Pick<InitOptions, "cwd" | "orm" | "schema" | "dataSource" | "users">;

async function analyzeDrizzleProject(options: ProjectOptions, outFile: string) {
  const paths = await findSchemaPaths(options.cwd, options.schema);
  const sources = toSources(outFile, await loadSchemas(options.cwd, paths));
  const { analyzeSchema } = await import("./analyze.js");
  return { sources, paths, analysis: analyzeSchema(sources, { usersTable: options.users }) };
}

export function entityPatterns(options: unknown): string[] {
  const entities = (options as { entities?: unknown } | undefined)?.entities;
  const list = Array.isArray(entities) ? entities : entities && typeof entities === "object" ? Object.values(entities) : [];
  return list.filter((e): e is string => typeof e === "string");
}

export function typeormScriptDataSource(cwd: string): string | undefined {
  try {
    const scripts = (JSON.parse(readFileSync(join(cwd, "package.json"), "utf8")) as { scripts?: Record<string, string> }).scripts ?? {};
    for (const script of Object.values(scripts)) {
      const match = /\btypeorm(?:-ts-node-\w+)?\b.*?(?:-d|--dataSource)[\s=]+["']?([^\s"']+)/.exec(script);
      if (match) return match[1];
    }
  } catch {}
  return undefined;
}

async function analyzeTypeOrmProject(options: ProjectOptions) {
  const path = findDataSourcePath(options.cwd, options.dataSource);
  if (!path || !existsSync(path)) {
    throw new Error("Sandprint: TypeORM data source not found. Pass it with --data-source ./src/data-source.ts");
  }
  const picked = pickDataSource(await loadModule(options.cwd, path));
  let dataSource: DataSource;
  if ("dataSource" in picked) {
    dataSource = picked.dataSource;
  } else {
    const typeorm = (await loadModule(options.cwd, "typeorm")) as unknown as { DataSource: new (o: unknown) => DataSource };
    dataSource = new typeorm.DataSource(picked.options);
  }
  const metadatas = await loadMetadatas(dataSource);
  if (metadatas.length === 0) {
    const patterns = entityPatterns(dataSource.options);
    const fromScript = typeormScriptDataSource(options.cwd);
    const lines = [`Sandprint: ${relative(options.cwd, path)} loads no entities.`];
    if (patterns.length > 0) lines.push(`Its entities option looks for ${patterns.join(", ")}, relative to that file.`);
    if (patterns.some((p) => /\.js["']?$|\{?js\}?$/.test(p) && !/ts/.test(p))) {
      lines.push("Those patterns only match built .js files, so point Sandprint at the built data source, after running your build.");
    }
    if (fromScript && resolve(options.cwd, fromScript) !== path)
      lines.push(`Your typeorm script in package.json uses ${fromScript}. Try --data-source ${fromScript}`);
    throw new Error(lines.join(" "));
  }
  return { path, picked, analysis: analyzeTypeOrm(metadatas, { usersTable: options.users }), dataSource };
}

function analyzePrismaProject(options: ProjectOptions) {
  const path = findPrismaSchema(options.cwd, options.schema);
  if (!path) throw new Error("Sandprint: Prisma schema not found. Pass it with --schema ./prisma/schema.prisma");
  return { path, analysis: analyzePrisma(readPrismaSchema(path), { usersTable: options.users }) };
}

export async function analyzeProject(options: ProjectOptions): Promise<{ orm: Orm; analysis: Analysis }> {
  const orm = detectOrm(options);
  const { analysis } =
    orm === "typeorm"
      ? await analyzeTypeOrmProject(options)
      : orm === "prisma"
        ? analyzePrismaProject(options)
        : await analyzeDrizzleProject(options, join(options.cwd, "sandprint.config.ts"));
  return { orm, analysis };
}

async function initDrizzle(options: InitOptions, outFile: string): Promise<{ analysis: Analysis; config: string }> {
  const { sources, analysis, paths } = await analyzeDrizzleProject(options, outFile);

  const used = [...new Set([analysis.users.source, ...analysis.tables.flatMap((t) => [t.source, ...(t.via ?? []).map((v) => v.source)])])].sort(
    (a, b) => a - b,
  );
  const remap = new Map(used.map((s, i) => [s, i]));
  analysis.users.source = remap.get(analysis.users.source)!;
  for (const t of analysis.tables) {
    t.source = remap.get(t.source)!;
    for (const v of t.via ?? []) v.source = remap.get(v.source)!;
  }

  const config = renderConfig(analysis, {
    orm: "drizzle",
    schemaImports: used.map((s) => sources[s]!.importPath),
    dbImport: dbImportFor(options, outFile, analysis, [
      ...new Set(paths.map((p) => relative(options.cwd, join(dirname(p), "db")).replace(/\\/g, "/"))),
      ...DB_FILES,
    ]),
    dbExport: options.dbExport,
  });
  return { analysis, config };
}

async function initTypeOrm(options: InitOptions, outFile: string): Promise<{ analysis: Analysis; config: string }> {
  const { path, picked, analysis, dataSource } = await analyzeTypeOrmProject(options);
  const name = picked.name;
  if (!("dataSource" in picked)) {
    analysis.warnings.unshift(
      `${relative(options.cwd, path)} exports DataSource options (${name}), not a DataSource. The config needs a DataSource: create one from these options and pass it with --db and --db-export`,
    );
  }

  const importFile = options.db ? resolve(options.cwd, options.db) : path;
  if (/(^|[\\/])(dist|build|out)[\\/]/.test(relative(options.cwd, importFile))) {
    const patterns = entityPatterns(dataSource.options);
    const builtOnly = patterns.length > 0 && patterns.every((p) => /\.js$|\{?js\}?$/.test(p) && !/ts/.test(p));
    analysis.warnings.unshift(
      builtOnly
        ? `the data source import points to built code (${relative(options.cwd, importFile)}). That is right for this project, because its entities option only matches built .js files. Run your build before any sandprint command`
        : `the data source import points to built code (${relative(options.cwd, importFile)}). If your entities load from source files, change it to your source data source, or pass --db ./src/.../data-source.ts`,
    );
  }
  const config = renderConfig(analysis, {
    orm: "typeorm",
    dataSourceImport: importPath(outFile, importFile).replace(/\.(js|mjs|cjs)$/, ""),
    dataSourceExport: options.dbExport ?? name,
  });
  return { analysis, config };
}

function initPrisma(options: InitOptions, outFile: string): { analysis: Analysis; config: string } {
  const { analysis } = analyzePrismaProject(options);
  const config = renderConfig(analysis, {
    orm: "prisma",
    dbImport: dbImportFor(options, outFile, analysis, PRISMA_FILES),
    dbExport: options.dbExport,
  });
  return { analysis, config };
}

export async function runInit(options: InitOptions): Promise<InitResult> {
  const outFile = resolve(options.cwd, options.out ?? "sandprint.config.ts");
  if (!options.print && !options.force && existsSync(outFile)) {
    throw new Error(`Sandprint: ${outFile} already exists. Use --force to replace it`);
  }
  const orm = detectOrm(options);
  const { analysis, config } =
    orm === "typeorm" ? await initTypeOrm(options, outFile) : orm === "prisma" ? initPrisma(options, outFile) : await initDrizzle(options, outFile);
  if (!options.print) writeFileSync(outFile, config);
  return { orm, analysis, config, outFile, written: !options.print };
}

export function analysisJson(result: InitResult) {
  const { analysis } = result;
  return {
    orm: result.orm,
    users: { table: analysis.users.dbName, id: analysis.users.idColumn, ...(analysis.users.clear ? { clear: analysis.users.clear } : {}) },
    tables: analysis.tables
      .map((t) => ({
        table: t.dbName,
        link: t.linkColumn,
        linkKind: t.linkKind,
        ...(t.via ? { via: t.via.map((v) => `${v.dbName}.${v.column}`) } : {}),
        ...(t.from ? { from: t.from } : {}),
        action: t.action,
        why: t.why,
        ...(t.fields ? { fields: t.fields } : {}),
        ...(t.strip ? { strip: t.strip } : {}),
        ...(t.keepLink ? { keepLink: true } : {}),
        ...(t.after.length > 0 ? { after: [...t.after].sort() } : {}),
      }))
      .sort((a, b) => a.table.localeCompare(b.table)),
    warnings: [...analysis.warnings].sort(),
  };
}

export function summary(result: InitResult): string {
  const { analysis } = result;
  const count = (a: string) => analysis.tables.filter((t) => t.action === a).length;
  const lines = [
    `ORM: ${result.orm}`,
    `Users table: ${analysis.users.dbName}`,
    `Linked tables: ${analysis.tables.length}`,
    `  delete ${count("delete")}, anonymize ${count("anonymize")}, keep ${count("keep")}, unlink ${count("unlink")}, transferOrDelete ${count("transferOrDelete")}, decide ${count("decide")}`,
  ];
  const review = reviewItems(analysis);
  if (review.length > 0) lines.push("", "Review:", ...review.map((r) => `  - ${r}`));
  if (analysis.warnings.length > 0) lines.push("", "Warnings:", ...analysis.warnings.map((w) => `  - ${w}`));
  if (result.written) {
    lines.push("", `Wrote ${result.outFile}`, "Next: fix the items above, then run preview on a test user.");
  }
  return lines.join("\n");
}
