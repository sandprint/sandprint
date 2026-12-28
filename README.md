# Sandprint

Delete a user's data from your whole app with one call: every table, every file, every outside service. You get a signed receipt as proof.

```ts
const plan = await sandprint.preview(userId);
const receipt = await sandprint.erase(userId, { confirm: plan.token });
```

Works with **Drizzle**, **Prisma** and **TypeORM**, on Postgres, MySQL and SQLite.

[Docs](https://sandprint.github.io/docs/) | [Website](https://sandprint.github.io) | [npm](https://www.npmjs.com/package/sandprint) | [Changelog](CHANGELOG.md)

[![CI](https://github.com/sandprint/sandprint/actions/workflows/ci.yml/badge.svg)](https://github.com/sandprint/sandprint/actions/workflows/ci.yml) [![npm](https://img.shields.io/npm/v/sandprint)](https://www.npmjs.com/package/sandprint) [![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/sandprint/sandprint/badge)](https://scorecard.dev/viewer/?uri=github.com/sandprint/sandprint)

## See it in 10 seconds

```sh
npx sandprint try
```

It starts a sample app in memory and deletes one user, Lily, the usual way: `DELETE FROM users` with `ON DELETE CASCADE`.

```txt
× 3 invoices deleted. Tax law says to keep them.
× The "Design team" workspace is gone, with 3 tasks Omar and Ana work on.
× Lily is still in 6 columns, 9 rows:
   audit_logs.actor_id              id     2 rows
   audit_logs.entity_id             id     1 row
   audit_logs.payload               email  1 row
   notifications.actor_id           id     2 rows
   notifications.data               name   2 rows
   support_tickets.requester_email  email  1 row
```

Then it erases her again with Sandprint:

```txt
erase    done in 72 ms. Receipt rcpt_cd44ca74-d1dc-4ed0-aef7-bb4aa55e01c1, signed (valid), checked: whole database.
scan     nothing left. Searched 40 columns in 10 tables for her id, email and name.
✓ 3 invoices kept for tax, with her email and address removed.
✓ "Design team" now belongs to Omar. All 3 tasks are still there.
```

Nothing to set up, and your project is not touched.

## Why

Most apps delete one row in the `users` table and hope for the best. That leaves sessions that still work, files nobody can find, and the same person still in Stripe or your analytics. A careless `ON DELETE CASCADE` can also delete data that belongs to other users.

Privacy laws (GDPR, CCPA and others) and the Apple and Google app stores ask for real deletion. Sandprint does it the same way every time and proves it.

## What it does

When you call `erase(userId)`, Sandprint:

1. finds every row linked to the user, in all your tables
2. deletes, anonymizes or keeps each row, by your rules
3. does all of it in one database transaction, so nothing is half deleted
4. checks nothing was missed before saving anything
5. removes the user from outside services, like Stripe, S3, PostHog and Resend
6. returns a signed receipt with counts only, never personal data

The same setup also exports a user's data with `sandprint.export(userId)`.

To see it in a web app, run the [demo app](examples/demo): two accounts, one deleted, nothing to set up.

## Quick start

**1. Install**

```bash
npm install sandprint
```

Node.js 22 or newer. Sandprint uses the ORM you already have. For S3 or R2 file deletion, also install `@aws-sdk/client-s3`.

**2. Generate your config**

```bash
npx sandprint init
```

This reads your schema and writes `sandprint.config.ts` with a rule for every table linked to your users. Open it and settle anything marked `decide`. The file does not compile until you do.

**3. Create Sandprint's tables**

Sandprint saves receipts and service jobs in three small tables in your database. Pick one:

- **Drizzle:** add `export * from "sandprint/drizzle/pg";` to your schema, then run your usual drizzle-kit migration. For MySQL or SQLite, use `sandprint/drizzle/mysql` or `sandprint/drizzle/sqlite`.
- **Prisma:** run `npx sandprint migrate --prisma`, paste the models into `schema.prisma`, then migrate.
- **Anything else:** run the SQL from `npx sandprint migrate` (add `--dialect mysql` or `--dialect sqlite` if needed).

**4. Create signing keys**

```bash
npx sandprint keygen
```

Put the private key in `SANDPRINT_PRIVATE_KEY`, and any long random text in `SANDPRINT_SALT`. Keep the public key to check receipts later.

**5. Try it on a test user**

```ts
import { sandprint } from "./sandprint.config";

const plan = await sandprint.preview(testUserId);
console.log(plan.summary);

const receipt = await sandprint.erase(testUserId, { confirm: plan.token });
```

`preview` changes nothing. It shows what `erase` will do, and gives the token `erase` needs. The token is for this user only and works for 15 minutes.

## Rules

Each table gets one action:

| Action | What happens | Good for |
|---|---|---|
| `delete` | The rows are deleted | sessions, private posts, files |
| `anonymize` | The rows stay, personal fields are replaced | comments in a shared thread |
| `keep` | The rows stay for a legal reason, extra fields are cleared | invoices kept for tax |
| `transferOrDelete` | Each row goes to another person, or is deleted | workspaces the user owns |

A small config:

```ts
import { defineSandprint } from "sandprint";
import { drizzleAdapter, path } from "sandprint/drizzle";
import { s3, stripe } from "sandprint/connectors";
import { db } from "./db";
import * as t from "./schema";

export const sandprint = defineSandprint({
  db: drizzleAdapter(db),
  user: { link: t.users.id },

  tables: {
    sessions: { link: t.sessions.userId, action: "delete" },

    comments: {
      link: t.comments.authorId,
      action: "anonymize",
      fields: { body: "[deleted]", authorName: "Deleted user" },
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

    messages: { link: path(t.messages.chatId, t.chats.userId), action: "delete" },
    chats: { link: t.chats.userId, action: "delete", after: ["messages"] },

    avatars: { link: t.avatars.id, from: "avatarId", action: "delete" },
  },

  services: [stripe({ apiKey: process.env.STRIPE_SECRET_KEY!, customerId: (u) => u.stripeCustomerId as string })],

  receipts: {
    privateKey: process.env.SANDPRINT_PRIVATE_KEY!,
    salt: process.env.SANDPRINT_SALT!,
  },
});
```

What the options mean:

- **`link`** is the column that holds the user's id.
- **`path(...)`** is for rows linked through another table. Here, messages belong to chats, and chats belong to the user.
- **`after`** sets the order. Messages go before chats, while the chats still exist.
- **`from`** is for a row the user points to, like a profile photo in `users.avatarId`. Sandprint deletes it after the user row.
- **`keepLink: true`** keeps the user's id on rows that stay. By default it is cleared, so nothing points back to the person.
- **`user.clear`** lists columns on the user row that point to rows deleted before it, like `user: { link: t.users.id, clear: ["coverPhotoId"] }`. Sandprint empties them first, so the database does not block the erase.

`init` writes all of these for you. Review them, because you know your data better than any default.

### The user's email in other people's rows

Some apps store a person by email, not by id, like the recipient of a contract someone else sent. Match those rows on the user's email with `from`:

```ts
recipientsByEmail: {
  link: t.recipients.email,
  from: "email",
  action: "anonymize",
  fields: { email: "deleted-user@invalid", name: "Deleted user" },
},
```

`from` names a field of the user row. `init` lists the tables where this may be needed.

### Shared things, like workspaces

For `transferOrDelete`, write a `resolve()` function. It runs once for each row, inside the erase transaction, and gets your ORM's own transaction as `db`:

```ts
workspaces: {
  link: t.workspaces.ownerId,
  action: "transferOrDelete",
  resolve: async ({ row, userId, db }) => {
    const admin = await findOtherAdmin(db, row.id, userId); // your own query
    if (admin) return { transferTo: admin.id };
    return (await hasOtherMembers(db, row.id, userId)) ? "needs_decision" : "delete";
  },
},
```

Return `{ transferTo: id }` to hand the row over, `"delete"` to delete it, or `"needs_decision"` to stop the whole erase and change nothing.

## Prisma and TypeORM

The rules are the same. Only `link` looks different.

**Prisma:** model name and field. For rows linked through another table, join the relation fields with dots.

```ts
import { prismaAdapter, link } from "sandprint/prisma";

db: prismaAdapter(prisma),
user: { link: link("User", "id") },
tables: {
  Session: { link: link("Session", "userId"), action: "delete" },
  Message: { link: link("Message", "chat.userId"), action: "delete" },
},
```

**TypeORM:** entity and column or relation. In NestJS, pass the injected `DataSource`. `init` reads your TypeScript entities with your project's own TypeScript, like your build does. On TypeScript 7, build first and pass `--data-source` with the built file.

```ts
import { typeormAdapter, link, path } from "sandprint/typeorm";

db: typeormAdapter(dataSource),
user: { link: link("User", "id") },
tables: {
  sessions: { link: link("Session", "user"), action: "delete" },
  messages: { link: path(link("Message", "chat"), link("Chat", "user")), action: "delete" },
},
```

## Everyday use

```ts
await sandprint.preview(userId);                  // what would happen and a token, changes nothing
await sandprint.erase(userId, { confirm: token }); // erase and get a signed receipt
await sandprint.export(userId);                   // all of the user's data as JSON
await sandprint.status(receiptId);                // where each outside service stands
await sandprint.resume();                         // retry services that failed or were down
```

Calling `erase` twice for the same user is safe. The second call returns the first receipt, without needing a new token.

If a service like Stripe is down, the erase still finishes and its job is marked `failed`. Run `npx sandprint resume` later, for example once a day.

### With better-auth

Add the plugin to your auth config:

```ts
import { betterAuth } from "better-auth";
import { sandprint as sandprintPlugin } from "sandprint/better-auth";
import { sandprint } from "./sandprint.config";

export const auth = betterAuth({
  // ...
  user: { deleteUser: { enabled: true } },
  plugins: [sandprintPlugin(sandprint)],
});
```

Then create Sandprint's tables with better-auth's own tool, `npx auth migrate`, or `npx auth generate` for Drizzle and Prisma. If you use Drizzle, `export * from "sandprint/drizzle/pg"` in your schema works too.

What you get:

- `GET /api/auth/sandprint/preview` shows the signed-in user what will happen to their data, in plain words, with a token.
- When a user deletes their account, or an admin removes a user, Sandprint erases everything first. These requests need the token in the `x-sandprint-confirm` header. The response includes `sandprint.receiptId`.
- If a shared row needs a decision, the delete stops with a 409 error and nothing is changed.
- `POST /api/auth/sandprint/export` returns the signed-in user's data as a JSON file.
- `GET /api/auth/sandprint/status?id=<receipt id>` shows where each outside service stands. It works after the account is gone, and holds no personal data.

In the browser, add the client plugin:

```ts
import { createAuthClient } from "better-auth/client";
import { sandprintClient } from "sandprint/better-auth/client";

const authClient = createAuthClient({ plugins: [sandprintClient()] });

const { data: plan } = await authClient.sandprint.preview();
if (plan?.token) await authClient.deleteUser({ password, fetchOptions: { headers: { "x-sandprint-confirm": plan.token } } });

const { data } = await authClient.sandprint.export();
const status = await authClient.sandprint.status({ query: { id: receiptId } });
```

Your config still needs rules for better-auth's tables, like `session` and `account`. `npx sandprint init` writes them for you.

## Stay correct over time

The real risk is the new table someone adds months later. Add this to your CI:

```bash
npx sandprint check
```

It fails when a table linked to users has no rule, when personal data like an email or phone number would stay after erase, or when a rule points to a table that is gone. Each problem shows the file and line.

If something is fine as it is, say why in your config:

```ts
check: {
  ignore: {
    leads: "Marketing list, deleted by the CRM",
    "audit_logs.ipAddress": "Security log, kept 1 year",
  },
},
```

## Backups

Restoring an old backup brings deleted users back. Save Sandprint's list of erased users with each backup. It holds hashed ids only.

```bash
npx sandprint erased > erased.json
```

After a restore, erase them again:

```bash
npx sandprint replay --from erased.json --since <backup date>
```

## Outside services

| Service | Erase | Export |
|---|---|---|
| Stripe | yes | yes |
| S3 and Cloudflare R2 | yes | file list |
| PostHog | the person and their events | yes |
| Resend | contacts | yes |
| Anything else | `manual()` adds a task to the receipt | no |

Add your own with `defineConnector`:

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
});
```

Throw on errors. Sandprint retries and records the result.

## Commands

| Command | What it does |
|---|---|
| `npx sandprint init` | Write `sandprint.config.ts` from your schema |
| `npx sandprint check` | Fail CI when data has no rule |
| `npx sandprint migrate` | Print the SQL or Prisma models for Sandprint's tables |
| `npx sandprint keygen` | Create the keys that sign receipts |
| `npx sandprint verify <receipt.json> --key <public.pem>` | Check a receipt was not changed |
| `npx sandprint preview <user id>` | Show what erase would do, and its token |
| `npx sandprint erase <user id>` | Erase a selected user's data after you type the user id |
| `npx sandprint scan <user id>` | Find copies of the user's id or email in any text or JSON column |
| `npx sandprint status <receipt id>` | Show where each service stands |
| `npx sandprint resume` | Retry services that failed |
| `npx sandprint erased` | Print the list of erased users |
| `npx sandprint replay --from <file>` | Erase restored users again |

Run `npx sandprint --help` for every option.

## FAQ

**Does Sandprint send my data anywhere?**
No. It runs inside your app, against your own database. Its tables hold hashed ids and counts. A service job keeps the user's id in that service, like a Stripe customer id, only until the job succeeds.

**Is this legal advice?**
No. Sandprint is the tool. You decide what to keep and for how long.

**Why not just use `ON DELETE CASCADE`?**
A cascade cannot anonymize shared data, keep invoices, reach Stripe or S3, or prove what happened.

**What if something fails?**
The database part rolls back fully, so nothing changes. Outside services retry, and `resume` finishes them later.

**What does Sandprint not do yet?**
It erases what your rules point at. It does not clean copies inside JSON columns, free text, logs or backups. To find them, erase a test user on a copy of production, then run `npx sandprint scan <user id> --value <their email>`. It searches every text and JSON column and lists what is left. See [What Sandprint does not cover](https://sandprint.github.io/docs/how-it-works/#what-sandprint-does-not-cover).

## Docs

The full docs are at **[sandprint.github.io/docs](https://sandprint.github.io/docs/)**: setup for each ORM and better-auth, outside services, receipts, CI and backups, and the full config, API and CLI reference.

## Contributing

See [CONTRIBUTING.md](https://github.com/sandprint/sandprint/blob/main/CONTRIBUTING.md).

## Contact

Report bugs and ideas in [GitHub issues](https://github.com/sandprint/sandprint/issues). Report security problems privately, as described in [SECURITY.md](https://github.com/sandprint/sandprint/blob/main/SECURITY.md).

## License

MIT
