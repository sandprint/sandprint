# Sandprint

Every print your users leave, cleared. Every table, every service, with proof.

Every user leaves a sandprint in your app: rows in your tables, files in storage, records in Stripe and analytics. Sandprint makes sure it washes away.

---

## The problem

When a user asks you to delete their account, their data is not in one place. It sits in your database tables, your payment provider, your file storage, your analytics and your email tool.

Most apps delete one row in the `users` table and hope for the best. That leaves:

- sessions that still work after the account is gone
- files in storage that nobody can find
- customers in Stripe, people in PostHog, contacts in your email tool
- foreign key errors, or a `CASCADE` that deletes shared data by mistake

Laws and app stores now require real deletion:

- GDPR: one month to respond. CCPA: 45 days. 19 US states have privacy laws.
- India's DPDP Act applies user rights from May 2027.
- Apple and Google Play reject apps without in-app account deletion.

## What Sandprint does

You describe once where a user's data lives and what should happen to it. Then:

```ts
await sandprint.erase(userId);
```

Sandprint:

1. finds every row linked to the user, across all your tables
2. deletes, anonymizes or keeps each row, based on your rules
3. runs the database part in one transaction, so nothing is half deleted
4. removes the user from outside services (Stripe, S3, PostHog, Resend and more)
5. checks that nothing was missed
6. gives you a signed receipt as proof

The same setup gives you data export:

```ts
const data = await sandprint.export(userId);
```

## How it works

### 1. Map

Sandprint reads your Drizzle or Prisma schema and finds every table connected to your users table, directly or through other tables.

### 2. Decide

Each table gets one action:

| Action | What it does | Example |
|---|---|---|
| `delete` | Removes the rows | sessions, private posts |
| `anonymize` | Keeps the row, blanks personal fields | comments in a shared thread |
| `keep` | Keeps the row for a legal reason, strips extra fields | invoices kept 7 years for tax |
| `transferOrDelete` | Hands shared things to another member, or deletes if none | workspaces |

Rows that are anonymized or kept are also unlinked from the user (the link column is set to `null`), so no row points back to the person and the user row can be deleted. Set `keepLink: true` to keep the link.

### 3. Order

Tables depend on each other. Sandprint builds a dependency graph and works from the bottom up, so no foreign key errors and no accidental cascades:

```
comments -> posts -> workspace_members -> workspaces -> sessions -> files -> users
```

### 4. Erase

- Database changes run in a single transaction. If one step fails, everything rolls back.
- Outside services run after the database succeeds, as jobs with retries. The jobs are saved in your database, so `sandprint resume` finishes them after a crash.
- Some services take days to confirm (Stripe up to 30 days). Sandprint tracks each one: `requested`, `accepted`, `confirmed`.

### 5. Verify and prove

After erasing, Sandprint searches every declared table again. The count must be zero, except rows you chose to keep. Then it writes a signed receipt:

```
user 4412 erased 2026-12-07 14:02 UTC
sessions          3  deleted
posts            12  deleted
comments         40  anonymized
invoices          6  kept (tax law, 7 years), stripped: phone, address
files            18  deleted, S3: 18 confirmed
stripe               requested, waiting for confirmation
signature        9f2c...
```

The receipt holds counts and IDs only, never personal data.

---

## Getting started

### Install

```bash
npm install sandprint
# or
pnpm add sandprint
yarn add sandprint
bun add sandprint
```

Sandprint needs Node.js 22 or newer. Its only dependency is `jiti`, which the CLI uses to read your schema and config. Install only what you use:

| You use | Also install |
|---|---|
| Drizzle | `drizzle-orm` (you already have it) |
| Prisma | `@prisma/client` (you already have it) |
| TypeORM | `typeorm` (you already have it) |
| S3 or R2 file deletion | `@aws-sdk/client-s3` |
| Stripe, PostHog, Resend | nothing, they use `fetch` |

### Update

```bash
npm update sandprint
# or
pnpm update sandprint
yarn upgrade sandprint
bun update sandprint
```

To jump to the newest version, including major versions:

```bash
npm install sandprint@latest
```

Check your version:

```bash
npm ls sandprint
```

Read the changelog before a major update. Erase rules are safety rules, so run `preview` on a test user after every update.

### Uninstall

```bash
npm uninstall sandprint
# or
pnpm remove sandprint
yarn remove sandprint
bun remove sandprint
```

Then clean up:

1. Delete `sandprint.config.ts`.
2. Remove `sandprintBeforeDelete` from your better-auth config, if you used it.
3. Remove `npx sandprint check` from your CI.
4. Remove `SANDPRINT_PRIVATE_KEY` and `SANDPRINT_SALT` from your environment.
5. Keep the receipts you saved if you may need to prove past deletions. They hold no personal data.

Uninstalling never touches your users' data.

### CLI

| Command | What it does |
|---|---|
| `npx sandprint --help` | Show all commands |
| `npx sandprint keygen` | Create the key pair that signs receipts |
| `npx sandprint verify <receipt.json> --key <public.pem>` | Check a receipt is signed and unchanged |
| `npx sandprint init` | Generate `sandprint.config.ts` from your Drizzle, Prisma or TypeORM schema |
| `npx sandprint check` | Fail CI when a table or personal data has no rule |
| `npx sandprint migrate` | Print the SQL for Sandprint's own tables. `--dialect mysql` or `sqlite`, or `--prisma` for Prisma models |
| `npx sandprint status <receipt id>` | Show a receipt and its service jobs |
| `npx sandprint resume` | Finish service jobs that are pending or failed |
| `npx sandprint erased` | Print the list of erased users (hashed ids) |
| `npx sandprint replay --from erased.json --since <date>` | Erase again users who come back after a backup restore |

### Generate your config

```bash
npx sandprint init
```

Sandprint finds your schema, reads every table, and writes `sandprint.config.ts`:

- Drizzle: through `drizzle.config.ts`
- Prisma: through `prisma.config.ts`, the `prisma.schema` field in `package.json`, or `prisma/schema.prisma`. A folder of `.prisma` files works too. It reads the schema file only, so it needs no database and no generated client.
- TypeORM: through your `DataSource` file, found from the `typeorm -d <path>` script in `package.json` or common paths. A file that exports DataSource options, like a NestJS `ormconfig`, works too. It reads entity metadata without connecting to your database or loading migrations.

It detects:

- tables linked to users by a foreign key, or by a column like `userId`, `authorId` or `ownerId`
- an `after` order, so child rows go before the rows they point to
- safe default actions:
  - sessions, accounts, tokens, settings, likes and memberships: `delete`
  - tables your schema already deletes with the user (`ON DELETE CASCADE`): `delete`
  - comments, messages and reviews: `anonymize`, with the personal and text fields filled in
  - invoices, payments and orders: `keep`, with personal fields stripped
  - audit logs and history tables: `keep`
  - workspaces, teams and projects the user owns: `transferOrDelete`, blocked until you write `resolve()`
  - anything unclear: `decide`, which stops the file from compiling until you choose

It also warns about tables with personal data but no link to users, data linked only through another table, rows the users table points to (like a profile photo), and foreign keys that could block a deletion.

Options:

```bash
npx sandprint init --orm typeorm                 # force drizzle, prisma or typeorm
npx sandprint init --schema ./src/db/schema.ts   # Drizzle schema file or folder, repeatable
npx sandprint init --schema ./db/schema.prisma   # Prisma schema file or folder
npx sandprint init --data-source ./src/data-source.ts   # TypeORM DataSource file
npx sandprint init --users accounts              # name of your users table
npx sandprint init --db ./src/db/index.ts        # file that exports your db, Prisma client or DataSource
npx sandprint init --db-export database          # name of that export
npx sandprint init --print                       # show the config without writing it
npx sandprint init --json                        # show the analysis as JSON
npx sandprint init --force                       # replace an existing config
```

Review every rule. You know your data better than any default.

### Create Sandprint's tables

Sandprint saves receipts, service jobs and a list of erased users in three small tables in your database: `sandprint_receipts`, `sandprint_jobs` and `sandprint_erased`. They hold hashed ids and counts, no personal data.

- Drizzle: add the tables to your schema and let drizzle-kit make the migration:
  ```ts
  export { sandprintPgTables } from "sandprint/drizzle"; // or sandprintMySqlTables, sandprintSqliteTables
  ```
- Prisma: paste the models from `npx sandprint migrate --prisma --dialect postgres` into `schema.prisma`.
- Anything else: run the SQL from `npx sandprint migrate --dialect postgres` (or `mysql`, `sqlite`).

Without these tables, set `receipts: { store: false }`. Erase still works, but it cannot return the earlier receipt when called twice, and `status`, `resume` and `replay` are off.

### Example config

```ts
import { defineSandprint } from "sandprint";
import { drizzleAdapter } from "sandprint/drizzle";
import { s3, stripe, posthog, resend } from "sandprint/connectors";
import { db } from "./db";
import * as t from "./schema";

export const sandprint = defineSandprint({
  db: drizzleAdapter(db),
  user: { link: t.users.id },

  tables: {
    sessions: { link: t.sessions.userId, action: "delete" },
    posts: { link: t.posts.authorId, action: "delete" },
    comments: {
      link: t.comments.authorId,
      action: "anonymize",
      fields: { body: "[deleted]", authorName: "Deleted user" },
    },
    workspaceMembers: { link: t.workspaceMembers.userId, action: "delete" },
    workspaces: {
      link: t.workspaces.ownerId,
      action: "transferOrDelete",
      after: ["workspaceMembers"],
      resolve: async ({ row, userId, db }) => {
        const admin = await findOtherAdmin(db, row.id, userId); // your own query
        if (admin) return { transferTo: admin.id };
        return (await hasOtherMembers(db, row.id, userId)) ? "needs_decision" : "delete";
      },
    },
    invoices: {
      link: t.invoices.userId,
      action: "keep",
      reason: "Tax law, 7 years",
      strip: ["phone", "address"],
    },
    files: {
      link: t.files.ownerId,
      action: "delete",
      storage: s3({ bucket: "uploads", key: (row) => row.path as string }),
    },
    avatars: { link: t.avatars.id, from: "avatarId", action: "delete" },
  },

  services: [
    stripe({ apiKey: process.env.STRIPE_SECRET_KEY!, customerId: (u) => u.stripeCustomerId as string }),
    posthog({ apiKey: process.env.POSTHOG_API_KEY!, projectId: "12345", distinctId: (u) => u.id as string }),
    resend({ apiKey: process.env.RESEND_API_KEY! }),
  ],

  receipts: {
    privateKey: process.env.SANDPRINT_PRIVATE_KEY!,
    salt: process.env.SANDPRINT_SALT!,
  },
});
```

Create the signing keys once with `npx sandprint keygen`.

`after` tells Sandprint to process a table after others, for example workspaces after their members.

`resolve()` runs once for each row the user owns, inside the erase transaction. `db` is your ORM's transaction (Drizzle, Prisma or TypeORM), so your queries see the same data. Return `{ transferTo: id }` to give the row to someone else, `"delete"`, or `"needs_decision"` to stop the erase and change nothing.

`from` is for rows the user row points to, like a profile photo: `users.avatarId` points to `avatars.id`. Sandprint reads the id from the user row, deletes the user row, then deletes that row. `init` writes these rules for one-to-one links.

Tables with no direct link to the user can use a path. Each step is a column that points to the next table, and the last step points to the user:

```ts
import { drizzleAdapter, path } from "sandprint/drizzle";

postLikes: { link: path(t.postLikes.postId, t.posts.authorId), action: "delete" },
posts: { link: t.posts.authorId, action: "delete", after: ["postLikes"] },
```

Put the table with the path in the `after` list of the table it goes through, so its rows are handled while the chain still exists. `init` writes paths and `after` for you, up to three steps deep.

### Preview before erasing

```ts
const plan = await sandprint.preview(userId);
console.log(plan.summary);
```

```
sessions           3 rows   delete
posts             12 rows   delete
comments          40 rows   anonymize
workspaces         1 row    transfer to user_82
invoices           6 rows   keep, strip phone, address
files             18 rows   delete + 18 S3 objects
stripe             1        request deletion
posthog            1        delete person + stop tracking
```

Nothing is changed by `preview`.

### Erase

```ts
const receipt = await sandprint.erase(userId);
```

Calling `erase` again for the same user returns the same receipt.

### Export

```ts
const data = await sandprint.export(userId);
// { createdAt, tables: { user: [...], posts: [...] }, services: { stripe: {...} } }
```

Returns every row Sandprint finds for the user, per table and per service, as plain JSON you can send to the user.

### Check job status

```ts
const { done, services } = await sandprint.status(receipt.id);
// services: [{ name: "stripe", state: "confirmed", attempts: 1, lastError: null, updatedAt: "..." }]
```

If a service was down, its job stays `failed`. Run `sandprint.resume()` or `npx sandprint resume` later, for example from a daily cron job. It retries open jobs and signs the receipt again with the new states.

---

## Use with TypeORM

```ts
import { defineSandprint } from "sandprint";
import { typeormAdapter, link } from "sandprint/typeorm";
import { AppDataSource } from "./data-source";

export const sandprint = defineSandprint({
  db: typeormAdapter(AppDataSource),
  user: { link: link("User", "id") },
  tables: {
    sessions: { link: link("Session", "user"), action: "delete" },
    comments: { link: link("Comment", "author"), action: "anonymize", fields: { body: "[deleted]" } },
  },
  receipts: {
    privateKey: process.env.SANDPRINT_PRIVATE_KEY!,
    salt: process.env.SANDPRINT_SALT!,
  },
});
```

`link()` takes the entity class or name, and a column or many-to-one relation. In NestJS, pass the injected `DataSource`.

For tables linked through another table, use `path()`:

```ts
import { typeormAdapter, link, path } from "sandprint/typeorm";

messages: { link: path(link("Message", "chat"), link("Chat", "user")), action: "delete" },
chats: { link: link("Chat", "user"), action: "delete", after: ["messages"] },
```

## Use with Prisma

```ts
import { defineSandprint } from "sandprint";
import { prismaAdapter, link } from "sandprint/prisma";
import { prisma } from "./lib/prisma";

export const sandprint = defineSandprint({
  db: prismaAdapter(prisma),
  user: { link: link("User", "id") },
  tables: {
    Session: { link: link("Session", "userId"), action: "delete" },
    Message: { link: link("Message", "chat.userId"), action: "delete" },
    Chat: { link: link("Chat", "userId"), action: "delete", after: ["Message"] },
  },
  receipts: {
    privateKey: process.env.SANDPRINT_PRIVATE_KEY!,
    salt: process.env.SANDPRINT_SALT!,
  },
});
```

`link()` takes the model name and a field. For tables linked through another table, write the chain of relation fields with dots, like `"chat.userId"`. Prisma follows it with a relation filter.

## Use with better-auth

```ts
import { betterAuth } from "better-auth";
import { sandprintBeforeDelete } from "sandprint/better-auth";
import { sandprint } from "./sandprint.config";

export const auth = betterAuth({
  user: {
    deleteUser: {
      enabled: true,
      beforeDelete: sandprintBeforeDelete(sandprint, {
        onReceipt: (receipt) => saveReceipt(receipt),
      }),
    },
  },
});
```

When a user deletes their account through better-auth, Sandprint runs the full erase first: all your app tables and every connected service. Add better-auth's own tables (`session`, `account`) to your Sandprint config.

A full plugin with export and status endpoints is planned.

---

## Keep it correct over time

The real risk is not the first setup. It is the new table someone adds six months later.

Add the check to your CI:

```bash
npx sandprint check
```

It fails the build when:

- a new table links to users with no rule
- a new column looks like personal data (`email`, `phone`, `address`, `ip`, `name`) and is not covered
- a rule points to a table or column that no longer exists
- a rule still says `decide`

Each issue names the file and line. On GitHub Actions it also shows on the pull request.

```text
sandprint.config.ts:42  orders.phone looks like personal data and stays after erase. Add it to strip, or add "orders.phone" to check.ignore with a reason
sandprint.config.ts  sessions links to users through userId but has no rule. Add a rule, or add "sessions" to check.ignore with a reason
```

It reads your schema the same way `init` does, and takes the same options (`--schema`, `--data-source`, `--users`). It loads your config without the signing keys, so CI needs no secrets for it.

When something is fine as it is, say why:

```ts
check: {
  ignore: {
    leads: "Marketing list, deleted by the CRM",
    "audit_logs.ipAddress": "Security log, kept 1 year",
  },
},
```

`init` adds the personal data it keeps on purpose, like IP addresses in audit logs, to this list for you to confirm.

## Backups

You usually cannot edit old backups. Sandprint keeps a list of erased users as hashed ids, no personal data.

That list is in the same database, so a restore brings back an old copy of it. Save it with each backup:

```bash
npx sandprint erased > erased.json
```

After restoring, erase those users again:

```bash
npx sandprint replay --from erased.json --since <backup date>
```

Sandprint hashes every user id in the restored database and erases the ones on the list. Add `--services` to call outside services again too. The salt must be the same as when they were erased.

## Stop the user from coming back

Analytics and email tools can recreate a deleted user if your app keeps sending their ID. Connectors for these services also suppress the ID, so the user stays gone.

---

## Supported

### Databases

| Adapter | Status |
|---|---|
| Drizzle (Postgres, MySQL, SQLite) | v0.1 |
| Prisma | v0.1 |
| TypeORM (Postgres, MySQL, SQLite and others) | v0.1 |
| Kysely | planned |

### Services

| Service | Erase | Export | Status |
|---|---|---|---|
| Stripe | yes (redaction) | yes | v0.1 |
| AWS S3 / Cloudflare R2 | yes | yes | v0.1 |
| PostHog | yes | yes | v0.1 |
| Resend | contacts | yes | v0.1 |
| Segment | yes | no | planned |
| Mixpanel | yes | yes | planned |
| Amplitude | yes | yes | planned |
| Intercom | yes | yes | planned |
| SendGrid | yes | no | planned |
| Algolia | yes | no | planned |

Services with no deletion API (for example Sentry) become tracked manual tasks in the receipt, so nothing is forgotten.

### Writing your own connector

```ts
import { defineConnector } from "sandprint";

export const myCrm = defineConnector({
  name: "my-crm",
  identify: (user) => user.email as string,
  async erase(email, ctx) {
    const res = await ctx.fetch(`https://api.mycrm.com/contacts/${email}`, { method: "DELETE" });
    if (!res.ok && res.status !== 404) throw new Error(`my-crm responded ${res.status}`);
    return { state: "confirmed" };
  },
  async export(email, ctx) {
    const res = await ctx.fetch(`https://api.mycrm.com/contacts/${email}`);
    return res.json();
  },
});
```

Throw on errors. Sandprint retries and records the final state on the receipt.

---

## FAQ

**Does Sandprint store my users' data?**
No. It runs inside your app, against your database. Receipts, jobs and the erased list hold hashed IDs and counts only. A service job keeps the user's id in that service, like a Stripe customer id, until the job succeeds.

**Is this legal advice?**
No. Sandprint gives you the tools. You decide retention rules with your legal team.

**Why not just use `ON DELETE CASCADE`?**
Cascades cannot anonymize shared data, cannot keep invoices, cannot reach Stripe or S3, and cannot prove what happened.

**What if a step fails?**
The database part rolls back fully. Service jobs retry and resume. The receipt shows which step is pending.

## Roadmap

- v0.1: Drizzle, Prisma, Stripe, S3/R2, PostHog, Resend, better-auth plugin, CLI (`init`, `check`, `replay`)
- v0.2: Kysely, Segment, Mixpanel, Amplitude, Intercom, free-text scan for emails in JSON and text columns
- Sandprint Cloud: request tracking with legal deadlines, receipt storage, auditor reports

## Development

Requires Node.js 24+ (26 recommended, see `.nvmrc`) and pnpm (run `corepack enable` once).

```bash
git clone https://github.com/sandprint/sandprint.git
cd sandprint
pnpm install
```

| Command | What it does |
|---|---|
| `pnpm test` | Run all tests against a real Postgres (PGlite), no Docker needed |
| `pnpm test:watch` | Re-run tests on every change |
| `pnpm typecheck` | Check types without building |
| `pnpm build` | Build the package into `packages/sandprint/dist` |
| `pnpm dev` | Rebuild on every change |
| `pnpm clean` | Remove build output |
| `pnpm reset` | Remove build output and all `node_modules`, then reinstall |
| `pnpm outdated -r` | List dependencies with newer versions |
| `pnpm update -r` | Update dependencies within allowed ranges |
| `pnpm update -r --latest` | Update dependencies to their latest versions |

Try the CLI locally:

```bash
pnpm build
node packages/sandprint/dist/cli/index.js --help
```

Test the package in another app before publishing:

```bash
cd packages/sandprint
pnpm pack
# in your app:
npm install /path/to/sandprint-0.0.1.tgz
```

### Release

Publishing to npm happens on GitHub when a release is created by hand. Pushing code never publishes.

1. Bump the version and push:

```bash
cd packages/sandprint
npm version patch --no-git-tag-version   # or minor, major
cd ../..
git commit -am "Release v0.0.2"
git push
```

2. On GitHub: Releases, Draft a new release, create tag `v0.0.2` (must match the version in `packages/sandprint/package.json`), write notes, Publish release.

3. The Release workflow tests, builds and publishes to npm with provenance. A tag with a dash, like `v0.1.0-beta.1`, publishes under the `next` tag instead of `latest`.

Every push and pull request runs the CI workflow: typecheck, tests, build and a package check on Node 22, 24 and 26.

When a pull request conflicts with `main`, the Conflicts workflow turns it into a draft, adds the `has conflicts` label and leaves a comment, so it cannot be merged. Once the conflicts are fixed and pushed, it removes the label and marks the pull request ready again. It also checks every open pull request each time `main` changes.

## License

MIT
