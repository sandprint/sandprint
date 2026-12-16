import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type AnyPgColumn, integer, pgTable, primaryKey, serial, text } from "drizzle-orm/pg-core";
import { afterAll, describe, expect, it } from "vitest";
import { analyzeSchema, runInit } from "../src/init/index.js";
import { parsePrisma, prismaModel } from "../src/init/prisma.js";
import { pickDataSource } from "../src/init/typeorm.js";

const people = pgTable("people", {
  id: text("id").primaryKey(),
  email: text("email").notNull(),
  coverId: integer("cover_id").references((): AnyPgColumn => pictures.id),
  badgeId: integer("badge_id")
    .notNull()
    .references((): AnyPgColumn => badges.id),
});
const pictures = pgTable("pictures", {
  id: serial("id").primaryKey(),
  uploaderId: text("uploader_id").references((): AnyPgColumn => people.id),
  path: text("path"),
});
const badges = pgTable("badges", { id: serial("id").primaryKey(), personId: text("person_id").references((): AnyPgColumn => people.id) });
const members = pgTable(
  "members",
  {
    clubId: integer("club_id").notNull(),
    personId: text("person_id")
      .notNull()
      .references(() => people.id),
    role: text("role"),
  },
  (t) => [primaryKey({ columns: [t.clubId, t.personId] })],
);
const stories = pgTable("stories", { id: serial("id").primaryKey(), writerId: text("writer_id").references(() => people.id), headline: text("headline") });
const replies = pgTable("replies", {
  id: serial("id").primaryKey(),
  storyId: integer("story_id")
    .notNull()
    .references(() => stories.id),
  authorId: text("author_id").references(() => people.id),
  body: text("body"),
  authorEmail: text("author_email").notNull(),
  phone: text("phone"),
});
const receipts = pgTable("receipts_paid", {
  id: serial("id").primaryKey(),
  personId: text("person_id").references(() => people.id),
  phone: text("phone"),
  email: text("email").notNull(),
});
const invites = pgTable("invites", { id: serial("id").primaryKey(), email: text("email"), clubId: integer("club_id") });

const analysis = analyzeSchema([{ importPath: "./schema", module: { badges, invites, members, people, pictures, receipts, replies, stories } }]);

describe("init on schema edge cases", () => {
  it("prefers a users-like name over members, whatever the export order", () => {
    const named = pgTable("users", { id: text("id").primaryKey() });
    const result = analyzeSchema([{ importPath: "./s", module: { members, users: named } }]);
    expect(result.users.dbName).toBe("users");
    expect(analysis.users.dbName).toBe("members");
    expect(analyzeSchema([{ importPath: "./s", module: { badges, members, people } }], { usersTable: "people" }).users.dbName).toBe("people");
  });

  it("treats a table-level primary key as the key", () => {
    const result = analyzeSchema([{ importPath: "./s", module: { badges, members, people, pictures } }], { usersTable: "people" });
    expect(result.tables.find((t) => t.ref === "members")?.action).toBe("delete");
  });
});

describe("required columns", () => {
  const result = analyzeSchema([{ importPath: "./s", module: { badges, invites, members, people, pictures, receipts, replies, stories } }], {
    usersTable: "people",
  });
  const find = (name: string) => result.tables.find((t) => t.ref === name)!;

  it("does not clear a required link to a parent that may be deleted, and warns instead", () => {
    expect(find("replies").fields).not.toHaveProperty("storyId");
    expect(result.warnings.some((w) => w.includes("replies.storyId must point to them"))).toBe(true);
  });

  it("does not empty required personal columns, and says so", () => {
    expect(find("replies").fields).toMatchObject({ body: "[deleted]", phone: null });
    expect(find("replies").fields).not.toHaveProperty("authorEmail");
    expect(find("receipts").strip).toEqual(["phone"]);
    expect(find("receipts").why).toMatch(/email cannot be empty/);
  });

  it("clears the user's own nullable links to rows deleted before it, and warns about required ones", () => {
    expect(result.users.clear).toEqual(["coverId"]);
    expect(result.warnings.some((w) => w.includes("people.badgeId must point to a badges row"))).toBe(true);
  });

  it("points to tables that can hold the user's email in other people's rows", () => {
    const warning = result.warnings.find((w) => w.includes("can hold the user's email"));
    expect(warning).toContain("invites.email");
    expect(warning).toContain('from: "email"');
    expect(result.warnings.some((w) => w.startsWith("Personal data with no link") && w.includes("invites"))).toBe(false);
  });
});

describe("prisma required and composite keys", () => {
  const tables = prismaModel(
    parsePrisma(`model Person {
  id    Int    @id
  email String
  notes Note[]
  seats Seat[]
}
model Note {
  id       Int    @id
  authorId Int
  author   Person @relation(fields: [authorId], references: [id])
  phone    String?
}
model Seat {
  roomId   Int
  personId Int
  person   Person @relation(fields: [personId], references: [id])
  @@id([roomId, personId])
}
`),
  );
  const columns = (ref: string) => tables.find((t) => t.ref === ref)!.columns;

  it("reads required fields and composite ids", () => {
    expect(columns("Note").find((c) => c.key === "phone")?.notNull).toBe(false);
    expect(columns("Note").find((c) => c.key === "authorId")?.notNull).toBe(true);
    expect(
      columns("Seat")
        .filter((c) => c.primary)
        .map((c) => c.key),
    ).toEqual(["roomId", "personId"]);
  });
});

describe("TypeORM data source export", () => {
  const options = { type: "postgres", entities: [] };
  it("names the export, not default, when both hold the same options", () => {
    expect(pickDataSource({ appConfig: options, other: { type: "postgres", entities: [1] }, default: options }).name).toBe("appConfig");
  });
});

describe("runInit db import", () => {
  const dir = join(__dirname, ".tmp-init-db");
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  async function project(dbFile?: string) {
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(join(dir, "app/data"), { recursive: true });
    writeFileSync(join(dir, "drizzle.config.ts"), 'export default { dialect: "postgresql", schema: "./app/data/tables.ts" };\n');
    writeFileSync(
      join(dir, "app/data/tables.ts"),
      `import { pgTable, text } from "drizzle-orm/pg-core";
export const users = pgTable("users", { id: text("id").primaryKey() });
export const tokens = pgTable("tokens", { id: text("id").primaryKey(), userId: text("user_id").references(() => users.id) });
`,
    );
    if (dbFile) {
      mkdirSync(join(dir, dbFile, ".."), { recursive: true });
      writeFileSync(join(dir, dbFile), "export const db = {};\n");
    }
    return runInit({ cwd: dir, force: true });
  }

  it("imports the db file next to the schema", async () => {
    await project("app/data/db.ts");
    expect(readFileSync(join(dir, "sandprint.config.ts"), "utf8")).toContain('import { db } from "./app/data/db";');
  });

  it("finds a db folder in common places", async () => {
    await project("src/db/index.ts");
    expect(readFileSync(join(dir, "sandprint.config.ts"), "utf8")).toContain('import { db } from "./src/db/index";');
  });

  it("warns when it cannot find the db file", async () => {
    const result = await project();
    expect(result.analysis.warnings[0]).toMatch(/could not find the file that exports your database client/);
  });
});
