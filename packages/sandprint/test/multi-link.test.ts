import { PGlite } from "@electric-sql/pglite";
import { pgTable, text } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/pglite";
import { describe, expect, it } from "vitest";
import { compare } from "../src/check/index.js";
import { generateSigningKeys } from "../src/core/receipt.js";
import { migrationSql } from "../src/core/store.js";
import type { SandprintConfig } from "../src/core/types.js";
import { drizzleAdapter } from "../src/drizzle/index.js";
import { ConfigError, defineSandprint } from "../src/index.js";
import { analyzeSchema } from "../src/init/index.js";

const keys = generateSigningKeys();
const users = pgTable("users", { id: text("id").primaryKey() });
const tickets = pgTable("tickets", {
  id: text("id").primaryKey(),
  openedById: text("opened_by_id").references(() => users.id),
  assignedById: text("assigned_by_id").references(() => users.id),
  closedById: text("closed_by_id").references(() => users.id),
});
const replies = pgTable("replies", { id: text("id").primaryKey(), ticketId: text("ticket_id"), userId: text("user_id") });

async function setup() {
  const client = new PGlite();
  await client.exec(`
    create table users (id text primary key);
    create table tickets (id text primary key, opened_by_id text references users(id), assigned_by_id text references users(id), closed_by_id text references users(id));
    create table replies (id text primary key, ticket_id text, user_id text);
    insert into users values ('u1'), ('u2');
    insert into tickets values ('t1', 'u1', 'u2', 'u1'), ('t2', 'u2', 'u1', null);
    insert into replies values ('r1', 't1', 'u1');
  `);
  await client.exec(migrationSql("postgres"));
  return { client, db: drizzle(client) };
}

describe("one rule for several columns", () => {
  it("clears every listed column and reports each one", async () => {
    const { client, db } = await setup();
    const sandprint = defineSandprint({
      db: drizzleAdapter(db),
      user: { link: users.id },
      tables: {
        replies: { link: replies.userId, action: "delete", after: ["tickets"] },
        tickets: { link: [tickets.openedById, tickets.assignedById, tickets.closedById], action: "unlink" },
      },
      receipts: { privateKey: keys.privateKey, salt: "multi" },
    });
    const plan = await sandprint.preview("u1");
    expect(plan.tables.map((t) => [t.table, t.rows])).toEqual([
      ["tickets:opened_by_id", 1],
      ["tickets:assigned_by_id", 1],
      ["tickets:closed_by_id", 1],
      ["replies", 1],
      ["user", 1],
    ]);
    await sandprint.erase("u1", { confirm: plan.token });
    expect((await client.query("select * from tickets order by id")).rows).toEqual([
      { id: "t1", opened_by_id: null, assigned_by_id: "u2", closed_by_id: null },
      { id: "t2", opened_by_id: "u2", assigned_by_id: null, closed_by_id: null },
    ]);
  });

  it("refuses an empty list, and a list with from", async () => {
    const { db } = await setup();
    const make = (rule: Record<string, unknown>) =>
      defineSandprint({
        db: drizzleAdapter(db),
        user: { link: users.id },
        tables: { tickets: rule as never },
        receipts: { privateKey: keys.privateKey, salt: "m" },
      });
    expect(() => make({ link: [], action: "unlink" })).toThrow(ConfigError);
    expect(() => make({ link: [tickets.openedById, tickets.closedById], from: "id", action: "delete" })).toThrow(/several links/);
  });

  it("counts as a rule for each column in check", () => {
    const analysis = analyzeSchema([{ importPath: "./schema", module: { users, tickets } }]);
    const config = (link: unknown) =>
      ({
        db: {} as never,
        user: { link: users.id },
        tables: { tickets: { link, action: "unlink" } },
        receipts: { privateKey: "", salt: "" },
      }) as unknown as SandprintConfig<unknown>;
    expect(compare(config([tickets.openedById, tickets.assignedById, tickets.closedById]), analysis)).toEqual([]);
    expect(compare(config([tickets.openedById, tickets.closedById]), analysis).map((i) => i.column)).toEqual(["assignedById"]);
  });
});

describe("preview totals and receipt fields", () => {
  async function run() {
    const { client, db } = await setup();
    const sandprint = defineSandprint({
      db: drizzleAdapter(db),
      user: { link: users.id },
      tables: {
        tickets: { link: [tickets.openedById, tickets.assignedById, tickets.closedById], action: "unlink" },
        replies: { link: replies.userId, action: "delete" },
        unused: { link: replies.ticketId, action: "delete" },
      },
      receipts: { privateKey: keys.privateKey, salt: "totals" },
    });
    return { client, sandprint };
  }

  it("totals rows per database table when several rules touch it, and hides rules with no rows", async () => {
    const { sandprint } = await run();
    const plan = await sandprint.preview("u1");
    expect(plan.totals).toEqual([
      { dbTable: "tickets", rows: 3, rules: 3 },
      { dbTable: "replies", rows: 1, rules: 2 },
    ]);
    expect(plan.tables.find((t) => t.table === "tickets:closed_by_id")).toMatchObject({ dbTable: "tickets", column: "closed_by_id" });
    expect(plan.summary).toContain("Up to 3 rows in tickets (3 rules), 1 rows in replies (2 rules)");
    expect(plan.summary).toContain("1 other rule matches no rows");
    expect(plan.summary).not.toContain("unused");
    const { summarize } = await import("../src/core/summary.js");
    expect(summarize(plan, { all: true })).toMatch(/unused\s+0 rows/);
  });

  it("puts the rule, table and column on each receipt line", async () => {
    const { sandprint } = await run();
    const receipt = await sandprint.erase("u1", { confirm: "skip" });
    expect(receipt.tables).toContainEqual({
      table: "tickets:assigned_by_id",
      rule: "tickets:assigned_by_id",
      dbTable: "tickets",
      column: "assigned_by_id",
      action: "unlink",
      rows: 1,
    });
    expect(receipt.tables).toContainEqual({ table: "user", rule: "user", dbTable: "users", column: "id", action: "delete", rows: 1 });
  });
});
