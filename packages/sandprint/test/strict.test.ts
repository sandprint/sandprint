import { PGlite } from "@electric-sql/pglite";
import { pgTable, text } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/pglite";
import { describe, expect, it } from "vitest";
import { generateSigningKeys } from "../src/core/receipt.js";
import { migrationSql } from "../src/core/store.js";
import { drizzleAdapter } from "../src/drizzle/index.js";
import { ConfirmationError, defineSandprint } from "../src/index.js";

const keys = generateSigningKeys();
const readers = pgTable("readers", { id: text("id").primaryKey(), photoId: text("photo_id") });
const loans = pgTable("loans", { id: text("id").primaryKey(), readerId: text("reader_id") });
const photos = pgTable("photos", { id: text("id").primaryKey() });

async function setup() {
  const client = new PGlite();
  await client.exec(`
    create table readers (id text primary key, photo_id text);
    create table loans (id text primary key, reader_id text);
    create table photos (id text primary key);
    insert into photos values ('p1');
    insert into readers values ('r1', 'p1'), ('r2', null);
    insert into loans values ('l1', 'r1'), ('l2', 'r1');
  `);
  await client.exec(migrationSql("postgres"));
  const sandprint = defineSandprint({
    db: drizzleAdapter(drizzle(client)),
    user: { link: readers.id },
    tables: {
      loans: { link: loans.readerId, action: "delete" },
      photos: { link: photos.id, from: "photoId", action: "delete" },
    },
    receipts: { privateKey: keys.privateKey, salt: "strict" },
  });
  return { client, sandprint };
}

const count = async (client: PGlite, sql: string) => (await client.query<{ n: number }>(sql)).rows[0]!.n;

describe("erase with strict: true", () => {
  it("erases when the data is the same as in the preview", async () => {
    const { client, sandprint } = await setup();
    const { token } = await sandprint.preview("r1");
    expect((await sandprint.erase("r1", { confirm: token, strict: true })).verified).toBe(true);
    expect(await count(client, "select count(*)::int as n from loans")).toBe(0);
    expect(await count(client, "select count(*)::int as n from photos")).toBe(0);
  });

  it("stops and changes nothing when rows were added or removed since the preview", async () => {
    const { client, sandprint } = await setup();
    const { token } = await sandprint.preview("r1");
    await client.exec("insert into loans values ('l3', 'r1')");
    const error = await sandprint.erase("r1", { confirm: token, strict: true }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConfirmationError);
    expect((error as ConfirmationError).code).toBe("changed");
    expect(await count(client, "select count(*)::int as n from loans")).toBe(3);
    expect(await count(client, "select count(*)::int as n from readers")).toBe(2);

    await client.exec("delete from loans where id in ('l2', 'l3')");
    await expect(sandprint.erase("r1", { confirm: token, strict: true })).rejects.toMatchObject({ code: "changed" });
    expect((await sandprint.erase("r1", { confirm: (await sandprint.preview("r1")).token, strict: true })).verified).toBe(true);
  });

  it("checks rows found through the user row too", async () => {
    const { client, sandprint } = await setup();
    const { token } = await sandprint.preview("r2");
    await client.exec("update readers set photo_id = 'p1' where id = 'r2'");
    await expect(sandprint.erase("r2", { confirm: token, strict: true })).rejects.toMatchObject({ code: "changed" });
  });

  it("without strict, erases what is there now", async () => {
    const { client, sandprint } = await setup();
    const { token } = await sandprint.preview("r1");
    await client.exec("insert into loans values ('l3', 'r1')");
    const receipt = await sandprint.erase("r1", { confirm: token });
    expect(receipt.tables.find((t) => t.table === "loans")?.rows).toBe(3);
  });

  it("needs a token, not skip", async () => {
    const { sandprint } = await setup();
    await expect(sandprint.erase("r1", { confirm: "skip", strict: true })).rejects.toMatchObject({ code: "missing" });
  });
});
