import { pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import { compare } from "../src/check/index.js";
import type { SandprintConfig } from "../src/core/types.js";
import { analyzeSchema, renderConfig } from "../src/init/index.js";

const staff = pgTable("staff", {
  id: text("id").primaryKey(),
  email: text("email"),
  invitedById: text("invited_by_id").references((): never => staff.id as never),
  approvedById: text("approved_by_id"),
});
const documents = pgTable("documents", {
  id: text("id").primaryKey(),
  title: text("title"),
  createdById: text("created_by_id").references(() => staff.id),
  updatedById: text("updated_by_id").references(() => staff.id),
  deletedById: text("deleted_by_id").references(() => staff.id),
});
const grants = pgTable("grants", { id: text("id").primaryKey(), role: text("role"), revokedById: text("revoked_by_id"), grantedAt: timestamp("granted_at") });
const auditLogs = pgTable("audit_logs", { id: text("id").primaryKey(), actorId: text("actor_id").notNull(), action: text("action") });
const changeHistory = pgTable("change_history", { id: text("id").primaryKey(), changedById: text("changed_by_id") });
const processingActivities = pgTable("processing_activities", {
  id: text("id").primaryKey(),
  purpose: text("purpose"),
  createdById: text("created_by_id").references(() => staff.id),
});
const reports = pgTable("reports", { id: text("id").primaryKey(), sortBy: text("sort_by"), ownerId: text("owner_id").notNull() });

const analysis = analyzeSchema([{ importPath: "./schema", module: { staff, documents, grants, auditLogs, changeHistory, processingActivities, reports } }], {
  usersTable: "staff",
});
const rule = (key: string) => analysis.tables.find((t) => t.key === key);

describe("init makes a rule for every column that can hold the user's id", () => {
  it("covers every *_by_id column in a table, not only one", () => {
    expect(rule("documents")).toMatchObject({ linkColumn: "createdById", action: "keep" });
    expect(rule("documents.updatedById")).toMatchObject({ dbName: "documents", linkColumn: "updatedById", linkKind: "foreignKey", action: "keep" });
    expect(rule("documents.deletedById")).toMatchObject({ linkColumn: "deletedById", action: "keep" });
  });

  it("covers the users table pointing at itself", () => {
    expect(rule("staff.invitedById")).toMatchObject({ dbName: "staff", linkColumn: "invitedById", action: "keep" });
    expect(rule("staff.approvedById")).toMatchObject({ linkKind: "name", action: "keep" });
    expect(rule("staff.invitedById")!.why).toContain("other users' rows");
  });

  it("finds *_by_id and actor columns with no foreign key", () => {
    expect(rule("grants")).toMatchObject({ linkColumn: "revokedById", linkKind: "name" });
    expect(rule("auditLogs")).toMatchObject({ linkColumn: "actorId", linkKind: "name" });
    expect(rule("changeHistory")).toMatchObject({ linkColumn: "changedById" });
    expect(analysis.tables.some((t) => t.linkColumn === "sortBy")).toBe(false);
  });

  it("never keeps the link to the user in an audit table by default", () => {
    expect(rule("changeHistory")).toMatchObject({ action: "keep" });
    expect(analysis.tables.every((t) => t.keepLink !== true)).toBe(true);
    expect(rule("auditLogs")).toMatchObject({ action: "decide" });
    expect(rule("auditLogs")!.why).toContain("cannot be empty");
  });

  it("does not treat a business table named like an activity as an audit trail", () => {
    expect(rule("processingActivities")!.why).not.toMatch(/audit/);
  });

  it("asks for a decision when a kept link cannot be cleared", () => {
    expect(rule("reports")).toMatchObject({ linkColumn: "ownerId", action: "decide" });
  });

  it("renders the extra rules with their own names", () => {
    const text = renderConfig(analysis, { schemaImports: ["./schema"], dbImport: "./db" });
    expect(text).toContain('"documents.updatedById": {\n      link: schema.documents.updatedById,\n      action: "keep",');
    expect(text).toContain('"staff.invitedById": {\n      link: schema.staff.invitedById,');
    expect(text).not.toMatch(/^\s+keepLink: true,$/m);
  });
});

function config(tables: Record<string, unknown>, ignore?: Record<string, string>): SandprintConfig<unknown> {
  return { db: {} as never, user: { link: staff.id }, tables: tables as never, receipts: { privateKey: "", salt: "" }, check: { ignore } };
}

const complete = {
  documents: { link: documents.createdById, action: "keep", reason: "Shared" },
  "documents.updatedById": { link: documents.updatedById, action: "keep", reason: "Shared" },
  "documents.deletedById": { link: documents.deletedById, action: "keep", reason: "Shared" },
  "staff.invitedById": { link: staff.invitedById, action: "keep", reason: "Other staff" },
  "staff.approvedById": { link: staff.approvedById, action: "keep", reason: "Other staff" },
  grants: { link: grants.revokedById, action: "keep", reason: "Access history" },
  auditLogs: { link: auditLogs.actorId, action: "delete" },
  changeHistory: { link: changeHistory.changedById, action: "keep", reason: "History" },
  processingActivities: { link: processingActivities.createdById, action: "keep", reason: "Business record" },
  reports: { link: reports.ownerId, action: "delete" },
};

describe("check compares rules column by column", () => {
  it("passes when every column has a rule", () => {
    expect(compare(config(complete), analysis)).toEqual([]);
  });

  it("names each column that has no rule, even when its table has one", () => {
    const { "documents.updatedById": _a, "documents.deletedById": _b, "staff.invitedById": _c, ...partial } = complete;
    const issues = compare(config(partial), analysis);
    expect(issues.map((i) => `${i.table}.${i.column}`).sort()).toEqual(["documents.deletedById", "documents.updatedById", "staff.invitedById"]);
    expect(issues[0]!.message).toContain("no rule covers it");
  });

  it("accepts a reason in check.ignore for one column", () => {
    const { "documents.deletedById": _a, ...partial } = complete;
    expect(compare(config(partial, { "documents.deletedById": "Never set for staff accounts" }), analysis)).toEqual([]);
  });

  it("reports a main link column when the table's only rule uses another one", () => {
    const issues = compare(config({ ...complete, documents: { link: documents.updatedById, action: "keep", reason: "Shared" } }), analysis);
    expect(issues.map((i) => i.message)).toContainEqual(expect.stringContaining("documents.createdById"));
  });
});

describe("the extra rules work when erasing", () => {
  it("clears every reference, including in other users' rows, so foreign keys do not block the delete", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const { drizzle } = await import("drizzle-orm/pglite");
    const { drizzleAdapter } = await import("../src/drizzle/index.js");
    const { defineSandprint } = await import("../src/index.js");
    const { generateSigningKeys } = await import("../src/core/receipt.js");
    const client = new PGlite();
    await client.exec(`
      create table staff (id text primary key, email text, invited_by_id text references staff(id), approved_by_id text);
      create table documents (id text primary key, title text, created_by_id text references staff(id), updated_by_id text references staff(id), deleted_by_id text references staff(id));
      insert into staff values ('s1', 'lead@example.com', null, null), ('s2', 'new@example.com', 's1', 's1');
      insert into documents values ('d1', 'Plan', 's1', 's2', null), ('d2', 'Notes', 's2', 's1', 's1');
    `);
    const { migrationSql } = await import("../src/core/store.js");
    await client.exec(migrationSql("postgres"));
    const sandprint = defineSandprint({
      db: drizzleAdapter(drizzle(client)),
      user: { link: staff.id },
      tables: {
        documents: { link: documents.createdById, action: "keep", reason: "Shared" },
        "documents.updatedById": { link: documents.updatedById, action: "keep", reason: "Shared" },
        "documents.deletedById": { link: documents.deletedById, action: "keep", reason: "Shared" },
        "staff.invitedById": { link: staff.invitedById, action: "keep", reason: "Other staff" },
        "staff.approvedById": { link: staff.approvedById, action: "keep", reason: "Other staff" },
      },
      receipts: { privateKey: generateSigningKeys().privateKey, salt: "columns" },
    });
    expect((await sandprint.erase("s1", { confirm: "skip" })).verified).toBe(true);
    expect((await client.query("select * from staff")).rows).toEqual([{ id: "s2", email: "new@example.com", invited_by_id: null, approved_by_id: null }]);
    expect((await client.query("select id, created_by_id, updated_by_id, deleted_by_id from documents order by id")).rows).toEqual([
      { id: "d1", created_by_id: null, updated_by_id: "s2", deleted_by_id: null },
      { id: "d2", created_by_id: "s2", updated_by_id: null, deleted_by_id: null },
    ]);
  });
});
