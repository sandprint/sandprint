# Real app tests

The schema harness checks what `init` writes. These tests check what `erase` and `export` do on a real database, with the app's own schema.

For each app:

1. Start Postgres and create the app's tables with its own migrations, then Sandprint's tables with `npx sandprint migrate | psql $POSTGRES_URL`.
2. Load `seeds/<app>.sql`: two users, Alice and Bob, with related data in most tables.
3. Run `sandprint init`, settle the `decide` rules the way the app's owner would, and keep the config next to the app.
4. Run the check:

   ```sh
   POSTGRES_URL=postgres://... \
   USERS=<alice id>,alice@example.com,<bob id>,bob@example.com \
   SETUP=sp-setup.ts \
   npx tsx harness/real-apps/check-erase.mts
   ```

   `SETUP` is optional. It can export `before()` and `after()`, for example to open and close the database client. `KEPT` lists tables where Alice may stay on purpose, like audit logs.

The check takes a snapshot, runs `preview`, exports Bob, erases Alice, then fails if:

- any row still holds Alice's id or email, outside `KEPT` tables
- any row that held Bob's id or email changed or vanished
- the receipt is not verified, or its signature does not match

A failure is not always a Sandprint bug. It can also mean the rule needs a different action, or that the app stores Alice somewhere Sandprint cannot link yet. Read each one.

## Apps

| App | ORM | Tables from | Notes |
|---|---|---|---|
| vercel/ai-chatbot | Drizzle | `pnpm db:migrate` | All rules set to delete |
| brocoders/nestjs-boilerplate | TypeORM | `npm run migration:run`, `npm run seed:run:relational` | Uses the built `dist/database/data-source.js` |
| documenso/documenso | Prisma | the SQL files in `packages/prisma/migrations` | Client made with Prisma 7 and `@prisma/adapter-pg`. `Organisation` needs a `resolve()` that gives each organisation to another admin, deletes it when Alice is alone, and stops when only non-admins are left |

Known results that are not Sandprint bugs: in documenso, Bob's row as a recipient of Alice's own contract goes away with her contract. Alice as a recipient of Bob's contract needs a rule that matches her email, `link("Recipient", "email")` with `from: "email"`, which anonymizes her name and email there.
