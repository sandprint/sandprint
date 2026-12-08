import { index, integer, pgTable, text, varchar } from "drizzle-orm/pg-core";

export const sandprint_receipts = pgTable(
  "sandprint_receipts",
  {
    id: varchar("id", { length: 255 }).primaryKey(),
    user_hash: varchar("user_hash", { length: 255 }).notNull(),
    created_at: varchar("created_at", { length: 40 }).notNull(),
    receipt: text("receipt").notNull(),
  },
  (t) => [index("sandprint_receipts_user_hash").on(t.user_hash)],
);

export const sandprint_jobs = pgTable(
  "sandprint_jobs",
  {
    id: varchar("id", { length: 255 }).primaryKey(),
    receipt_id: varchar("receipt_id", { length: 255 }).notNull(),
    target: varchar("target", { length: 255 }).notNull(),
    kind: varchar("kind", { length: 20 }).notNull(),
    state: varchar("state", { length: 20 }).notNull(),
    attempts: integer("attempts").notNull(),
    last_error: text("last_error"),
    external_ref: text("external_ref"),
    data: text("data"),
    updated_at: varchar("updated_at", { length: 40 }).notNull(),
  },
  (t) => [index("sandprint_jobs_receipt").on(t.receipt_id)],
);

export const sandprint_erased = pgTable("sandprint_erased", {
  id: varchar("id", { length: 255 }).primaryKey(),
  user_hash: varchar("user_hash", { length: 255 }).notNull(),
  erased_at: varchar("erased_at", { length: 40 }).notNull(),
});
