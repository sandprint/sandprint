import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { generateSigningKeys } from "../src/core/receipt.js";
import { migrationSql } from "../src/core/store.js";

const root = resolve(import.meta.dirname, "..");
const keys = generateSigningKeys();
let dir = "";

function cli(...args: string[]) {
  const result = spawnSync(process.execPath, [join(root, "node_modules/jiti/lib/jiti-cli.mjs"), join(root, "src/cli/index.ts"), ...args], {
    cwd: dir,
    env: { ...process.env, SANDPRINT_TEST_KEY: keys.privateKey },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  return { code: result.status, out: result.stdout, err: result.stderr };
}

beforeAll(async () => {
  dir = mkdtempSync(join(root, ".cli-test-"));
  const client = new PGlite(join(dir, "db"));
  await client.exec(`
    create table users (id text primary key, email text);
    create table notes (id text primary key, user_id text);
    insert into users values ('u1', 'abebe@example.com'), ('u2', 'sara@example.com');
    insert into notes values ('n1', 'u1'), ('n2', 'u2');
  `);
  await client.exec(migrationSql("postgres"));
  await client.close();
  writeFileSync(
    join(dir, "sandprint.config.ts"),
    `import { PGlite } from "@electric-sql/pglite";
import { pgTable, text } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/pglite";
import { drizzleAdapter } from ${JSON.stringify(join(root, "src/drizzle/index.ts"))};
import { defineSandprint } from ${JSON.stringify(join(root, "src/index.ts"))};

const users = pgTable("users", { id: text("id").primaryKey(), email: text("email") });
const notes = pgTable("notes", { id: text("id").primaryKey(), userId: text("user_id") });

export const sandprint = defineSandprint({
  db: drizzleAdapter(drizzle(new PGlite(${JSON.stringify(join(dir, "db"))}))),
  user: { link: users.id, show: ["email"] },
  tables: { notes: { link: notes.userId, action: "delete" } },
  receipts: { privateKey: process.env.SANDPRINT_TEST_KEY!, salt: "cli" },
});
`,
  );
}, 60_000);

afterAll(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe("sandprint CLI", { timeout: 60_000 }, () => {
  it("keygen prints keys and a salt, and --env prints lines for a .env file", () => {
    const text = cli("keygen");
    expect(text.code).toBe(0);
    expect(text.out).toContain("BEGIN PRIVATE KEY");
    expect(text.out).toContain("SANDPRINT_SALT");
    const env = cli("keygen", "--env").out.trim().split("\n");
    expect(env.map((l) => l.split("=")[0])).toEqual(["SANDPRINT_PRIVATE_KEY", "SANDPRINT_PUBLIC_KEY", "SANDPRINT_SALT"]);
    expect(env[0]).toMatch(/^SANDPRINT_PRIVATE_KEY="-----BEGIN PRIVATE KEY-----\\n.+\\n-----END PRIVATE KEY-----"$/);
    expect(env[2]).toMatch(/^SANDPRINT_SALT="[\w-]{43}"$/);
  });

  it("prints the version with --version and -v", async () => {
    const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { version: string };
    expect(cli("--version")).toMatchObject({ code: 0, out: `${version}\n` });
    expect(cli("-v")).toMatchObject({ code: 0, out: `${version}\n` });
    expect(cli("--help").out).toContain("-v, --version");
  });

  it("shows usage before it looks for a config", () => {
    for (const [command, needs] of [
      ["preview", "<user id>"],
      ["erase", "<user id>"],
      ["status", "<receipt id>"],
    ]) {
      expect(cli(command!, "--config", "missing.config.ts")).toMatchObject({ code: 1, err: `Usage: sandprint ${command} ${needs}\n` });
    }
    expect(cli("erase", "u1", "--confirm", "skip", "--config", "missing.config.ts")).toMatchObject({
      code: 1,
      err: expect.stringContaining("does not skip the preview"),
    });
  });

  it("suggests the closest command for a typo, in one line", () => {
    const hint = 'Run "npx sandprint --help" to see all commands.';
    expect(cli("eras")).toMatchObject({ code: 1, err: `Unknown command "eras". Did you mean "erase"? ${hint}\n` });
    expect(cli("preveiw").err).toContain('Did you mean "preview"?');
    expect(cli("KEYGEN").err).toContain('Did you mean "keygen"?');
    expect(cli("hello")).toMatchObject({ code: 1, err: `Unknown command "hello". ${hint}\n` });
  });

  it("previews a user with who they are and a token", () => {
    const text = cli("preview", "u1");
    expect(text.code).toBe(0);
    expect(text.out).toContain("email abebe@example.com");
    expect(text.out).toMatch(/Token, valid until/);

    const json = cli("preview", "u1", "--json");
    expect(json.code).toBe(0);
    expect(JSON.parse(json.out)).toMatchObject({
      tables: [
        { table: "notes", rows: 1 },
        { table: "user", rows: 1 },
      ],
      token: expect.any(String),
    });
  });

  it("refuses to erase without a token, with skip, or with a bad token, and changes nothing", () => {
    expect(cli("erase")).toMatchObject({ code: 1, err: expect.stringContaining("Usage: sandprint erase <user id>") });
    expect(cli("erase", "u1")).toMatchObject({ code: 1, err: expect.stringContaining("No terminal to confirm in") });
    expect(cli("erase", "u1", "--confirm", "skip")).toMatchObject({ code: 1, err: expect.stringContaining("does not skip the preview") });
    expect(cli("erase", "u1", "--confirm", "not-a-token")).toMatchObject({ code: 1, err: expect.stringContaining("not valid") });
    expect(JSON.parse(cli("preview", "u1", "--json").out).tables[0].rows).toBe(1);
  });

  it("erases with the token from preview, and returns the same receipt on a retry", () => {
    const { token } = JSON.parse(cli("preview", "u1", "--json").out);
    const first = cli("erase", "u1", "--confirm", token, "--reason", "support ticket 4121");
    expect(first.code).toBe(0);
    const receipt = JSON.parse(first.out);
    expect(receipt).toMatchObject({
      reason: "support ticket 4121",
      verified: true,
      tables: [
        { table: "notes", action: "delete", rows: 1 },
        { table: "user", rows: 1 },
      ],
    });
    expect(receipt.previewedAt).toEqual(expect.any(String));

    expect(JSON.parse(cli("erase", "u1", "--confirm", token).out).id).toBe(receipt.id);
    const saved = cli("erase", "u1", "--confirm", token, "--out", "receipt.json");
    expect(saved.code).toBe(0);
    expect(saved.out).toContain(`Receipt ${receipt.id} saved to receipt.json`);
    expect(JSON.parse(readFileSync(join(dir, "receipt.json"), "utf8")).id).toBe(receipt.id);
    expect(cli("preview", "u1")).toMatchObject({ code: 1, err: expect.stringMatching(/no user/i) });
    expect(JSON.parse(cli("preview", "u2", "--json").out).tables[0].rows).toBe(1);

    const clean = cli("scan", "u1", "--value", "abebe@example.com");
    expect(clean.code).toBe(0);
    expect(clean.out).toContain("Skipped, shorter than 4 characters: id.");
    expect(clean.out).toContain("Nothing found.");

    const left = cli("scan", "u2");
    expect(left.code).toBe(1);
    expect(left.out).toMatch(/users\.email\s+email\s+1 row/);
    expect(JSON.parse(cli("scan", "u2", "--json").out).found).toEqual([{ table: "users", column: "email", value: "email", rows: 1 }]);
  });
});
