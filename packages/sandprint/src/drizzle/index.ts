import { count, eq, is, Column, Table } from "drizzle-orm";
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

function tableOf(link: Column): Table {
  const table = (link as unknown as { table?: unknown }).table;
  if (!is(table, Table)) {
    throw new Error("Sandprint: link must be a Drizzle column, for example sessions.userId");
  }
  return table;
}

function makeTx(db: DrizzleLike): DbTx<Column> {
  async function countRows(link: Column, userId: string): Promise<number> {
    const rows = (await db.select({ value: count() }).from(tableOf(link)).where(eq(link, userId))) as { value: number | string }[];
    return Number(rows[0]?.value ?? 0);
  }

  return {
    count: countRows,
    async select(link, userId) {
      return (await db.select().from(tableOf(link)).where(eq(link, userId))) as Row[];
    },
    async update(link, userId, values) {
      const rows = await countRows(link, userId);
      if (rows > 0) await db.update(tableOf(link)).set(values).where(eq(link, userId));
      return rows;
    },
    async delete(link, userId) {
      const rows = await countRows(link, userId);
      if (rows > 0) await db.delete(tableOf(link)).where(eq(link, userId));
      return rows;
    },
  };
}

export function drizzleAdapter(db: DrizzleLike): DbAdapter<Column> {
  return {
    ...makeTx(db),
    transaction: (fn) => db.transaction((tx) => fn(makeTx(tx))),
  };
}
