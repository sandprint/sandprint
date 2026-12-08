import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const sandprint_receipts = sqliteTable(
  "sandprint_receipts",
  {
    id: text("id").primaryKey(),
    user_hash: text("user_hash").notNull(),
    created_at: text("created_at").notNull(),
    receipt: text("receipt").notNull(),
  },
  (t) => [index("sandprint_receipts_user_hash").on(t.user_hash)],
);

export const sandprint_jobs = sqliteTable(
  "sandprint_jobs",
  {
    id: text("id").primaryKey(),
    receipt_id: text("receipt_id").notNull(),
    target: text("target").notNull(),
    kind: text("kind").notNull(),
    state: text("state").notNull(),
    attempts: integer("attempts").notNull(),
    last_error: text("last_error"),
    external_ref: text("external_ref"),
    data: text("data"),
    updated_at: text("updated_at").notNull(),
  },
  (t) => [index("sandprint_jobs_receipt").on(t.receipt_id)],
);

export const sandprint_erased = sqliteTable("sandprint_erased", {
  id: text("id").primaryKey(),
  user_hash: text("user_hash").notNull(),
  erased_at: text("erased_at").notNull(),
});
