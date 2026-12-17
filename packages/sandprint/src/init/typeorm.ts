import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { DataSource, EntityMetadata } from "typeorm";
import type { ColumnMetadata } from "typeorm/metadata/ColumnMetadata.js";
import { type Analysis, type AnalyzeOptions, analyzeModel, type ModelTable, type OnDelete } from "./model.js";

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

function preferred(a: EntityMetadata, b: EntityMetadata): number {
  const junction = (m: EntityMetadata) => (m.tableType === "junction" ? 1 : 0);
  return junction(a) - junction(b) || b.columns.length - a.columns.length || a.name.localeCompare(b.name);
}

export function typeormModel(metadatas: EntityMetadata[]): ModelTable[] {
  const byTable = new Map<string, EntityMetadata[]>();
  for (const meta of metadatas) byTable.set(meta.tablePath, [...(byTable.get(meta.tablePath) ?? []), meta]);

  const map = new Map<EntityMetadata, ModelTable>();
  const owners = new Map<ModelTable, EntityMetadata>();
  const readFrom: EntityMetadata[] = [];
  for (const group of byTable.values()) {
    const sorted = [...group].sort(preferred);
    const main = sorted[0]!;
    const table: ModelTable = {
      source: 0,
      ref: main.name,
      dbName: main.tableName,
      junction: main.tableType === "junction",
      columns: main.columns.map((c) => ({
        key: propertyOf(c, main),
        dbName: c.databaseName,
        primary: c.isPrimary && main.tableType !== "junction",
        boolean: c.type === Boolean || c.type === "boolean" || c.type === "bool",
        notNull: !c.isNullable,
        indexed:
          c.isPrimary ||
          main.indices.some((i) => i.columns[0] === c) ||
          main.uniques.some((u) => u.columns[0] === c) ||
          (c.relationMetadata?.isOneToOne ?? false),
      })),
      foreignKeys: [],
    };
    owners.set(table, main);
    for (const meta of group) map.set(meta, table);
    readFrom.push(...sorted.filter((m) => m === main || (m.tableType !== "junction" && main.tableType !== "junction")));
  }
  for (const meta of readFrom) {
    const table = map.get(meta)!;
    for (const fk of meta.foreignKeys) {
      const target = map.get(fk.referencedEntityMetadata);
      const column = fk.columns[0];
      if (!target || !column) continue;
      const key = propertyOf(column, meta);
      if (owners.get(table) !== meta && (!table.columns.some((c) => c.key === key) || table.foreignKeys.some((f) => f.columnKey === key))) continue;
      const referencedColumn = column.referencedColumn;
      table.foreignKeys.push({
        columnKey: key,
        targetKey: referencedColumn ? propertyOf(referencedColumn, referencedColumn.entityMetadata) : undefined,
        target,
        onDelete: fk.onDelete ? (fk.onDelete.toLowerCase() as OnDelete) : undefined,
        unique: Boolean(column.relationMetadata?.isOneToOne) || meta.uniques.some((u) => u.columns.length === 1 && u.columns[0] === column),
      });
    }
  }
  return [...owners.keys()];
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

function isOptions(value: unknown): value is { type: string; entities: unknown } {
  return Boolean(value && typeof value === "object" && typeof (value as { type?: unknown }).type === "string" && "entities" in value);
}

export type Picked = { name: string; dataSource: DataSource } | { name: string; options: { type: string; entities: unknown } };

export function pickDataSource(module: Record<string, unknown>): Picked {
  const entries = Object.entries(module).sort(([a], [b]) => (a === "default" ? 1 : b === "default" ? -1 : 0));
  for (const [name, value] of entries) {
    if (isDataSource(value)) return { name, dataSource: value };
  }
  const sameAsDefault = entries.find(([name, value]) => name !== "default" && value === module.default && isOptions(value));
  const options = sameAsDefault ?? [...entries].reverse().find(([, value]) => isOptions(value));
  if (options) return { name: options[0], options: options[1] as { type: string; entities: unknown } };
  throw new Error("Sandprint: no TypeORM DataSource or DataSource options export found in that file");
}

export async function loadMetadatas(dataSource: DataSource): Promise<EntityMetadata[]> {
  if (dataSource.isInitialized) return [...dataSource.entityMetadatas];
  const Ctor = dataSource.constructor as new (options: unknown) => DataSource;
  const entitiesOnly = new Ctor({ ...dataSource.options, migrations: [], subscribers: [] });
  await (entitiesOnly as unknown as { buildMetadatas(): Promise<void> }).buildMetadatas();
  return [...entitiesOnly.entityMetadatas];
}
