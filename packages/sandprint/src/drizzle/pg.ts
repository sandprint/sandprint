import { index, integer, pgTable, text, varchar } from "drizzle-orm/pg-core";

export const sandprintReceipts = pgTable(
  "sandprint_receipts",
  {
    id: varchar("id", { length: 255 }).primaryKey(),
    userHash: varchar("user_hash", { length: 255 }).notNull(),
    createdAt: varchar("created_at", { length: 40 }).notNull(),
    receipt: text("receipt").notNull(),
  },
  (t) => [index("sandprint_receipts_user_hash").on(t.userHash)],
);

export const sandprintJobs = pgTable(
  "sandprint_jobs",
  {
    id: varchar("id", { length: 255 }).primaryKey(),
    receiptId: varchar("receipt_id", { length: 255 }).notNull(),
    target: varchar("target", { length: 255 }).notNull(),
    kind: varchar("kind", { length: 20 }).notNull(),
    state: varchar("state", { length: 20 }).notNull(),
    attempts: integer("attempts").notNull(),
    lastError: text("last_error"),
    externalRef: text("external_ref"),
    data: text("data"),
    updatedAt: varchar("updated_at", { length: 40 }).notNull(),
  },
  (t) => [index("sandprint_jobs_receipt").on(t.receiptId)],
);

export const sandprintErased = pgTable("sandprint_erased", {
  userHash: varchar("user_hash", { length: 255 }).primaryKey(),
  erasedAt: varchar("erased_at", { length: 40 }).notNull(),
});
