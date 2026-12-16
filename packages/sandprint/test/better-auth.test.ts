import { generateKeyPairSync } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { betterAuth } from "better-auth";
import { drizzleAdapter as betterAuthDrizzle } from "better-auth/adapters/drizzle";
import { admin } from "better-auth/plugins";
import { eq } from "drizzle-orm";
import { boolean, integer, pgTable, serial, text, timestamp } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/pglite";
import { describe, expect, it, vi } from "vitest";
import { sandprint, sandprintSchema } from "../src/better-auth/index.js";
import { migrationSql } from "../src/core/store.js";
import { drizzleAdapter } from "../src/drizzle/index.js";
import * as sandprintTables from "../src/drizzle/pg.js";
import { defineSandprint } from "../src/index.js";

const keys = generateKeyPairSync("ed25519", {
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});

const user = pgTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").notNull(),
  image: text("image"),
  role: text("role"),
  banned: boolean("banned"),
  banReason: text("ban_reason"),
  banExpires: timestamp("ban_expires"),
  createdAt: timestamp("created_at").notNull(),
  updatedAt: timestamp("updated_at").notNull(),
});
const session = pgTable("session", {
  id: text("id").primaryKey(),
  expiresAt: timestamp("expires_at").notNull(),
  token: text("token").notNull().unique(),
  ipAddress: text("ip_address"),
  userAgent: text("user_agent"),
  impersonatedBy: text("impersonated_by"),
  userId: text("user_id")
    .notNull()
    .references(() => user.id),
  createdAt: timestamp("created_at").notNull(),
  updatedAt: timestamp("updated_at").notNull(),
});
const account = pgTable("account", {
  id: text("id").primaryKey(),
  accountId: text("account_id").notNull(),
  providerId: text("provider_id").notNull(),
  userId: text("user_id")
    .notNull()
    .references(() => user.id),
  accessToken: text("access_token"),
  refreshToken: text("refresh_token"),
  idToken: text("id_token"),
  accessTokenExpiresAt: timestamp("access_token_expires_at"),
  refreshTokenExpiresAt: timestamp("refresh_token_expires_at"),
  scope: text("scope"),
  password: text("password"),
  createdAt: timestamp("created_at").notNull(),
  updatedAt: timestamp("updated_at").notNull(),
});
const verification = pgTable("verification", {
  id: text("id").primaryKey(),
  identifier: text("identifier").notNull(),
  value: text("value").notNull(),
  expiresAt: timestamp("expires_at").notNull(),
  createdAt: timestamp("created_at"),
  updatedAt: timestamp("updated_at"),
});
const notes = pgTable("notes", {
  id: serial("id").primaryKey(),
  ownerId: text("owner_id")
    .notNull()
    .references(() => user.id),
  body: text("body"),
});
const boards = pgTable("boards", {
  id: serial("id").primaryKey(),
  ownerId: text("owner_id")
    .notNull()
    .references(() => user.id),
});
const seats = pgTable("seats", {
  id: serial("id").primaryKey(),
  boardId: integer("board_id")
    .notNull()
    .references(() => boards.id),
  userId: text("user_id")
    .notNull()
    .references(() => user.id),
});

async function setup(sent?: string[]) {
  const client = new PGlite();
  await client.exec(`
    create table "user" (id text primary key, name text not null, email text not null unique, email_verified boolean not null, image text,
      role text, banned boolean, ban_reason text, ban_expires timestamp, created_at timestamp not null, updated_at timestamp not null);
    create table session (id text primary key, expires_at timestamp not null, token text not null unique, ip_address text, user_agent text,
      impersonated_by text, user_id text not null references "user"(id), created_at timestamp not null, updated_at timestamp not null);
    create table account (id text primary key, account_id text not null, provider_id text not null, user_id text not null references "user"(id),
      access_token text, refresh_token text, id_token text, access_token_expires_at timestamp, refresh_token_expires_at timestamp, scope text,
      password text, created_at timestamp not null, updated_at timestamp not null);
    create table verification (id text primary key, identifier text not null, value text not null, expires_at timestamp not null,
      created_at timestamp, updated_at timestamp);
    create table notes (id serial primary key, owner_id text not null references "user"(id), body text);
    create table boards (id serial primary key, owner_id text not null references "user"(id));
    create table seats (id serial primary key, board_id integer not null references boards(id), user_id text not null references "user"(id));
  `);
  await client.exec(migrationSql("postgres"));
  const db = drizzle(client, {
    schema: {
      user,
      session,
      account,
      verification,
      ...sandprintTables,
    },
  });
  const erased: string[] = [];

  const sp = defineSandprint({
    db: drizzleAdapter(db),
    user: { link: user.id },
    tables: {
      session: { link: session.userId, action: "delete" },
      account: { link: account.userId, action: "delete" },
      notes: { link: notes.ownerId, action: "delete", label: "Notes" },
      seats: { link: seats.userId, action: "delete" },
      boards: {
        link: boards.ownerId,
        action: "transferOrDelete",
        after: ["seats"],
        resolve: async ({ row, userId, db: tx }) => {
          const others = await (tx as typeof db)
            .select()
            .from(seats)
            .where(eq(seats.boardId, row.id as number));
          return others.some((s) => s.userId !== userId) ? "needs_decision" : "delete";
        },
      },
    },
    receipts: { privateKey: keys.privateKey, salt: "test-salt" },
  });

  const auth = betterAuth({
    secret: "a-test-secret-that-is-long-enough-for-better-auth",
    baseURL: "http://localhost:3000",
    database: betterAuthDrizzle(db, { provider: "pg" }),
    emailAndPassword: { enabled: true },
    user: { deleteUser: { enabled: true, ...(sent && { sendDeleteAccountVerification: async ({ token }: { token: string }) => void sent.push(token) }) } },
    plugins: [admin(), sandprint(sp, { onReceipt: (r) => void erased.push(r.id) })],
  });

  async function signUp(email: string, role?: string) {
    const res = await auth.api.signUpEmail({ body: { email, password: "a-long-password-123", name: email.split("@")[0]! }, returnHeaders: true });
    const cookie = res.headers.get("set-cookie")!.split(";")[0]!;
    if (role) await db.update(user).set({ role }).where(eq(user.email, email));
    return { id: res.response.user.id, headers: new Headers({ cookie }) };
  }
  const count = async (sql: string) => Number((await client.query<{ n: number }>(sql)).rows[0]!.n);
  return { auth, client, signUp, count, erased, sp };
}

function confirmed(headers: Headers, token: string | null) {
  const withToken = new Headers(headers);
  withToken.set("x-sandprint-confirm", token ?? "");
  return withToken;
}

describe("better-auth plugin", () => {
  it("erases everything when the user deletes their account, and returns the receipt id", async () => {
    const { auth, client, signUp, count, erased } = await setup();
    const alice = await signUp("alice@example.com");
    const bob = await signUp("bob@example.com");
    await client.exec(`insert into notes (owner_id, body) values ('${alice.id}', 'a'), ('${alice.id}', 'b'), ('${bob.id}', 'c')`);

    const exported = (await auth.api.sandprintExport({ headers: alice.headers })) as { tables: Record<string, unknown[]> };
    expect(exported.tables.notes).toHaveLength(2);

    const { token } = await auth.api.sandprintPreview({ headers: alice.headers });
    const result = (await auth.api.deleteUser({ body: { password: "a-long-password-123" }, headers: confirmed(alice.headers, token) })) as {
      success: boolean;
      sandprint?: { receiptId: string };
    };
    expect(result.success).toBe(true);
    expect(result.sandprint?.receiptId).toBe(erased[0]);

    expect(await count(`select count(*)::int as n from "user" where id = '${alice.id}'`)).toBe(0);
    expect(await count(`select count(*)::int as n from session where user_id = '${alice.id}'`)).toBe(0);
    expect(await count(`select count(*)::int as n from account where user_id = '${alice.id}'`)).toBe(0);
    expect(await count(`select count(*)::int as n from notes`)).toBe(1);
    expect(await count(`select count(*)::int as n from "user"`)).toBe(1);

    const status = (await auth.api.sandprintStatus({ query: { id: erased[0]! } })) as { done: boolean; services: unknown[] };
    expect(status).toMatchObject({ id: erased[0], done: true, services: [] });
    await expect(auth.api.sandprintStatus({ query: { id: "rcpt_missing" } })).rejects.toMatchObject({ statusCode: 404 });
  });

  it("also erases when an admin removes a user", async () => {
    const { auth, signUp, count, erased, sp } = await setup();
    const boss = await signUp("boss@example.com", "admin");
    const carol = await signUp("carol@example.com");
    const { token } = await sp.preview(carol.id);
    const result = (await auth.api.removeUser({ body: { userId: carol.id }, headers: confirmed(boss.headers, token) })) as {
      sandprint?: { receiptId: string };
    };
    expect(result.sandprint?.receiptId).toBe(erased[0]);
    expect(await count(`select count(*)::int as n from "user" where id = '${carol.id}'`)).toBe(0);
    expect(await count(`select count(*)::int as n from sandprint_erased`)).toBe(1);
  });

  it("stops, and deletes nothing, when a shared row needs a decision", async () => {
    const { auth, client, signUp, count } = await setup();
    const dawit = await signUp("dawit@example.com");
    const eden = await signUp("eden@example.com");
    const { token } = await auth.api.sandprintPreview({ headers: dawit.headers });
    await client.exec(
      `insert into boards (owner_id) values ('${dawit.id}'); insert into seats (board_id, user_id) values (1, '${dawit.id}'), (1, '${eden.id}')`,
    );

    await expect(auth.api.deleteUser({ body: { password: "a-long-password-123" }, headers: confirmed(dawit.headers, token) })).rejects.toMatchObject({
      statusCode: 409,
    });
    expect(await count(`select count(*)::int as n from "user" where id = '${dawit.id}'`)).toBe(1);
    expect(await count(`select count(*)::int as n from session where user_id = '${dawit.id}'`)).toBe(1);
    expect(await count(`select count(*)::int as n from sandprint_receipts`)).toBe(0);
  });

  it("shows the signed-in user a plain preview, and refuses to delete without its token", async () => {
    const { auth, client, signUp, count } = await setup();
    const alice = await signUp("alice@example.com");
    await client.exec(`insert into notes (owner_id, body) values ('${alice.id}', 'a'), ('${alice.id}', 'b')`);

    const preview = await auth.api.sandprintPreview({ headers: alice.headers });
    expect(preview).toMatchObject({
      items: [
        { label: "Other account data", action: "delete", rows: 3 },
        { label: "Notes", action: "delete", rows: 2 },
      ],
      services: [],
      blocked: [],
      token: expect.any(String),
    });
    expect(JSON.stringify(preview)).not.toContain(alice.id);
    expect(JSON.stringify(preview)).not.toContain('"table"');

    await expect(auth.api.deleteUser({ body: { password: "a-long-password-123" }, headers: alice.headers })).rejects.toMatchObject({ statusCode: 403 });
    await expect(auth.api.deleteUser({ body: { password: "a-long-password-123" }, headers: confirmed(alice.headers, "skip") })).rejects.toMatchObject({
      statusCode: 403,
    });
    expect(await count(`select count(*)::int as n from "user" where id = '${alice.id}'`)).toBe(1);
    expect(await count(`select count(*)::int as n from notes`)).toBe(2);
  });

  it("needs a token for that user when an admin removes a user", async () => {
    const { auth, signUp, count, sp } = await setup();
    const boss = await signUp("boss@example.com", "admin");
    const carol = await signUp("carol@example.com");
    const dan = await signUp("dan@example.com");
    const { token } = await sp.preview(dan.id);

    await expect(auth.api.removeUser({ body: { userId: carol.id }, headers: boss.headers })).rejects.toMatchObject({ statusCode: 403 });
    await expect(auth.api.removeUser({ body: { userId: carol.id }, headers: confirmed(boss.headers, token) })).rejects.toMatchObject({ statusCode: 403 });
    expect(await count(`select count(*)::int as n from "user" where id = '${carol.id}'`)).toBe(1);
  });

  it("asks for the token before sending the deletion email, then erases from the email link", async () => {
    const sent: string[] = [];
    const { auth, signUp, count, erased } = await setup(sent);
    const alice = await signUp("alice@example.com");

    await expect(auth.api.deleteUser({ body: {}, headers: alice.headers })).rejects.toMatchObject({ statusCode: 403 });
    expect(sent).toEqual([]);

    const { token } = await auth.api.sandprintPreview({ headers: alice.headers });
    expect(await auth.api.deleteUser({ body: {}, headers: confirmed(alice.headers, token) })).toMatchObject({ message: "Verification email sent" });
    const result = await auth.api.deleteUserCallback({ query: { token: sent[0]! }, headers: alice.headers });
    expect(result).toMatchObject({ success: true, sandprint: { receiptId: erased[0] } });
    expect(await count(`select count(*)::int as n from "user" where id = '${alice.id}'`)).toBe(0);
  });

  it("erases when a custom page sends better-auth's email token, after the preview token expired", async () => {
    const sent: string[] = [];
    const { auth, signUp, count, erased } = await setup(sent);
    const alice = await signUp("alice@example.com");
    const { token } = await auth.api.sandprintPreview({ headers: alice.headers });
    await auth.api.deleteUser({ body: {}, headers: confirmed(alice.headers, token) });

    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 16 * 60_000);
    try {
      const result = await auth.api.deleteUser({ body: { token: sent[0]! }, headers: alice.headers });
      expect(result).toMatchObject({ success: true, sandprint: { receiptId: erased[0] } });
    } finally {
      vi.useRealTimers();
    }
    expect(await count(`select count(*)::int as n from "user" where id = '${alice.id}'`)).toBe(0);
  });

  it("still erases when better-auth deletes a user outside these endpoints, like the anonymous plugin does", async () => {
    const { auth, client, signUp, count, erased } = await setup();
    const guest = await signUp("guest@example.com");
    await client.exec(`insert into notes (owner_id, body) values ('${guest.id}', 'a')`);

    await (await auth.$context).internalAdapter.deleteUser(guest.id);
    expect(await count(`select count(*)::int as n from "user" where id = '${guest.id}'`)).toBe(0);
    expect(await count(`select count(*)::int as n from notes`)).toBe(0);
    expect(erased).toHaveLength(1);
  });

  it("needs a signed-in user to export", async () => {
    const { auth } = await setup();
    await expect(auth.api.sandprintExport({ headers: new Headers() })).rejects.toMatchObject({ statusCode: 401 });
  });

  it("defines the same tables and columns as sandprint migrate", () => {
    const sql = migrationSql("postgres");
    for (const model of Object.values(sandprintSchema)) {
      const block = sql.slice(sql.indexOf(`${model.modelName} (`)).split(");")[0]!;
      const columns = [...block.matchAll(/^\s+(\w+) /gm)].map((m) => m[1]).sort();
      expect(["id", ...Object.values(model.fields).map((f) => f.fieldName)].sort()).toEqual(columns);
    }
  });
});
