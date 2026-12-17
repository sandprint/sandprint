import "reflect-metadata";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { integer, pgTable, text } from "drizzle-orm/pg-core";
import { Column, DataSource, Entity, JoinColumn, JoinTable, ManyToMany, ManyToOne, OneToOne, PrimaryColumn } from "typeorm";
import { afterAll, describe, expect, it } from "vitest";
import { analyzeSchema, analyzeTypeOrm, renderConfig, runInit } from "../src/init/index.js";

const members = pgTable("members", {
  id: text("id").primaryKey(),
  email: text("email"),
  avatarId: text("avatar_id")
    .unique()
    .references(() => pictures.id),
});
const pictures = pgTable("pictures", { id: text("id").primaryKey(), url: text("url") });
const journals = pgTable("journals", { id: text("id").primaryKey(), memberId: text("member_id").references(() => members.id, { onDelete: "cascade" }) });
const entries = pgTable("entries", { id: text("id").primaryKey(), journalId: text("journal_id").references(() => journals.id, { onDelete: "cascade" }) });
const recipes = pgTable("recipes", { id: text("id").primaryKey(), memberId: text("member_id").references(() => members.id) });
const steps = pgTable("steps", { id: text("id").primaryKey(), recipeId: text("recipe_id").references(() => recipes.id), note: text("note") });
const ratings = pgTable("ratings", { id: text("id").primaryKey(), recipeId: text("recipe_id").references(() => recipes.id, { onDelete: "set null" }) });
const grants = pgTable("grants", { id: text("id").primaryKey(), clientId: text("client_id"), memberId: text("member_id"), scope: text("scope") });
const changeTrail = pgTable("change_history", { id: text("id").primaryKey(), memberId: text("member_id").references(() => members.id) });
const clubs = pgTable("clubs", { id: text("id").primaryKey(), title: text("title") });
const clubMembers = pgTable("club_members", {
  id: text("id").primaryKey(),
  memberId: text("member_id").references(() => members.id),
  clubId: text("club_id").references(() => clubs.id),
});
const planSubscriptions = pgTable("plan_subscriptions", { id: text("id").primaryKey(), memberId: text("member_id").references(() => members.id) });
const bills = pgTable("bills", {
  id: text("id").primaryKey(),
  subscriptionId: text("subscription_id").references(() => planSubscriptions.id),
  memberId: text("member_id").references(() => members.id),
  amount: integer("amount"),
});
const billLines = pgTable("bill_lines", { id: text("id").primaryKey(), billId: text("bill_id").references(() => bills.id), phone: text("phone") });
const newsletterSubscriptions = pgTable("newsletter_subscriptions", { id: text("id").primaryKey(), memberId: text("member_id").references(() => members.id) });
const teams = pgTable("teams", { id: text("id").primaryKey(), ownerId: text("owner_id").references(() => members.id) });
const teamDocs = pgTable("team_docs", { id: text("id").primaryKey(), teamId: text("team_id").references(() => teams.id) });
const flags = pgTable("flags", { id: text("id").primaryKey(), reportedById: text("reported_by_id").references(() => members.id) });
const tickets = pgTable("tickets", {
  id: text("id").primaryKey(),
  closedByMemberId: text("closed_by_member_id").references(() => members.id),
  summary: text("summary"),
});

const analysis = analyzeSchema([
  {
    importPath: "./schema",
    module: {
      members,
      pictures,
      journals,
      entries,
      recipes,
      steps,
      ratings,
      grants,
      changeTrail,
      clubs,
      clubMembers,
      planSubscriptions,
      bills,
      billLines,
      newsletterSubscriptions,
      tickets,
      flags,
      teams,
      teamDocs,
    },
  },
]);
const rule = (name: string) => analysis.tables.find((t) => t.dbName === name);

describe("init rules", () => {
  it("deletes rows the schema already deletes with the user", () => {
    expect(rule("journals")).toMatchObject({ action: "delete", why: expect.stringMatching(/ON DELETE CASCADE/) });
    expect(rule("recipes")?.action).toBe("decide");
  });

  it("only warns about rows the database does not clean up", () => {
    const blocked = analysis.warnings.filter((w) => w.includes("rows with no rule still point to them"));
    expect(blocked).toEqual([expect.stringMatching(/^teams rows are deleted, .*\(team_docs\.teamId\)/)]);
    expect(rule("ratings")).toBeUndefined();
  });

  it("prefers a user-named column when guessing a link without a foreign key", () => {
    expect(rule("grants")).toMatchObject({ linkColumn: "memberId", linkKind: "name" });
  });

  it("keeps audit and history tables, and clears the link to the user", () => {
    expect(rule("change_history")).toMatchObject({ action: "keep" });
    expect(rule("change_history")!.keepLink).toBeUndefined();
  });

  it("keeps rows that someone closed, resolved or approved", () => {
    expect(rule("tickets")).toMatchObject({ action: "keep", linkColumn: "closedByMemberId" });
    expect(rule("flags")).toMatchObject({ action: "keep", linkColumn: "reportedById" });
  });

  it("deletes the user's memberships and tables named after the users table", () => {
    expect(rule("club_members")).toMatchObject({ action: "delete", why: "the user's membership in other rows" });
    const users = pgTable("users", { id: text("id").primaryKey() });
    const userWidgets = pgTable("user_widgets", { id: text("id").primaryKey(), userId: text("user_id").references(() => users.id) });
    const own = analyzeSchema([{ importPath: "./schema", module: { users, userWidgets } }]);
    expect(own.tables[0]).toMatchObject({ action: "delete", why: "the user's own data, named after users" });
  });

  it("treats subscriptions that bills point to as financial, and others as the user's own", () => {
    expect(rule("plan_subscriptions")?.action).toBe("keep");
    expect(rule("bills")?.action).toBe("keep");
    expect(rule("newsletter_subscriptions")?.action).toBe("delete");
  });

  it("follows chains to the user and orders them before their parents", () => {
    expect(rule("entries")).toMatchObject({
      action: "delete",
      linkKind: "path",
      linkColumn: "journalId",
      via: [{ ref: "journals", column: "memberId" }],
    });
    expect(rule("journals")?.after).toContain("entries");
    expect(rule("bill_lines")).toMatchObject({ action: "keep", linkKind: "path", strip: ["phone"], via: [{ ref: "bills", column: "memberId" }] });
    expect(rule("bill_lines")?.keepLink).toBeUndefined();
    expect(rule("steps")).toMatchObject({ action: "decide", linkKind: "path", why: expect.stringMatching(/If you delete those, delete these too/) });
    expect(rule("ratings")).toBeUndefined();
  });

  it("reads foreign keys declared at table level", async () => {
    const { foreignKey } = await import("drizzle-orm/pg-core");
    const people = pgTable("people", { id: text("id").primaryKey() });
    const albums = pgTable("albums", { id: text("id").primaryKey(), ownerRef: text("owner_ref") }, (t) => [
      foreignKey({ columns: [t.ownerRef], foreignColumns: [people.id] }),
    ]);
    const photos = pgTable("photos", { id: text("id").primaryKey(), albumRef: text("album_ref") }, (t) => [
      foreignKey({ columns: [t.albumRef], foreignColumns: [albums.id] }),
    ]);
    const own = analyzeSchema([{ importPath: "./schema", module: { people, albums, photos } }], { usersTable: "people" });
    expect(own.tables.find((t) => t.dbName === "albums")).toMatchObject({ linkKind: "foreignKey", linkColumn: "ownerRef" });
    expect(own.tables.find((t) => t.dbName === "photos")).toMatchObject({ linkKind: "path", linkColumn: "albumRef" });
  });

  it("writes chains as path() rules", () => {
    const drizzle = renderConfig(analysis, { schemaImports: ["./schema"], dbImport: "./db" });
    expect(drizzle).toContain('import { drizzleAdapter, path } from "sandprint/drizzle";');
    expect(drizzle).toContain("link: path(schema.entries.journalId, schema.journals.memberId),");
    const typeorm = renderConfig(analysis, { orm: "typeorm", dataSourceImport: "./data-source", dataSourceExport: "AppDataSource" });
    expect(typeorm).toContain('import { typeormAdapter, link, path } from "sandprint/typeorm";');
    expect(typeorm).toContain('link: path(link("entries", "journalId"), link("journals", "memberId")),');
  });

  it("deletes one-to-one rows the users table points to, after the user row", () => {
    expect(rule("pictures")).toMatchObject({ action: "delete", linkKind: "owned", linkColumn: "id", from: "avatarId" });
    const config = renderConfig(analysis, { schemaImports: ["./schema"], dbImport: "./db" });
    expect(config).toContain('      link: schema.pictures.id,\n      from: "avatarId",\n      action: "delete",');
  });
});

@Entity("people")
class Person {
  @PrimaryColumn("text") id!: string;
  @Column("text") email!: string;
  @OneToOne(() => Photo, { nullable: true }) @JoinColumn({ name: "photo_id" }) photo!: Photo | null;
  @ManyToMany(() => Team) @JoinTable({ name: "team_people", joinColumn: { name: "person_id" }, inverseJoinColumn: { name: "team_id" } }) teams!: Team[];
}

@Entity("photos")
class Photo {
  @PrimaryColumn("text") id!: string;
}

@Entity("teams")
class Team {
  @PrimaryColumn("text") id!: string;
}

@Entity("team_people")
class TeamPerson {
  @PrimaryColumn("text", { name: "person_id" }) personId!: string;
  @PrimaryColumn("text", { name: "team_id" }) teamId!: string;
  @ManyToOne(() => Person, { onDelete: "CASCADE" }) @JoinColumn({ name: "person_id" }) person!: Person;
  @ManyToOne(() => Team) @JoinColumn({ name: "team_id" }) team!: Team;
}

@Entity("notes")
class Note {
  @PrimaryColumn("text") id!: string;
  @ManyToOne(() => Person, { onDelete: "CASCADE" }) @JoinColumn({ name: "person_id" }) person!: Person;
}

@Entity("notes")
class NoteSummary {
  @PrimaryColumn("text") id!: string;
}

describe("typeorm init rules", () => {
  it("lists each table once when several entities share it", async () => {
    const ds = new DataSource({ type: "sqljs", entities: [Person, Photo, Team, TeamPerson, Note, NoteSummary] });
    await (ds as unknown as { buildMetadatas(): Promise<void> }).buildMetadatas();
    const result = analyzeTypeOrm([...ds.entityMetadatas], { usersTable: "people" });
    const names = result.tables.map((t) => t.dbName);
    expect(names.sort()).toEqual(["notes", "photos", "team_people"]);
    expect(result.tables.find((t) => t.dbName === "notes")).toMatchObject({ ref: "Note", action: "delete", linkColumn: "person" });
    expect(result.tables.find((t) => t.dbName === "team_people")).toMatchObject({ ref: "TeamPerson", linkColumn: "person" });
    expect(result.tables.find((t) => t.dbName === "photos")).toMatchObject({ linkKind: "owned", linkColumn: "id", from: "photo" });
  });
});

describe("runInit with exported DataSource options", () => {
  const dir = join(__dirname, ".tmp-typeorm-options");
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("builds the metadata from the options and skips migrations", async () => {
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "ormconfig.js"),
      `import { EntitySchema } from "typeorm";
const User = new EntitySchema({ name: "User", tableName: "users", columns: { id: { type: "text", primary: true } } });
const Session = new EntitySchema({
  name: "Session",
  tableName: "sessions",
  columns: { id: { type: "text", primary: true } },
  relations: { user: { type: "many-to-one", target: "User", joinColumn: { name: "user_id" } } },
});
const ormconfig = { type: "postgres", host: "localhost", entities: [User, Session], migrations: ["missing/*.js"] };
export default ormconfig;
`,
    );

    const result = await runInit({ cwd: dir, dataSource: "ormconfig.js", print: true });
    expect(result.analysis.tables.map((t) => t.dbName)).toEqual(["sessions"]);
    expect(result.analysis.warnings[0]).toMatch(/exports DataSource options \(default\), not a DataSource/);
  });
});
