import "reflect-metadata";
import { PGlite } from "@electric-sql/pglite";
import { integer, pgTable, primaryKey, text } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/pglite";
import { Column, DataSource, Entity, PrimaryColumn } from "typeorm";
import { describe, expect, it } from "vitest";
import { generateSigningKeys } from "../src/core/receipt.js";
import { migrationSql } from "../src/core/store.js";
import type { DbAdapter, TransferOutcome } from "../src/core/types.js";
import { drizzleAdapter } from "../src/drizzle/index.js";
import { defineConnector, defineSandprint } from "../src/index.js";
import { prismaAdapter, link as prismaLink } from "../src/prisma/index.js";
import { typeormAdapter, link as typeormLink } from "../src/typeorm/index.js";

const keys = generateSigningKeys();
const ROWS = 1201;

function outcome(n: number): TransferOutcome {
  if (n % 3 === 0) return "delete";
  return { transferTo: n % 3 === 1 ? "u2" : "u3" };
}

const expected = { deleted: 0, toU2: 0, toU3: 0 };
for (let n = 1; n <= ROWS; n++) {
  const result = outcome(n);
  if (result === "delete") expected.deleted++;
  else if (typeof result === "object" && result.transferTo === "u2") expected.toU2++;
  else expected.toU3++;
}

function counting<L>(adapter: DbAdapter<L>) {
  const calls = { update: 0, delete: 0 };
  const wrapped: DbAdapter<L> = {
    ...adapter,
    transaction: (fn) =>
      adapter.transaction((tx) =>
        fn({
          ...tx,
          update: (...args) => {
            calls.update++;
            return tx.update(...args);
          },
          delete: (...args) => {
            calls.delete++;
            return tx.delete(...args);
          },
        }),
      ),
  };
  return { adapter: wrapped, calls };
}

const users = pgTable("users", { id: text("id").primaryKey() });
const notes = pgTable("notes", { id: integer("id").primaryKey(), ownerId: text("owner_id") });
const boards = pgTable("boards", { org: text("org"), n: integer("n"), ownerId: text("owner_id") }, (t) => [primaryKey({ columns: [t.org, t.n] })]);

describe("transferOrDelete with many rows", () => {
  async function drizzleSetup() {
    const client = new PGlite();
    await client.exec(`
      create table users (id text primary key);
      create table notes (id integer primary key, owner_id text);
      create table boards (org text, n integer, owner_id text, primary key (org, n));
      insert into users values ('u1'), ('u2'), ('u3');
      insert into notes select g, 'u1' from generate_series(1, ${ROWS}) g;
      insert into notes values (${ROWS + 1}, 'u2');
      insert into boards select 'acme', g, 'u1' from generate_series(1, ${ROWS}) g;
      insert into boards values ('other', 1, 'u1'), ('acme', ${ROWS + 1}, 'u2');
    `);
    await client.exec(migrationSql("postgres"));
    return { client, db: drizzle(client) };
  }

  it("drizzle: one write per owner and per 500 rows, with a single key and with two key columns", async () => {
    const { client, db } = await drizzleSetup();
    const { adapter, calls } = counting(drizzleAdapter(db));
    const sandprint = defineSandprint({
      db: adapter,
      user: { link: users.id },
      tables: {
        notes: { link: notes.ownerId, action: "transferOrDelete", resolve: async ({ row }) => outcome(Number(row.id)) },
        boards: {
          link: boards.ownerId,
          action: "transferOrDelete",
          key: ["org", "n"],
          resolve: async ({ row }) => (row.org === "other" ? "delete" : outcome(Number(row.n))),
        },
      },
      receipts: { privateKey: keys.privateKey, salt: "batch" },
    });

    const receipt = await sandprint.erase("u1", { confirm: "skip" });
    expect(receipt.tables).toMatchObject([
      { table: "notes", action: "transferred", rows: expected.toU2 + expected.toU3 },
      { table: "notes", action: "delete", rows: expected.deleted },
      { table: "boards", action: "transferred", rows: expected.toU2 + expected.toU3 },
      { table: "boards", action: "delete", rows: expected.deleted + 1 },
      { table: "user", action: "delete", rows: 1 },
    ]);
    const count = async (sql: string) => (await client.query<{ n: number }>(sql)).rows[0]!.n;
    expect(await count("select count(*)::int as n from notes where owner_id = 'u2'")).toBe(expected.toU2 + 1);
    expect(await count("select count(*)::int as n from notes where owner_id = 'u3'")).toBe(expected.toU3);
    expect(await count("select count(*)::int as n from boards where owner_id = 'u2'")).toBe(expected.toU2 + 1);
    expect(await count("select count(*)::int as n from boards where org = 'acme' and owner_id = 'u3' and n % 3 = 2")).toBe(expected.toU3);
    expect(await count("select count(*)::int as n from boards where org = 'other'")).toBe(0);

    const perTable = (rows: number) => Math.ceil(rows / 500);
    expect(calls.update).toBe(2 * (perTable(expected.toU2) + perTable(expected.toU3)));
    expect(calls.delete).toBe(perTable(expected.deleted) + perTable(expected.deleted + 1) + 1);
  });

  it("drizzle: matches nothing for an empty list of rows", async () => {
    const { db } = await drizzleSetup();
    const adapter = drizzleAdapter(db);
    expect(await adapter.transaction((tx) => tx.delete(tx.byKeys(notes.ownerId, [], undefined), "u1"))).toBe(0);
  });
});

@Entity("app_users")
class AppUser {
  @PrimaryColumn("text") id!: string;
}

@Entity("cards")
class Card {
  @PrimaryColumn("text") deck!: string;
  @PrimaryColumn("integer") n!: number;
  @Column("text") ownerId!: string;
}

describe("transferOrDelete with many rows in TypeORM", () => {
  it("writes in batches with two key columns", async () => {
    const ds = new DataSource({ type: "sqljs", entities: [AppUser, Card], synchronize: true, logging: false });
    await ds.initialize();
    for (const statement of migrationSql("sqlite")
      .split(";")
      .filter((x) => x.trim()))
      await ds.query(statement);
    await ds.getRepository(AppUser).save([{ id: "u1" }, { id: "u2" }, { id: "u3" }]);
    const cards = Array.from({ length: ROWS }, (_, i) => ({ deck: "main", n: i + 1, ownerId: "u1" }));
    await ds.getRepository(Card).save([...cards, { deck: "main", n: ROWS + 1, ownerId: "u2" }], { chunk: 200 });

    const { adapter, calls } = counting(typeormAdapter(ds));
    const sandprint = defineSandprint({
      db: adapter,
      user: { link: typeormLink(AppUser, "id") },
      tables: { cards: { link: typeormLink(Card, "ownerId"), action: "transferOrDelete", resolve: async ({ row }) => outcome(Number(row.n)) } },
      receipts: { privateKey: keys.privateKey, salt: "batch" },
    });

    const receipt = await sandprint.erase("u1", { confirm: "skip" });
    expect(receipt.tables.filter((t) => t.table === "cards")).toMatchObject([
      { table: "cards", action: "transferred", rows: expected.toU2 + expected.toU3 },
      { table: "cards", action: "delete", rows: expected.deleted },
    ]);
    const owners = await ds.query('select "ownerId" as owner, count(*) as n from cards group by "ownerId" order by "ownerId"');
    expect(owners.map((r: { owner: string; n: number }) => [r.owner, Number(r.n)])).toEqual([
      ["u2", expected.toU2 + 1],
      ["u3", expected.toU3],
    ]);
    expect(calls.update).toBe(Math.ceil(expected.toU2 / 500) + Math.ceil(expected.toU3 / 500));
    expect(calls.delete).toBe(Math.ceil(expected.deleted / 500) + 1);
    await ds.destroy();
  });
});

describe("prisma byKeys", () => {
  const adapter = prismaAdapter({ $transaction: async (fn) => fn({}) });
  const projects = prismaLink("Project", "ownerId");

  it("uses in for one key field", async () => {
    await expect(adapter.transaction(async (tx) => tx.byKeys(projects, [{ id: 1 }, { id: 2 }]))).resolves.toEqual({
      model: "Project",
      field: "ownerId",
      match: { id: { in: [1, 2] } },
    });
  });

  it("uses OR for two key fields", async () => {
    const keyed = await adapter.transaction(async (tx) =>
      tx.byKeys(
        projects,
        [
          { org: "a", n: 1 },
          { org: "b", n: 2 },
        ],
        ["org", "n"],
      ),
    );
    expect(keyed.match).toEqual({
      OR: [
        { org: "a", n: 1 },
        { org: "b", n: 2 },
      ],
    });
  });

  it("names the missing key field", async () => {
    await expect(adapter.transaction(async (tx) => tx.byKeys(projects, [{ id: 1 }, { name: "x" }]))).rejects.toThrow(/no "id"/);
  });
});

describe("outside services at the same time", () => {
  async function run(concurrency?: number) {
    const client = new PGlite();
    await client.exec("create table users (id text primary key); insert into users values ('u1');");
    await client.exec(migrationSql("postgres"));
    let active = 0;
    let most = 0;
    const services = Array.from({ length: 6 }, (_, i) =>
      defineConnector({
        name: `service${i}`,
        identify: (u) => String(u.id),
        erase: async () => {
          active++;
          most = Math.max(most, active);
          await new Promise((done) => setTimeout(done, 20 + (5 - i) * 5));
          active--;
          return i === 2 ? { state: "failed", note: "down" } : { state: "confirmed", ref: `ref${i}` };
        },
      }),
    );
    const sandprint = defineSandprint({
      db: drizzleAdapter(drizzle(client)),
      user: { link: users.id },
      tables: {},
      services,
      concurrency,
      retries: 1,
      receipts: { privateKey: keys.privateKey, salt: "batch" },
    });
    const receipt = await sandprint.erase("u1", { confirm: "skip" });
    return { receipt, most };
  }

  it("runs 4 at a time by default and keeps the receipt in config order", async () => {
    const { receipt, most } = await run();
    expect(most).toBe(4);
    expect(receipt.services.map((s) => [s.name, s.state])).toEqual([
      ["service0", "confirmed"],
      ["service1", "confirmed"],
      ["service2", "failed"],
      ["service3", "confirmed"],
      ["service4", "confirmed"],
      ["service5", "confirmed"],
    ]);
  });

  it("runs one at a time with concurrency 1", async () => {
    expect((await run(1)).most).toBe(1);
  });

  it("refuses a concurrency that is not a whole number of 1 or more", () => {
    for (const concurrency of [0, -1, 1.5, Number.NaN]) {
      expect(() => defineSandprint({ db: {} as never, user: { link: users.id }, tables: {}, concurrency, receipts: { privateKey: "k", salt: "s" } })).toThrow(
        /concurrency/,
      );
    }
  });
});
