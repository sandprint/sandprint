import { and, type Column, count, eq, getTableColumns, getTableName, inArray, is, isNull, or, type SQL, sql, Table } from "drizzle-orm";
import { MySqlDialect, MySqlTable, getTableConfig as mysqlConfig } from "drizzle-orm/mysql-core";
import { PgDialect, PgTable, getTableConfig as pgConfig } from "drizzle-orm/pg-core";
import { SQLiteTable, getTableConfig as sqliteConfig } from "drizzle-orm/sqlite-core";
import { type Dialect, type RunSql, sqlStore } from "../core/store.js";
import type { DbAdapter, DbTx, Row, WhereValue } from "../core/types.js";

type Query = PromiseLike<unknown> & {
  from(table: Table): Query;
  where(condition: unknown): Query;
  set(values: Row): Query;
};

interface DrizzleDb {
  select(fields?: Record<string, unknown>): Query;
  update(table: Table): Query;
  delete(table: Table): Query;
  transaction<T>(fn: (tx: DrizzleDb) => Promise<T>, config?: { isolationLevel?: string }): Promise<T>;
}

export interface DrizzleLike {
  select(...args: any[]): any;
  update(...args: any[]): any;
  delete(...args: any[]): any;
  transaction(fn: (tx: any) => Promise<any>, ...rest: any[]): Promise<any>;
}

export interface DrizzlePath {
  readonly sandprintPath: readonly Column[];
}

export interface DrizzleKeyed {
  readonly sandprintKeyed: { base: DrizzleLink; table: Table; columns: Column[]; rows: unknown[][] };
}

export interface DrizzleFiltered {
  readonly sandprintFiltered: { base: Column | DrizzlePath; where: Record<string, WhereValue> };
}

export type DrizzleLink = Column | DrizzlePath | DrizzleKeyed | DrizzleFiltered;

function isFiltered(link: DrizzleLink): link is DrizzleFiltered {
  return Boolean((link as DrizzleFiltered).sandprintFiltered);
}

function unfiltered(link: DrizzleLink): DrizzleLink {
  return isFiltered(link) ? link.sandprintFiltered.base : link;
}

export function path(...steps: Column[]): DrizzlePath {
  if (steps.length < 2) throw new Error("Sandprint: path() needs at least two columns, for example path(messages.chatId, chats.userId)");
  return { sandprintPath: steps };
}

function isPath(link: DrizzleLink): link is DrizzlePath {
  return Array.isArray((link as DrizzlePath).sandprintPath);
}

function describeLink(link: DrizzleLink): string {
  if (isKeyed(link)) return describeLink(link.sandprintKeyed.base);
  if (isFiltered(link)) return `${describeLink(link.sandprintFiltered.base)} where ${JSON.stringify(link.sandprintFiltered.where)}`;
  const columns = isPath(link) ? link.sandprintPath : [link];
  return columns.map((c) => `${getTableName(tableOfColumn(c))}.${c.name}`).join(" > ");
}

function isKeyed(link: DrizzleLink): link is DrizzleKeyed {
  return Boolean((link as DrizzleKeyed).sandprintKeyed);
}

function tableOfColumn(column: Column): Table {
  const table = (column as unknown as { table?: unknown }).table;
  if (!is(table, Table)) {
    throw new Error("Sandprint: link must be a Drizzle column, for example sessions.userId");
  }
  return table;
}

function tableOf(link: DrizzleLink): Table {
  if (isKeyed(link)) return link.sandprintKeyed.table;
  if (isFiltered(link)) return tableOf(link.sandprintFiltered.base);
  return tableOfColumn(isPath(link) ? link.sandprintPath[0]! : link);
}

function configOf(table: Table) {
  return is(table, PgTable) ? pgConfig(table) : is(table, MySqlTable) ? mysqlConfig(table) : is(table, SQLiteTable) ? sqliteConfig(table) : null;
}

function foreignKeys(table: Table): { columns: Column[]; foreignColumns: Column[] }[] {
  const config = configOf(table);
  return config ? config.foreignKeys.map((fk) => fk.reference() as { columns: Column[]; foreignColumns: Column[] }) : [];
}

function primaryColumns(table: Table): Column[] {
  const config = configOf(table);
  const composite = config?.primaryKeys[0]?.columns;
  const columns = Object.values(getTableColumns(table));
  if (composite?.length) return composite.map((c) => columns.find((own) => own.name === c.name) ?? (c as Column));
  return columns.filter((c) => c.primary);
}

function referenced(from: Column, to: Table): Column {
  const fk = foreignKeys(tableOfColumn(from)).find(
    (f) =>
      f.columns[0] &&
      (f.columns[0] === from || f.columns[0].name === from.name) &&
      f.foreignColumns[0] &&
      getTableName(tableOfColumn(f.foreignColumns[0])) === getTableName(to),
  );
  if (fk) {
    const target = fk.foreignColumns[0]!;
    return Object.values(getTableColumns(to)).find((c) => c.name === target.name) ?? target;
  }
  const primary = primaryColumns(to);
  if (primary.length === 1) return primary[0]!;
  throw new Error(`Sandprint: path step "${from.name}" must point to a table with one primary key, or have a foreign key`);
}

function keyOf(table: Table, column: Column): string {
  const key = Object.entries(getTableColumns(table)).find(([, c]) => c === column || c.name === column.name)?.[0];
  if (!key) throw new Error(`Sandprint: column "${column.name}" is not on table "${getTableName(table)}"`);
  return key;
}

function dialectOf(db: unknown): Dialect {
  const dialect = (db as { dialect?: unknown }).dialect;
  if (is(dialect, PgDialect)) return "postgres";
  if (is(dialect, MySqlDialect)) return "mysql";
  return "sqlite";
}

function runner(db: unknown, dialect: Dialect): RunSql {
  return async (text, params) => {
    const parts = text.split("?");
    let query: SQL = sql.raw(parts[0]!);
    params.forEach((param, i) => {
      query = sql`${query}${param}${sql.raw(parts[i + 1]!)}`;
    });
    const client = db as {
      execute?: (q: SQL) => Promise<unknown>;
      all?: (q: SQL) => unknown;
      run?: (q: SQL) => unknown;
    };
    if (dialect === "sqlite") {
      if (/^\s*select/i.test(text)) return (await client.all!(query)) as Row[];
      await client.run!(query);
      return [];
    }
    const result = await client.execute!(query);
    if (Array.isArray(result)) return (Array.isArray(result[0]) ? result[0] : result) as Row[];
    return ((result as { rows?: Row[] }).rows ?? []) as Row[];
  };
}

function makeTx(db: DrizzleDb): DbTx<DrizzleLink> {
  const dialect = dialectOf(db);

  function condition(link: DrizzleLink, userId: string): SQL {
    if (isFiltered(link)) {
      const { base, where } = link.sandprintFiltered;
      const table = tableOf(base);
      const columns = getTableColumns(table);
      const parts = Object.entries(where).map(([key, value]) => {
        const column = columns[key];
        if (!column) throw new Error(`Sandprint: where uses "${key}", which is not a column of "${getTableName(table)}"`);
        return value === null ? isNull(column) : eq(column, value);
      });
      return and(condition(base, userId), ...parts)!;
    }
    if (isKeyed(link)) {
      const { columns, rows } = link.sandprintKeyed;
      if (rows.length === 0) return sql`1 = 0`;
      if (columns.length === 1)
        return inArray(
          columns[0]!,
          rows.map((r) => r[0]),
        );
      return or(...rows.map((r) => and(...columns.map((c, i) => eq(c, r[i])))!))!;
    }
    if (!isPath(link)) return eq(link, userId);
    const steps = link.sandprintPath;
    let inner: SQL = eq(steps[steps.length - 1]!, userId);
    for (let i = steps.length - 2; i >= 0; i--) {
      const target = tableOfColumn(steps[i + 1]!);
      const sub = db
        .select({ value: referenced(steps[i]!, target) })
        .from(target)
        .where(inner);
      inner = inArray(steps[i]!, sub as never);
    }
    return inner;
  }

  async function lock(link: DrizzleLink, userId: string): Promise<void> {
    if (dialect === "sqlite" || isKeyed(link) || isPath(link) || isFiltered(link)) return;
    const query = db.select({ value: sql`1` }).from(tableOf(link)).where(eq(link, userId)) as unknown as { for(strength: "update"): Promise<unknown> };
    await query.for("update");
  }

  async function countRows(link: DrizzleLink, userId: string): Promise<number> {
    const rows = (await db.select({ value: count() }).from(tableOf(link)).where(condition(link, userId))) as { value: number | string }[];
    return Number(rows[0]?.value ?? 0);
  }

  function directColumn(link: DrizzleLink): Column | null {
    const base = unfiltered(isKeyed(link) ? link.sandprintKeyed.base : link);
    return isPath(base) || isKeyed(base) || isFiltered(base) ? null : base;
  }

  return {
    lock,
    raw: db,
    store: sqlStore(runner(db, dialect)),
    count: countRows,
    async select(link, userId) {
      return (await db.select().from(tableOf(link)).where(condition(link, userId))) as Row[];
    },
    async update(link, userId, values, updateOptions) {
      const rows = await countRows(link, userId);
      if (rows === 0) return 0;
      const table = tableOf(link);
      const set = { ...values };
      const column = directColumn(link);
      if (updateOptions?.relink !== undefined) {
        if (!column) throw new Error(`Sandprint: cannot transfer rows of "${getTableName(table)}" through a path. Link it with a direct column`);
        set[keyOf(table, column)] = updateOptions.relink;
      } else if (updateOptions?.unlink && column) {
        set[keyOf(table, column)] = null;
      }
      if (Object.keys(set).length === 0) return rows;
      await db.update(table).set(set).where(condition(link, userId));
      return rows;
    },
    async delete(link, userId) {
      const rows = await countRows(link, userId);
      if (rows > 0) await db.delete(tableOf(link)).where(condition(link, userId));
      return rows;
    },
    byKeys(link, rows, key) {
      const table = tableOf(link);
      const columns = getTableColumns(table);
      const keyColumns = key?.length ? key.map((k) => columns[k] ?? missingKey(table, k)) : primaryColumns(table);
      if (keyColumns.length === 0) throw new Error(`Sandprint: table "${getTableName(table)}" has no primary key. Pass key in its rule`);
      return { sandprintKeyed: { base: link, table, columns: keyColumns, rows: rows.map((row) => keyColumns.map((c) => row[keyOf(table, c)])) } };
    },
    async values(link) {
      const column = directColumn(link);
      if (!column) throw new Error("Sandprint: the user link must be a column");
      const rows = (await db.select({ value: column }).from(tableOf(link))) as { value: unknown }[];
      return rows.map((r) => r.value);
    },
  };
}

function missingKey(table: Table, key: string): never {
  throw new Error(`Sandprint: key "${key}" is not a column of "${getTableName(table)}"`);
}

export function drizzleAdapter(input: DrizzleLike): DbAdapter<DrizzleLink> {
  const db = input as unknown as DrizzleDb;
  return {
    ...makeTx(db),
    describe: describeLink,
    sql: { dialect: dialectOf(db), run: runner(db, dialectOf(db)) },
    filter: (link, where) => {
      if (isKeyed(link) || isFiltered(link)) throw new Error("Sandprint: where can only be used on a column or path() link");
      return { sandprintFiltered: { base: link, where } };
    },
    route: (link) => {
      const plain = unfiltered(link);
      const steps = isKeyed(plain) ? [] : isPath(plain) ? plain.sandprintPath : [];
      return { table: getTableName(tableOf(link)), through: steps.slice(1).map((c) => getTableName(tableOfColumn(c))) };
    },
    transaction: (fn, options) =>
      db.transaction((tx) => fn(makeTx(tx)), options?.isolation && dialectOf(db) !== "sqlite" ? { isolationLevel: options.isolation } : undefined),
  };
}
