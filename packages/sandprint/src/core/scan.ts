import { STORE_TABLES } from "./store.js";
import type { Row, ScanHit } from "./types.js";

type Sql = { dialect: "postgres" | "mysql" | "sqlite"; run(text: string, params: unknown[]): Promise<Row[]> };
type Column = { schema: string | null; table: string; column: string };

export const MIN_SCAN_LENGTH = 4;

const SANDPRINT_TABLES = new Set<string>(Object.values(STORE_TABLES));

function quote(dialect: Sql["dialect"], name: string): string {
  return dialect === "mysql" ? `\`${name.replace(/`/g, "``")}\`` : `"${name.replace(/"/g, '""')}"`;
}

async function textColumns(sql: Sql): Promise<Column[]> {
  if (sql.dialect === "postgres") {
    const rows = await sql.run(
      `select c.table_schema as s, c.table_name as t, c.column_name as c from information_schema.columns c
join information_schema.tables x on x.table_schema = c.table_schema and x.table_name = c.table_name
where x.table_type = 'BASE TABLE' and c.table_schema not in ('pg_catalog', 'information_schema') and c.table_schema not like 'pg_toast%'
and (c.data_type in ('text', 'character varying', 'character', 'json', 'jsonb', 'uuid', 'ARRAY') or c.udt_name = 'citext')
order by c.table_schema, c.table_name, c.ordinal_position`,
      [],
    );
    return rows.map((r) => ({ schema: String(r.s), table: String(r.t), column: String(r.c) }));
  }
  if (sql.dialect === "mysql") {
    const rows = await sql.run(
      `select c.table_name as t, c.column_name as c from information_schema.columns c
join information_schema.tables x on x.table_schema = c.table_schema and x.table_name = c.table_name
where x.table_type = 'BASE TABLE' and c.table_schema = database()
and c.data_type in ('char', 'varchar', 'tinytext', 'text', 'mediumtext', 'longtext', 'json')
order by c.table_name, c.ordinal_position`,
      [],
    );
    return rows.map((r) => ({ schema: null, table: String(r.t ?? r.TABLE_NAME), column: String(r.c ?? r.COLUMN_NAME) }));
  }
  const tables = await sql.run("select name from sqlite_master where type = 'table' and name not like 'sqlite_%' order by name", []);
  const columns: Column[] = [];
  for (const { name } of tables) {
    const info = await sql.run("select name, type from pragma_table_info(?)", [name]);
    for (const c of info) {
      if (/char|clob|text|json|uuid|^$/i.test(String(c.type ?? ""))) columns.push({ schema: null, table: String(name), column: String(c.name) });
    }
  }
  return columns;
}

function pattern(value: string): string {
  return `%${value.toLowerCase().replace(/[!%_]/g, (c) => `!${c}`)}%`;
}

export async function scanDatabase(sql: Sql, values: { label: string; value: string }[]): Promise<{ tables: number; columns: number; found: ScanHit[] }> {
  const columns = (await textColumns(sql)).filter((c) => !SANDPRINT_TABLES.has(c.table));
  const byTable = new Map<string, Column[]>();
  for (const c of columns) {
    const key = c.schema && c.schema !== "public" ? `${c.schema}.${c.table}` : c.table;
    byTable.set(key, [...(byTable.get(key) ?? []), c]);
  }
  const found: ScanHit[] = [];
  if (values.length === 0) return { tables: byTable.size, columns: columns.length, found };
  const text = sql.dialect === "mysql" ? "char" : "text";
  for (const [name, list] of byTable) {
    const first = list[0]!;
    const from = first.schema ? `${quote(sql.dialect, first.schema)}.${quote(sql.dialect, first.table)}` : quote(sql.dialect, first.table);
    const parts: string[] = [];
    const params: unknown[] = [];
    list.forEach((c, i) => {
      values.forEach((_, j) => {
        parts.push(`sum(case when lower(cast(${quote(sql.dialect, c.column)} as ${text})) like ? escape '!' then 1 else 0 end) as h${i}_${j}`);
        params.push(pattern(values[j]!.value));
      });
    });
    const [row] = await sql.run(`select ${parts.join(", ")} from ${from}`, params);
    list.forEach((c, i) => {
      values.forEach((v, j) => {
        const rows = Number(row?.[`h${i}_${j}`] ?? 0);
        if (rows > 0) found.push({ table: name, column: c.column, value: v.label, rows });
      });
    });
  }
  return { tables: byTable.size, columns: columns.length, found };
}
