import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { DataSource, EntityMetadata } from "typeorm";
import type { ColumnMetadata } from "typeorm/metadata/ColumnMetadata.js";
import { analyzeModel, type Analysis, type AnalyzeOptions, type ModelTable } from "./model.js";

const COMMON_PATHS = [
  "src/data-source.ts",
  "src/data-source.js",
  "data-source.ts",
  "data-source.js",
  "src/database/data-source.ts",
  "src/db/data-source.ts",
  "ormconfig.ts",
  "ormconfig.js",
];

function propertyOf(column: ColumnMetadata, meta: EntityMetadata): string {
  if (meta.tableType === "junction") return column.propertyPath;
  return column.relationMetadata ? column.relationMetadata.propertyPath : column.propertyPath;
}

export function typeormModel(metadatas: EntityMetadata[]): ModelTable[] {
  const map = new Map<EntityMetadata, ModelTable>();
  for (const meta of metadatas) {
    map.set(meta, {
      source: 0,
      ref: meta.name,
      dbName: meta.tableName,
      junction: meta.tableType === "junction",
      columns: meta.columns.map((c) => ({ key: propertyOf(c, meta), dbName: c.databaseName, primary: c.isPrimary && meta.tableType !== "junction" })),
      foreignKeys: [],
    });
  }
  for (const meta of metadatas) {
    for (const fk of meta.foreignKeys) {
      const target = map.get(fk.referencedEntityMetadata);
      const column = fk.columns[0];
      if (target && column) map.get(meta)!.foreignKeys.push({ columnKey: propertyOf(column, meta), target });
    }
  }
  return [...map.values()];
}

export function analyzeTypeOrm(metadatas: EntityMetadata[], options: AnalyzeOptions = {}): Analysis {
  if (metadatas.length === 0) throw new Error("Sandprint: the data source has no entities");
  return analyzeModel(typeormModel(metadatas), { keyBy: "dbName", ...options });
}

export function findDataSourcePath(cwd: string, explicit?: string): string | null {
  if (explicit) return resolve(cwd, explicit);
  const pkgFile = join(cwd, "package.json");
  if (existsSync(pkgFile)) {
    const scripts = (JSON.parse(readFileSync(pkgFile, "utf8")) as { scripts?: Record<string, string> }).scripts ?? {};
    for (const script of Object.values(scripts)) {
      const match = /typeorm[^&|;]*?\s(?:-d|--dataSource|--data-source)[\s=]+(\S+)/.exec(script);
      if (match?.[1]) return resolve(cwd, match[1]);
    }
  }
  const common = COMMON_PATHS.map((p) => join(cwd, p)).find(existsSync);
  return common ?? null;
}

function isDataSource(value: unknown): value is DataSource {
  return Boolean(
    value &&
      typeof value === "object" &&
      "options" in value &&
      "entityMetadatas" in value &&
      typeof (value as { buildMetadatas?: unknown }).buildMetadatas === "function",
  );
}

export function pickDataSource(module: Record<string, unknown>): { name: string; dataSource: DataSource } {
  const entries = Object.entries(module).sort(([a], [b]) => (a === "default" ? 1 : b === "default" ? -1 : 0));
  for (const [name, value] of entries) {
    if (isDataSource(value)) return { name, dataSource: value };
  }
  throw new Error("Sandprint: no TypeORM DataSource export found in that file");
}

export async function loadMetadatas(dataSource: DataSource): Promise<EntityMetadata[]> {
  if (!dataSource.isInitialized) {
    await (dataSource as unknown as { buildMetadatas(): Promise<void> }).buildMetadatas();
  }
  return [...dataSource.entityMetadatas];
}
