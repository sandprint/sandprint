import { count, eq, getTableColumns, inArray, is, Column, SQL, Table } from "drizzle-orm";
import { getTableConfig as mysqlConfig, MySqlTable } from "drizzle-orm/mysql-core";
import { getTableConfig as pgConfig, PgTable } from "drizzle-orm/pg-core";
import { getTableConfig as sqliteConfig, SQLiteTable } from "drizzle-orm/sqlite-core";
import type { DbAdapter, DbTx, Row } from "../core/types.js";

type Query = PromiseLike<unknown> & {
  from(table: Table): Query;
  where(condition: unknown): Query;
  set(values: Row): Query;
};

export interface DrizzleLike {
  select(fields?: Record<string, unknown>): Query;
  update(table: Table): Query;
  delete(table: Table): Query;
  transaction<T>(fn: (tx: DrizzleLike) => Promise<T>): Promise<T>;
}

export interface DrizzlePath {
  readonly sandprintPath: readonly Column[];
}

export type DrizzleLink = Column | DrizzlePath;

export function path(...steps: Column[]): DrizzlePath {
  if (steps.length < 2) throw new Error("Sandprint: path() needs at least two columns, for example path(messages.chatId, chats.userId)");
  return { sandprintPath: steps };
}

function isPath(link: DrizzleLink): link is DrizzlePath {
  return Array.isArray((link as DrizzlePath).sandprintPath);
}

function tableOfColumn(column: Column): Table {
  const table = (column as unknown as { table?: unknown }).table;
  if (!is(table, Table)) {
    throw new Error("Sandprint: link must be a Drizzle column, for example sessions.userId");
  }
  return table;
}

function tableOf(link: DrizzleLink): Table {
  return tableOfColumn(isPath(link) ? link.sandprintPath[0]! : link);
}

function foreignKeys(table: Table): { columns: Column[]; foreignColumns: Column[] }[] {
  const config = is(table, PgTable) ? pgConfig(table) : is(table, MySqlTable) ? mysqlConfig(table) : is(table, SQLiteTable) ? sqliteConfig(table) : null;
  return config ? config.foreignKeys.map((fk) => fk.reference() as { columns: Column[]; foreignColumns: Column[] }) : [];
}

function referenced(from: Column, to: Table): Column {
  const fk = foreignKeys(tableOfColumn(from)).find((f) => f.columns.length === 1 && f.columns[0] === from && f.foreignColumns[0] && tableOfColumn(f.foreignColumns[0]) === to);
  if (fk) return fk.foreignColumns[0]!;
  const primary = Object.values(getTableColumns(to)).filter((c) => c.primary);
  if (primary.length === 1) return primary[0]!;
  throw new Error(`Sandprint: path step "${from.name}" must point to a table with one primary key, or have a foreign key`);
}

function makeTx(db: DrizzleLike): DbTx<DrizzleLink> {
  function condition(link: DrizzleLink, userId: string): SQL {
    if (!isPath(link)) return eq(link, userId);
    const steps = link.sandprintPath;
    let inner: SQL = eq(steps[steps.length - 1]!, userId);
    for (let i = steps.length - 2; i >= 0; i--) {
      const target = tableOfColumn(steps[i + 1]!);
      const sub = db.select({ value: referenced(steps[i]!, target) }).from(target).where(inner);
      inner = inArray(steps[i]!, sub as never);
    }
    return inner;
  }

  async function countRows(link: DrizzleLink, userId: string): Promise<number> {
    const rows = (await db.select({ value: count() }).from(tableOf(link)).where(condition(link, userId))) as { value: number | string }[];
    return Number(rows[0]?.value ?? 0);
  }

  return {
    count: countRows,
    async select(link, userId) {
      return (await db.select().from(tableOf(link)).where(condition(link, userId))) as Row[];
    },
    async update(link, userId, values, options) {
      const rows = await countRows(link, userId);
      if (rows === 0) return 0;
      const table = tableOf(link);
      const set = { ...values };
      if (options?.unlink && !isPath(link)) {
        const key = Object.entries(getTableColumns(table)).find(([, c]) => c === link)?.[0];
        if (key) set[key] = null;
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
  };
}

export function drizzleAdapter(db: DrizzleLike): DbAdapter<DrizzleLink> {
  return {
    ...makeTx(db),
    transaction: (fn) => db.transaction((tx) => fn(makeTx(tx))),
  };
}
