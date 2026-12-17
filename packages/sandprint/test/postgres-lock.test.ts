import { drizzle } from "drizzle-orm/node-postgres";
import { text as columnText, pgTable } from "drizzle-orm/pg-core";
import pg from "pg";
import "reflect-metadata";
import { Column, DataSource, Entity, PrimaryColumn } from "typeorm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { generateSigningKeys } from "../src/core/receipt.js";
import { migrationSql } from "../src/core/store.js";
import type { DbAdapter } from "../src/core/types.js";
import { drizzleAdapter } from "../src/drizzle/index.js";
import { defineSandprint } from "../src/index.js";
import { typeormAdapter, link as typeormLink } from "../src/typeorm/index.js";

const url = process.env.SANDPRINT_TEST_PG;
const keys = generateSigningKeys();

const users = pgTable("lock_users", { id: columnText("id").primaryKey() });
const sessions = pgTable("lock_sessions", { id: columnText("id").primaryKey(), userId: columnText("user_id") });
const notes = pgTable("lock_notes", { id: columnText("id").primaryKey(), userId: columnText("user_id") });

describe.skipIf(!url)("erase on a real Postgres with writes during the erase", () => {
  const pool = new pg.Pool({ connectionString: url, max: 4 });
  const db = drizzle(pool);

  beforeEach(async () => {
    await pool.query(`
      drop table if exists lock_sessions, lock_notes, lock_users, sandprint_receipts, sandprint_jobs, sandprint_erased cascade;
      create table lock_users (id text primary key);
      create table lock_sessions (id text primary key, user_id text references lock_users(id));
      create table lock_notes (id text primary key, user_id text);
      insert into lock_users values ('u1');
      insert into lock_sessions values ('s1', 'u1');
      insert into lock_notes values ('n1', 'u1');
    `);
    await pool.query(migrationSql("postgres"));
  });

  afterAll(async () => {
    await pool.end();
  });

  function setup(adapter: DbAdapter<never>) {
    let pause!: () => void;
    const paused = new Promise<void>((done) => {
      pause = done;
    });
    let resume!: () => void;
    const resumed = new Promise<void>((done) => {
      resume = done;
    });
    const sandprint = defineSandprint({
      db: adapter,
      user: { link: users.id },
      tables: {
        sessions: { link: sessions.userId, action: "delete" },
        notes: {
          link: notes.userId,
          action: "transferOrDelete",
          resolve: async () => {
            pause();
            await resumed;
            return "delete";
          },
        },
      },
      receipts: { privateKey: keys.privateKey, salt: "lock" },
    } as never);
    return { sandprint, paused, resume };
  }

  async function signIn() {
    const client = await pool.connect();
    try {
      await client.query("insert into lock_sessions values ('s2', 'u1')");
      return "inserted";
    } catch (error) {
      return (error as { code?: string }).code;
    } finally {
      client.release();
    }
  }

  it("makes a new session for the user wait, then fail, and erases everything", async () => {
    const { sandprint, paused, resume } = setup(drizzleAdapter(db) as never);
    const erase = sandprint.erase("u1", { confirm: "skip" });
    await paused;
    const write = signIn();
    const waited = await Promise.race([write.then(() => false), new Promise((done) => setTimeout(() => done(true), 300))]);
    expect(waited).toBe(true);
    resume();
    expect((await erase).verified).toBe(true);
    expect(await write).toBe("23503");
    expect((await pool.query("select count(*)::int as n from lock_sessions")).rows[0]).toEqual({ n: 0 });
  });

  it("without the lock, the new session gets in during the erase and the erase fails", async () => {
    const adapter = drizzleAdapter(db);
    const unlocked: typeof adapter = { ...adapter, transaction: (fn) => adapter.transaction((tx) => fn({ ...tx, lock: undefined })) };
    const { sandprint, paused, resume } = setup(unlocked as never);
    const erase = sandprint.erase("u1", { confirm: "skip" });
    await paused;
    expect(await signIn()).toBe("inserted");
    resume();
    await expect(erase).rejects.toThrow();
    expect((await pool.query("select count(*)::int as n from lock_users")).rows[0]).toEqual({ n: 1 });
  });

  it("runs with isolation: serializable", async () => {
    const sandprint = defineSandprint({
      db: drizzleAdapter(db),
      user: { link: users.id },
      tables: { sessions: { link: sessions.userId, action: "delete" }, notes: { link: notes.userId, action: "delete" } },
      isolation: "serializable",
      receipts: { privateKey: keys.privateKey, salt: "lock" },
    });
    expect((await sandprint.erase("u1", { confirm: "skip" })).verified).toBe(true);
  });
});

@Entity("orm_lock_users")
class LockUser {
  @PrimaryColumn("text") id!: string;
}

@Entity("orm_lock_sessions")
class LockSession {
  @PrimaryColumn("text") id!: string;
  @Column("text", { nullable: true }) userId!: string | null;
}

describe.skipIf(!url)("TypeORM lock on a real Postgres", () => {
  it("locks the user row with FOR UPDATE inside the erase", async () => {
    const ds = new DataSource({ type: "postgres", url, entities: [LockUser, LockSession], synchronize: true, dropSchema: true, logging: false });
    await ds.initialize();
    await ds.query(migrationSql("postgres"));
    await ds.getRepository(LockUser).save([{ id: "u1" }]);
    await ds.getRepository(LockSession).save([{ id: "s1", userId: "u1" }]);
    const adapter = typeormAdapter(ds);
    let held = false;
    const sandprint = defineSandprint({
      db: {
        ...adapter,
        transaction: (fn) =>
          adapter.transaction(async (tx) =>
            fn({
              ...tx,
              lock: async (l, id) => {
                await tx.lock!(l, id);
                const other = new pg.Client({ connectionString: url });
                await other.connect();
                try {
                  await other.query("set lock_timeout = '200ms'");
                  await other.query("select 1 from orm_lock_users where id = 'u1' for update");
                } catch (error) {
                  held = (error as { code?: string }).code === "55P03";
                } finally {
                  await other.end();
                }
              },
            }),
          ),
      },
      user: { link: typeormLink(LockUser, "id") },
      tables: { sessions: { link: typeormLink(LockSession, "userId"), action: "delete" } },
      isolation: "serializable",
      receipts: { privateKey: keys.privateKey, salt: "lock" },
    });
    expect((await sandprint.erase("u1", { confirm: "skip" })).verified).toBe(true);
    expect(held).toBe(true);
    await ds.destroy();
  });
});
