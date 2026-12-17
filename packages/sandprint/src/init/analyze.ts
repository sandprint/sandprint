import { type Column, getTableColumns, getTableName, is, Table } from "drizzle-orm";
import { MySqlTable, getTableConfig as mysqlConfig } from "drizzle-orm/mysql-core";
import { PgTable, getTableConfig as pgConfig } from "drizzle-orm/pg-core";
import { SQLiteTable, getTableConfig as sqliteConfig } from "drizzle-orm/sqlite-core";
import { type Analysis, type AnalyzeOptions, analyzeModel, type ModelTable, type OnDelete } from "./model.js";

export type { Analysis, AnalyzedTable, AnalyzeOptions, SuggestedAction } from "./model.js";

export interface SchemaSource {
  importPath: string;
  module: Record<string, unknown>;
}

interface Reference {
  columns: Column[];
  foreignColumns?: Column[];
  foreignTable: Table;
  onDelete?: OnDelete;
}

function configOf(table: Table) {
  return is(table, PgTable) ? pgConfig(table) : is(table, MySqlTable) ? mysqlConfig(table) : is(table, SQLiteTable) ? sqliteConfig(table) : null;
}

function referencesOf(table: Table): Reference[] {
  const config = configOf(table);
  if (!config) return [];
  return config.foreignKeys.map((fk) => ({ ...(fk.reference() as Reference), onDelete: fk.onDelete as OnDelete | undefined }));
}

function indexedColumns(table: Table): Set<string> {
  const config = configOf(table) as {
    indexes?: { config?: { columns?: unknown[] } }[];
    uniqueConstraints?: { columns?: { name: string }[] }[];
    primaryKeys?: { columns?: { name: string }[] }[];
  } | null;
  const first = (columns: unknown[] | undefined) => {
    const column = columns?.[0] as { name?: unknown } | undefined;
    return typeof column?.name === "string" ? [column.name] : [];
  };
  return new Set([
    ...(config?.indexes ?? []).flatMap((i) => first(i.config?.columns)),
    ...(config?.uniqueConstraints ?? []).flatMap((u) => first(u.columns)),
    ...(config?.primaryKeys ?? []).flatMap((p) => first(p.columns)),
  ]);
}

function tablePrimaryKey(table: Table): Set<string> {
  return new Set((configOf(table)?.primaryKeys[0]?.columns ?? []).map((c) => c.name));
}

export function drizzleModel(sources: SchemaSource[]): ModelTable[] {
  const found: { model: ModelTable; table: Table; columns: Record<string, Column> }[] = [];
  const seen = new Set<Table>();

  sources.forEach((source, index) => {
    for (const [exportName, value] of Object.entries(source.module)) {
      if (!is(value, Table) || seen.has(value)) continue;
      seen.add(value);
      const columns = getTableColumns(value);
      const composite = tablePrimaryKey(value);
      const indexed = indexedColumns(value);
      found.push({
        table: value,
        columns,
        model: {
          source: index,
          ref: exportName,
          dbName: getTableName(value),
          columns: Object.entries(columns).map(([key, c]) => ({
            key,
            dbName: c.name,
            primary: c.primary || composite.has(c.name),
            boolean: c.dataType === "boolean",
            notNull: c.notNull,
            indexed: c.primary || c.isUnique || indexed.has(c.name),
          })),
          foreignKeys: [],
        },
      });
    }
  });

  for (const entry of found) {
    for (const ref of referencesOf(entry.table)) {
      const target = found.find((f) => f.table === ref.foreignTable);
      const column = ref.columns[0];
      const key = column ? Object.entries(entry.columns).find(([, c]) => c === column || c.name === column.name)?.[0] : undefined;
      if (target && key && column) {
        const foreign = ref.foreignColumns?.[0];
        const targetKey = foreign ? Object.entries(target.columns).find(([, c]) => c === foreign || c.name === foreign.name)?.[0] : undefined;
        entry.model.foreignKeys.push({
          columnKey: key,
          targetKey,
          target: target.model,
          onDelete: ref.onDelete,
          unique: column.isUnique || (column.primary && ref.columns.length === 1),
        });
      }
    }
  }

  return found.map((f) => f.model);
}

export function analyzeSchema(sources: SchemaSource[], options: AnalyzeOptions = {}): Analysis {
  const model = drizzleModel(sources);
  if (model.length === 0) throw new Error("Sandprint: no Drizzle tables found in your schema");
  return analyzeModel(model, options);
}
