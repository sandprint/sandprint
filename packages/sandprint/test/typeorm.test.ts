import "reflect-metadata";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Column, DataSource, Entity, JoinColumn, ManyToOne, PrimaryColumn } from "typeorm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { generateSigningKeys, verifyReceipt } from "../src/core/receipt.js";
import { migrationSql } from "../src/core/store.js";
import { defineSandprint, NeedsDecisionError } from "../src/index.js";
import { analyzeTypeOrm, renderConfig, runInit } from "../src/init/index.js";
import { link, typeormAdapter } from "../src/typeorm/index.js";

@Entity("app_users")
class AppUser {
  @PrimaryColumn("text") id!: string;
  @Column("text", { nullable: true }) email!: string | null;
}

@Entity("sessions")
class Session {
  @PrimaryColumn("text") id!: string;
  @ManyToOne(() => AppUser) @JoinColumn({ name: "user_id" }) user!: AppUser;
}

@Entity("posts")
class Post {
  @PrimaryColumn("text") id!: string;
  @ManyToOne(() => AppUser) @JoinColumn({ name: "author_id" }) author!: AppUser;
  @Column("text") title!: string;
}

@Entity("comments")
class Comment {
  @PrimaryColumn("text") id!: string;
  @Column("text", { name: "author_id", nullable: true }) authorId!: string | null;
  @ManyToOne(() => AppUser) @JoinColumn({ name: "author_id" }) author!: AppUser;
  @Column("text", { nullable: true }) body!: string | null;
}

@Entity("invoices")
class Invoice {
  @PrimaryColumn("text") id!: string;
  @ManyToOne(() => AppUser) @JoinColumn({ name: "user_id" }) user!: AppUser;
  @Column("text", { nullable: true }) phone!: string | null;
  @Column("integer") amount!: number;
}

@Entity("workspaces")
class Workspace {
  @PrimaryColumn("text") id!: string;
  @ManyToOne(() => AppUser) @JoinColumn({ name: "owner_id" }) owner!: AppUser;
}

@Entity("contacts")
class Contact {
  @PrimaryColumn("text") id!: string;
  @Column("text") email!: string;
}

const entities = [AppUser, Session, Post, Comment, Invoice, Workspace, Contact];
const keys = generateSigningKeys();

async function setup() {
  const ds = new DataSource({ type: "sqljs", entities, synchronize: true, logging: false });
  await ds.initialize();
  const users = ds.getRepository(AppUser);
  await users.save([
    { id: "u1", email: "abebe@example.com" },
    { id: "u2", email: "sara@example.com" },
  ]);
  const u1 = { id: "u1" } as AppUser;
  const u2 = { id: "u2" } as AppUser;
  await ds.getRepository(Session).save([
    { id: "s1", user: u1 },
    { id: "s2", user: u2 },
  ]);
  await ds.getRepository(Post).save([
    { id: "p1", author: u1, title: "hi" },
    { id: "p2", author: u2, title: "yo" },
  ]);
  await ds.getRepository(Comment).save([
    { id: "c1", authorId: "u1", body: "nice" },
    { id: "c2", authorId: "u2", body: "ok" },
  ]);
  await ds.getRepository(Invoice).save([{ id: "i1", user: u1, phone: "0911", amount: 100 }]);
  await ds.getRepository(Workspace).save([{ id: "w1", owner: u1 }]);
  return ds;
}

describe("typeorm init", () => {
  it("analyzes entity metadata", async () => {
    const ds = await setup();
    const analysis = analyzeTypeOrm(ds.entityMetadatas, { usersTable: "app_users" });
    const by = (r: string) => analysis.tables.find((t) => t.ref === r)!;

    expect(analysis.users).toMatchObject({ ref: "AppUser", idColumn: "id" });
    expect(analysis.tables.map((t) => t.ref).sort()).toEqual(["Comment", "Invoice", "Post", "Session", "Workspace"]);
    expect(by("Session")).toMatchObject({ linkColumn: "user", action: "delete" });
    expect(by("Comment")).toMatchObject({ action: "anonymize", fields: { body: "[deleted]" } });
    expect(by("Invoice")).toMatchObject({ action: "keep", strip: ["phone"] });
    expect(by("Workspace").action).toBe("transferOrDelete");
    expect(by("Post").action).toBe("decide");
    expect(analysis.warnings.some((w) => w.includes("contacts.email can hold the user's email"))).toBe(true);

    const config = renderConfig(analysis, { orm: "typeorm", dataSourceImport: "./src/data-source", dataSourceExport: "AppDataSource" });
    expect(config).toContain('import { typeormAdapter, link } from "sandprint/typeorm";');
    expect(config).toContain('import { AppDataSource } from "./src/data-source";');
    expect(config).toContain('user: { link: link("AppUser", "id") }');
    expect(config).toContain('link: link("Session", "user"),');
    expect(config).toContain("    sessions: {");
    const withDefault = renderConfig(analysis, { orm: "typeorm", dataSourceImport: "./src/data-source", dataSourceExport: "default" });
    expect(withDefault).toContain('import dataSource from "./src/data-source";');
    expect(withDefault).toContain("db: typeormAdapter(dataSource),");
    await ds.destroy();
  });
});

describe("typeorm adapter", () => {
  let ds: DataSource;
  beforeEach(async () => {
    ds = await setup();
    for (const statement of migrationSql("sqlite")
      .split(";")
      .filter((x) => x.trim()))
      await ds.query(statement);
  });

  function build(workspace: "delete" | "needs_decision" | "transfer" = "delete") {
    return defineSandprint({
      db: typeormAdapter(ds),
      user: { link: link(AppUser, "id") },
      tables: {
        sessions: { link: link(Session, "user"), action: "delete" },
        posts: { link: link(Post, "author"), action: "delete" },
        comments: { link: link(Comment, "authorId"), action: "anonymize", fields: { body: "[deleted]" } },
        invoices: { link: link(Invoice, "user"), action: "keep", reason: "Tax law", strip: ["phone"] },
        workspaces: {
          link: link(Workspace, "owner"),
          action: "transferOrDelete",
          resolve: async ({ row, db }) => {
            expect(db).toHaveProperty("query");
            expect(row).toHaveProperty("id");
            return workspace === "transfer" ? { transferTo: "u2" } : workspace;
          },
        },
      },
      receipts: { privateKey: keys.privateKey, salt: "s" },
    });
  }

  it("previews by relation and by column", async () => {
    const plan = await build().preview("u1");
    expect(plan.tables.find((t) => t.table === "sessions")?.rows).toBe(1);
    expect(plan.tables.find((t) => t.table === "comments")?.rows).toBe(1);
  });

  it("erases one user and leaves the other", async () => {
    const receipt = await build().erase("u1", { confirm: (await build().preview("u1")).token });
    expect(await ds.getRepository(AppUser).count()).toBe(1);
    expect(await ds.getRepository(Session).count()).toBe(1);
    expect(await ds.getRepository(Post).count()).toBe(1);
    expect(await ds.getRepository(Workspace).count()).toBe(0);
    expect(await ds.getRepository(Comment).findOneBy({ id: "c1" })).toMatchObject({ body: "[deleted]" });
    expect(await ds.getRepository(Comment).findOneBy({ id: "c2" })).toMatchObject({ body: "ok" });
    expect(await ds.getRepository(Invoice).findOneBy({ id: "i1" })).toMatchObject({ phone: null, amount: 100 });
    expect(verifyReceipt(receipt, keys.publicKey)).toBe(true);
  });

  it("transfers a row to another user and saves the receipt once", async () => {
    const sandprint = build("transfer");
    const { token } = await sandprint.preview("u1");
    const receipt = await sandprint.erase("u1", { confirm: token });
    const workspace = await ds.getRepository(Workspace).findOne({ where: { id: "w1" }, relations: { owner: true } });
    expect(workspace?.owner?.id).toBe("u2");
    expect(receipt.tables).toContainEqual(expect.objectContaining({ table: "workspaces", action: "transferred", rows: 1 }));
    expect(await sandprint.erase("u1", { confirm: token })).toEqual(receipt);
    expect((await sandprint.status(receipt.id)).done).toBe(true);
  });

  it("rolls back on needs_decision", async () => {
    const { token } = await build().preview("u1");
    await expect(build("needs_decision").erase("u1", { confirm: token })).rejects.toThrow(NeedsDecisionError);
    expect(await ds.getRepository(AppUser).count()).toBe(2);
    expect(await ds.getRepository(Session).count()).toBe(2);
  });
});

describe("runInit with a TypeORM data source", () => {
  const dir = join(__dirname, ".tmp-typeorm");
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("finds the data source from the typeorm script and builds metadata without connecting", async () => {
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(join(dir, "dist/db"), { recursive: true });
    writeFileSync(join(dir, "package.json"), JSON.stringify({ scripts: { typeorm: "typeorm -d dist/db/data-source.js" } }));
    writeFileSync(
      join(dir, "dist/db/data-source.js"),
      `import { DataSource, EntitySchema } from "typeorm";
const User = new EntitySchema({ name: "User", tableName: "users", columns: { id: { type: "text", primary: true }, email: { type: "text" } } });
const Session = new EntitySchema({
  name: "Session",
  tableName: "sessions",
  columns: { id: { type: "text", primary: true } },
  relations: { user: { type: "many-to-one", target: "User", joinColumn: { name: "user_id" } } },
});
export const AppDataSource = new DataSource({ type: "postgres", host: "localhost", entities: [User, Session] });
`,
    );

    const result = await runInit({ cwd: dir, print: true });
    expect(result.orm).toBe("typeorm");
    expect(result.analysis.users.ref).toBe("User");
    expect(result.config).toContain('import { AppDataSource } from "./dist/db/data-source";');
    expect(result.config).toContain('link: link("Session", "user"),');
    expect(result.analysis.warnings[0]).toMatch(/points to built code/);
  });
});

describe("runInit with decorated TypeScript entities", () => {
  const dir = join(__dirname, ".tmp-typeorm-decorators");
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("loads entities that import each other and use field!: Type, with the project's TypeScript", async () => {
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(join(dir, "src/entities"), { recursive: true });
    writeFileSync(
      join(dir, "tsconfig.json"),
      `{
  // comments are allowed here
  "compilerOptions": { "experimentalDecorators": true, "emitDecoratorMetadata": true, "strict": true, "baseUrl": ".", "paths": { "@entities/*": ["src/entities/*"] } }
}
`,
    );
    writeFileSync(
      join(dir, "src/entities/member.entity.ts"),
      `import { Column, Entity, JoinColumn, OneToOne, PrimaryGeneratedColumn } from "typeorm";
import { Picture } from "./picture.entity.js";

@Entity("members")
export class Member {
  @PrimaryGeneratedColumn() id!: number;
  @Column() email!: string;
  @OneToOne(() => Picture, { nullable: true }) @JoinColumn({ name: "picture_id" }) picture!: Picture | null;
}
`,
    );
    writeFileSync(
      join(dir, "src/entities/picture.entity.ts"),
      `import { Column, Entity, ManyToOne, PrimaryGeneratedColumn } from "typeorm";
import { Member } from "@entities/member.entity";

@Entity("pictures")
export class Picture {
  @PrimaryGeneratedColumn() id!: number;
  @Column() path!: string;
  @ManyToOne(() => Member) uploader!: Member;
}
`,
    );
    writeFileSync(
      join(dir, "src/data-source.ts"),
      `import "reflect-metadata";
import { DataSource } from "typeorm";
import { Member } from "./entities/member.entity";
import { Picture } from "./entities/picture.entity";
export const AppDataSource = new DataSource({ type: "postgres", host: "localhost", entities: [Member, Picture] });
`,
    );

    const result = await runInit({ cwd: dir, dataSource: "src/data-source.ts", users: "members", print: true });
    expect(result.analysis.users.ref).toBe("Member");
    expect(result.analysis.users.clear).toEqual(["picture"]);
    expect(result.config).toContain('link: link("Picture", "uploader"),');
  });
});
