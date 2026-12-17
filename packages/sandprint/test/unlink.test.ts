import { PGlite } from "@electric-sql/pglite";
import { pgTable, text } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/pglite";
import { describe, expect, it } from "vitest";
import { generateSigningKeys } from "../src/core/receipt.js";
import { migrationSql } from "../src/core/store.js";
import { drizzleAdapter, path } from "../src/drizzle/index.js";
import { ConfigError, defineSandprint } from "../src/index.js";

const keys = generateSigningKeys();
const editors = pgTable("editors", { id: text("id").primaryKey(), teamId: text("team_id") });
const pages = pgTable("pages", { id: text("id").primaryKey(), title: text("title"), editedBy: text("edited_by"), teamId: text("team_id") });

async function setup() {
  const client = new PGlite();
  await client.exec(`
    create table editors (id text primary key, team_id text);
    create table pages (id text primary key, title text, edited_by text, team_id text);
    insert into editors values ('e1', 't1'), ('e2', 't1');
    insert into pages values ('p1', 'Home', 'e1', 't1'), ('p2', 'About', 'e2', 't1'), ('p3', 'Jobs', 'e1', 't1');
  `);
  await client.exec(migrationSql("postgres"));
  return { client, db: drizzle(client) };
}

const config = (db: ReturnType<typeof drizzle>, rule: Record<string, unknown>) => ({
  db: drizzleAdapter(db),
  user: { link: editors.id },
  tables: { pages: rule as never },
  receipts: { privateKey: keys.privateKey, salt: "unlink" },
});

describe("action: unlink", () => {
  it("keeps the rows and clears only the link to the user", async () => {
    const { client, db } = await setup();
    const sandprint = defineSandprint(config(db, { link: pages.editedBy, action: "unlink" }));
    const plan = await sandprint.preview("e1");
    expect(plan.tables[0]).toMatchObject({ table: "pages", action: "unlink", rows: 2 });
    expect(plan.summary).toContain("unlink");
    const receipt = await sandprint.erase("e1", { confirm: plan.token });
    expect(receipt.tables[0]).toMatchObject({ table: "pages", action: "unlink", rows: 2 });
    expect((await client.query("select id, title, edited_by from pages order by id")).rows).toEqual([
      { id: "p1", title: "Home", edited_by: null },
      { id: "p2", title: "About", edited_by: "e2" },
      { id: "p3", title: "Jobs", edited_by: null },
    ]);
  });

  it("shows an optional reason in the preview", async () => {
    const { db } = await setup();
    const plan = await defineSandprint(config(db, { link: pages.editedBy, action: "unlink", reason: "Pages belong to the team" })).preview("e1");
    expect(plan.tables[0]).toMatchObject({ reason: "Pages belong to the team" });
  });

  it("needs a link straight to the user's id", async () => {
    const { db } = await setup();
    expect(() => defineSandprint(config(db, { link: path(pages.teamId, editors.teamId), action: "unlink" }))).toThrow(ConfigError);
    expect(() => defineSandprint(config(db, { link: pages.teamId, from: "teamId", action: "unlink" }))).toThrow(/not from or path/);
  });
});
