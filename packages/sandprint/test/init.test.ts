import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { integer, pgTable, text } from "drizzle-orm/pg-core";
import { afterAll, describe, expect, it } from "vitest";
import { generateSigningKeys } from "../src/core/receipt.js";
import { ConfigError, defineSandprint } from "../src/index.js";
import { analyzeSchema, renderConfig, runInit } from "../src/init/index.js";

const users = pgTable("users", { id: text("id").primaryKey(), email: text("email"), name: text("name") });
const sessions = pgTable("sessions", { id: text("id").primaryKey(), userId: text("user_id").references(() => users.id) });
const posts = pgTable("posts", { id: text("id").primaryKey(), authorId: text("author_id").references(() => users.id), title: text("title") });
const comments = pgTable("comments", {
  id: text("id").primaryKey(),
  authorId: text("author_id").references(() => users.id),
  postId: text("post_id").references(() => posts.id),
  body: text("body"),
  authorName: text("author_name"),
});
const likes = pgTable("likes", { userId: text("user_id").references(() => users.id), postId: text("post_id").references(() => posts.id) });
const invoices = pgTable("invoices", {
  id: text("id").primaryKey(),
  userId: text("user_id").references(() => users.id),
  phone: text("phone"),
  amount: integer("amount"),
});
const workspaces = pgTable("workspaces", { id: text("id").primaryKey(), ownerId: text("owner_id").references(() => users.id) });
const workspaceMembers = pgTable("workspace_members", {
  userId: text("user_id").references(() => users.id),
  workspaceId: text("workspace_id").references(() => workspaces.id),
});
const drafts = pgTable("drafts", { id: text("id").primaryKey(), userId: text("user_id") });
const widgets = pgTable("widgets", { id: text("id").primaryKey(), creatorId: text("creator_id").references(() => users.id), color: text("color") });
const contacts = pgTable("contacts", { id: text("id").primaryKey(), email: text("email") });
const tags = pgTable("tags", { id: text("id").primaryKey(), postId: text("post_id").references(() => posts.id) });
const projects = pgTable("projects", {
  id: text("id").primaryKey(),
  name: text("name"),
  createdById: text("created_by_id"),
  updatedById: text("updated_by_id"),
});
const auditEvents = pgTable("audit_events", { id: text("id").primaryKey(), createdById: text("created_by_id"), action: text("action") });

const schema = { users, sessions, posts, comments, likes, invoices, workspaces, workspaceMembers, drafts, widgets, contacts, tags, projects, auditEvents };

describe("analyzeSchema", () => {
  const analysis = analyzeSchema([{ importPath: "./schema", module: schema }]);
  const byName = (n: string) => analysis.tables.find((t) => t.ref === n)!;

  it("finds the users table and its id", () => {
    expect(analysis.users).toMatchObject({ ref: "users", idColumn: "id" });
  });

  it("finds every table linked to users", () => {
    expect(analysis.tables.map((t) => t.key).sort()).toEqual(
      [
        "auditEvents",
        "comments",
        "drafts",
        "invoices",
        "likes",
        "posts",
        "projects",
        "projects.updatedById",
        "sessions",
        "tags",
        "widgets",
        "workspaceMembers",
        "workspaces",
      ].sort(),
    );
  });

  it("suggests safe default actions", () => {
    expect(byName("sessions").action).toBe("delete");
    expect(byName("likes").action).toBe("delete");
    expect(byName("workspaceMembers").action).toBe("delete");
    expect(byName("drafts").action).toBe("delete");
    expect(byName("invoices")).toMatchObject({ action: "keep", strip: ["phone"] });
    expect(byName("comments")).toMatchObject({ action: "anonymize", fields: { body: "[deleted]", authorName: "Deleted user" } });
    expect(byName("workspaces").action).toBe("transferOrDelete");
    expect(byName("widgets").action).toBe("decide");
  });

  it("treats creator stamps as references to clear, not ownership", () => {
    expect(byName("projects")).toMatchObject({ linkColumn: "createdById", action: "keep" });
    expect(byName("projects").strip).toBeUndefined();
    expect(byName("projects").keepLink).toBeUndefined();
    expect(byName("auditEvents")).toMatchObject({ action: "keep" });
    expect(byName("auditEvents").keepLink).toBeUndefined();
    expect(analysis.tables.find((t) => t.key === "projects.updatedById")).toMatchObject({ dbName: "projects", linkColumn: "updatedById", action: "unlink" });
    expect(analysis.warnings.some((w) => w.includes("Sandprint only clears"))).toBe(false);
    expect(analysis.warnings.some((w) => w.startsWith("createdById has no foreign key on projects, audit_events."))).toBe(true);
    expect(analysis.warnings.some((w) => w.startsWith("updatedById has no foreign key on projects."))).toBe(true);
  });

  it("orders children before the tables they point to", () => {
    expect(byName("posts").after.sort()).toEqual(["comments", "likes", "tags"]);
    expect(byName("workspaces").after).toEqual(["workspaceMembers"]);
    const order = analysis.tables.map((t) => t.ref);
    expect(order.indexOf("comments")).toBeLessThan(order.indexOf("posts"));
    expect(order.indexOf("workspaceMembers")).toBeLessThan(order.indexOf("workspaces"));
  });

  it("marks links found by name only", () => {
    expect(byName("drafts").linkKind).toBe("name");
    expect(analysis.warnings.some((w) => w.startsWith("userId has no foreign key on drafts."))).toBe(true);
  });

  it("warns about personal data with no link, and tables that point at changed rows", () => {
    expect(analysis.warnings.some((w) => w.includes("contacts.email can hold the user's email") && w.includes('from: "email"'))).toBe(true);
    expect(analysis.warnings.some((w) => w.startsWith("Personal data with no link") && w.includes("contacts"))).toBe(false);
    expect(analysis.warnings.some((w) => w.startsWith("posts rows are deleted"))).toBe(false);
    expect(byName("tags")).toMatchObject({ linkKind: "path", action: "decide", via: [{ ref: "posts", column: "authorId" }] });
  });

  it("clears links from kept or anonymized rows to rows that get deleted", () => {
    expect(byName("comments").fields).toMatchObject({ postId: null });
  });

  it("accepts a users table name", () => {
    expect(analyzeSchema([{ importPath: "./s", module: { members: users } }], { usersTable: "users" }).users.ref).toBe("members");
  });

  it("explains a missing users table", () => {
    expect(() => analyzeSchema([{ importPath: "./s", module: { contacts } }])).toThrow(/--users/);
  });
});

describe("personal data detection", () => {
  const things = pgTable("things", {
    id: text("id").primaryKey(),
    ownerId: text("owner_id").references(() => users.id),
    name: text("name"),
    image: text("image"),
  });
  const people = pgTable("customers", {
    id: text("id").primaryKey(),
    userId: text("user_id").references(() => users.id),
    name: text("name"),
    orderNote: text("order_note"),
  });
  const orders = pgTable("orders", {
    id: text("id").primaryKey(),
    userId: text("user_id").references(() => users.id),
    customerName: text("customer_name"),
    productName: text("product_name"),
  });
  const leads = pgTable("leads", { id: text("id").primaryKey(), name: text("name") });
  const a = analyzeSchema([{ importPath: "./s", module: { users, things, people, orders, leads } }]);
  const t = (n: string) => a.tables.find((x) => x.ref === n)!;

  it("does not treat a thing's name or image as personal", () => {
    expect(a.warnings.some((w) => w.includes("things") && w.includes("personal"))).toBe(false);
    expect(t("orders").strip).toEqual(["customerName"]);
  });

  it("treats name as personal on person-like tables", () => {
    expect(a.warnings.some((w) => w.includes("leads (name)"))).toBe(true);
    expect(a.warnings.some((w) => w.includes("things ("))).toBe(false);
    expect(t("people")).toBeDefined();
  });
});

describe("renderConfig", () => {
  const analysis = analyzeSchema([{ importPath: "./src/db/schema", module: schema }]);
  const config = renderConfig(analysis, { schemaImports: ["./src/db/schema"], dbImport: "./src/db" });

  it("writes a config that imports the schema and db", () => {
    expect(config).toContain('import * as schema from "./src/db/schema";');
    expect(config).toContain('import { db } from "./src/db";');
    expect(config).toContain("user: { link: schema.users.id }");
  });

  it("writes each rule", () => {
    expect(config).toContain("link: schema.sessions.userId,");
    expect(config).toMatch(/after: \["(comments|likes|tags)", "(comments|likes|tags)", "(comments|likes|tags)"\],/);
    expect(config).toContain('fields: { body: "[deleted]", authorName: "Deleted user", postId: null },');
    expect(config).toContain('strip: ["phone"],');
    expect(config).toContain('resolve: async () => "needs_decision",');
    expect(config).toContain('action: "decide",');
  });

  it("lists what to review at the top", () => {
    expect(config).toContain("//   - widgets: choose an action");
    expect(config).toContain("//   - invoices: kept");
  });
});

describe("runtime checks", () => {
  const keys = generateSigningKeys();
  const base = { db: {} as never, user: { link: "id" }, receipts: { privateKey: keys.privateKey, salt: "s" } };

  it("refuses a rule still marked decide", () => {
    expect(() => defineSandprint({ ...base, tables: { widgets: { link: "x", action: "decide" } as never } })).toThrow(ConfigError);
  });

  it("refuses keep without a reason", () => {
    expect(() => defineSandprint({ ...base, tables: { invoices: { link: "x", action: "keep" } as never } })).toThrow(/no reason/);
  });
});

describe("runInit", () => {
  const dir = join(__dirname, ".tmp-init");
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("reads drizzle.config and writes sandprint.config.ts", async () => {
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(join(dir, "src/db"), { recursive: true });
    writeFileSync(join(dir, "drizzle.config.ts"), 'export default { dialect: "postgresql", schema: "./src/db/schema.ts" };\n');
    writeFileSync(
      join(dir, "src/db/schema.ts"),
      `import { pgTable, text } from "drizzle-orm/pg-core";
export const user = pgTable("user", { id: text("id").primaryKey(), email: text("email") });
export const session = pgTable("session", { id: text("id").primaryKey(), userId: text("user_id").references(() => user.id) });
`,
    );

    const result = await runInit({ cwd: dir, db: "src/db/index.ts" });
    const written = readFileSync(join(dir, "sandprint.config.ts"), "utf8");

    expect(result.analysis.users.ref).toBe("user");
    expect(written).toContain('import * as schema from "./src/db/schema";');
    expect(written).toContain('import { db } from "./src/db/index";');
    expect(written).toContain("link: schema.session.userId,");

    await expect(runInit({ cwd: dir })).rejects.toThrow(/already exists/);
  });
});
