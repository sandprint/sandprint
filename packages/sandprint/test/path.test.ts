import "reflect-metadata";
import { PGlite } from "@electric-sql/pglite";
import { foreignKey, pgTable, text } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/pglite";
import { Column, DataSource, Entity, JoinColumn, ManyToOne, PrimaryColumn } from "typeorm";
import { describe, expect, it } from "vitest";
import { generateSigningKeys } from "../src/core/receipt.js";
import { migrationSql } from "../src/core/store.js";
import { drizzleAdapter, path } from "../src/drizzle/index.js";
import { defineSandprint } from "../src/index.js";
import { link as tlink, path as tpath, typeormAdapter } from "../src/typeorm/index.js";

const keys = generateSigningKeys();
const receipts = { privateKey: keys.privateKey, salt: "s" };

const users = pgTable("users", { id: text("id").primaryKey() });
const chats = pgTable("chats", { id: text("id").primaryKey(), userId: text("user_id").references(() => users.id) });
const messages = pgTable("messages", { id: text("id").primaryKey(), chatId: text("chat_id").references(() => chats.id), body: text("body") });
const votes = pgTable("votes", { id: text("id").primaryKey(), messageId: text("message_id").references(() => messages.id) });
const orders = pgTable("orders", { code: text("code").primaryKey(), userId: text("user_id").references(() => users.id), phone: text("phone") });
const streams = pgTable("streams", { id: text("id").primaryKey(), chatRef: text("chat_ref").notNull() }, (t) => [
  foreignKey({ columns: [t.chatRef], foreignColumns: [chats.id] }),
]);
const orderLines = pgTable("order_lines", { id: text("id").primaryKey(), orderCode: text("order_code").references(() => orders.code), note: text("note") });

async function drizzleDb() {
  const client = new PGlite();
  await client.exec(`
    create table users (id text primary key);
    create table chats (id text primary key, user_id text references users(id));
    create table messages (id text primary key, chat_id text references chats(id), body text);
    create table votes (id text primary key, message_id text references messages(id));
    create table orders (code text primary key, user_id text references users(id), phone text);
    create table streams (id text primary key, chat_ref text references chats(id));
    create table order_lines (id text primary key, order_code text references orders(code), note text);
    insert into users values ('u1'), ('u2');
    insert into chats values ('c1', 'u1'), ('c2', 'u2');
    insert into messages values ('m1', 'c1', 'hi'), ('m2', 'c1', 'there'), ('m3', 'c2', 'other');
    insert into votes values ('v1', 'm1'), ('v2', 'm3');
    insert into orders values ('o1', 'u1', '0911'), ('o2', 'u2', '0922');
    insert into order_lines values ('l1', 'o1', 'gift for Abebe'), ('l2', 'o2', 'keep');
    insert into streams values ('st1', 'c1'), ('st2', 'c2');
  `);
  await client.exec(migrationSql("postgres"));
  return { client, db: drizzle(client) };
}

describe("paths with drizzle", () => {
  function build(db: unknown) {
    return defineSandprint({
      db: drizzleAdapter(db as never),
      user: { link: users.id },
      tables: {
        votes: { link: path(votes.messageId, messages.chatId, chats.userId), action: "delete" },
        messages: { link: path(messages.chatId, chats.userId), action: "delete", after: ["votes"] },
        streams: { link: path(streams.chatRef, chats.userId), action: "delete" },
        chats: { link: chats.userId, action: "delete", after: ["messages", "streams"] },
        orderLines: { link: path(orderLines.orderCode, orders.userId), action: "anonymize", fields: { note: null } },
        orders: { link: orders.userId, action: "keep", reason: "Tax law", strip: ["phone"], after: ["orderLines"] },
      },
      receipts,
    });
  }

  it("counts and exports rows reached through other tables", async () => {
    const { db } = await drizzleDb();
    const plan = await build(db).preview("u1");
    expect(Object.fromEntries(plan.tables.map((t) => [t.table, t.rows]))).toMatchObject({ votes: 1, messages: 2, chats: 1, orderLines: 1, orders: 1 });
    const data = await build(db).export("u1");
    expect(data.tables.messages?.map((m) => m.id).sort()).toEqual(["m1", "m2"]);
  });

  it("erases the chain for one user only, and follows non-primary keys", async () => {
    const { client, db } = await drizzleDb();
    const receipt = await build(db).erase("u1", { confirm: (await build(db).preview("u1")).token });
    expect(receipt.tables.find((t) => t.table === "messages")?.rows).toBe(2);
    const left = async (sql: string) => (await client.query<{ id: string }>(sql)).rows.map((r) => r.id);
    expect(await left("select id from messages")).toEqual(["m3"]);
    expect(await left("select id from votes")).toEqual(["v2"]);
    expect(await left("select id from streams")).toEqual(["st2"]);
    expect((await client.query("select id, note from order_lines order by id")).rows).toEqual([
      { id: "l1", note: null },
      { id: "l2", note: "keep" },
    ]);
    expect((await client.query("select code, user_id, phone from orders order by code")).rows).toEqual([
      { code: "o1", user_id: null, phone: null },
      { code: "o2", user_id: "u2", phone: "0922" },
    ]);
  });
});

@Entity("t_users")
class TUser {
  @PrimaryColumn("text") id!: string;
}

@Entity("t_chats")
class TChat {
  @PrimaryColumn("text") id!: string;
  @ManyToOne(() => TUser) @JoinColumn({ name: "user_id" }) user!: TUser;
}

@Entity("t_messages")
class TMessage {
  @PrimaryColumn("text") id!: string;
  @ManyToOne(() => TChat) @JoinColumn({ name: "chat_id" }) chat!: TChat;
  @Column("text", { nullable: true }) body!: string | null;
}

@Entity("t_votes")
class TVote {
  @PrimaryColumn("text") id!: string;
  @Column("text", { name: "message_id" }) messageId!: string;
}

describe("paths with typeorm", () => {
  it("erases rows reached through relations and plain columns", async () => {
    const ds = new DataSource({ type: "sqljs", entities: [TUser, TChat, TMessage, TVote], synchronize: true, logging: false });
    await ds.initialize();
    for (const statement of migrationSql("sqlite")
      .split(";")
      .filter((x) => x.trim()))
      await ds.query(statement);
    const u1 = { id: "u1" } as TUser;
    await ds.getRepository(TUser).save([{ id: "u1" }, { id: "u2" }]);
    await ds.getRepository(TChat).save([
      { id: "c1", user: u1 },
      { id: "c2", user: { id: "u2" } as TUser },
    ]);
    await ds.getRepository(TMessage).save([
      { id: "m1", chat: { id: "c1" } as TChat, body: "hi" },
      { id: "m2", chat: { id: "c2" } as TChat, body: "other" },
    ]);
    await ds.getRepository(TVote).save([
      { id: "v1", messageId: "m1" },
      { id: "v2", messageId: "m2" },
    ]);

    const sandprint = defineSandprint({
      db: typeormAdapter(ds),
      user: { link: tlink(TUser, "id") },
      tables: {
        votes: { link: tpath(tlink(TVote, "messageId"), tlink(TMessage, "chat"), tlink(TChat, "user")), action: "delete" },
        messages: { link: tpath(tlink(TMessage, "chat"), tlink(TChat, "user")), action: "delete", after: ["votes"] },
        chats: { link: tlink(TChat, "user"), action: "delete", after: ["messages"] },
      },
      receipts,
    });

    expect((await sandprint.preview("u1")).tables.map((t) => [t.table, t.rows])).toEqual([
      ["votes", 1],
      ["messages", 1],
      ["chats", 1],
      ["user", 1],
    ]);
    await sandprint.erase("u1", { confirm: (await sandprint.preview("u1")).token });
    expect((await ds.getRepository(TVote).find()).map((v) => v.id)).toEqual(["v2"]);
    expect((await ds.getRepository(TMessage).find()).map((m) => m.id)).toEqual(["m2"]);
    expect(await ds.getRepository(TChat).count()).toBe(1);
    await ds.destroy();
  });
});

describe("paths with prisma", () => {
  it("turns a dotted field into a nested relation filter and never unlinks through it", async () => {
    const { prismaAdapter, link } = await import("../src/prisma/index.js");
    const calls: unknown[] = [];
    const delegate = {
      count: async (args: unknown) => {
        calls.push(["count", args]);
        return 2;
      },
      findMany: async () => [],
      updateMany: async (args: unknown) => {
        calls.push(["updateMany", args]);
        return { count: 2 };
      },
      deleteMany: async (args: unknown) => {
        calls.push(["deleteMany", args]);
        return { count: 2 };
      },
    };
    const client = { message: delegate, $transaction: async <T>(fn: (tx: unknown) => Promise<T>) => fn(client) };
    const db = prismaAdapter(client);
    await db.delete(link("Message", "chat.userId"), "u1");
    await db.update(link("Message", "chat.userId"), "u1", { body: null }, { unlink: true });
    expect(await db.update(link("Message", "chat.userId"), "u1", {}, { unlink: true })).toBe(2);
    expect(calls).toEqual([
      ["deleteMany", { where: { chat: { userId: "u1" } } }],
      ["updateMany", { where: { chat: { userId: "u1" } }, data: { body: null } }],
      ["count", { where: { chat: { userId: "u1" } } }],
    ]);
  });
});
