# Changelog

All notable changes to Sandprint are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

Sandprint is still in 0.0.x. Any release can have breaking changes until 0.1.0. See [Versioning](CONTRIBUTING.md#versioning).

## [Unreleased]

### Added

- `preview()` returns a signed `token` that works for 15 minutes, plus `expiresAt`, the user's `show` columns, and a `blocked` list of rows that need a decision. No token is given while anything is blocked.
- `ConfirmationError` with the codes `missing`, `invalid`, `user`, `expired` and `rules`. Nothing changes when the token is refused.
- Receipts record `previewedAt`, the time of the preview the user confirmed.
- `label` on a rule and `user.show` in the config, to explain a preview in plain words.
- CLI: `sandprint preview <user id>` and `sandprint erase <user id>`. `erase` shows the preview and asks you to type the user id, or takes `--confirm <token>` when there is no terminal.
- better-auth: `GET /sandprint/preview` shows the signed-in user what will happen to their data, with a token. The typed client gets `authClient.sandprint.preview()`.
- Issue and pull request templates, a Code of Conduct and this changelog.
- Biome for linting and formatting, test coverage and an OpenSSF Scorecard check in CI.
- `preview` shows who the user is (`user.show`), plain names for each kind of data (`label`), why rows are kept, which fields are cleared, how many files go, and rows that block the erase. It returns a token that confirms the erase for 15 minutes.
- better-auth: `GET /api/auth/sandprint/preview` shows the signed-in user what will happen to their data, in plain words, with the token.
- CLI: `npx sandprint preview <user id>` and `npx sandprint erase <user id>`. `erase` shows the preview and asks you to type the user id, or takes `--confirm <token>` when there is no terminal.
- Receipts record `previewedAt`, when the confirmed preview was made.

### Changed

- **Breaking:** `erase(userId, { confirm })` needs the token from `preview`. If the token is missing, for another user, older than 15 minutes or made before your rules changed, `erase` throws `ConfirmationError` and changes nothing. A repeat call for an erased user still returns the first receipt. `replay` needs no token.
- **Breaking:** better-auth: `POST /delete-user` and `POST /admin/remove-user` need the token in the `x-sandprint-confirm` header. Email confirmation and the anonymous plugin work as before.
- The demo shows the preview on its own page before asking for the password.

### Fixed

- CLI commands that load your config now exit after an error, instead of hanging.

### Changed

- **Breaking:** `erase(userId, { confirm })` needs the token from `preview()`. A token stops working after 15 minutes, for another user, or when the rules change (actions, links, order, keys, the user rule, storage or services).
- **Breaking:** better-auth: deleting an account and admin `removeUser` need the token in the `x-sandprint-confirm` header. Without it the request fails with 403, and no deletion email is sent. The email link itself, and deletes by other plugins, erase without the header.
- Calling `erase` again for a user who is already erased returns the first receipt, even after the token expired.
- `preview` counts rows first and only reads rows for `transferOrDelete` and storage tables when the user has some. Tables are checked in parallel.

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

[Unreleased]: https://github.com/sandprint/sandprint/compare/v0.0.10...HEAD
[0.0.10]: https://github.com/sandprint/sandprint/compare/v0.0.7...v0.0.10
[0.0.7]: https://github.com/sandprint/sandprint/compare/v0.0.6...v0.0.7
[0.0.6]: https://github.com/sandprint/sandprint/compare/v0.0.5...v0.0.6
[0.0.5]: https://github.com/sandprint/sandprint/compare/v0.0.3...v0.0.5
[0.0.3]: https://github.com/sandprint/sandprint/releases/tag/v0.0.3
[0.0.2]: https://github.com/sandprint/sandprint/releases/tag/v0.0.2
[0.0.1]: https://github.com/sandprint/sandprint/releases/tag/v0.0.1
