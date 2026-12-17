import "reflect-metadata";
import { Column, DataSource, DeleteDateColumn, Entity, PrimaryColumn } from "typeorm";
import { describe, expect, it } from "vitest";
import { generateSigningKeys } from "../src/core/receipt.js";
import { migrationSql } from "../src/core/store.js";
import type { StorageTarget } from "../src/core/types.js";
import { defineSandprint } from "../src/index.js";
import { link, typeormAdapter } from "../src/typeorm/index.js";

const keys = generateSigningKeys();

@Entity("members")
class Member {
  @PrimaryColumn("text") id!: string;
  @Column("text") email!: string;
  @DeleteDateColumn() deletedAt!: Date | null;
}

@Entity("tokens")
class Token {
  @PrimaryColumn("text") id!: string;
  @Column("text") memberId!: string;
  @DeleteDateColumn() deletedAt!: Date | null;
}

@Entity("posts")
class Post {
  @PrimaryColumn("text") id!: string;
  @Column("text", { nullable: true }) memberId!: string | null;
  @Column("text") body!: string;
  @DeleteDateColumn() deletedAt!: Date | null;
}

@Entity("grants")
class Grant {
  @PrimaryColumn("text") id!: string;
  @Column("text", { nullable: true }) grantedById!: string | null;
  @DeleteDateColumn() deletedAt!: Date | null;
}

@Entity("boards")
class Board {
  @PrimaryColumn("text") id!: string;
  @Column("text") ownerId!: string;
  @DeleteDateColumn() deletedAt!: Date | null;
}

@Entity("uploads")
class Upload {
  @PrimaryColumn("text") id!: string;
  @Column("text") memberId!: string;
  @Column("text") fileKey!: string;
  @DeleteDateColumn() deletedAt!: Date | null;
}

async function setup(options: { memberGone?: boolean } = {}) {
  const ds = new DataSource({ type: "sqljs", entities: [Member, Token, Post, Grant, Board, Upload], synchronize: true, logging: false });
  await ds.initialize();
  for (const statement of migrationSql("sqlite")
    .split(";")
    .filter((x) => x.trim()))
    await ds.query(statement);
  await ds.getRepository(Member).save([
    { id: "m1", email: "lily@example.com" },
    { id: "m2", email: "omar@example.com" },
  ]);
  const both = <T>(make: (id: string) => T): T[] => [make("a"), make("b")];
  await ds.getRepository(Token).save(both((id) => ({ id, memberId: "m1" })));
  await ds.getRepository(Post).save(both((id) => ({ id, memberId: "m1", body: "my text" })));
  await ds.getRepository(Grant).save(both((id) => ({ id, grantedById: "m1" })));
  await ds.getRepository(Board).save(both((id) => ({ id, ownerId: "m1" })));
  await ds.getRepository(Upload).save(both((id) => ({ id, memberId: "m1", fileKey: `files/${id}.png` })));
  for (const entity of [Token, Post, Grant, Board, Upload]) await ds.getRepository(entity).softDelete({ id: "b" });
  if (options.memberGone) await ds.getRepository(Member).softDelete({ id: "m1" });
  return ds;
}

function build(ds: DataSource, erased: string[][] = []) {
  const files: StorageTarget = {
    name: "files",
    keys: (rows) => rows.map((r) => String(r.fileKey)),
    erase: async (found) => {
      erased.push(found);
      return { state: "confirmed" };
    },
  };
  return defineSandprint({
    db: typeormAdapter(ds),
    user: { link: link(Member, "id"), show: ["email"] },
    tables: {
      tokens: { link: link(Token, "memberId"), action: "delete" },
      posts: { link: link(Post, "memberId"), action: "anonymize", fields: { body: "[deleted]" } },
      grants: { link: link(Grant, "grantedById"), action: "keep", reason: "Access history" },
      boards: { link: link(Board, "ownerId"), action: "transferOrDelete", resolve: async () => "delete" },
      uploads: { link: link(Upload, "memberId"), action: "delete", storage: files },
    },
    receipts: { privateKey: keys.privateKey, salt: "soft" },
  });
}

const raw = (ds: DataSource, sql: string) => ds.query(sql) as Promise<Record<string, unknown>[]>;

describe("TypeORM soft-deleted rows", () => {
  it("are counted in preview and the receipt", async () => {
    const ds = await setup();
    const sandprint = build(ds);
    const plan = await sandprint.preview("m1");
    const counts = Object.fromEntries(plan.tables.map((t) => [t.table, t.rows]));
    expect(counts).toEqual({ tokens: 2, posts: 2, grants: 2, boards: 2, uploads: 2, user: 1 });
    expect(plan.tables.find((t) => t.table === "uploads")?.files).toBe(2);

    const receipt = await sandprint.erase("m1", { confirm: plan.token });
    expect(Object.fromEntries(receipt.tables.map((t) => [`${t.table}:${t.action}`, t.rows]))).toMatchObject({
      "tokens:delete": 2,
      "posts:anonymize": 2,
      "grants:keep": 2,
      "boards:delete": 2,
      "uploads:delete": 2,
      "user:delete": 1,
    });
    await ds.destroy();
  });

  it("are erased by every action, and their files are deleted", async () => {
    const ds = await setup();
    const erased: string[][] = [];
    await build(ds, erased).erase("m1", { confirm: "skip" });
    expect(await raw(ds, "select count(*) as n from tokens")).toEqual([{ n: 0 }]);
    expect(await raw(ds, "select count(*) as n from posts where body <> '[deleted]'")).toEqual([{ n: 0 }]);
    expect(await raw(ds, "select count(*) as n from grants where grantedById is not null")).toEqual([{ n: 0 }]);
    expect(await raw(ds, "select count(*) as n from boards")).toEqual([{ n: 0 }]);
    expect(await raw(ds, "select count(*) as n from uploads")).toEqual([{ n: 0 }]);
    expect(erased.flat().sort()).toEqual(["files/a.png", "files/b.png"]);
    await ds.destroy();
  });

  it("can erase a user who is soft-deleted", async () => {
    const ds = await setup({ memberGone: true });
    const sandprint = build(ds);
    const plan = await sandprint.preview("m1");
    expect(plan.user).toEqual({ id: "m1", email: "lily@example.com" });
    await sandprint.erase("m1", { confirm: plan.token });
    expect(await raw(ds, "select id from members")).toEqual([{ id: "m2" }]);
    expect(await sandprint.erased()).toHaveLength(1);
    await ds.destroy();
  });
});
