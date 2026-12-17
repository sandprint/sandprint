import { PGlite } from "@electric-sql/pglite";
import { pgTable, serial, text } from "drizzle-orm/pg-core";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import { describe, expect, it } from "vitest";
import { generateSigningKeys } from "../src/core/receipt.js";
import { migrationSql } from "../src/core/store.js";
import type { ReceiptPayload } from "../src/core/types.js";
import { drizzleAdapter } from "../src/drizzle/index.js";
import { defineSandprint } from "../src/index.js";

const keys = generateSigningKeys();
const accounts = pgTable("accounts", { id: text("id").primaryKey() });
const notes = pgTable("notes", { id: text("id").primaryKey(), accountId: text("account_id") });
const changes = pgTable("changes", { id: serial("id").primaryKey(), kind: text("kind"), detail: text("detail") });

async function setup() {
  const client = new PGlite();
  await client.exec(`
    create table accounts (id text primary key);
    create table notes (id text primary key, account_id text);
    create table changes (id serial primary key, kind text, detail text);
    insert into accounts values ('a1'), ('a2');
    insert into notes values ('n1', 'a1'), ('n2', 'a1');
  `);
  await client.exec(migrationSql("postgres"));
  return { client, db: drizzle(client) };
}

function build(db: PgliteDatabase, beforeCommit: (input: { db: unknown; userId: string; receipt: ReceiptPayload; replay: boolean }) => Promise<void>) {
  return defineSandprint({
    db: drizzleAdapter(db),
    user: { link: accounts.id },
    tables: { notes: { link: notes.accountId, action: "delete" } },
    beforeCommit,
    receipts: { privateKey: keys.privateKey, salt: "hook" },
  });
}

const count = async (client: PGlite, sql: string) => (await client.query<{ n: number }>(sql)).rows[0]!.n;

describe("beforeCommit", () => {
  it("lets the app write its own record in the same transaction", async () => {
    const { client, db } = await setup();
    const seen: { userId: string; receipt: ReceiptPayload; replay: boolean }[] = [];
    const receipt = await build(db, async ({ db: tx, userId, receipt, replay }) => {
      seen.push({ userId, receipt, replay });
      await (tx as PgliteDatabase).insert(changes).values({ kind: "account erased", detail: receipt.id });
    }).erase("a1", { confirm: "skip" });

    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ userId: "a1", replay: false, receipt: { id: receipt.id, verified: true } });
    expect(seen[0]!.receipt.tables).toEqual(receipt.tables);
    expect((await client.query("select kind, detail from changes")).rows).toEqual([{ kind: "account erased", detail: receipt.id }]);
  });

  it("rolls everything back when it throws", async () => {
    const { client, db } = await setup();
    const sandprint = build(db, async ({ db: tx }) => {
      await (tx as PgliteDatabase).insert(changes).values({ kind: "account erased", detail: "x" });
      throw new Error("audit service down");
    });
    await expect(sandprint.erase("a1", { confirm: "skip" })).rejects.toThrow("audit service down");
    expect(await count(client, "select count(*)::int as n from accounts where id = 'a1'")).toBe(1);
    expect(await count(client, "select count(*)::int as n from notes")).toBe(2);
    expect(await count(client, "select count(*)::int as n from changes")).toBe(0);
    expect(await count(client, "select count(*)::int as n from sandprint_receipts")).toBe(0);
    expect(await sandprint.erased()).toEqual([]);
  });

  it("runs on replay too, marked as a replay", async () => {
    const { client, db } = await setup();
    const replays: boolean[] = [];
    const sandprint = build(db, async ({ replay }) => {
      replays.push(replay);
    });
    await sandprint.erase("a1", { confirm: "skip" });
    const list = await sandprint.erased();
    await client.exec("insert into accounts values ('a1'); insert into notes values ('n3', 'a1');");
    expect(await sandprint.replay({ from: list })).toHaveLength(1);
    expect(replays).toEqual([false, true]);
    expect(await count(client, "select count(*)::int as n from notes")).toBe(0);
  });
});
