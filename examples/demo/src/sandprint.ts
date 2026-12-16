import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defineSandprint, generateSigningKeys, type StorageTarget } from "sandprint";
import { drizzleAdapter } from "sandprint/drizzle";
import { db } from "./db";
import * as t from "./schema";

export const UPLOADS = join(".data", "uploads");

function demoKeys(): { privateKey: string; publicKey: string; salt: string } {
  const file = join(".data", "keys.json");
  if (existsSync(file)) return JSON.parse(readFileSync(file, "utf8"));
  mkdirSync(".data", { recursive: true });
  const keys = { ...generateSigningKeys(), salt: crypto.randomUUID() };
  writeFileSync(file, JSON.stringify(keys, null, 2));
  return keys;
}

export const keys = demoKeys();

const uploads: StorageTarget = {
  name: "local uploads folder",
  keys: (rows) => rows.map((row) => String(row.path)),
  erase: async (paths) => {
    for (const path of paths) rmSync(join(UPLOADS, path), { force: true });
    return { state: "confirmed", note: `${paths.length} file(s) deleted` };
  },
};

export const sandprint = defineSandprint({
  db: drizzleAdapter(db),
  user: { link: t.user.id },
  tables: {
    session: { link: t.session.userId, action: "delete" },
    account: { link: t.account.userId, action: "delete" },
    notes: { link: t.notes.userId, action: "delete", label: "Private notes" },
    files: { link: t.files.ownerId, action: "delete", storage: uploads, label: "Files" },
    wallPosts: {
      label: "Wall posts",
      link: t.wallPosts.authorId,
      action: "anonymize",
      fields: { authorName: "Deleted user", text: "[deleted]" },
    },
    invoices: {
      label: "Invoices",
      link: t.invoices.userId,
      action: "keep",
      reason: "Tax law: invoices are kept for 7 years",
      strip: ["address", "phone"],
    },
  },
  receipts: { privateKey: keys.privateKey, salt: keys.salt },
});
