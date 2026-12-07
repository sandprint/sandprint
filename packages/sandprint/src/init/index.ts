import { existsSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { analyzeSchema } from "./analyze.js";
import { findSchemaPaths, importPath, loadModule, loadSchemas, toSources } from "./load.js";
import type { Analysis } from "./model.js";
import { renderConfig, reviewItems } from "./render.js";
import type { DataSource } from "typeorm";
import { analyzeTypeOrm, findDataSourcePath, loadMetadatas, pickDataSource } from "./typeorm.js";

export { analyzeSchema, drizzleModel } from "./analyze.js";
export type { SchemaSource } from "./analyze.js";
export { analyzeModel } from "./model.js";
export type { Analysis, AnalyzedTable, ModelTable, SuggestedAction } from "./model.js";
export { renderConfig, reviewItems } from "./render.js";
export { analyzeTypeOrm, typeormModel } from "./typeorm.js";

export interface InitOptions {
  cwd: string;
  orm?: "drizzle" | "typeorm";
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
  orm: "drizzle" | "typeorm";
  analysis: Analysis;
  config: string;
  outFile: string;
  written: boolean;
}

const DRIZZLE_CONFIGS = ["drizzle.config.ts", "drizzle.config.mts", "drizzle.config.js", "drizzle.config.mjs"];

function detectOrm(options: InitOptions): "drizzle" | "typeorm" {
  if (options.orm) return options.orm;
  if (options.schema?.length) return "drizzle";
  if (options.dataSource) return "typeorm";
  if (DRIZZLE_CONFIGS.some((f) => existsSync(join(options.cwd, f)))) return "drizzle";
  if (findDataSourcePath(options.cwd)) return "typeorm";
  throw new Error("Sandprint: no drizzle.config or TypeORM data source found. Pass --schema <path> (Drizzle) or --data-source <path> (TypeORM)");
}

async function initDrizzle(options: InitOptions, outFile: string): Promise<{ analysis: Analysis; config: string }> {
  const paths = await findSchemaPaths(options.cwd, options.schema);
  const sources = toSources(outFile, await loadSchemas(options.cwd, paths));
  const analysis = analyzeSchema(sources, { usersTable: options.users });

  const used = [...new Set([analysis.users.source, ...analysis.tables.map((t) => t.source)])].sort((a, b) => a - b);
  const remap = new Map(used.map((s, i) => [s, i]));
  analysis.users.source = remap.get(analysis.users.source)!;
  for (const t of analysis.tables) t.source = remap.get(t.source)!;

  const config = renderConfig(analysis, {
    orm: "drizzle",
    schemaImports: used.map((s) => sources[s]!.importPath),
    dbImport: options.db ? importPath(outFile, resolve(options.cwd, options.db)) : "./db",
    dbExport: options.dbExport,
  });
  return { analysis, config };
}

async function initTypeOrm(options: InitOptions, outFile: string): Promise<{ analysis: Analysis; config: string }> {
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
  const name = picked.name;
  const analysis = analyzeTypeOrm(await loadMetadatas(dataSource), { usersTable: options.users });
  if (!("dataSource" in picked)) {
    analysis.warnings.unshift(
      `${relative(options.cwd, path)} exports DataSource options (${name}), not a DataSource. The config needs a DataSource: create one from these options and pass it with --db and --db-export`,
    );
  }

  const importFile = options.db ? resolve(options.cwd, options.db) : path;
  if (/(^|[\\/])(dist|build|out)[\\/]/.test(relative(options.cwd, importFile))) {
    analysis.warnings.unshift(
      `the data source import points to built code (${relative(options.cwd, importFile)}). Change it to your source file, or pass --db ./src/.../data-source.ts`,
    );
  }
  const config = renderConfig(analysis, {
    orm: "typeorm",
    dataSourceImport: importPath(outFile, importFile).replace(/\.(js|mjs|cjs)$/, ""),
    dataSourceExport: options.dbExport ?? name,
  });
  return { analysis, config };
}

export async function runInit(options: InitOptions): Promise<InitResult> {
  const outFile = resolve(options.cwd, options.out ?? "sandprint.config.ts");
  if (!options.print && !options.force && existsSync(outFile)) {
    throw new Error(`Sandprint: ${outFile} already exists. Use --force to replace it`);
  }
  const orm = detectOrm(options);
  const { analysis, config } = orm === "typeorm" ? await initTypeOrm(options, outFile) : await initDrizzle(options, outFile);
  if (!options.print) writeFileSync(outFile, config);
  return { orm, analysis, config, outFile, written: !options.print };
}

export function analysisJson(result: InitResult) {
  const { analysis } = result;
  return {
    orm: result.orm,
    users: { table: analysis.users.dbName, id: analysis.users.idColumn },
    tables: analysis.tables
      .map((t) => ({
        table: t.dbName,
        link: t.linkColumn,
        linkKind: t.linkKind,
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
    `  delete ${count("delete")}, anonymize ${count("anonymize")}, keep ${count("keep")}, transferOrDelete ${count("transferOrDelete")}, decide ${count("decide")}`,
  ];
  const review = reviewItems(analysis);
  if (review.length > 0) lines.push("", "Review:", ...review.map((r) => `  - ${r}`));
  if (analysis.warnings.length > 0) lines.push("", "Warnings:", ...analysis.warnings.map((w) => `  - ${w}`));
  if (result.written) {
    lines.push("", `Wrote ${result.outFile}`, "Next: fix the items above, then run preview on a test user.");
  }
  return lines.join("\n");
}
