import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { generateSigningKeys, verifyReceipt } from "../core/receipt.js";
import { analysisJson, runInit, summary } from "../init/run.js";
import type { Receipt } from "../core/types.js";

const HELP = `sandprint <command>

Commands
  keygen                          Create an Ed25519 key pair for signing receipts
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
  replay --since <date>           Re-erase users after a backup restore (coming in v0.1)
`;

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
      config: { type: "string" },
      print: { type: "boolean" },
      json: { type: "boolean" },
      force: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  const [command, arg] = positionals;

  if (!command || values.help) {
    console.log(HELP);
    return 0;
  }

  switch (command) {
    case "keygen": {
      const { privateKey, publicKey } = generateSigningKeys();
      console.log("Add the private key to your environment as SANDPRINT_PRIVATE_KEY. Keep the public key to verify receipts.\n");
      console.log(privateKey);
      console.log(publicKey);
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
      if (result.issues.length === 0) {
        console.log("No issues. Every table linked to users and every personal data column has a rule.");
        return 0;
      }
      console.log(formatIssues(result, cwd));
      if (process.env.GITHUB_ACTIONS === "true") console.log(formatIssues(result, cwd, true));
      console.log(`\n${result.issues.length} ${result.issues.length === 1 ? "issue" : "issues"} found.`);
      return 1;
    }
    case "replay": {
      console.error(`"sandprint ${command}" is not ready yet. It ships in v0.1.`);
      return 1;
    }
    default: {
      console.error(`Unknown command "${command}".\n\n${HELP}`);
      return 1;
    }
  }
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  },
);
