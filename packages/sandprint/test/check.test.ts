import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pgTable, text } from "drizzle-orm/pg-core";
import { afterAll, describe, expect, it } from "vitest";
import { compare, formatIssues, runCheck } from "../src/check/index.js";
import type { SandprintConfig } from "../src/core/types.js";
import { path } from "../src/drizzle/index.js";
import { analyzeSchema, renderConfig } from "../src/init/index.js";
import { link } from "../src/typeorm/index.js";

const users = pgTable("users", { id: text("id").primaryKey(), email: text("email") });
const sessions = pgTable("sessions", { id: text("id").primaryKey(), userId: text("user_id").references(() => users.id) });
const orders = pgTable("orders", { id: text("id").primaryKey(), userId: text("user_id").references(() => users.id), phone: text("phone"), city: text("city") });
const chats = pgTable("chats", { id: text("id").primaryKey(), userId: text("user_id").references(() => users.id) });
const messages = pgTable("messages", { id: text("id").primaryKey(), chatId: text("chat_id").references(() => chats.id), body: text("body") });
const leads = pgTable("leads", { id: text("id").primaryKey(), email: text("email") });

const analysis = analyzeSchema([{ importPath: "./schema", module: { users, sessions, orders, chats, messages, leads } }]);

function config(tables: Record<string, unknown>, ignore?: Record<string, string>): SandprintConfig<unknown> {
  return { db: {} as never, user: { link: users.id }, tables: tables as never, receipts: { privateKey: "", salt: "" }, check: { ignore } };
}

describe("check", () => {
  it("flags a user.clear column that is not on the users table", () => {
    const base = config(
      {
        sessions: { link: sessions.userId, action: "delete" },
        orders: { link: orders.userId, action: "keep", reason: "Tax law", strip: ["phone", "city"] },
        messages: { link: path(messages.chatId, chats.userId), action: "delete" },
        chats: { link: chats.userId, action: "delete", after: ["messages"] },
      },
      { leads: "Marketing list, removed by the CRM" },
    );
    const issues = compare({ ...base, user: { link: users.id, clear: ["email", "nope"] } }, analysis);
    expect(issues.map((i) => i.message)).toEqual(["user.clear lists nope, but users has no such column"]);
  });

  it("passes when every link and personal column has a rule or a reason", () => {
    const issues = compare(
      config(
        {
          sessions: { link: sessions.userId, action: "delete" },
          orders: { link: orders.userId, action: "keep", reason: "Tax law", strip: ["phone", "city"] },
          messages: { link: path(messages.chatId, chats.userId), action: "delete" },
          chats: { link: chats.userId, action: "delete", after: ["messages"] },
        },
        { leads: "Marketing list, removed by the CRM" },
      ),
      analysis,
    );
    expect(issues).toEqual([]);
  });

  it("finds missing rules, uncovered personal data and broken rules", () => {
    const text = `export const sandprint = defineSandprint({
  tables: {
    orders: { link: orders.userId, action: "keep", reason: "Tax law", strip: ["phone", "zip"] },
    chats: { link: chats.userId, action: "delete" },
    ghosts: { link: link("Ghost", "userId"), action: "decide" },
  },
});`;
    const issues = compare(
      config({
        orders: { link: orders.userId, action: "keep", reason: "Tax law", strip: ["phone", "zip"] },
        chats: { link: chats.userId, action: "delete" },
        ghosts: { link: link("Ghost", "userId"), action: "decide" },
      }),
      analysis,
      text,
    );
    const messages = issues.map((i) => `${i.line ?? "-"} ${i.message}`);
    expect(messages).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^- sessions links to users through userId but has no rule/),
        expect.stringMatching(/^- messages rows belong to chats rows, which are deleted, but messages has no rule/),
        expect.stringMatching(/^- leads\.email looks like personal data, but leads has no link to users/),
        expect.stringMatching(/^3 orders\.city looks like personal data and stays after erase\. Add it to strip/),
        expect.stringMatching(/^3 rule "orders" lists zip in strip, but orders has no such column/),
        expect.stringMatching(/^5 rule "ghosts" still says decide/),
        expect.stringMatching(/^5 rule "ghosts" points to "Ghost", which is not in the schema/),
      ]),
    );
    expect(issues).toHaveLength(7);
  });

  it("asks for a reason on every ignore", () => {
    const issues = compare(
      config({ sessions: { link: sessions.userId, action: "delete" } }, { leads: " ", orders: "Handled by billing", chats: "Handled by the chat service" }),
      analysis,
    );
    expect(issues.map((i) => i.message)).toEqual(['check.ignore "leads" needs a reason']);
  });
});

describe("init and check together", () => {
  it("lists personal data init keeps on purpose under check.ignore", () => {
    const auditLogs = pgTable("audit_logs", {
      id: text("id").primaryKey(),
      userId: text("user_id").references(() => users.id),
      ipAddress: text("ip_address").notNull(),
      userAgent: text("user_agent"),
    });
    const own = analyzeSchema([{ importPath: "./schema", module: { users, auditLogs } }]);
    const rendered = renderConfig(own, { schemaImports: ["./schema"], dbImport: "./db" });
    expect(rendered).toContain('strip: ["userAgent"]');
    expect(rendered).toContain('  check: {\n    ignore: {\n      "audit_logs.ipAddress": "Kept on purpose: audit trail or history');
  });
});

describe("runCheck", () => {
  const dir = join(__dirname, ".tmp-check");
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("loads the config without signing keys and prints file and line", async () => {
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "schema.ts"),
      `import { pgTable, text } from "drizzle-orm/pg-core";
export const users = pgTable("users", { id: text("id").primaryKey(), email: text("email") });
export const sessions = pgTable("sessions", { id: text("id").primaryKey(), userId: text("user_id").references(() => users.id) });
export const comments = pgTable("comments", { id: text("id").primaryKey(), userId: text("user_id").references(() => users.id), body: text("body"), authorName: text("author_name") });
`,
    );
    writeFileSync(
      join(dir, "sandprint.config.ts"),
      `import { defineSandprint } from "../../src/index.js";
import * as schema from "./schema";

export const sandprint = defineSandprint({
  db: {} as never,
  user: { link: schema.users.id },
  tables: {
    sessions: { link: schema.sessions.userId, action: "delete" },
    comments: { link: schema.comments.userId, action: "anonymize", fields: { body: "[deleted]" } },
  },
  receipts: { privateKey: process.env.SANDPRINT_PRIVATE_KEY!, salt: process.env.SANDPRINT_SALT! },
});
`,
    );

    const result = await runCheck({ cwd: dir, schema: ["schema.ts"] });
    expect(formatIssues(result, dir)).toBe(
      'sandprint.config.ts:9  comments.authorName looks like personal data and stays after erase. Add it to fields, or add "comments.authorName" to check.ignore with a reason',
    );
    expect(formatIssues(result, dir, true)).toMatch(/^::error file=sandprint\.config\.ts,line=9::comments\.authorName/);
  });
});

describe("check and the salt", () => {
  const base = (salt: string) =>
    ({
      db: {} as never,
      user: { link: users.id },
      tables: {},
      receipts: { privateKey: "", salt },
      check: { ignore: { leads: "x", sessions: "x", orders: "x", chats: "x", messages: "x" } },
    }) as unknown as SandprintConfig<unknown>;
  const saltIssues = (salt: string) => compare(base(salt), analysis).filter((i) => i.table === "receipts");

  it("warns about a short or placeholder salt", () => {
    expect(saltIssues("salt")[0]?.message).toContain("never change it");
    expect(saltIssues("change-me-please-later")).toHaveLength(0);
    expect(saltIssues("changeme")).toHaveLength(1);
    expect(saltIssues("short")).toHaveLength(1);
  });

  it("accepts a long random salt, or none when the environment is not loaded", () => {
    expect(saltIssues("Hc3k1v0QxYw9Lr2mN8pTq4uZ7aB5dE6fG")).toEqual([]);
    expect(saltIssues("")).toEqual([]);
  });
});

describe("check warnings about indexes", () => {
  it("lists link columns with no index, without failing check", async () => {
    const { warnings } = await import("../src/check/index.js");
    const { index } = await import("drizzle-orm/pg-core");
    const members = pgTable("members", { id: text("id").primaryKey() });
    const notes = pgTable("notes", { id: text("id").primaryKey(), memberId: text("member_id").references(() => members.id), editedById: text("edited_by_id") });
    const tags = pgTable("tags", { id: text("id").primaryKey(), memberId: text("member_id").references(() => members.id) }, (t) => [
      index("tags_member").on(t.memberId),
    ]);
    const found = warnings(analyzeSchema([{ importPath: "./schema", module: { members, notes, tags } }]));
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ table: "notes" });
    expect(found[0]!.message).toContain("notes.memberId, notes.editedById have no index");
  });
});
