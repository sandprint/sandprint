import { randomBytes } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { and, eq, ne } from "drizzle-orm";
import { integer, jsonb, pgTable, text } from "drizzle-orm/pg-core";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import { generateSigningKeys, verifyReceipt } from "../core/receipt.js";
import { defineSandprint } from "../core/sandprint.js";
import { scanDatabase } from "../core/scan.js";
import { migrationSql, numbered } from "../core/store.js";
import type { ScanHit } from "../core/types.js";
import { drizzleAdapter } from "../drizzle/index.js";
import { analyzeSchema } from "../init/index.js";

const users = pgTable("users", {
  id: text("id").primaryKey(),
  email: text("email"),
  name: text("name"),
  avatarUrl: text("avatar_url"),
  invitedById: text("invited_by_id"),
});
const workspaces = pgTable("workspaces", { id: text("id").primaryKey(), name: text("name"), ownerId: text("owner_id") });
const memberships = pgTable("memberships", { workspaceId: text("workspace_id"), userId: text("user_id") });
const tasks = pgTable("tasks", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id"),
  title: text("title"),
  createdById: text("created_by_id"),
  assignedToId: text("assigned_to_id"),
  completedById: text("completed_by_id"),
});
const comments = pgTable("comments", { id: text("id").primaryKey(), taskId: text("task_id"), authorId: text("author_id"), body: text("body") });
const sessions = pgTable("sessions", { id: text("id").primaryKey(), userId: text("user_id"), ipAddress: text("ip_address"), userAgent: text("user_agent") });
const auditLogs = pgTable("audit_logs", {
  id: text("id").primaryKey(),
  actorId: text("actor_id"),
  entityType: text("entity_type"),
  entityId: text("entity_id"),
  payload: jsonb("payload"),
});
const invoices = pgTable("invoices", {
  id: text("id").primaryKey(),
  userId: text("user_id"),
  amount: integer("amount"),
  billingEmail: text("billing_email"),
  address: text("address"),
});
const notifications = pgTable("notifications", {
  id: text("id").primaryKey(),
  recipientId: text("recipient_id"),
  actorId: text("actor_id"),
  data: jsonb("data"),
});
const supportTickets = pgTable("support_tickets", { id: text("id").primaryKey(), requesterEmail: text("requester_email"), body: text("body") });

const schema = { users, workspaces, memberships, tasks, comments, sessions, auditLogs, invoices, notifications, supportTickets };

const SQL = `
  create table users (id text primary key, email text, name text, avatar_url text, invited_by_id text references users(id) on delete set null);
  create table workspaces (id text primary key, name text, owner_id text references users(id) on delete cascade);
  create table memberships (workspace_id text references workspaces(id) on delete cascade, user_id text references users(id) on delete cascade);
  create table tasks (
    id text primary key, workspace_id text references workspaces(id) on delete cascade, title text,
    created_by_id text references users(id) on delete cascade, assigned_to_id text, completed_by_id text
  );
  create table comments (id text primary key, task_id text references tasks(id) on delete cascade, author_id text references users(id) on delete cascade, body text);
  create table sessions (id text primary key, user_id text references users(id) on delete cascade, ip_address text, user_agent text);
  create table audit_logs (id text primary key, actor_id text, entity_type text, entity_id text, payload jsonb);
  create table invoices (id text primary key, user_id text references users(id) on delete cascade, amount integer, billing_email text, address text);
  create table notifications (id text primary key, recipient_id text references users(id) on delete cascade, actor_id text, data jsonb);
  create table support_tickets (id text primary key, requester_email text, body text);

  insert into users values
    ('usr_lily', 'lily@example.com', 'Lily Chen', 'https://cdn.example.com/a/lily.png', null),
    ('usr_omar', 'omar@example.com', 'Omar Haddad', null, 'usr_lily'),
    ('usr_ana', 'ana@example.com', 'Ana Ruiz', null, 'usr_omar');
  insert into workspaces values ('ws_design', 'Design team', 'usr_lily'), ('ws_notes', 'Lily''s notes', 'usr_lily');
  insert into memberships values ('ws_design', 'usr_lily'), ('ws_design', 'usr_omar'), ('ws_design', 'usr_ana'), ('ws_notes', 'usr_lily');
  insert into tasks values
    ('tsk_1', 'ws_design', 'New logo', 'usr_omar', 'usr_lily', 'usr_lily'),
    ('tsk_2', 'ws_design', 'Landing page', 'usr_lily', 'usr_ana', null),
    ('tsk_3', 'ws_design', 'Pricing table', 'usr_ana', 'usr_omar', null),
    ('tsk_4', 'ws_notes', 'Book dentist', 'usr_lily', 'usr_lily', null);
  insert into comments values
    ('cmt_1', 'tsk_1', 'usr_lily', 'Sent the files to omar@example.com'),
    ('cmt_2', 'tsk_2', 'usr_ana', 'Looks good, Omar'),
    ('cmt_3', 'tsk_3', 'usr_lily', 'Can we try blue?');
  insert into sessions values
    ('ses_1', 'usr_lily', '203.0.113.4', 'Mozilla/5.0 (Macintosh)'),
    ('ses_2', 'usr_lily', '203.0.113.9', 'Mozilla/5.0 (iPhone)'),
    ('ses_3', 'usr_omar', '198.51.100.7', 'Mozilla/5.0 (Windows)');
  insert into audit_logs values
    ('log_1', 'usr_lily', 'session', 'ses_1', '{"action": "sign in", "email": "lily@example.com"}'),
    ('log_2', 'usr_omar', 'user', 'usr_lily', '{"action": "change role", "to": "admin"}'),
    ('log_3', 'usr_lily', 'task', 'tsk_1', '{"action": "complete"}'),
    ('log_4', 'usr_ana', 'task', 'tsk_3', '{"action": "create"}');
  insert into invoices values
    ('inv_1', 'usr_lily', 1200, 'lily@example.com', '12 Market Street'),
    ('inv_2', 'usr_lily', 1200, 'lily@example.com', '12 Market Street'),
    ('inv_3', 'usr_lily', 1200, 'lily@example.com', '12 Market Street');
  insert into notifications values
    ('ntf_1', 'usr_omar', 'usr_lily', '{"text": "Lily Chen finished New logo"}'),
    ('ntf_2', 'usr_ana', 'usr_lily', '{"text": "Lily Chen assigned you Landing page"}');
  insert into support_tickets values
    ('tkt_1', 'lily@example.com', 'I cannot upload my avatar'),
    ('tkt_2', 'ana@example.com', 'How do I invite people?');
`;

const color = !process.env.NO_COLOR && process.stdout.isTTY;
const paint = (code: string) => (text: string) => (color ? `\x1b[${code}m${text}\x1b[0m` : text);
const bold = paint("1");
const dim = paint("2");
const red = paint("31");
const green = paint("32");
const yellow = paint("33");
const cyan = paint("36");

const LILY = "usr_lily";
const VALUES = [
  { label: "id", value: LILY },
  { label: "email", value: "lily@example.com" },
  { label: "name", value: "Lily Chen" },
];

async function database() {
  const client = new PGlite();
  await client.exec(SQL);
  await client.exec(migrationSql("postgres"));
  return client;
}

const count = async (client: PGlite, sql: string) => (await client.query<{ n: number }>(sql)).rows[0]!.n;

function table(hits: ScanHit[]) {
  const width = Math.max(...hits.map((h) => `${h.table}.${h.column}`.length));
  return hits.map((h) => `      ${`${h.table}.${h.column}`.padEnd(width)}  ${h.value.padEnd(5)}  ${h.rows} ${h.rows === 1 ? "row" : "rows"}`).join("\n");
}

async function usualWay() {
  const client = await database();
  const sql = {
    dialect: "postgres" as const,
    run: async (text: string, params: unknown[]) => (await client.query<Record<string, unknown>>(numbered(text), params)).rows,
  };
  const before = {
    invoices: await count(client, "select count(*)::int as n from invoices"),
    tasks: await count(client, "select count(*)::int as n from tasks where workspace_id = 'ws_design'"),
  };
  await client.query("delete from users where id = $1", [LILY]);
  const after = {
    invoices: await count(client, "select count(*)::int as n from invoices"),
    tasks: await count(client, "select count(*)::int as n from tasks where workspace_id = 'ws_design'"),
  };
  const { found } = await scanDatabase(sql, VALUES);
  await client.close();
  return { before, after, found };
}

async function withSandprint() {
  const client = await database();
  const db = drizzle(client, { schema });
  const keys = generateSigningKeys();
  const sandprint = defineSandprint({
    db: drizzleAdapter(db),
    user: { link: users.id, show: ["email", "name"] },
    tables: {
      workspaces: {
        link: workspaces.ownerId,
        label: "Workspaces Lily owns",
        action: "transferOrDelete",
        resolve: async ({ row, userId, db: tx }) => {
          const [next] = await (tx as PgliteDatabase)
            .select({ userId: memberships.userId })
            .from(memberships)
            .where(and(eq(memberships.workspaceId, String(row.id)), ne(memberships.userId, userId)))
            .limit(1);
          return next?.userId ? { transferTo: next.userId } : "delete";
        },
      },
      memberships: { link: memberships.userId, action: "delete" },
      tasks: { link: [tasks.createdById, tasks.assignedToId, tasks.completedById], label: "Tasks", action: "unlink", reason: "Tasks belong to the team" },
      comments: { link: comments.authorId, label: "Comments", action: "anonymize", fields: { body: "[deleted]" } },
      sessions: { link: sessions.userId, label: "Sign-ins", action: "delete" },
      auditLogs: { link: auditLogs.actorId, label: "Audit log", action: "anonymize", fields: { payload: null } },
      auditLogsAboutUser: { link: auditLogs.entityId, where: { entityType: "user" }, action: "delete" },
      invoices: { link: invoices.userId, label: "Invoices", action: "keep", reason: "Tax law: keep 7 years", strip: ["billingEmail", "address"] },
      notifications: { link: notifications.actorId, action: "anonymize", fields: { data: null } },
      supportTickets: { link: supportTickets.requesterEmail, from: "email", label: "Support tickets", action: "delete" },
    },
    receipts: { privateKey: keys.privateKey, salt: randomBytes(16).toString("hex") },
  });

  const analysis = analyzeSchema([{ importPath: "./schema", module: schema }]);
  const plan = await sandprint.preview(LILY);
  const started = performance.now();
  const receipt = await sandprint.erase(LILY, { confirm: plan.token, reason: "Lily deleted her account", scan: true });
  const ms = Math.round(performance.now() - started);
  const left = await sandprint.scan(LILY, { values: ["lily@example.com", "Lily Chen"] });
  const kept = {
    invoices: await count(client, "select count(*)::int as n from invoices where billing_email is null and user_id is null"),
    design: (await client.query<{ owner_id: string }>("select owner_id from workspaces where id = 'ws_design'")).rows[0]?.owner_id,
    tasks: await count(client, "select count(*)::int as n from tasks where workspace_id = 'ws_design'"),
  };
  await client.close();
  return { analysis, plan, receipt, ms, left, kept, valid: verifyReceipt(receipt, keys.publicKey) };
}

export async function runTry(): Promise<number> {
  const out = (line = "") => console.log(line);
  out(bold("Sandprint try: erase one user from a sample app"));
  out(dim("An in-memory Postgres with a small team task app: 10 tables, 3 users."));
  out(dim("Lily (lily@example.com) wants her account deleted. Omar and Ana share a workspace with her."));
  out();

  const usual = await usualWay();
  out(bold("1. The usual way: DELETE FROM users, with ON DELETE CASCADE"));
  out();
  if (usual.after.invoices < usual.before.invoices) {
    out(`   ${red("×")} ${usual.before.invoices - usual.after.invoices} invoices deleted. Tax law says to keep them.`);
  }
  if (usual.after.tasks < usual.before.tasks) {
    out(`   ${red("×")} The "Design team" workspace is gone, with ${usual.before.tasks - usual.after.tasks} tasks Omar and Ana work on.`);
  }
  if (usual.found.length > 0) {
    const rows = usual.found.reduce((sum, h) => sum + h.rows, 0);
    out(`   ${red("×")} Lily is still in ${usual.found.length} columns, ${rows} rows:`);
    out(table(usual.found));
  }
  out();

  const sp = await withSandprint();
  const rules = sp.analysis.tables.length;
  const linked = new Set(sp.analysis.tables.map((t) => t.dbName)).size;
  out(bold("2. With Sandprint"));
  out();
  out(`   ${cyan("init")}     found ${rules} columns in ${linked} tables that can hold Lily's id.`);
  out(`   ${cyan("preview")}  shows the plan before anything changes:`);
  out(
    sp.plan.summary
      .split("\n")
      .map((line) => `     ${dim(line)}`)
      .join("\n"),
  );
  out(
    `   ${cyan("erase")}    done in ${sp.ms} ms. Receipt ${sp.receipt.id}, signed (${sp.valid ? "valid" : "invalid"}), checked: ${sp.receipt.verification?.scope === "database" ? "whole database" : "rules"}.`,
  );
  out(
    `   ${cyan("scan")}     ${sp.left.found.length === 0 ? green(`nothing left. Searched ${sp.left.searched.columns} columns in ${sp.left.searched.tables} tables for her id, email and name.`) : red(`${sp.left.found.length} places left`)}`,
  );
  out();
  out(`   ${green("✓")} ${sp.kept.invoices} invoices kept for tax, with her email and address removed.`);
  if (sp.kept.design === "usr_omar") out(`   ${green("✓")} "Design team" now belongs to Omar. All ${sp.kept.tasks} tasks are still there.`);
  out();
  out(bold("Try it on your app"));
  out(`   ${yellow("npx sandprint init")}       writes rules from your Drizzle, Prisma or TypeORM schema`);
  out(`   ${yellow("npx sandprint scan <id>")}  finds where a user is left after you erase them`);
  out(`   Docs: https://sandprint.github.io/docs/`);
  out(`   Code: https://github.com/sandprint/sandprint`);
  return 0;
}
