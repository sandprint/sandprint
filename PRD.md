# Sandprint PRD

| | |
|---|---|
| Product | Sandprint |
| Version | v0.1 |
| Owner | Belayneh Getachew |
| Status | Draft, open questions decided |
| Date | 2026-12-07 |

---

## 1. Summary

Sandprint is an open-source TypeScript library that removes a user's data from an app: every database table, every connected service, with a signed receipt as proof. The same setup also exports a user's data.

Every user leaves a sandprint in your app. Sandprint makes sure it washes away.

## 2. Problem

When a user asks to delete their account, their data is spread across:

- many database tables (sessions, posts, comments, files, invoices, memberships)
- file storage (S3, R2)
- payment providers (Stripe)
- analytics (PostHog, Segment, Mixpanel)
- email and support tools (Resend, Intercom)

Today developers handle this by hand. The common results:

- One row in `users` is deleted and the rest is left behind.
- `ON DELETE CASCADE` removes shared data that belonged to other users.
- Files stay in storage with no owner.
- Analytics tools recreate the user from new events.
- Nobody can prove what was deleted.

Even better-auth, the leading TypeScript auth library, shipped deletion bugs in 2026 (advisory GHSA-2vg6-77g8-24mp: sessions survived deletion for up to 7 days).

### Why now

- GDPR: 1 month. CCPA: 45 days. 19 US states with privacy laws in force, 24 enacted.
- India DPDP Act: user rights apply from 13 May 2027.
- Apple App Store and Google Play require in-app account deletion.
- Deletion requests are 87% of all privacy requests and up 567% since 2021 (DataGrail).
- A manual request costs about $1,400 (Gartner).

### Gap

- Enterprise tools (Transcend, DataGrail, OneTrust) cost $40k to $140k a year and target legal teams.
- Cheap tools (Termly, iubenda) only collect the request. A person still deletes by hand.
- Ethyca Fides, the main open-source option, was archived in August 2026.
- TypeScript attempts (dsr-kit, forget-user) have under 25 downloads a week, no Drizzle support and few connectors.

## 3. Goals

1. A developer can erase a user across their database and 4 services with one call.
2. Setup takes under 30 minutes for a typical SaaS app, using a generated config.
3. Erasure never leaves the database half deleted.
4. Every erasure produces a signed, verifiable receipt with no personal data in it.
5. CI fails when new personal data is added without a rule.

## 4. Non-goals (v0.1)

- Legal advice or deciding retention periods for the developer.
- A request intake form or user-facing privacy portal.
- Consent and cookie management.
- Scanning databases Sandprint is not configured for (data discovery across a company).
- Deleting data from backups directly. (Handled by `replay` after restore.)
- Hosted cloud product. (Planned after v0.1.)
- Languages other than TypeScript.

## 5. Users

| Persona | Need | Trigger |
|---|---|---|
| Indie or small SaaS developer | Ship account deletion that actually works | First deletion request, App Store review |
| Mobile app developer with a TS backend | Pass Apple and Google deletion rules | App rejected or new submission |
| B2B SaaS engineer | Prove deletion to enterprise customers and auditors | Security questionnaire, SOC 2, enterprise deal |
| better-auth user | Deletion that covers the whole app, not only auth tables | Enabling `deleteUser` |

## 6. User stories

1. As a developer, I run one command and get a config that already maps most of my tables.
2. As a developer, I see what will be deleted before anything is changed.
3. As a developer, I erase a user with one call and get a receipt.
4. As a developer, I keep invoices for tax law but remove extra personal fields from them.
5. As a developer, shared things (a workspace with other members) are handed over, not deleted.
6. As a developer, comments in shared threads become "Deleted user" instead of breaking threads.
7. As a developer, I export a user's data as a zip when they ask for a copy.
8. As a developer, I check the status of slow services like Stripe.
9. As a developer, my CI fails if someone adds a table with user data and no rule.
10. As a developer, after restoring a backup I re-erase everyone erased since that backup.
11. As a better-auth user, deleting an account through better-auth runs the full erase.
12. As a developer, I write my own connector for a service Sandprint does not support.

## 7. Functional requirements

### 7.1 CLI: `init`

- Reads the Drizzle or Prisma schema.
- Finds tables linked to the users table, directly or through other tables.
- Writes `sandprint.config.ts` with default actions:
  - owned only by the user: `delete`
  - shared with other users: `anonymize`
  - names like invoice, payment, order, transaction: `keep`, marked `confirm`
  - unclear: `decide`
- Flags columns that look like personal data: email, phone, name, address, ip, birth, national id.
- Never changes the database.

### 7.2 Config

- `defineSandprint()` with full TypeScript types tied to the schema. Wrong table or column names are compile errors.
- Per table: `link` (direct column) or `path` (chain of columns), `action`, and options:
  - `anonymize`: `fields` map of column to replacement value
  - `keep`: `reason` (required), `strip` (columns to blank)
  - `transferOrDelete`: `transferTo` function choosing the new owner, default oldest admin member. No other members: delete. Members but no admin: fail with `needs_decision`.
  - `delete` with `storage`: storage connector and key function for files
- `services`: list of service connectors with how to find the user in each (ID, email or function).
- `receipts.signingKey`: Ed25519 private key.

### 7.3 `preview(userId)`

- Returns the plan: each table with row count and action, each service with planned call.
- Read only.
- Fails with a clear error if the config does not match the schema.

### 7.4 `erase(userId, options?)`

Order:

1. Build plan (same as preview).
2. Load the user's service identifiers (Stripe customer ID, etc.) before the user row is removed.
3. Database phase, one transaction:
   - process tables in dependency order, leaves first
   - apply `anonymize`, `keep` + `strip`, `transferOrDelete`, `delete`
   - delete the user row last
   - write a job record and add the user ID to the erased list
4. Commit. On any error, roll back fully and return the error. No service calls happen.
5. Service phase, after commit:
   - one job per service and per storage target, stored in `sandprint_jobs`
   - run by Sandprint by default, or by the app's own queue when the `queue` option is set
   - retries with backoff, resumable after crash
   - each job state: `pending`, `requested`, `accepted`, `confirmed`, `failed`, `manual`
6. Verify: re-query every declared table for the user ID and email. Counts must be zero except `keep` rows.
7. Write and sign the receipt.

Options:

- `dryRun: true` behaves like preview.
- `reason`: free text stored on the receipt (for example "user request", "GDPR Art. 17").

Rules:

- Idempotent: calling `erase` twice for the same user is safe and returns the existing receipt.
- Never uses database cascades.
- Batches large deletes (default 1,000 rows per statement) inside the transaction.

### 7.5 `export(userId)`

- Same config as erase.
- Returns a zip: one JSON file per table and per service, plus `manifest.json` listing sources and timestamps.
- `keep` tables are included in full.
- Services without an export API: data is collected from their read APIs where possible, otherwise listed in the manifest as not available.

### 7.6 `status(receiptId)`

- Returns per-service job state and timestamps.
- Receipt is re-signed when the final state changes.

### 7.7 Receipts

- Contents: receipt ID, hashed user ID, timestamps, per-table counts and actions, per-service state, `keep` reasons, library version, config hash, signature.
- No personal data. User ID is stored as a salted hash.
- Signed with Ed25519. `sandprint verify <receipt>` checks the signature with the public key.
- Stored in the developer's own database (`sandprint_receipts`). Sandprint runs no server in v0.1.

### 7.8 CLI: `check`

Exit code 1 when:

- a table links to users with no rule
- a personal-data-like column is not covered by a rule
- a rule points to a missing table or column

Output lists each issue with file and line. Designed for CI.

### 7.9 CLI: `replay`

- Reads the erased list (hashed IDs with timestamps).
- Takes `--since <date>` (backup date).
- Re-runs the database phase for those users. Service phase skipped unless `--services`.

### 7.10 Suppression

- Analytics connectors also call the service's suppress or opt-out API so the user is not recreated.

### 7.11 better-auth plugin

- `sandprintPlugin(sandprint)`.
- Hooks into `deleteUser`: runs `erase` in `beforeDelete`, so better-auth tables and app tables go together. better-auth tables are mapped automatically.
- Adds endpoints:
  - `POST /sandprint/export`: signed-in user downloads their data
  - `GET /sandprint/status/:id`: user sees deletion progress
- Adds its own tables through better-auth's plugin schema.

### 7.12 Connector interface

```ts
defineConnector({
  name: string,
  identify(user): string | null,          // ID used in the service
  erase(id, ctx): Promise<JobResult>,     // returns state
  status?(jobRef, ctx): Promise<JobResult>,
  export?(id, ctx): Promise<unknown>,
  suppress?(id, ctx): Promise<void>,
})
```

`ctx` gives `fetch`, logger, retry helper and job reference storage.

Services with no API use a `manual()` connector: creates a task on the receipt with instructions.

## 8. Supported in v0.1

| Area | Supported |
|---|---|
| Databases | Drizzle (Postgres, MySQL, SQLite), Prisma (Postgres, MySQL, SQLite) |
| Storage | AWS S3, Cloudflare R2 (S3 API), including versioned buckets |
| Payments | Stripe (customer delete + redaction jobs where enabled) |
| Analytics | PostHog (person + events + suppression) |
| Email | Resend (contacts) |
| Auth | better-auth plugin |
| Runtime | Node.js 20+, Bun |

Planned v0.2: Kysely, Segment, Mixpanel, Amplitude, Intercom, SendGrid, Algolia, free-text scan in text and JSON columns.

## 9. Non-functional requirements

| Area | Requirement |
|---|---|
| Safety | No partial database state. Full rollback on error. Dry run available everywhere. |
| Correctness | Verify step after every erase. Integration tests against real Postgres, MySQL, SQLite. |
| Idempotency | All operations safe to repeat. |
| Privacy | Sandprint stores no personal data. Hashed IDs only in its own tables. |
| Security | Signing key from env, never logged. Service API keys never written to receipts or logs. |
| Performance | Erase a user with 100k rows across 20 tables in under 30 seconds on Postgres. |
| Dependencies | Core has zero runtime dependencies besides the chosen adapter. Service SDKs are optional peer dependencies. |
| DX | Typed config, clear errors with the table and column named, docs with copy-paste examples. |
| Compatibility | ESM and CJS builds. Works on Vercel and Cloudflare Workers for erase calls. |

## 10. Sandprint's own tables

| Table | Columns |
|---|---|
| `sandprint_jobs` | id, receipt_id, target, state, attempts, last_error, external_ref, updated_at |
| `sandprint_receipts` | id, user_hash, created_at, reason, payload (JSON), signature |
| `sandprint_erased` | user_hash, erased_at |

Created by migration generated with `npx sandprint migrate`, or by the better-auth plugin schema.

## 11. Architecture

pnpm monorepo:

```
packages/
  core/          plan, graph ordering, erase/export engine, receipts, jobs
  drizzle/       Drizzle adapter and schema reader
  prisma/        Prisma adapter and schema reader
  connectors/    stripe, s3, posthog, resend, manual
  better-auth/   plugin
  cli/           init, check, replay, verify, migrate
examples/
  next-drizzle/  demo app used for the 1-minute demo
docs/
```

Tech: TypeScript, tsup, Vitest, Docker for test databases, Ed25519 via Node `crypto`.

## 12. Success metrics

| Metric | 3 months after v0.1 |
|---|---|
| GitHub stars | 500 |
| npm weekly downloads | 500 |
| Production users who confirm use | 10 |
| External contributors | 5 |
| Connectors | 10 |
| Time to first erase (new user, measured in tests with 5 developers) | under 30 minutes |

## 13. Milestones

| Week | Deliverable |
|---|---|
| 1 | Repo, README, monorepo setup, 10 developer interviews |
| 2 | Core engine: graph, preview, erase, verify, receipts. Drizzle adapter on Postgres |
| 3 | S3, Stripe, PostHog, Resend connectors. Jobs and retries. Export |
| 4 | Prisma adapter, CLI (init, check, replay, verify), better-auth plugin |
| 4 | v0.1 on npm, Show HN, better-auth Discord, NLnet application (deadline 3 Jan 2027) |
| 5 to 8 | v0.2 connectors, feedback fixes, FLOSS/fund application |
| 12 | YC Summer 2027 application with traction |

## 14. Business model (after v0.1)

- Library: free, MIT license.
- Sandprint Cloud: request inbox with legal deadlines per country, receipt storage, auditor reports, alerts on failed jobs. Target price $49 to $299 a month.
- Enterprise: SSO, long receipt retention, custom connectors.

## 15. Risks

| Risk | Mitigation |
|---|---|
| Deleting the wrong data | Dry run by default in `init` docs, transactions, verify step, extensive tests |
| better-auth ships its own deletion plugin | Move first, offer the plugin to better-auth, cover far more than auth tables |
| c15t team extends `dsar` into erasure | Ship faster, focus on database depth and connectors |
| Service APIs change | Connector tests in CI against sandbox accounts, versioned connectors |
| Low willingness to pay among indie devs | Target B2B SaaS teams needing proof for audits with the cloud product |
| Conflict with employer | Built on personal accounts and time, no ChromaWay or Atbash code or information |

## 16. Decisions

| # | Question | Decision |
|---|---|---|
| 1 | Who runs the service jobs (Stripe, PostHog, S3) after the database phase? | Sandprint runs them itself by default, using its `sandprint_jobs` table. A `queue` option lets apps hand jobs to their own queue (BullMQ, Inngest, Trigger.dev). |
| 2 | `transferOrDelete` when no admin can take over | Transfer to another admin if one exists. Delete if the user was the only member. If other members exist but none is an admin, stop and return a `needs_decision` error naming the record. Never delete other people's data silently. |
| 3 | Where receipts are stored | In the developer's own app database (`sandprint_receipts`) in v0.1. Sandprint runs no server. External copies come with Sandprint Cloud. |
| 4 | Free-text scanning for personal data in text and JSON columns | v0.2. |
| 5 | License | MIT. |
