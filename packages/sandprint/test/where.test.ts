import "reflect-metadata";
import { PGlite } from "@electric-sql/pglite";
import { integer, pgTable, text } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/pglite";
import { Column, DataSource, Entity, PrimaryColumn } from "typeorm";
import { describe, expect, it } from "vitest";
import { generateSigningKeys } from "../src/core/receipt.js";
import { migrationSql } from "../src/core/store.js";
import { drizzleAdapter, path } from "../src/drizzle/index.js";
import { ConfigError, ConfirmationError, defineSandprint } from "../src/index.js";
import { prismaAdapter, link as prismaLink } from "../src/prisma/index.js";
import { typeormAdapter, link as typeormLink } from "../src/typeorm/index.js";

const keys = generateSigningKeys();
const people = pgTable("people", { id: integer("id").primaryKey() });
const events = pgTable("events", {
  id: integer("id").primaryKey(),
  subjectType: text("subject_type"),
  subjectId: integer("subject_id"),
  note: text("note"),
});
const comments = pgTable("comments", { id: integer("id").primaryKey(), eventId: integer("event_id"), body: text("body") });

async function setup() {
  const client = new PGlite();
  await client.exec(`
    create table people (id integer primary key);
    create table events (id integer primary key, subject_type text, subject_id integer, note text);
    create table comments (id integer primary key, event_id integer, body text);
    insert into people values (42), (7);
    insert into events values
      (1, 'person', 42, 'signed in'),
      (2, 'organization', 42, 'plan changed'),
      (3, 'person', 7, 'signed in'),
      (4, null, 42, 'no type'),
      (5, 'person', 42, 'changed email');
    insert into comments values (10, 1, 'a'), (11, 2, 'b'), (12, 5, 'c');
  `);
  await client.exec(migrationSql("postgres"));
  return { client, db: drizzle(client) };
}

const rows = async (client: PGlite, sql: string) => (await client.query(sql)).rows;

function build(db: ReturnType<typeof drizzle>, tables: Record<string, unknown>) {
  return defineSandprint({
    db: drizzleAdapter(db),
    user: { link: people.id },
    tables: tables as never,
    receipts: { privateKey: keys.privateKey, salt: "where" },
  });
}

describe("where on a rule", () => {
  it("deletes only the user's rows, not the organization with the same number id", async () => {
    const { client, db } = await setup();
    const sandprint = build(db, { events: { link: events.subjectId, where: { subjectType: "person" }, action: "delete" } });
    const plan = await sandprint.preview(42);
    expect(plan.tables.find((t) => t.table === "events")?.rows).toBe(2);
    const receipt = await sandprint.erase(42, { confirm: plan.token });
    expect(receipt.tables.find((t) => t.table === "events")?.rows).toBe(2);
    expect(await rows(client, "select id from events order by id")).toEqual([{ id: 2 }, { id: 3 }, { id: 4 }]);
  });

  it("matches null with where: { column: null }", async () => {
    const { client, db } = await setup();
    await build(db, {
      events: { link: events.subjectId, where: { subjectType: null }, action: "anonymize", fields: { note: "[removed]" } },
    }).erase(42, { confirm: "skip" });
    expect(await rows(client, "select id, note, subject_id from events where note = '[removed]'")).toEqual([{ id: 4, note: "[removed]", subject_id: null }]);
  });

  it("works with path() and transferOrDelete", async () => {
    const { client, db } = await setup();
    await build(db, {
      comments: { link: path(comments.eventId, events.subjectId), action: "delete" },
      events: {
        link: events.subjectId,
        where: { subjectType: "person" },
        action: "transferOrDelete",
        resolve: async ({ row }: { row: { id: number } }) => (row.id === 1 ? { transferTo: 7 } : "delete"),
      },
    }).erase(42, { confirm: "skip" });
    expect(await rows(client, "select id, subject_id from events order by id")).toEqual([
      { id: 1, subject_id: 7 },
      { id: 2, subject_id: 42 },
      { id: 3, subject_id: 7 },
      { id: 4, subject_id: 42 },
    ]);
  });

  it("makes an old token stop working when where changes", async () => {
    const { db } = await setup();
    const { token } = await build(db, { events: { link: events.subjectId, where: { subjectType: "person" }, action: "delete" } }).preview(42);
    const other = build(db, { events: { link: events.subjectId, where: { subjectType: "member" }, action: "delete" } });
    const error = await other.erase(42, { confirm: token }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConfirmationError);
    expect((error as ConfirmationError).code).toBe("rules");
  });

  it("refuses a where that is empty, has a bad value, or names a missing column", async () => {
    const { db } = await setup();
    expect(() => build(db, { events: { link: events.subjectId, where: {}, action: "delete" } })).toThrow(ConfigError);
    expect(() => build(db, { events: { link: events.subjectId, where: { subjectType: ["a"] }, action: "delete" } })).toThrow(/must be a string/);
    await expect(build(db, { events: { link: events.subjectId, where: { kind: "person" }, action: "delete" } }).preview(42)).rejects.toThrow(
      /where uses "kind"/,
    );
  });
});

@Entity("members")
class Member {
  @PrimaryColumn("integer") id!: number;
}

@Entity("activity")
class Activity {
  @PrimaryColumn("integer") id!: number;
  @Column("text", { nullable: true }) subjectType!: string | null;
  @Column("integer", { nullable: true }) subjectId!: number | null;
}

describe("where with TypeORM", () => {
  it("deletes only rows of the right kind", async () => {
    const ds = new DataSource({ type: "sqljs", entities: [Member, Activity], synchronize: true, logging: false });
    await ds.initialize();
    for (const statement of migrationSql("sqlite")
      .split(";")
      .filter((x) => x.trim()))
      await ds.query(statement);
    await ds.getRepository(Member).save([{ id: 42 }]);
    await ds.getRepository(Activity).save([
      { id: 1, subjectType: "person", subjectId: 42 },
      { id: 2, subjectType: "organization", subjectId: 42 },
      { id: 3, subjectType: null, subjectId: 42 },
    ]);
    const sandprint = defineSandprint({
      db: typeormAdapter(ds),
      user: { link: typeormLink(Member, "id") },
      tables: { activity: { link: typeormLink(Activity, "subjectId"), where: { subjectType: "person" }, action: "delete" } },
      receipts: { privateKey: keys.privateKey, salt: "where" },
    });
    expect((await sandprint.preview(42)).tables[0]?.rows).toBe(1);
    await sandprint.erase(42, { confirm: "skip" });
    expect(await ds.query("select id from activity order by id")).toEqual([{ id: 2 }, { id: 3 }]);
    await ds.destroy();
  });
});

describe("where with Prisma", () => {
  it("adds the filter to every query", async () => {
    const calls: unknown[] = [];
    const delegate = {
      count: async (args: unknown) => {
        calls.push(args);
        return 1;
      },
      deleteMany: async (args: unknown) => {
        calls.push(args);
        return { count: 1 };
      },
    };
    const client = {
      $transaction: async (fn: (tx: unknown) => unknown) => fn(client),
      activity: delegate,
      member: delegate,
      _runtimeDataModel: {
        models: {
          Activity: {
            fields: [
              { name: "subjectId", kind: "scalar", type: "Int" },
              { name: "subjectType", kind: "scalar", type: "String" },
            ],
          },
          Member: { fields: [{ name: "id", kind: "scalar", type: "Int" }] },
        },
      },
    };
    const adapter = prismaAdapter(client as never);
    const filtered = adapter.filter!(prismaLink("Activity", "subjectId"), { subjectType: "person" });
    expect(adapter.describe?.(filtered)).toBe('Activity.subjectId where {"subjectType":"person"}');
    await adapter.count(filtered, "42");
    expect(calls[0]).toEqual({ where: { subjectId: 42, subjectType: "person" } });
    expect(() => adapter.filter!(prismaLink("Activity", "subjectId"), { kind: "x" })).toThrow(/not a field/);
  });
});
