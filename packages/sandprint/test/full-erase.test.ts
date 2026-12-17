import { PGlite } from "@electric-sql/pglite";
import type { Column } from "drizzle-orm";
import { jsonb, pgTable, text, uuid } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/pglite";
import { describe, expect, it } from "vitest";
import { compare } from "../src/check/index.js";
import { generateSigningKeys } from "../src/core/receipt.js";
import { migrationSql } from "../src/core/store.js";
import type { SandprintConfig } from "../src/core/types.js";
import { type DrizzleLink, drizzleAdapter, path } from "../src/drizzle/index.js";
import { defineSandprint } from "../src/index.js";
import { type AnalyzedTable, analyzeSchema } from "../src/init/index.js";

const keys = generateSigningKeys();

const users = pgTable("users", {
  id: uuid("id").primaryKey(),
  email: text("email"),
  name: text("name"),
  invitedById: uuid("invited_by_id").references((): never => users.id as never, { onDelete: "restrict" }),
});
const sessions = pgTable("sessions", { id: uuid("id").primaryKey(), userId: uuid("user_id").references(() => users.id, { onDelete: "restrict" }) });
const sessionEvents = pgTable("session_events", { id: uuid("id").primaryKey(), sessionId: uuid("session_id"), ip: text("ip") });
const documents = pgTable("documents", {
  id: uuid("id").primaryKey(),
  title: text("title"),
  createdById: uuid("created_by_id").references(() => users.id, { onDelete: "restrict" }),
  updatedById: uuid("updated_by_id").references(() => users.id, { onDelete: "restrict" }),
  deletedById: uuid("deleted_by_id").references(() => users.id, { onDelete: "restrict" }),
});
const auditLogs = pgTable("audit_logs", {
  id: uuid("id").primaryKey(),
  actorId: uuid("actor_id"),
  entityType: text("entity_type"),
  entityId: uuid("entity_id"),
  payload: jsonb("payload"),
});

const schema = { users, sessions, sessionEvents, documents, auditLogs };

const ID = {
  ana: "a0000000-0000-4000-8000-000000000001",
  ben: "b0000000-0000-4000-8000-000000000002",
  anaSession: "c0000000-0000-4000-8000-000000000003",
  benSession: "c0000000-0000-4000-8000-000000000004",
  doc: "d0000000-0000-4000-8000-000000000005",
};

async function database() {
  const client = new PGlite();
  await client.exec(`
    create table users (id uuid primary key, email text, name text, invited_by_id uuid references users(id) on delete restrict);
    create table sessions (id uuid primary key, user_id uuid references users(id) on delete restrict);
    create table session_events (id uuid primary key, session_id uuid, ip text);
    create table documents (
      id uuid primary key, title text,
      created_by_id uuid references users(id) on delete restrict,
      updated_by_id uuid references users(id) on delete restrict,
      deleted_by_id uuid references users(id) on delete restrict
    );
    create table audit_logs (id uuid primary key, actor_id uuid, entity_type text, entity_id uuid, payload jsonb);

    insert into users values ('${ID.ana}', 'ana@example.com', 'Ana Lima', null), ('${ID.ben}', 'ben@example.com', 'Ben Ito', '${ID.ana}');
    insert into sessions values ('${ID.anaSession}', '${ID.ana}'), ('${ID.benSession}', '${ID.ben}');
    insert into session_events values (gen_random_uuid(), '${ID.anaSession}', '10.0.0.1'), (gen_random_uuid(), '${ID.benSession}', '10.0.0.2');
    insert into documents values ('${ID.doc}', 'Roadmap', '${ID.ben}', '${ID.ana}', null);
    insert into audit_logs values
      (gen_random_uuid(), '${ID.ana}', 'user', '${ID.ben}', '{"action": "invite", "to": "ben@example.com"}'),
      (gen_random_uuid(), '${ID.ben}', 'user', '${ID.ana}', '{"action": "role", "email": "ana@example.com"}'),
      (gen_random_uuid(), '${ID.ben}', 'document', '${ID.doc}', '{"action": "edit"}');
  `);
  await client.exec(migrationSql("postgres"));
  return client;
}

function column(table: string, key: string): Column {
  return (schema as unknown as Record<string, Record<string, Column>>)[table]![key]!;
}

function linkOf(rule: AnalyzedTable): DrizzleLink {
  const first = column(rule.ref, rule.linkColumn);
  if (!rule.via?.length) return first;
  return path(first, ...rule.via.map((v) => column(v.ref, v.column)));
}

function configFrom(analysis: ReturnType<typeof analyzeSchema>, decide: (rule: AnalyzedTable) => Record<string, unknown>) {
  const tables: Record<string, unknown> = {};
  for (const rule of analysis.tables) {
    const base = { link: linkOf(rule), ...(rule.where ? { where: rule.where } : {}), ...(rule.after.length ? { after: rule.after } : {}) };
    const action =
      rule.action === "decide"
        ? decide(rule)
        : rule.action === "keep"
          ? { action: "keep", reason: "Generated", ...(rule.strip ? { strip: rule.strip } : {}), ...(rule.keepLink ? { keepLink: true } : {}) }
          : rule.action === "anonymize"
            ? { action: "anonymize", fields: rule.fields }
            : { action: rule.action };
    tables[rule.key] = { ...base, ...action };
  }
  return tables;
}

describe("init, erase and scan on a hard schema", () => {
  const analysis = analyzeSchema([{ importPath: "./schema", module: schema }]);

  it("init finds every place the user's id can be", () => {
    expect(analysis.tables.map((t) => `${t.key} ${t.action}`).sort()).toEqual(
      [
        "auditLogs keep",
        "auditLogs.entityId decide",
        "documents keep",
        "documents.deletedById unlink",
        "documents.updatedById unlink",
        "sessionEvents delete",
        "sessions delete",
        "users.invitedById unlink",
      ].sort(),
    );
  });

  it("erases the user so that a scan of the whole database finds nothing left", async () => {
    const client = await database();
    const tables = configFrom(analysis, () => ({ action: "delete" }));
    (tables.auditLogs as Record<string, unknown>).action = "anonymize";
    (tables.auditLogs as Record<string, unknown>).fields = { payload: null };
    delete (tables.auditLogs as Record<string, unknown>).reason;

    const config = {
      db: drizzleAdapter(drizzle(client)),
      user: { link: users.id, show: ["email", "name"] },
      tables,
      receipts: { privateKey: keys.privateKey, salt: "full-erase-test-salt-0001" },
    } as unknown as SandprintConfig<DrizzleLink>;
    expect(compare(config as SandprintConfig<unknown>, analysis).filter((i) => i.table !== "receipts")).toEqual([]);

    const sandprint = defineSandprint(config);
    const receipt = await sandprint.erase(ID.ana, { confirm: "skip", scan: true });
    expect(receipt.verification).toMatchObject({ scope: "database" });

    const after = await sandprint.scan(ID.ana, { values: ["ana@example.com", "Ana Lima"] });
    expect(after.found).toEqual([]);

    const ben = (await client.query("select invited_by_id from users where id = $1", [ID.ben])).rows[0];
    expect(ben).toEqual({ invited_by_id: null });
    expect((await client.query("select created_by_id, updated_by_id from documents")).rows).toEqual([{ created_by_id: ID.ben, updated_by_id: null }]);
    expect((await client.query("select count(*)::int as n from session_events")).rows[0]).toEqual({ n: 1 });
    expect((await client.query("select count(*)::int as n from audit_logs where entity_type = 'document'")).rows[0]).toEqual({ n: 1 });
  });

  it("refuses to commit when a rule is missing, and names where the user is left", async () => {
    const client = await database();
    const tables = configFrom(analysis, () => ({ action: "delete" }));
    delete tables["auditLogs.entityId"];
    const sandprint = defineSandprint({
      db: drizzleAdapter(drizzle(client)),
      user: { link: users.id, show: ["email"] },
      tables,
      receipts: { privateKey: keys.privateKey, salt: "full-erase-test-salt-0001" },
    } as unknown as SandprintConfig<DrizzleLink>);
    await expect(sandprint.erase(ID.ana, { confirm: "skip", scan: true })).rejects.toMatchObject({
      leftovers: expect.arrayContaining([expect.objectContaining({ table: "audit_logs.entity_id (id)" })]),
    });
    expect((await client.query("select count(*)::int as n from users")).rows[0]).toEqual({ n: 2 });
  });
});
