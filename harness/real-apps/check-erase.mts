import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { generateSigningKeys, verifyReceipt } from "../../packages/sandprint/src/index.ts";
import { compare, snapshot } from "./db-snapshot.mjs";

const url = process.env.POSTGRES_URL!;
const [userA, emailA, userB, emailB] = process.env.USERS!.split(",");
const kept = (process.env.KEPT ?? "").split(",").filter(Boolean);
const keys = generateSigningKeys();
process.env.SANDPRINT_PRIVATE_KEY = keys.privateKey;
process.env.SANDPRINT_SALT = "harness";

const config = await import(pathToFileURL(resolve(process.env.CONFIG ?? "sandprint.config.ts")).href);
const sandprint = config.sandprint ?? config.default;
const setup = process.env.SETUP ? await import(pathToFileURL(resolve(process.env.SETUP)).href) : {};
await setup.before?.();

try {
  const before = snapshot(url, []);
  const beforeB = snapshot(url, [userB, emailB]);

  const plan = await sandprint.preview(userA);
  console.log(
    "preview:",
    plan.tables
      .filter((t) => t.rows > 0)
      .map((t) => `${t.table}=${t.rows}`)
      .join(" "),
  );
  const exported = await sandprint.export(userB);
  console.log(
    "export B:",
    Object.entries(exported.tables)
      .filter(([, r]) => r.length > 0)
      .map(([t, r]) => `${t}=${r.length}`)
      .join(" "),
  );

  const receipt = await sandprint.erase(userA, { reason: "harness", confirm: plan.token });
  console.log(
    "receipt:",
    receipt.tables
      .filter((t) => t.rows > 0)
      .map((t) => `${t.table}=${t.rows}`)
      .join(" "),
  );
  console.log("verified:", receipt.verified, "signature:", verifyReceipt(receipt, keys.publicKey));

  const result = compare({ before, afterA: snapshot(url, [userA, emailA]), afterB: snapshot(url, [userB, emailB]), beforeB, kept });
  console.log("removed:", JSON.stringify(result.removed));
  console.log(result.problems.length ? `PROBLEMS:\n${result.problems.join("\n")}` : "OK: user A is gone and user B is untouched");
  process.exitCode = result.problems.length ? 1 : 0;
} finally {
  await setup.after?.();
}
