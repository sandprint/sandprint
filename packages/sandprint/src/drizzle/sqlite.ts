import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const sandprintReceipts = sqliteTable(
  "sandprint_receipts",
  {
    id: text("id").primaryKey(),
    userHash: text("user_hash").notNull(),
    createdAt: text("created_at").notNull(),
    receipt: text("receipt").notNull(),
  },
  (t) => [index("sandprint_receipts_user_hash").on(t.userHash)],
);

export const sandprintJobs = sqliteTable(
  "sandprint_jobs",
  {
    id: text("id").primaryKey(),
    receiptId: text("receipt_id").notNull(),
    target: text("target").notNull(),
    kind: text("kind").notNull(),
    state: text("state").notNull(),
    attempts: integer("attempts").notNull(),
    lastError: text("last_error"),
    externalRef: text("external_ref"),
    data: text("data"),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [index("sandprint_jobs_receipt").on(t.receiptId)],
);

export const sandprintErased = sqliteTable("sandprint_erased", {
  userHash: text("user_hash").primaryKey(),
  erasedAt: text("erased_at").notNull(),
});
