# Changelog

All notable changes to Sandprint are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

Sandprint is still in 0.0.x. Any release can have breaking changes until 0.1.0. See [Versioning](CONTRIBUTING.md#versioning).

## [Unreleased]

### Changed

- The README shows a short recording of `npx sandprint try`.

## [0.0.14] - 2026-12-28

### Added

- `npx sandprint try` shows Sandprint on a sample app, with nothing to set up. It starts an in-memory Postgres, deletes one user the usual way with `ON DELETE CASCADE`, lists what that broke and where the user is still left, then erases her with Sandprint and scans the whole database. The first run downloads PGlite and Drizzle through `npx`.

### Changed

- The preview text says "1 row", and shows the note about rules that overlap once.
- The demo uses sandprint 0.0.13, and PGlite is updated to 0.6.4.
- README, SECURITY.md, CODE_OF_CONDUCT.md and the npm package no longer name a person. Contact goes through GitHub issues and GitHub's private reporting.

## [0.0.13] - 2026-12-17

### Added

- `scan(userId, { values })` and `npx sandprint scan <user id>`: search every text, JSON and UUID column in the database for the user's id and `user.show` values, like the email, and list the table, column and row count of each match. Use it after erasing a test user to find copies your rules missed. It returns labels and counts, never the values. Works on Postgres, MySQL and SQLite with all three adapters.
- Erase locks the user row first (`SELECT ... FOR UPDATE`) on Postgres and MySQL. App writes that lock the same user, like an insert with a foreign key to the user, wait until the erase is done. Before, they could land in the middle and fail the erase, or stay behind after it. Custom adapters can add `lock(link, userId)`.
- `beforeCommit({ db, userId, receipt, replay })` in the config runs inside the erase transaction, after the check. The app can write its own audit record there, and if the hook throws, the whole erase rolls back.
- `isolation: "serializable"` in the config runs the erase in a serializable transaction on Postgres and MySQL.
- CI runs the lock tests against a real Postgres.
- A test on a made-up hard schema: a users table that points at itself, several `*_by_id` columns, an audit table with `actor_id`, `entity_type` and `entity_id` and a JSON payload, and events linked by a `session_id` with no foreign key. It runs `init`, erases a user with `scan`, then checks that nothing of the user is left anywhere.
- Preview shows a total per database table when several rules touch it (`totals`, and a line like `tickets: up to 3 rows in 3 rules`), since rules on one table can overlap and erase may report fewer. Previews and receipt lines also name the database table and column (`dbTable`, `column`), and receipt lines name the `rule`. `table` stays as before.
- The preview text hides rules that match no rows, with one line counting them. `preview --all` lists them. The JSON and the signed receipt still have every rule.
- `erase --out <file>` saves the receipt to a file and prints a short summary per table instead.
- Typos in names get a hint. Prisma model and field names are checked when the config is defined. TypeORM entity and column names are checked at first use. `check` suggests the closest table or column. Each error says `Did you mean "..."?`.
- One rule can list several columns: `link: [tickets.openedById, tickets.closedById]`. Each column runs as its own step, shown in previews and receipts as `tickets:opened_by_id`, and `after` on other rules waits for all of them. `check` counts the rule for each column.
- `action: "unlink"` keeps the rows and clears only the link to the user. It says what it does, unlike `keep` without `keepLink`, which does the same. A reason is optional. `init` now writes `unlink` for the extra user columns.
- `keygen` also prints a random salt, and `keygen --env` prints `SANDPRINT_PRIVATE_KEY`, `SANDPRINT_PUBLIC_KEY` and `SANDPRINT_SALT` lines for a `.env` file.
- `check` warns about link columns with no index, since each erase then reads the whole table while holding locks. Warnings are printed but do not fail `check`. Drizzle, Prisma and TypeORM indexes are read from the schema.
- `check` warns when `receipts.salt` is short or looks like a placeholder, and says to never change it, since a new salt stops `erased` and `replay` from matching earlier erasures. Like the index warning, it does not fail `check`, so CI can run with a dummy salt.
- Receipts say what was checked: `verification: { scope: "rules" }`. With `erase(id, { confirm, scan: true })` or `erase --scan`, erase also searches every text, JSON and UUID column inside the transaction, before the commit. It rolls back and names the table and column if the user's id or `user.show` values are left anywhere, except where `check.ignore` or a `keepLink` rule allows it. The receipt then says `scope: "database"`, and the scope is signed.
- `where` on a rule, for example `where: { entityType: "user" }`, limits it to rows with those column values. Use it for columns that hold different kinds of ids depending on another column, so user 42 and organization 42 are not mixed up. `null` matches empty values. It applies to the rule's own table, works with Drizzle, Prisma and TypeORM, and is part of the token. Custom adapters can add `filter(link, where)`.
- `erase(id, { confirm, strict: true })` and `erase --strict` stop with `ConfirmationError` code `"changed"` when rows were added or removed since the preview. The token now holds the row count of each rule.

### Changed

- README, docs and SECURITY.md name the maintainer and a contact email, and say what Sandprint does not cover: copies in JSON or free text, columns with no link, logs and backups.
- `init` makes a rule for every column that can hold the user's id, not one per table. A table with `created_by_id`, `updated_by_id` and `deleted_by_id` gets three rules, named like `documents.updatedById`, and the users table gets rules for its own columns like `invited_by_id`. Columns named like `*_by_id`, `*_by` with a past-tense verb, or `actor_id` count, with or without a foreign key.
- `init` no longer keeps the link to the user in audit tables. They keep the rows and clear the user reference. When that column cannot be empty, the rule says `decide`. Only names like `audit`, `log`, `trail` and `history` count as audit tables now, so tables like `learning_activities` or `events` are treated as normal data.
- `init` marks a kept rule `decide` when its link column cannot be empty, since clearing it would fail.
- `init` finds column pairs like `entity_type` and `entity_id`, where the id can belong to different kinds of rows. It writes a `decide` rule with a `where` to fill in.
- `init` follows a column named after a table that is already linked to the user, like `session_id`, even with no foreign key, and suggests a `path()` rule. The rule says the link was guessed. Prisma schemas are skipped here, since Prisma paths need a relation.
- `init` with TypeORM: when the data source loads no entities, the error shows the entity patterns it tried, says when they only match built `.js` files, and points to the data source in your `typeorm` script. When the built data source is the right one, the warning says so instead of telling you to change it.
- The config and schema loader reads `paths` from your tsconfig, so `sandprint.config.ts` can import through aliases like `@modules/...`.
- `check` compares rules column by column, using the same analysis as `init`. A table with a rule for `created_by_id` but not `updated_by_id` now fails and names the missing column. `check.ignore` accepts `"table.column"` for one column. Configs that passed before can now report missing columns.

### Fixed

- A rule with a `path()` through a table now runs before the rule that deletes or unlinks rows in that table, without `after`. Before, the path rule could run second and find nothing. An explicit `after` still wins. Custom adapters can add `route(link)` to take part.
- TypeORM: soft-deleted rows (entities with `@DeleteDateColumn`) are now counted, read and checked. Before, preview and receipts counted only active rows, and `transferOrDelete` and storage rules left soft-deleted rows and their files behind. A user who is soft-deleted can now be erased too.

## [0.0.12] - 2026-12-17

### Added

- CLI: `npx sandprint --version` (or `-v`) prints the version.

### Changed

- CLI: `preview`, `erase` and `status` show their usage when the id is missing, before looking for your config.
- CLI: an unknown command prints one line, with the closest command when it looks like a typo, instead of the whole help.

## [0.0.11] - 2026-12-17

### Added

- `preview` shows who the user is (`user.show`), plain names for each kind of data (`label`), why rows are kept, which fields are cleared, how many files go, and rows that block the erase. It returns a token that confirms the erase for 15 minutes. No token is given while anything is blocked.
- `ConfirmationError` with the codes `missing`, `invalid`, `user`, `expired` and `rules`. Nothing changes when the token is refused.
- `erase(userId, { confirm: "skip" })` for jobs that can't use a preview. The signed receipt then has `skippedPreview: true`. Rows that need a decision still stop it. The better-auth plugin and the CLI refuse `skip`.
- better-auth: `GET /api/auth/sandprint/preview` shows the signed-in user what will happen to their data, in plain words, with the token.
- CLI: `npx sandprint preview <user id>` and `npx sandprint erase <user id>`. `erase` shows the preview and asks you to type the user id, or takes `--confirm <token>` when there is no terminal.
- Receipts record `previewedAt`, when the confirmed preview was made.
- `concurrency` in the config: how many outside services and file stores an erase calls at the same time. Default 4. Set it to 1 to call them one after another.
- Tests for the CLI `preview` and `erase` commands.
- Issue and pull request templates, a Code of Conduct and this changelog.
- Biome for linting and formatting, test coverage and an OpenSSF Scorecard check in CI.

### Changed

- **Breaking:** `erase(userId, { confirm })` needs the token from `preview`. If the token is missing, for another user or older than 15 minutes, `erase` throws `ConfirmationError` and changes nothing. The same happens when your rules changed since the preview: actions, links, order, keys, the user rule, storage or services. `replay` needs no token.
- **Breaking:** better-auth: `POST /delete-user` and `POST /admin/remove-user` need the token in the `x-sandprint-confirm` header. Without it the request fails with 403, and no deletion email is sent. The email link and the anonymous plugin work as before.
- Calling `erase` again for a user who is already erased returns the first receipt, even after the token expired.
- `preview` counts rows first and only reads rows for `transferOrDelete` and storage tables when the user has some. Tables are checked in parallel.
- The demo shows the preview on its own page before asking for the password.
- `transferOrDelete` calls `resolve()` for every row first, the same way `preview` does, and only then changes rows. It deletes the rows in one query and moves them with one query per new owner, 500 rows at a time. Before, it made one query per row.
- Outside services and file stores are called 4 at a time instead of one after another. The receipt still lists them in config order.
- **Breaking for custom adapters:** `DbAdapter.byKey(link, row, key)` is now `byKeys(link, rows, key)` and matches many rows. The Drizzle, Prisma and TypeORM adapters are updated.
- The engine code is split into smaller files. Imports from `sandprint` do not change.

### Fixed

- CLI commands that load your config now exit after an error, instead of hanging.

## [0.0.10] - 2026-12-12

### Changed

- The README links to the docs site and the demo app.
- The npm description names Drizzle, Prisma, TypeORM and better-auth.

0.0.8 and 0.0.9 were tagged on GitHub but never reached npm. 0.0.10 replaces both.

## [0.0.7] - 2026-12-08

### Added

- better-auth plugin. Add `sandprint(instance)` to your better-auth plugins. When a user deletes their account, or an admin removes a user, Sandprint erases everything first and returns `sandprint.receiptId`.
- `POST /api/auth/sandprint/export` gives the signed-in user their data.
- `GET /api/auth/sandprint/status?id=` shows deletion progress, with no personal data.
- `npx auth migrate` and `npx auth generate` create Sandprint's tables.
- `sandprintClient()` from `sandprint/better-auth/client` for typed calls in the browser.

### Changed

- **Breaking:** `sandprint_erased` has a new `id` column. If you created the table before, add the column.
- **Breaking:** the Drizzle table exports are renamed to `sandprint_receipts`, `sandprint_jobs` and `sandprint_erased`. `export * from "sandprint/drizzle/pg"` keeps working.
- If a shared row needs a decision, a better-auth delete stops with a 409 and nothing changes.

### Fixed

- `drizzleAdapter` accepts a Drizzle database created with a schema.
- Clearer `replay` message when no erased user was restored.

## [0.0.6] - 2026-12-08

### Added

- Erase runs in one transaction, checks that nothing is left, and saves a signed receipt.
- Receipts and service jobs are saved in your database. Create the tables with `sandprint migrate`, or for Drizzle with `export * from "sandprint/drizzle/pg"`.
- New commands: `status`, `resume`, `erased` and `replay`.
- `from` erases rows the user points to, or rows that hold the user's email in other people's records.
- `user.clear` empties links on the user row before the erase.
- `transferOrDelete` decides per row and can stop with "needs decision".
- Storage connectors find file keys before the erase and delete the files after it.
- `init` reads TypeORM TypeScript entities directly, handles composite primary keys and required columns, and finds your database client file.

### Changed

- **Breaking:** many config and API changes. The package was not ready for use yet.
- Simpler README and a CONTRIBUTING guide.

## [0.0.5] - 2026-12-07

### Added

- Node 22 support. CI tests on Node 22, 24 and 26.
- `sandprint/package.json` can be imported.
- A release check that stops a release with a missing README, LICENSE or entry point.

### Fixed

- The npm page shows the README again. 0.0.1 and 0.0.3 were published without the README and LICENSE.
- CommonJS projects (`require`) get the right type files.

0.0.4 was skipped: its release check failed before anything was published.

## [0.0.3] - 2026-12-07

Test release.

## [0.0.2] - 2026-12-07

Test release.

## [0.0.1] - 2026-12-07

### Added

- First test release: core engine (`preview`, `erase`, `export`, signed receipts), Drizzle and Prisma adapters, and Stripe, S3, PostHog and Resend connectors. Not ready for production use.

[Unreleased]: https://github.com/sandprint/sandprint/compare/v0.0.14...HEAD
[0.0.14]: https://github.com/sandprint/sandprint/compare/v0.0.13...v0.0.14
[0.0.13]: https://github.com/sandprint/sandprint/compare/v0.0.12...v0.0.13
[0.0.12]: https://github.com/sandprint/sandprint/compare/v0.0.11...v0.0.12
[0.0.11]: https://github.com/sandprint/sandprint/compare/v0.0.10...v0.0.11
[0.0.10]: https://github.com/sandprint/sandprint/compare/v0.0.7...v0.0.10
[0.0.7]: https://github.com/sandprint/sandprint/compare/v0.0.6...v0.0.7
[0.0.6]: https://github.com/sandprint/sandprint/compare/v0.0.5...v0.0.6
[0.0.5]: https://github.com/sandprint/sandprint/compare/v0.0.3...v0.0.5
[0.0.3]: https://github.com/sandprint/sandprint/releases/tag/v0.0.3
[0.0.2]: https://github.com/sandprint/sandprint/releases/tag/v0.0.2
[0.0.1]: https://github.com/sandprint/sandprint/releases/tag/v0.0.1
