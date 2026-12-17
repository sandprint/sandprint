import "reflect-metadata";
import { PGlite } from "@electric-sql/pglite";
import { pgTable, text } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/pglite";
import { Column, DataSource, Entity, PrimaryColumn } from "typeorm";
import { describe, expect, it } from "vitest";
import { orderTables } from "../src/core/graph.js";
import { generateSigningKeys } from "../src/core/receipt.js";
import { migrationSql } from "../src/core/store.js";
import { drizzleAdapter, path } from "../src/drizzle/index.js";
import { defineSandprint } from "../src/index.js";
import { prismaAdapter, link as prismaLink } from "../src/prisma/index.js";
import { typeormAdapter, link as typeormLink, path as typeormPath } from "../src/typeorm/index.js";

const keys = generateSigningKeys();
const members = pgTable("members", { id: text("id").primaryKey() });
const devices = pgTable("devices", { id: text("id").primaryKey(), memberId: text("member_id") });
const deviceEvents = pgTable("device_events", { id: text("id").primaryKey(), deviceId: text("device_id"), note: text("note") });

async function setup() {
  const client = new PGlite();
  await client.exec(`
    create table members (id text primary key);
    create table devices (id text primary key, member_id text);
    create table device_events (id text primary key, device_id text, note text);
    insert into members values ('m1'), ('m2');
    insert into devices values ('d1', 'm1'), ('d2', 'm1'), ('d3', 'm2');
    insert into device_events values ('e1', 'd1', 'x'), ('e2', 'd2', 'x'), ('e3', 'd3', 'x');
  `);
  await client.exec(migrationSql("postgres"));
  return { client, db: drizzle(client) };
}

const count = async (client: PGlite, sql: string) => (await client.query<{ n: number }>(sql)).rows[0]!.n;

describe("rules with a path run before the rule that changes the table they go through", () => {
  it("deletes rows reached through a table that another rule deletes, with no after", async () => {
    const { client, db } = await setup();
    const sandprint = defineSandprint({
      db: drizzleAdapter(db),
      user: { link: members.id },
      tables: {
        devices: { link: devices.memberId, action: "delete" },
        deviceEvents: { link: path(deviceEvents.deviceId, devices.memberId), action: "delete" },
      },
      receipts: { privateKey: keys.privateKey, salt: "order" },
    });
    const plan = await sandprint.preview("m1");
    expect(plan.tables.map((t) => t.table)).toEqual(["deviceEvents", "devices", "user"]);
    const receipt = await sandprint.erase("m1", { confirm: plan.token });
    expect(receipt.tables.find((t) => t.table === "deviceEvents")?.rows).toBe(2);
    expect(await count(client, "select count(*)::int as n from device_events")).toBe(1);
    expect(await count(client, "select count(*)::int as n from devices")).toBe(1);
  });

  it("does the same when the other rule only clears the link", async () => {
    const { client, db } = await setup();
    await defineSandprint({
      db: drizzleAdapter(db),
      user: { link: members.id },
      tables: {
        devices: { link: devices.memberId, action: "keep", reason: "Hardware inventory" },
        deviceEvents: { link: path(deviceEvents.deviceId, devices.memberId), action: "anonymize", fields: { note: null } },
      },
      receipts: { privateKey: keys.privateKey, salt: "order" },
    }).erase("m1", { confirm: "skip" });
    expect(await count(client, "select count(*)::int as n from device_events where note is null")).toBe(2);
    expect(await count(client, "select count(*)::int as n from devices where member_id is null")).toBe(2);
  });

  it("keeps an explicit after that says the opposite", async () => {
    const { client, db } = await setup();
    const sandprint = defineSandprint({
      db: drizzleAdapter(db),
      user: { link: members.id },
      tables: {
        devices: { link: devices.memberId, action: "delete" },
        deviceEvents: { link: path(deviceEvents.deviceId, devices.memberId), action: "delete", after: ["devices"] },
      },
      receipts: { privateKey: keys.privateKey, salt: "order" },
    });
    expect((await sandprint.preview("m1")).tables.map((t) => t.table)).toEqual(["devices", "deviceEvents", "user"]);
    await sandprint.erase("m1", { confirm: "skip" });
    expect(await count(client, "select count(*)::int as n from device_events")).toBe(3);
  });
});

describe("orderTables with implied order", () => {
  it("adds implied edges and skips one that would make a cycle", () => {
    expect(orderTables({ a: {}, b: {} }, [["b", "a"]])).toEqual(["b", "a"]);
    expect(orderTables({ a: {}, b: { after: ["a"] } }, [["b", "a"]])).toEqual(["a", "b"]);
    expect(orderTables({ a: {}, b: {} }, [["b", "missing"]])).toEqual(["a", "b"]);
  });
});

@Entity("crew")
class Crew {
  @PrimaryColumn("text") id!: string;
}

@Entity("shifts")
class Shift {
  @PrimaryColumn("text") id!: string;
  @Column("text") crewId!: string;
}

@Entity("shift_notes")
class ShiftNote {
  @PrimaryColumn("text") id!: string;
  @Column("text") shiftId!: string;
}

describe("route() in the TypeORM and Prisma adapters", () => {
  it("TypeORM names the table and the tables a path goes through", async () => {
    const ds = new DataSource({ type: "sqljs", entities: [Crew, Shift, ShiftNote], synchronize: true, logging: false });
    await ds.initialize();
    const adapter = typeormAdapter(ds);
    expect(adapter.route?.(typeormPath(typeormLink(ShiftNote, "shiftId"), typeormLink(Shift, "crewId")))).toEqual({
      table: "shift_notes",
      through: ["shifts"],
    });
    expect(adapter.route?.(typeormLink(Shift, "crewId"))).toEqual({ table: "shifts", through: [] });
    await ds.destroy();
  });

  it("Prisma follows relation fields", () => {
    const adapter = prismaAdapter({
      $transaction: async (fn: (tx: unknown) => unknown) => fn({}),
      _runtimeDataModel: {
        models: {
          ShiftNote: { fields: [{ name: "shift", kind: "object", type: "Shift" }] },
          Shift: { fields: [{ name: "crewId", kind: "scalar", type: "String" }] },
        },
      },
    } as never);
    expect(adapter.route?.(prismaLink("ShiftNote", "shift.crewId"))).toEqual({ table: "ShiftNote", through: ["Shift"] });
    expect(adapter.route?.(prismaLink("Shift", "crewId"))).toEqual({ table: "Shift", through: [] });
  });
});
