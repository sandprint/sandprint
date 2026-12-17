import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { pgTable, text } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/pglite";
import { describe, expect, it, vi } from "vitest";
import { generateSigningKeys, verifyReceipt } from "../src/core/receipt.js";
import { migrationSql, StoreMissingError } from "../src/core/store.js";
import type { StorageTarget } from "../src/core/types.js";
import { drizzleAdapter } from "../src/drizzle/index.js";
import { defineConnector, defineSandprint } from "../src/index.js";

const users = pgTable("users", { id: text("id").primaryKey(), email: text("email"), avatarId: text("avatar_id"), crmId: text("crm_id") });
const sessions = pgTable("sessions", { id: text("id").primaryKey(), userId: text("user_id").references(() => users.id) });
const avatars = pgTable("avatars", { id: text("id").primaryKey(), path: text("path") });
const workspaces = pgTable("workspaces", { id: text("id").primaryKey(), ownerId: text("owner_id").references(() => users.id), name: text("name") });

const keys = generateSigningKeys();

async function setup(withStore = true) {
  const client = new PGlite();
  await client.exec(`
    create table avatars (id text primary key, path text);
    create table users (id text primary key, email text, avatar_id text references avatars(id), crm_id text);
    create table sessions (id text primary key, user_id text references users(id));
    create table workspaces (id text primary key, owner_id text references users(id), name text);
    create table members (workspace_id text, user_id text, role text);
    insert into avatars values ('a1', 'avatars/abebe.png'), ('a2', 'avatars/sara.png');
    insert into users values ('u1', 'abebe@example.com', 'a1', 'crm_1'), ('u2', 'sara@example.com', 'a2', null), ('u3', 'kebede@example.com', null, null);
    insert into sessions values ('s1', 'u1'), ('s2', 'u2');
    insert into workspaces values ('w1', 'u1', 'Team space'), ('w2', 'u1', 'Solo space'), ('w3', 'u1', 'Stuck space');
    insert into members values ('w1', 'u1', 'admin'), ('w1', 'u2', 'admin'), ('w2', 'u1', 'admin'), ('w3', 'u1', 'admin'), ('w3', 'u3', 'member');
  `);
  if (withStore) await client.exec(migrationSql("postgres"));
  return { client, db: drizzle(client) };
}

interface Options {
  crm?: () => Promise<{ state: "confirmed" | "failed"; ref?: string }>;
  storage?: string[][];
  store?: boolean;
  stuck?: "delete" | "needs_decision";
}

function build(db: unknown, options: Options = {}) {
  const storage: StorageTarget = {
    name: "s3:avatars",
    keys: (rows) => rows.map((r) => String(r.path)),
    async erase(found) {
      options.storage?.push(found);
      return { state: "confirmed" };
    },
  };
  return defineSandprint({
    db: drizzleAdapter(db as never),
    user: { link: users.id },
    tables: {
      sessions: { link: sessions.userId, action: "delete" },
      workspaces: {
        link: workspaces.ownerId,
        action: "transferOrDelete",
        resolve: async ({ row, userId, db: tx }) => {
          const rows = (
            await (tx as { execute(q: unknown): Promise<{ rows: { user_id: string; role: string }[] }> }).execute(sqlMembers(String(row.id), userId))
          ).rows;
          const admin = rows.find((m) => m.role === "admin");
          if (admin) return { transferTo: admin.user_id };
          if (rows.length === 0) return "delete";
          return options.stuck ?? "needs_decision";
        },
      },
      avatars: { link: avatars.id, from: "avatarId", action: "delete", storage },
    },
    services: [
      defineConnector({
        name: "crm",
        identify: (u) => (u.crmId as string | null) ?? null,
        erase: async () => (options.crm ? options.crm() : { state: "confirmed", ref: "job_1" }),
      }),
    ],
    receipts: { privateKey: keys.privateKey, salt: "engine", store: options.store },
    retries: 1,
  });
}

function sqlMembers(workspaceId: string, userId: string) {
  return sql`select user_id, role from members where workspace_id = ${workspaceId} and user_id <> ${userId} order by user_id`;
}

describe("erase with saved receipts", () => {
  it("transfers or deletes each owned row, removes rows the user points to, and saves the receipt", async () => {
    const { client, db } = await setup();
    const storage: string[][] = [];
    const sandprint = build(db, { storage, stuck: "delete" });

    const receipt = await sandprint.erase("u1", { confirm: (await sandprint.preview("u1")).token });

    expect((await client.query("select id, owner_id from workspaces order by id")).rows).toEqual([{ id: "w1", owner_id: "u2" }]);
    expect((await client.query("select id from avatars order by id")).rows).toEqual([{ id: "a2" }]);
    expect(storage).toEqual([["avatars/abebe.png"]]);
    expect(receipt.tables).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ table: "workspaces", action: "transferred", rows: 1 }),
        expect.objectContaining({ table: "workspaces", action: "delete", rows: 2 }),
        expect.objectContaining({ table: "avatars", action: "delete", rows: 1 }),
      ]),
    );
    expect(receipt.services).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "crm", state: "confirmed", ref: "job_1" }),
        expect.objectContaining({ name: "s3:avatars", state: "confirmed" }),
      ]),
    );
    expect(verifyReceipt(receipt, keys.publicKey)).toBe(true);

    const saved = (await client.query<{ receipt: string }>("select receipt from sandprint_receipts")).rows;
    expect(saved).toHaveLength(1);
    expect(JSON.parse(saved[0]!.receipt)).toEqual(receipt);
    const stored = JSON.stringify((await client.query("select * from sandprint_receipts, sandprint_jobs, sandprint_erased")).rows);
    expect(stored).not.toMatch(/abebe|crm_1|avatars\/abebe/);
  });

  it("returns the same receipt when erase runs twice", async () => {
    const { db } = await setup();
    const sandprint = build(db, { stuck: "delete" });
    const { token } = await sandprint.preview("u1");
    const first = await sandprint.erase("u1", { confirm: token });
    const second = await sandprint.erase("u1", { confirm: token });
    expect(second).toEqual(first);
  });

  it("rolls back everything, including the receipt, when a row needs a decision", async () => {
    const { client, db } = await setup();
    const { token } = await build(db, { stuck: "delete" }).preview("u1");
    await expect(build(db).erase("u1", { confirm: token })).rejects.toThrow(/needs a decision/);
    expect((await client.query("select count(*)::int as n from users")).rows[0]).toEqual({ n: 3 });
    expect((await client.query("select count(*)::int as n from sandprint_receipts")).rows[0]).toEqual({ n: 0 });
  });

  it("keeps failed service jobs, shows them in status, and finishes them with resume", async () => {
    const { db } = await setup();
    let crmUp = false;
    const crm = async () => {
      if (!crmUp) throw new Error("crm is down");
      return { state: "confirmed" as const, ref: "job_2" };
    };
    const sandprint = build(db, { crm, stuck: "delete" });
    const receipt = await sandprint.erase("u1", { confirm: (await sandprint.preview("u1")).token });
    expect(receipt.services.find((s) => s.name === "crm")?.state).toBe("failed");

    const before = await sandprint.status(receipt.id);
    expect(before.done).toBe(false);
    expect(before.services.find((s) => s.name === "crm")).toMatchObject({ state: "failed", attempts: 1, lastError: "crm is down" });

    crmUp = true;
    const [after] = await sandprint.resume();
    expect(after!.done).toBe(true);
    expect(after!.receipt.services.find((s) => s.name === "crm")).toMatchObject({ state: "confirmed", ref: "job_2" });
    expect(verifyReceipt(after!.receipt, keys.publicKey)).toBe(true);
    expect(await sandprint.resume()).toEqual([]);
  });

  it("erases restored users again with replay", async () => {
    const { client, db } = await setup();
    const sandprint = build(db, { stuck: "delete" });
    await sandprint.erase("u1", { confirm: (await sandprint.preview("u1")).token });
    const list = await sandprint.erased();
    expect(list).toHaveLength(1);

    await client.exec(`
      insert into avatars values ('a1', 'avatars/abebe.png');
      insert into users values ('u1', 'abebe@example.com', 'a1', 'crm_1');
      insert into sessions values ('s1', 'u1');
      delete from sandprint_erased;
    `);

    expect(await sandprint.replay()).toEqual([]);
    const replayed = await sandprint.replay({ from: list });
    expect(replayed).toHaveLength(1);
    expect(replayed[0]!.userHash).toBe(list[0]!.userHash);
    expect((await client.query("select id from users order by id")).rows).toEqual([{ id: "u2" }, { id: "u3" }]);
    expect((await client.query("select id from avatars")).rows).toEqual([{ id: "a2" }]);
    expect(await sandprint.erased()).toEqual(list);
  });

  it("works without Sandprint's tables when the store is off, and explains when they are missing", async () => {
    const off = await setup(false);
    const offSandprint = build(off.db, { store: false, stuck: "delete" });
    const receipt = await offSandprint.erase("u1", { confirm: (await offSandprint.preview("u1")).token });
    expect(receipt.verified).toBe(true);

    const missing = await setup(false);
    const missingSandprint = build(missing.db, { stuck: "delete" });
    await expect(missingSandprint.erase("u2", { confirm: (await missingSandprint.preview("u2")).token })).rejects.toThrow(StoreMissingError);
    expect((await missing.client.query("select count(*)::int as n from users")).rows[0]).toEqual({ n: 3 });
  });

  it("previews and exports rows the user points to", async () => {
    const { db } = await setup();
    const sandprint = build(db, { stuck: "delete" });
    expect((await sandprint.preview("u1")).tables.find((t) => t.table === "avatars")?.rows).toBe(1);
    const data = await sandprint.export("u1");
    expect(data.tables.avatars).toEqual([{ id: "a1", path: "avatars/abebe.png" }]);
    expect(data.services["s3:avatars"]).toEqual(["avatars/abebe.png"]);
    expect((await sandprint.preview("u3")).tables.find((t) => t.table === "avatars")?.rows).toBe(0);
  });
});

describe("confirm before erase", () => {
  it("refuses a missing, forged, wrong user, outdated or expired token, and changes nothing", async () => {
    const { client, db } = await setup();
    const sandprint = build(db, { stuck: "delete" });
    const { token } = await sandprint.preview("u1");
    const { token: other } = await sandprint.preview("u2");
    const changed = defineSandprint({ ...sandprint.config, services: [] });

    await expect(sandprint.erase("u1", { confirm: null })).rejects.toMatchObject({ name: "ConfirmationError", code: "missing" });
    await expect(sandprint.erase("u1", { confirm: `x${token!.slice(1)}` })).rejects.toMatchObject({ code: "invalid" });
    await expect(sandprint.erase("u1", { confirm: other })).rejects.toMatchObject({ code: "user" });
    await expect(changed.erase("u1", { confirm: token })).rejects.toMatchObject({ code: "rules" });
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 16 * 60_000);
    try {
      await expect(sandprint.erase("u1", { confirm: token })).rejects.toMatchObject({ code: "expired" });
    } finally {
      vi.useRealTimers();
    }

    expect((await client.query("select count(*)::int as n from users")).rows[0]).toEqual({ n: 3 });
    expect((await client.query("select count(*)::int as n from sessions")).rows[0]).toEqual({ n: 2 });
    expect((await client.query("select count(*)::int as n from sandprint_receipts")).rows[0]).toEqual({ n: 0 });
  });

  it("refuses an old token when a link, the order or the user rule changed", async () => {
    const { client, db } = await setup();
    const sandprint = build(db, { stuck: "delete" });
    const { token } = await sandprint.preview("u1");
    const { config } = sandprint;
    const changes = [
      { ...config, tables: { ...config.tables, sessions: { ...config.tables.sessions!, link: sessions.id } } },
      { ...config, tables: { ...config.tables, sessions: { ...config.tables.sessions!, after: ["workspaces"] } } },
      { ...config, user: { ...config.user, clear: ["avatarId"] } },
    ];
    for (const changed of changes) {
      await expect(defineSandprint(changed).erase("u1", { confirm: token })).rejects.toMatchObject({ code: "rules" });
    }
    expect((await client.query("select count(*)::int as n from users")).rows[0]).toEqual({ n: 3 });
    expect(await defineSandprint({ ...config }).erase("u1", { confirm: token })).toMatchObject({ verified: true });
  });

  it("erases without a preview when asked to skip, and says so in the signed receipt", async () => {
    const { client, db } = await setup();
    const receipt = await build(db, { stuck: "delete" }).erase("u1", { confirm: "skip", reason: "nightly cleanup" });
    expect(receipt).toMatchObject({ skippedPreview: true, reason: "nightly cleanup", verified: true });
    expect(receipt.previewedAt).toBeUndefined();
    expect(verifyReceipt(receipt, keys.publicKey)).toBe(true);
    expect(verifyReceipt({ ...receipt, skippedPreview: undefined }, keys.publicKey)).toBe(false);
    expect((await client.query("select count(*)::int as n from users where id = 'u1'")).rows[0]).toEqual({ n: 0 });
  });

  it("still stops on rows that need a decision when the preview is skipped", async () => {
    const { client, db } = await setup();
    await expect(build(db).erase("u1", { confirm: "skip" })).rejects.toThrow(/decision/i);
    expect((await client.query("select count(*)::int as n from users")).rows[0]).toEqual({ n: 3 });
    expect((await client.query("select count(*)::int as n from sandprint_receipts")).rows[0]).toEqual({ n: 0 });
  });

  it("does not mark a confirmed erase as skipped", async () => {
    const { db } = await setup();
    const sandprint = build(db, { stuck: "delete" });
    const { token } = await sandprint.preview("u1");
    expect((await sandprint.erase("u1", { confirm: token })).skippedPreview).toBeUndefined();
  });

  it("returns the first receipt on a retry after the token expired", async () => {
    const { db } = await setup();
    const sandprint = build(db, { stuck: "delete" });
    const { token } = await sandprint.preview("u1");
    const first = await sandprint.erase("u1", { confirm: token });

    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 60 * 60_000);
    try {
      expect(await sandprint.erase("u1", { confirm: token })).toEqual(first);
      expect(await sandprint.erase("u1", { confirm: null })).toEqual(first);
    } finally {
      vi.useRealTimers();
    }
    await expect(sandprint.preview("u1")).rejects.toThrow(/no user/i);
  });

  it("does not load rows or run resolve for tables where the user has none", async () => {
    const { db } = await setup();
    let calls = 0;
    const base = build(db, { stuck: "delete" });
    const workspacesRule = base.config.tables.workspaces as { resolve: (input: unknown) => Promise<unknown> };
    const counted = defineSandprint({
      ...base.config,
      tables: {
        ...base.config.tables,
        workspaces: {
          ...base.config.tables.workspaces!,
          resolve: (input: never) => {
            calls++;
            return workspacesRule.resolve(input);
          },
        } as never,
      },
    });
    const plan = await counted.preview("u3");
    expect(plan.tables.find((t) => t.table === "workspaces")).toMatchObject({ table: "workspaces", action: "transferOrDelete", rows: 0 });
    expect(calls).toBe(0);
    expect(plan.token).not.toBeNull();
  });

  it("gives no token when a row needs a decision", async () => {
    const { db } = await setup();
    const plan = await build(db).preview("u1");
    expect(plan.blocked).toEqual([{ table: "workspaces", rows: 1 }]);
    expect(plan.tables.find((t) => t.table === "workspaces")).toMatchObject({ rows: 3, transfer: 1, delete: 1 });
    expect(plan.token).toBeNull();
    expect(plan.expiresAt).toBeNull();
  });

  it("erases rows added after the preview, and records when the preview was made", async () => {
    const { client, db } = await setup();
    const sandprint = build(db, { stuck: "delete" });
    const plan = await sandprint.preview("u1");
    await client.exec("insert into sessions values ('s3', 'u1')");

    const receipt = await sandprint.erase("u1", { confirm: plan.token });
    expect(receipt.tables).toContainEqual(expect.objectContaining({ table: "sessions", action: "delete", rows: 2 }));
    expect((await client.query("select count(*)::int as n from sessions where user_id = 'u1'")).rows[0]).toEqual({ n: 0 });
    expect(Date.parse(plan.expiresAt!) - Date.parse(receipt.previewedAt!)).toBe(15 * 60_000);
    expect(verifyReceipt(receipt, keys.publicKey)).toBe(true);
  });
});

describe("user.clear", () => {
  async function cycle() {
    const client = new PGlite();
    await client.exec(`
      create table people (id text primary key, email text, photo_id integer);
      create table photos (id integer primary key, owner_id text references people(id), path text);
      alter table people add foreign key (photo_id) references photos(id);
      insert into people values ('p1', 'lulit@example.com', null), ('p2', 'dawit@example.com', null);
      insert into photos values (1, 'p1', 'one.png'), (2, 'p2', 'two.png');
      update people set photo_id = 1 where id = 'p1';
      update people set photo_id = 2 where id = 'p2';
    `);
    await client.exec(migrationSql("postgres"));
    return { client, db: drizzle(client) };
  }
  const people = pgTable("people", { id: text("id").primaryKey(), email: text("email"), photoId: text("photo_id") });
  const photos = pgTable("photos", { id: text("id").primaryKey(), ownerId: text("owner_id"), path: text("path") });
  const config = (db: unknown, clear?: string[]) =>
    defineSandprint({
      db: drizzleAdapter(db as never),
      user: { link: people.id, clear },
      tables: { photos: { link: photos.ownerId, action: "delete" } },
      receipts: { privateKey: keys.privateKey, salt: "s" },
    });

  it("fails and changes nothing when the user row points to rows deleted before it", async () => {
    const { client, db } = await cycle();
    await expect(config(db).erase("p1", { confirm: (await config(db).preview("p1")).token })).rejects.toThrow();
    expect((await client.query("select count(*)::int as n from photos")).rows[0]).toEqual({ n: 2 });
  });

  it("clears those columns on the user row first", async () => {
    const { client, db } = await cycle();
    const receipt = await config(db, ["photoId"]).erase("p1", { confirm: (await config(db, ["photoId"]).preview("p1")).token });
    expect(receipt.verified).toBe(true);
    expect((await client.query("select id from people")).rows).toEqual([{ id: "p2" }]);
    expect((await client.query("select id, owner_id from photos")).rows).toEqual([{ id: 2, owner_id: "p2" }]);
  });

  it("refuses a clear list that is not column names", () => {
    expect(() => config({}, [1 as unknown as string])).toThrow(/user.clear/);
  });
});
