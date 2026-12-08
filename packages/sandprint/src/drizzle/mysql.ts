import { index, int, mediumtext, mysqlTable, varchar } from "drizzle-orm/mysql-core";

export const sandprint_receipts = mysqlTable(
  "sandprint_receipts",
  {
    id: varchar("id", { length: 255 }).primaryKey(),
    user_hash: varchar("user_hash", { length: 255 }).notNull(),
    created_at: varchar("created_at", { length: 40 }).notNull(),
    receipt: mediumtext("receipt").notNull(),
  },
  (t) => [index("sandprint_receipts_user_hash").on(t.user_hash)],
);

export const sandprint_jobs = mysqlTable(
  "sandprint_jobs",
  {
    id: varchar("id", { length: 255 }).primaryKey(),
    receipt_id: varchar("receipt_id", { length: 255 }).notNull(),
    target: varchar("target", { length: 255 }).notNull(),
    kind: varchar("kind", { length: 20 }).notNull(),
    state: varchar("state", { length: 20 }).notNull(),
    attempts: int("attempts").notNull(),
    last_error: mediumtext("last_error"),
    external_ref: mediumtext("external_ref"),
    data: mediumtext("data"),
    updated_at: varchar("updated_at", { length: 40 }).notNull(),
  },
  (t) => [index("sandprint_jobs_receipt").on(t.receipt_id)],
);

export const sandprint_erased = mysqlTable("sandprint_erased", {
  id: varchar("id", { length: 255 }).primaryKey(),
  user_hash: varchar("user_hash", { length: 255 }).notNull(),
  erased_at: varchar("erased_at", { length: 40 }).notNull(),
});
