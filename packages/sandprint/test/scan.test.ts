import "reflect-metadata";
import { PGlite } from "@electric-sql/pglite";
import { pgTable, text } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/pglite";
import { Column, DataSource, Entity, PrimaryColumn } from "typeorm";
import { describe, expect, it } from "vitest";
import { generateSigningKeys } from "../src/core/receipt.js";
import { migrationSql } from "../src/core/store.js";
import { drizzleAdapter } from "../src/drizzle/index.js";
import { ConfigError, defineSandprint } from "../src/index.js";
import { prismaAdapter } from "../src/prisma/index.js";
import { typeormAdapter, link as typeormLink } from "../src/typeorm/index.js";

const keys = generateSigningKeys();
const users = pgTable("users", { id: text("id").primaryKey(), email: text("email"), name: text("name") });
const sessions = pgTable("sessions", { id: text("id").primaryKey(), userId: text("user_id") });

async function setup() {
  const client = new PGlite();
  await client.exec(`
    create table users (id text primary key, email text, name text);
    create table sessions (id text primary key, user_id text);
    create table audit_logs (id serial primary key, actor text, payload jsonb, created_at timestamptz default now(), amount integer);
    create table messages (id serial primary key, body text, sender_ref uuid);
    create schema app;
    create table app.events (id serial primary key, data json);
    insert into users values ('user_7f3a', 'Abebe@Example.com', 'Abebe Kebede'), ('user_9c1d', 'sara@example.com', 'Sara');
    insert into sessions values ('s1', 'user_7f3a'), ('s2', 'user_9c1d');
    insert into audit_logs (actor, payload, amount) values
      ('user_7f3a', '{"action": "login"}', 1),
      ('system', '{"changed": {"email": "abebe@example.com"}}', 2),
      ('user_9c1d', '{"action": "login"}', 3);
    insert into messages (body, sender_ref) values ('hi from abebe@example.com', 'a3bb189e-8bf9-3888-9912-ace4e6543002'), ('100%_off sale', null);
    insert into app.events (data) values ('{"user": "user_7f3a"}');
  `);
  await client.exec(migrationSql("postgres"));
  return { client, db: drizzle(client) };
}

function build(db: ReturnType<typeof drizzle>) {
  return defineSandprint({
    db: drizzleAdapter(db),
    user: { link: users.id, show: ["email", "name"] },
    tables: { sessions: { link: sessions.userId, action: "delete" } },
    receipts: { privateKey: keys.privateKey, salt: "scan" },
  });
}

describe("scan", () => {
  it("finds the user's id and show values in every text and JSON column, in any schema, ignoring case", async () => {
    const { db } = await setup();
    const result = await build(db).scan("user_7f3a");
    expect(result.values).toEqual(["id", "email", "name"]);
    expect(result.skipped).toEqual([]);
    expect(result.found).toEqual([
      { table: "app.events", column: "data", value: "id", rows: 1 },
      { table: "audit_logs", column: "actor", value: "id", rows: 1 },
      { table: "audit_logs", column: "payload", value: "email", rows: 1 },
      { table: "messages", column: "body", value: "email", rows: 1 },
      { table: "sessions", column: "user_id", value: "id", rows: 1 },
      { table: "users", column: "id", value: "id", rows: 1 },
      { table: "users", column: "email", value: "email", rows: 1 },
      { table: "users", column: "name", value: "name", rows: 1 },
    ]);
    expect(result.found.some((h) => h.table.startsWith("sandprint_"))).toBe(false);
    expect(JSON.stringify(result)).not.toMatch(/abebe|user_7f3a/i);
  });

  it("after an erase, finds the copies the rules missed, using values you pass", async () => {
    const { db } = await setup();
    const sandprint = build(db);
    await sandprint.erase("user_7f3a", { confirm: "skip" });
    const result = await sandprint.scan("user_7f3a", { values: ["abebe@example.com", "ab"] });
    expect(result.values).toEqual(["id", "value 1"]);
    expect(result.skipped).toEqual(["value 2"]);
    expect(result.found).toEqual([
      { table: "app.events", column: "data", value: "id", rows: 1 },
      { table: "audit_logs", column: "actor", value: "id", rows: 1 },
      { table: "audit_logs", column: "payload", value: "value 1", rows: 1 },
      { table: "messages", column: "body", value: "value 1", rows: 1 },
    ]);
  });

  it("treats % and _ in a value as plain text", async () => {
    const { db } = await setup();
    expect((await build(db).scan("nobody", { values: ["100%_off"] })).found).toEqual([{ table: "messages", column: "body", value: "value 1", rows: 1 }]);
    expect((await build(db).scan("nobody", { values: ["1000off"] })).found).toEqual([]);
  });

  it("refuses an adapter that cannot run SQL", async () => {
    const { db } = await setup();
    const sandprint = build(db);
    const plain = defineSandprint({ ...sandprint.config, db: { ...drizzleAdapter(db), sql: undefined } } as never);
    await expect(plain.scan("user_7f3a")).rejects.toThrow(ConfigError);
  });
});

@Entity("people")
class Person {
  @PrimaryColumn("text") id!: string;
  @Column("text") email!: string;
}

@Entity("events")
class Event {
  @PrimaryColumn("integer") id!: number;
  @Column("simple-json") data!: unknown;
  @Column("integer") score!: number;
}

describe("scan with TypeORM on SQLite", () => {
  it("finds the user in text columns", async () => {
    const ds = new DataSource({ type: "sqljs", entities: [Person, Event], synchronize: true, logging: false });
    await ds.initialize();
    await ds.getRepository(Person).save([{ id: "person_1", email: "lily@example.com" }]);
    await ds.getRepository(Event).save([
      { id: 1, data: { by: "lily@example.com" }, score: 1 },
      { id: 2, data: { by: "someone" }, score: 2 },
    ]);
    const sandprint = defineSandprint({
      db: typeormAdapter(ds),
      user: { link: typeormLink(Person, "id"), show: ["email"] },
      tables: {},
      receipts: { privateKey: keys.privateKey, salt: "scan" },
    });
    const result = await sandprint.scan("person_1");
    expect(result.searched).toEqual({ tables: 2, columns: 3 });
    expect(result.found).toEqual([
      { table: "events", column: "data", value: "email", rows: 1 },
      { table: "people", column: "id", value: "id", rows: 1 },
      { table: "people", column: "email", value: "email", rows: 1 },
    ]);
    await ds.destroy();
  });
});

describe("prisma sql access", () => {
  it("has SQL for Postgres, MySQL and SQLite, and none for other databases", () => {
    const make = (provider: string) => prismaAdapter({ $transaction: async (fn: (tx: unknown) => unknown) => fn({}), _activeProvider: provider } as never);
    expect(make("postgresql").sql?.dialect).toBe("postgres");
    expect(make("mysql").sql?.dialect).toBe("mysql");
    expect(make("sqlite").sql?.dialect).toBe("sqlite");
    expect(make("mongodb").sql).toBeUndefined();
  });
});
