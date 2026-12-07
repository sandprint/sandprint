import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { generateSigningKeys, verifyReceipt } from "../core/receipt.js";
import type { Receipt } from "../core/types.js";

const HELP = `sandprint <command>

Commands
  keygen                          Create an Ed25519 key pair for signing receipts
  verify <receipt.json> --key <public.pem>
                                  Check a receipt's signature
  init                            Generate sandprint.config.ts from your schema (coming in v0.1)
  check                           Fail CI when personal data has no rule (coming in v0.1)
  replay --since <date>           Re-erase users after a backup restore (coming in v0.1)
`;

function main(): number {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { key: { type: "string" }, since: { type: "string" }, help: { type: "boolean", short: "h" } },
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
    case "init":
    case "check":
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

process.exitCode = main();
