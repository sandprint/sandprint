import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { pgTable, text } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/pglite";
import { beforeEach, describe, expect, it } from "vitest";
import { generateSigningKeys, verifyReceipt } from "../src/core/receipt.js";
import { migrationSql } from "../src/core/store.js";
import type { StorageTarget } from "../src/core/types.js";
import { drizzleAdapter } from "../src/drizzle/index.js";
import { defineConnector, defineSandprint, NeedsDecisionError, UserNotFoundError } from "../src/index.js";

const users = pgTable("users", { id: text("id").primaryKey(), email: text("email"), stripeId: text("stripe_id") });
const sessions = pgTable("sessions", { id: text("id").primaryKey(), userId: text("user_id").references(() => users.id) });
const posts = pgTable("posts", { id: text("id").primaryKey(), authorId: text("author_id").references(() => users.id), title: text("title") });
const comments = pgTable("comments", { id: text("id").primaryKey(), authorId: text("author_id"), body: text("body"), authorName: text("author_name") });
const invoices = pgTable("invoices", { id: text("id").primaryKey(), userId: text("user_id"), phone: text("phone"), amount: text("amount") });
const files = pgTable("files", { id: text("id").primaryKey(), ownerId: text("owner_id").references(() => users.id), path: text("path") });
const workspaces = pgTable("workspaces", { id: text("id").primaryKey(), ownerId: text("owner_id").references(() => users.id) });

const keys = generateSigningKeys();

async function setup() {
  const client = new PGlite();
  await client.exec(`
    create table users (id text primary key, email text, stripe_id text);
    create table sessions (id text primary key, user_id text references users(id));
    create table posts (id text primary key, author_id text references users(id), title text);
    create table comments (id text primary key, author_id text, body text, author_name text);
    create table invoices (id text primary key, user_id text, phone text, amount text);
    create table files (id text primary key, owner_id text references users(id), path text);
    create table workspaces (id text primary key, owner_id text references users(id));
    insert into users values ('u1', 'abebe@example.com', 'cus_1'), ('u2', 'sara@example.com', null);
    insert into sessions values ('s1', 'u1'), ('s2', 'u1'), ('s3', 'u2');
    insert into posts values ('p1', 'u1', 'hello'), ('p2', 'u2', 'other');
    insert into comments values ('c1', 'u1', 'nice', 'Abebe'), ('c2', 'u2', 'ok', 'Sara');
    insert into invoices values ('i1', 'u1', '0911000000', '100');
    insert into files values ('f1', 'u1', 'uploads/u1/a.png'), ('f2', 'u1', 'uploads/u1/b.png');
    insert into workspaces values ('w1', 'u1');
  `);
  await client.exec(migrationSql("postgres"));
  return drizzle(client);
}

function fakeStorage(seen: string[][]): StorageTarget {
  return {
    name: "s3:uploads",
    keys: (rows) => rows.map((r) => String(r.path)),
    async erase(keys) {
      seen.push(keys);
      return { state: "confirmed" };
    },
  };
}

describe("sandprint with drizzle", () => {
  let db: Awaited<ReturnType<typeof setup>>;
  beforeEach(async () => {
    db = await setup();
  });

  function build(options: { workspace?: "transfer" | "delete" | "needs_decision"; erased?: string[]; storage?: string[][] } = {}) {
    return defineSandprint({
      db: drizzleAdapter(db as never),
      user: { link: users.id },
      tables: {
        sessions: { link: sessions.userId, action: "delete" },
        posts: { link: posts.authorId, action: "delete" },
        comments: { link: comments.authorId, action: "anonymize", fields: { body: "[deleted]", authorName: "Deleted user" } },
        invoices: { link: invoices.userId, action: "keep", reason: "Tax law, 7 years", strip: ["phone"] },
        files: { link: files.ownerId, action: "delete", storage: fakeStorage(options.storage ?? []) },
        workspaces: {
          link: workspaces.ownerId,
          action: "transferOrDelete",
          resolve: async () => (options.workspace === "transfer" ? { transferTo: "u2" } : (options.workspace ?? "delete")),
        },
      },
      services: [
        defineConnector({
          name: "stripe",
          identify: (u) => (u.stripeId as string | null) ?? null,
          async erase(id) {
            options.erased?.push(id);
            return { state: "confirmed" };
          },
        }),
      ],
      receipts: { privateKey: keys.privateKey, salt: "test-salt" },
      retries: 1,
    });
  }

  it("previews without changing anything", async () => {
    const plan = await build().preview("u1");
    expect(plan.tables.find((t) => t.table === "sessions")?.rows).toBe(2);
    expect(plan.services).toEqual([{ name: "stripe", id: "cus_1" }]);
    expect(await db.select().from(sessions)).toHaveLength(3);
  });

  it("shows the user and what happens to each table", async () => {
    const base = build({ workspace: "transfer" });
    const sandprint = defineSandprint({
      ...base.config,
      user: { ...base.config.user, show: ["email"] },
      tables: { ...base.config.tables, posts: { ...base.config.tables.posts!, label: "Posts" } },
    });
    const plan = await sandprint.preview("u1");
    expect(plan.user).toEqual({ id: "u1", email: "abebe@example.com" });
    expect(plan.tables).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ table: "posts", label: "Posts", action: "delete", rows: 1 }),
        expect.objectContaining({ table: "comments", action: "anonymize", rows: 1, cleared: ["body", "authorName"] }),
        expect.objectContaining({ table: "invoices", action: "keep", rows: 1, reason: "Tax law, 7 years", cleared: ["phone"] }),
        expect.objectContaining({ table: "files", action: "delete", rows: 2, files: 2 }),
        expect.objectContaining({ table: "workspaces", action: "transferOrDelete", rows: 1, transfer: 1, delete: 0 }),
      ]),
    );
    expect(plan.blocked).toEqual([]);
    expect(plan.token).toEqual(expect.any(String));
  });

  it("erases the user everywhere and leaves other users alone", async () => {
    const erased: string[] = [];
    const storage: string[][] = [];
    const sandprint = build({ erased, storage });
    const receipt = await sandprint.erase("u1", { reason: "user request", confirm: (await sandprint.preview("u1")).token });

    expect(await db.select().from(users)).toEqual([{ id: "u2", email: "sara@example.com", stripeId: null }]);
    expect(await db.select().from(sessions)).toEqual([{ id: "s3", userId: "u2" }]);
    expect(await db.select().from(posts)).toHaveLength(1);
    expect(await db.select().from(files)).toHaveLength(0);
    expect(await db.select().from(workspaces)).toHaveLength(0);

    const [comment] = await db.select().from(comments).where(eq(comments.id, "c1"));
    expect(comment).toMatchObject({ body: "[deleted]", authorName: "Deleted user" });
    const [other] = await db.select().from(comments).where(eq(comments.id, "c2"));
    expect(other).toMatchObject({ body: "ok", authorName: "Sara" });

    const [invoice] = await db.select().from(invoices);
    expect(invoice).toMatchObject({ phone: null, amount: "100" });

    expect(erased).toEqual(["cus_1"]);
    expect(storage).toEqual([["uploads/u1/a.png", "uploads/u1/b.png"]]);
    expect(receipt.verified).toBe(true);
    expect(receipt.reason).toBe("user request");
    expect(verifyReceipt(receipt, keys.publicKey)).toBe(true);
    expect(JSON.stringify(receipt)).not.toContain("abebe@example.com");
  });

  it("rolls back everything when a shared record needs a decision", async () => {
    const { token } = await build().preview("u1");
    await expect(build({ workspace: "needs_decision" }).erase("u1", { confirm: token })).rejects.toThrow(NeedsDecisionError);
    expect(await db.select().from(users)).toHaveLength(2);
    expect(await db.select().from(sessions)).toHaveLength(3);
    expect(await db.select().from(posts)).toHaveLength(2);
  });

  it("exports all of a user's data", async () => {
    const data = await build().export("u1");
    expect(data.tables.sessions).toHaveLength(2);
    expect(data.tables.invoices).toHaveLength(1);
    expect(data.tables.user).toEqual([{ id: "u1", email: "abebe@example.com", stripeId: "cus_1" }]);
  });

  it("reports a missing user", async () => {
    await expect(build().preview("nobody")).rejects.toThrow(UserNotFoundError);
  });
});

describe("Sandprint's tables for drizzle-kit", () => {
  it("exports each table on its own, so drizzle-kit finds them with export *", async () => {
    const { getTableColumns, getTableName, is, Table } = await import("drizzle-orm");
    const modules = [await import("../src/drizzle/pg.js"), await import("../src/drizzle/mysql.js"), await import("../src/drizzle/sqlite.js")];
    for (const module of modules as Record<string, unknown>[]) {
      const tables = Object.values(module).filter((v) => is(v, Table)) as InstanceType<typeof Table>[];
      expect(tables.map((t) => getTableName(t)).sort()).toEqual(["sandprint_erased", "sandprint_jobs", "sandprint_receipts"]);
      expect(Object.values(getTableColumns(tables.find((t) => getTableName(t) === "sandprint_jobs")!)).map((c) => c.name)).toContain("external_ref");
    }
  });
});
