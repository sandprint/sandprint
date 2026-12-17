import { PGlite } from "@electric-sql/pglite";
import { pgTable, text } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/pglite";
import { describe, expect, it } from "vitest";
import { generateSigningKeys, verifyReceipt } from "../src/core/receipt.js";
import { migrationSql } from "../src/core/store.js";
import { drizzleAdapter } from "../src/drizzle/index.js";
import { defineSandprint, VerificationError } from "../src/index.js";

const keys = generateSigningKeys();
const accounts = pgTable("accounts", { id: text("id").primaryKey(), email: text("email") });
const notes = pgTable("notes", { id: text("id").primaryKey(), accountId: text("account_id") });
const logins = pgTable("logins", { id: text("id").primaryKey(), accountId: text("account_id") });

async function setup() {
  const client = new PGlite();
  await client.exec(`
    create table accounts (id text primary key, email text);
    create table notes (id text primary key, account_id text);
    create table logins (id text primary key, account_id text);
    create table activity (id serial primary key, payload jsonb);
    insert into accounts values ('acct_1001', 'ruth@example.com'), ('acct_2002', 'sam@example.com');
    insert into notes values ('n1', 'acct_1001'), ('n2', 'acct_2002');
    insert into logins values ('l1', 'acct_1001');
    insert into activity (payload) values ('{"changed": "Ruth@Example.com"}'), ('{"by": "acct_2002"}');
  `);
  await client.exec(migrationSql("postgres"));
  return { client, db: drizzle(client) };
}

function build(db: ReturnType<typeof drizzle>, extra: Record<string, unknown> = {}) {
  return defineSandprint({
    db: drizzleAdapter(db),
    user: { link: accounts.id, show: ["email"] },
    tables: { notes: { link: notes.accountId, action: "delete" }, logins: { link: logins.accountId, action: "keep", reason: "Security", keepLink: true } },
    receipts: { privateKey: keys.privateKey, salt: "scan-erase" },
    ...extra,
  } as never);
}

const count = async (client: PGlite, sql: string) => (await client.query<{ n: number }>(sql)).rows[0]!.n;

describe("erase with scan", () => {
  it("says in the receipt that only the rules were checked, without scan", async () => {
    const { db } = await setup();
    const receipt = await build(db).erase("acct_1001", { confirm: "skip" });
    expect(receipt.verification).toEqual({ scope: "rules" });
  });

  it("rolls back and names the table and column when a copy is left anywhere", async () => {
    const { client, db } = await setup();
    const error = await build(db)
      .erase("acct_1001", { confirm: "skip", scan: true })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(VerificationError);
    expect((error as VerificationError).leftovers).toEqual([{ table: "activity.payload (email)", rows: 1 }]);
    expect(await count(client, "select count(*)::int as n from accounts")).toBe(2);
    expect(await count(client, "select count(*)::int as n from notes")).toBe(2);
    expect(await count(client, "select count(*)::int as n from sandprint_receipts")).toBe(0);
  });

  it("allows leftovers listed in check.ignore and tables kept with keepLink, and signs the database scope", async () => {
    const { db } = await setup();
    const receipt = await build(db, { check: { ignore: { "activity.payload": "Old audit payloads, cleaned by a monthly job" } } }).erase("acct_1001", {
      confirm: "skip",
      scan: true,
    });
    expect(receipt.verification).toMatchObject({ scope: "database" });
    expect(receipt.verification?.columns).toBeGreaterThan(3);
    expect(verifyReceipt(receipt, keys.publicKey)).toBe(true);
    expect(verifyReceipt({ ...receipt, verification: { scope: "rules" } }, keys.publicKey)).toBe(false);
  });

  it("searches for extra values too", async () => {
    const { client, db } = await setup();
    await client.exec(`insert into activity (payload) values ('{"old": "ruth.old@example.com"}')`);
    const sandprint = build(db, { check: { ignore: { "activity.payload": "x" } } });
    await expect(sandprint.erase("acct_1001", { confirm: "skip", scan: { values: ["ruth.old@example.com"] } })).resolves.toMatchObject({
      verification: { scope: "database" },
    });
    const strict = build(db);
    await expect(strict.erase("acct_2002", { confirm: "skip", scan: { values: ["ruth.old@example.com"] } })).rejects.toMatchObject({
      leftovers: [
        { table: "activity.payload (id)", rows: 1 },
        { table: "activity.payload (value 1)", rows: 1 },
      ],
    });
  });
});
