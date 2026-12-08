import { index as mysqlIndex, int, mediumtext, mysqlTable, varchar as mysqlVarchar } from "drizzle-orm/mysql-core";
import { index as pgIndex, integer as pgInteger, pgTable, text as pgText, varchar as pgVarchar } from "drizzle-orm/pg-core";
import { index as sqliteIndex, integer as sqliteInteger, sqliteTable, text as sqliteText } from "drizzle-orm/sqlite-core";

export const sandprintPgTables = {
  sandprintReceipts: pgTable(
    "sandprint_receipts",
    {
      id: pgVarchar("id", { length: 255 }).primaryKey(),
      userHash: pgVarchar("user_hash", { length: 255 }).notNull(),
      createdAt: pgVarchar("created_at", { length: 40 }).notNull(),
      receipt: pgText("receipt").notNull(),
    },
    (t) => [pgIndex("sandprint_receipts_user_hash").on(t.userHash)],
  ),
  sandprintJobs: pgTable(
    "sandprint_jobs",
    {
      id: pgVarchar("id", { length: 255 }).primaryKey(),
      receiptId: pgVarchar("receipt_id", { length: 255 }).notNull(),
      target: pgVarchar("target", { length: 255 }).notNull(),
      kind: pgVarchar("kind", { length: 20 }).notNull(),
      state: pgVarchar("state", { length: 20 }).notNull(),
      attempts: pgInteger("attempts").notNull(),
      lastError: pgText("last_error"),
      externalRef: pgText("external_ref"),
      data: pgText("data"),
      updatedAt: pgVarchar("updated_at", { length: 40 }).notNull(),
    },
    (t) => [pgIndex("sandprint_jobs_receipt").on(t.receiptId)],
  ),
  sandprintErased: pgTable("sandprint_erased", {
    userHash: pgVarchar("user_hash", { length: 255 }).primaryKey(),
    erasedAt: pgVarchar("erased_at", { length: 40 }).notNull(),
  }),
};

export const sandprintMySqlTables = {
  sandprintReceipts: mysqlTable(
    "sandprint_receipts",
    {
      id: mysqlVarchar("id", { length: 255 }).primaryKey(),
      userHash: mysqlVarchar("user_hash", { length: 255 }).notNull(),
      createdAt: mysqlVarchar("created_at", { length: 40 }).notNull(),
      receipt: mediumtext("receipt").notNull(),
    },
    (t) => [mysqlIndex("sandprint_receipts_user_hash").on(t.userHash)],
  ),
  sandprintJobs: mysqlTable(
    "sandprint_jobs",
    {
      id: mysqlVarchar("id", { length: 255 }).primaryKey(),
      receiptId: mysqlVarchar("receipt_id", { length: 255 }).notNull(),
      target: mysqlVarchar("target", { length: 255 }).notNull(),
      kind: mysqlVarchar("kind", { length: 20 }).notNull(),
      state: mysqlVarchar("state", { length: 20 }).notNull(),
      attempts: int("attempts").notNull(),
      lastError: mediumtext("last_error"),
      externalRef: mediumtext("external_ref"),
      data: mediumtext("data"),
      updatedAt: mysqlVarchar("updated_at", { length: 40 }).notNull(),
    },
    (t) => [mysqlIndex("sandprint_jobs_receipt").on(t.receiptId)],
  ),
  sandprintErased: mysqlTable("sandprint_erased", {
    userHash: mysqlVarchar("user_hash", { length: 255 }).primaryKey(),
    erasedAt: mysqlVarchar("erased_at", { length: 40 }).notNull(),
  }),
};

export const sandprintSqliteTables = {
  sandprintReceipts: sqliteTable(
    "sandprint_receipts",
    {
      id: sqliteText("id").primaryKey(),
      userHash: sqliteText("user_hash").notNull(),
      createdAt: sqliteText("created_at").notNull(),
      receipt: sqliteText("receipt").notNull(),
    },
    (t) => [sqliteIndex("sandprint_receipts_user_hash").on(t.userHash)],
  ),
  sandprintJobs: sqliteTable(
    "sandprint_jobs",
    {
      id: sqliteText("id").primaryKey(),
      receiptId: sqliteText("receipt_id").notNull(),
      target: sqliteText("target").notNull(),
      kind: sqliteText("kind").notNull(),
      state: sqliteText("state").notNull(),
      attempts: sqliteInteger("attempts").notNull(),
      lastError: sqliteText("last_error"),
      externalRef: sqliteText("external_ref"),
      data: sqliteText("data"),
      updatedAt: sqliteText("updated_at").notNull(),
    },
    (t) => [sqliteIndex("sandprint_jobs_receipt").on(t.receiptId)],
  ),
  sandprintErased: sqliteTable("sandprint_erased", {
    userHash: sqliteText("user_hash").primaryKey(),
    erasedAt: sqliteText("erased_at").notNull(),
  }),
};
