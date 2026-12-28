import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { closest } from "../core/closest.js";
import { generateSigningKeys, verifyReceipt } from "../core/receipt.js";
import { VERSION } from "../core/sandprint.js";
import { summarize } from "../core/summary.js";
import type { Receipt } from "../core/types.js";
import { analysisJson, runInit, summary } from "../init/run.js";

const HELP = `sandprint <command>

Commands
  try                             See Sandprint erase a user from a sample app, in memory. Needs nothing set up
  keygen [--env]                  Create an Ed25519 key pair for signing receipts, and a salt. --env prints .env lines
  verify <receipt.json> --key <public.pem>
                                  Check a receipt's signature
  init                            Generate sandprint.config.ts from your Drizzle, Prisma or TypeORM schema
    --orm <drizzle|prisma|typeorm>
                                  Default: detected
    --schema <path>               Drizzle schema file or folder (repeatable), or Prisma schema file or folder.
                                  Default: from drizzle.config, prisma.config or prisma/schema.prisma
    --data-source <path>          TypeORM DataSource file. Default: from your typeorm script or common paths
    --users <name>                Users table. Default: users or user
    --db <path>                   File that exports your db, Prisma client or DataSource, for the config import
    --db-export <name>            Name of that export. Default: db, prisma, or the DataSource export
    --out <path>                  Output file. Default: sandprint.config.ts
    --print                       Print the config instead of writing it
    --json                        Print the analysis as JSON instead of writing a config
    --force                       Replace an existing config
  check                           Fail when a table or personal data has no rule, or a rule points to nothing
    --config <path>               Default: sandprint.config.ts
    --orm, --schema, --data-source, --users
                                  Same as init. Default: found like init, users from your config
  migrate                         Print the SQL for Sandprint's tables (receipts, jobs, erased list)
    --dialect <postgres|mysql|sqlite>
                                  Default: postgres
    --prisma                      Print Prisma models instead, to paste into schema.prisma
  preview <user id> [--json]      Show what erase would do to this user's data, and the token that confirms it
    --all                         Also list rules that match no rows
  erase <user id>                 Erase a selected user's data. Shows the preview and asks you to type the user id
    --reason <text>               Saved in the receipt
    --confirm <token>             The token from "sandprint preview". Needed when there is no terminal to ask in
    --strict                      Stop if rows were added or removed since the preview
    --out <file>                  Save the receipt to this file and print a short summary
    --scan                        Before committing, search every text and JSON column for what is left. Use --value to add values
  scan <user id> [--json]         Search every text and JSON column for the user's id and user.show values
    --value <text>                Also search for this value, like an old email (repeatable)
  status <receipt id>             Show a receipt and the state of its service jobs
  resume                          Finish service jobs that are pending or failed
  erased [--since <date>]         Print the list of erased users (hashed ids) as JSON. Save it with your backups
  replay                          Erase again users who come back after a backup restore
    --from <erased.json>          The list saved by "sandprint erased". Default: the list in your database
    --since <date>                Only users erased on or after this date, usually the backup date
    --services                    Also call outside services again
  preview, erase, scan, status, resume, erased and replay load your config, so the signing key must be in the environment.
    --config <path>               Default: sandprint.config.ts

Options
  -v, --version                   Print the version
  -h, --help                      Print this help
`;

const COMMANDS = ["try", "keygen", "verify", "init", "check", "migrate", "preview", "erase", "scan", "status", "resume", "erased", "replay"];

const USAGE: Record<string, string> = { preview: "<user id>", erase: "<user id>", scan: "<user id>", status: "<receipt id>" };

async function main(): Promise<number> {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      key: { type: "string" },
      since: { type: "string" },
      orm: { type: "string" },
      schema: { type: "string", multiple: true },
      "data-source": { type: "string" },
      users: { type: "string" },
      db: { type: "string" },
      "db-export": { type: "string" },
      out: { type: "string" },
      dialect: { type: "string" },
      prisma: { type: "boolean" },
      from: { type: "string" },
      services: { type: "boolean" },
      config: { type: "string" },
      reason: { type: "string" },
      confirm: { type: "string" },
      value: { type: "string", multiple: true },
      strict: { type: "boolean" },
      env: { type: "boolean" },
      all: { type: "boolean" },
      scan: { type: "boolean" },
      print: { type: "boolean" },
      json: { type: "boolean" },
      force: { type: "boolean" },
      help: { type: "boolean", short: "h" },
      version: { type: "boolean", short: "v" },
    },
  });
  const [command, arg] = positionals;

  if (values.version) {
    console.log(VERSION);
    return 0;
  }

  if (!command || values.help) {
    console.log(HELP);
    return 0;
  }

  switch (command) {
    case "try": {
      const ready = await Promise.all([import("@electric-sql/pglite"), import("drizzle-orm/pglite")]).then(
        () => true,
        () => false,
      );
      if (ready) return (await import("../try/index.js")).runTry();
      if (process.env.SANDPRINT_TRY_CHILD) {
        console.error("Could not load the in-memory Postgres. Run: npm install @electric-sql/pglite drizzle-orm, then npx sandprint try");
        return 1;
      }
      console.log("Getting an in-memory Postgres (PGlite) for the sample app. This takes a moment the first time.\n");
      const { spawnSync } = await import("node:child_process");
      const npx = process.platform === "win32" ? "npx.cmd" : "npx";
      const result = spawnSync(npx, ["--yes", "-p", `sandprint@${VERSION}`, "-p", "@electric-sql/pglite@^0.6", "-p", "drizzle-orm@^0.45", "sandprint", "try"], {
        stdio: "inherit",
        env: { ...process.env, SANDPRINT_TRY_CHILD: "1" },
        shell: process.platform === "win32",
      });
      return result.status ?? 1;
    }
    case "keygen": {
      const { privateKey, publicKey } = generateSigningKeys();
      const salt = randomBytes(32).toString("base64url");
      if (values.env) {
        const line = (name: string, value: string) => `${name}="${value.trim().replace(/\n/g, "\\n")}"`;
        console.log(line("SANDPRINT_PRIVATE_KEY", privateKey));
        console.log(line("SANDPRINT_PUBLIC_KEY", publicKey));
        console.log(line("SANDPRINT_SALT", salt));
        return 0;
      }
      console.log("Add the private key to your environment as SANDPRINT_PRIVATE_KEY. Keep the public key to verify receipts.\n");
      console.log(privateKey);
      console.log(publicKey);
      console.log("Add this as SANDPRINT_SALT. Keep it the same forever: a new salt stops erased and replay from matching earlier erasures.\n");
      console.log(salt);
      return 0;
    }
    case "verify": {
      if (!arg || !values.key) {
        console.error("Usage: sandprint verify <receipt.json> --key <public.pem>");
        return 1;
      }
      const receipt = JSON.parse(readFileSync(arg, "utf8")) as Receipt;
      const ok = verifyReceipt(receipt, readFileSync(values.key, "utf8"));
      console.log(ok ? `Valid: receipt ${receipt.id} is signed and unchanged.` : `Invalid: receipt ${receipt.id} was changed or signed with another key.`);
      return ok ? 0 : 1;
    }
    case "init": {
      const result = await runInit({
        cwd: process.cwd(),
        orm: values.orm === "typeorm" || values.orm === "drizzle" || values.orm === "prisma" ? values.orm : undefined,
        schema: values.schema,
        dataSource: values["data-source"],
        users: values.users,
        db: values.db,
        dbExport: values["db-export"],
        out: values.out,
        force: values.force,
        print: values.print || values.json,
      });
      if (values.json) {
        console.log(JSON.stringify(analysisJson(result), null, 2));
        return 0;
      }
      if (values.print) console.log(result.config);
      console.error(summary(result));
      return 0;
    }
    case "check": {
      const { formatIssues, runCheck } = await import("../check/index.js");
      const cwd = process.cwd();
      const result = await runCheck({
        cwd,
        config: values.config,
        orm: values.orm === "typeorm" || values.orm === "drizzle" || values.orm === "prisma" ? values.orm : undefined,
        schema: values.schema,
        dataSource: values["data-source"],
        users: values.users,
      });
      for (const warning of result.warnings ?? []) console.log(`warning: ${warning.message}`);
      if ((result.warnings ?? []).length > 0) console.log("");
      if (result.issues.length === 0) {
        console.log("No issues. Every table linked to users and every personal data column has a rule.");
        return 0;
      }
      console.log(formatIssues(result, cwd));
      if (process.env.GITHUB_ACTIONS === "true") console.log(formatIssues(result, cwd, true));
      console.log(`\n${result.issues.length} ${result.issues.length === 1 ? "issue" : "issues"} found.`);
      return 1;
    }
    case "migrate": {
      const { migrationSql, prismaModels } = await import("../core/store.js");
      const dialect = values.dialect ?? "postgres";
      if (dialect !== "postgres" && dialect !== "mysql" && dialect !== "sqlite") {
        console.error("Usage: sandprint migrate --dialect <postgres|mysql|sqlite>");
        return 1;
      }
      console.log(values.prisma ? prismaModels(dialect === "postgres" ? "postgresql" : dialect) : migrationSql(dialect));
      return 0;
    }
    case "preview":
    case "erase":
    case "scan":
    case "status":
    case "resume":
    case "erased":
    case "replay": {
      const needs = USAGE[command];
      if (needs && !arg) {
        console.error(`Usage: sandprint ${command} ${needs}`);
        return 1;
      }
      if (command === "erase" && values.confirm === "skip") {
        console.error(`The CLI does not skip the preview. Run "sandprint preview ${arg} --json" and pass its token with --confirm. Nothing was changed.`);
        return 1;
      }
      const { findConfig, loadSandprint } = await import("../check/index.js");
      const cwd = process.cwd();
      const sandprint = await loadSandprint(cwd, findConfig(cwd, values.config));
      const db = sandprint.config.db;
      await db.connect?.();
      try {
        if (command === "preview") {
          const plan = await sandprint.preview(arg!);
          if (values.json) {
            console.log(JSON.stringify(plan, null, 2));
            return 0;
          }
          console.log(values.all ? summarize(plan, { all: true }) : plan.summary);
          console.log(plan.token ? `\nToken, valid until ${plan.expiresAt}:\n${plan.token}` : "\nNo token: resolve the blocked rows first.");
          return 0;
        }
        if (command === "erase") {
          let confirm = values.confirm ?? null;
          if (!confirm) {
            if (!process.stdin.isTTY) {
              console.error(`No terminal to confirm in. Run "sandprint preview ${arg} --json" and pass its token with --confirm. Nothing was changed.`);
              return 1;
            }
            const plan = await sandprint.preview(arg!);
            console.log(values.all ? summarize(plan, { all: true }) : plan.summary);
            if (!plan.token) {
              console.error("\nResolve the blocked rows first. Nothing was changed.");
              return 1;
            }
            const { createInterface } = await import("node:readline/promises");
            const prompt = createInterface({ input: process.stdin, output: process.stdout });
            const typed = await prompt.question(`\nType the user id to erase this user's data: `);
            prompt.close();
            if (typed.trim() !== arg) {
              console.error("The id does not match. Nothing was changed.");
              return 1;
            }
            confirm = plan.token;
          }
          const receipt = await sandprint.erase(arg!, {
            reason: values.reason,
            confirm,
            strict: values.strict,
            scan: values.scan ? { values: values.value } : undefined,
          });
          if (!values.out) {
            console.log(JSON.stringify(receipt, null, 2));
            return 0;
          }
          writeFileSync(values.out, `${JSON.stringify(receipt, null, 2)}\n`);
          const byTable = new Map<string, number>();
          for (const line of receipt.tables) byTable.set(line.dbTable ?? line.table, (byTable.get(line.dbTable ?? line.table) ?? 0) + line.rows);
          const changed = [...byTable].filter(([, rows]) => rows > 0);
          const width = Math.max(5, ...changed.map(([name]) => name.length));
          console.log(`Erased. Receipt ${receipt.id} saved to ${values.out}.\n`);
          for (const [name, rows] of changed) console.log(`  ${name.padEnd(width)}  ${String(rows).padStart(6)} ${rows === 1 ? "row" : "rows"}`);
          for (const service of receipt.services) console.log(`  ${service.name.padEnd(width)}  ${service.state}`);
          return 0;
        }
        if (command === "scan") {
          const result = await sandprint.scan(arg!, { values: values.value });
          if (values.json) {
            console.log(JSON.stringify(result, null, 2));
            return result.found.length > 0 ? 1 : 0;
          }
          console.log(`Searched ${result.searched.columns} text columns in ${result.searched.tables} tables for: ${result.values.join(", ") || "nothing"}.`);
          if (result.skipped.length > 0)
            console.log(`Skipped, shorter than 4 characters: ${result.skipped.join(", ")}. Pass a longer value with --value, like the email.`);
          if (result.found.length === 0) {
            console.log("Nothing found.");
            return 0;
          }
          const width = Math.max(...result.found.map((h) => `${h.table}.${h.column}`.length));
          console.log("\nFound:");
          for (const h of result.found)
            console.log(`  ${`${h.table}.${h.column}`.padEnd(width)}  ${h.value.padEnd(10)}  ${h.rows} ${h.rows === 1 ? "row" : "rows"}`);
          return 1;
        }
        if (command === "status") {
          console.log(JSON.stringify(await sandprint.status(arg!), null, 2));
          return 0;
        }
        if (command === "resume") {
          const done = await sandprint.resume();
          console.log(done.length === 0 ? "No open jobs." : done.map((s) => `${s.receipt.id}: ${s.done ? "done" : "still open"}`).join("\n"));
          return done.every((s) => s.done) ? 0 : 1;
        }
        if (command === "erased") {
          console.log(JSON.stringify(await sandprint.erased(values.since), null, 2));
          return 0;
        }
        const from = values.from ? (JSON.parse(readFileSync(values.from, "utf8")) as { userHash: string; erasedAt: string }[]) : undefined;
        const replayed = await sandprint.replay({ since: values.since, from, services: values.services });
        console.log(
          replayed.length === 0
            ? "None of the erased users are back in the database. Nothing to do."
            : `Erased ${replayed.length} restored ${replayed.length === 1 ? "user" : "users"} again.`,
        );
        return 0;
      } finally {
        await db.close?.();
      }
    }
    default: {
      const guess = closest(command, COMMANDS);
      console.error(`Unknown command "${command}".${guess ? ` Did you mean "${guess}"?` : ""} Run "npx sandprint --help" to see all commands.`);
      return 1;
    }
  }
}

main()
  .then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    },
  )
  .finally(() => {
    if (["preview", "erase", "scan", "status", "resume", "erased", "replay"].includes(process.argv[2] ?? "")) setTimeout(() => process.exit(), 100).unref();
  });
