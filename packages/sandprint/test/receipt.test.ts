import { describe, expect, it } from "vitest";
import { generateSigningKeys, hashUserId, signReceipt, verifyReceipt } from "../src/core/receipt.js";
import type { ReceiptPayload } from "../src/core/types.js";

const payload: ReceiptPayload = {
  id: "rcpt_1",
  userHash: hashUserId("user_1", "salt"),
  createdAt: "2026-12-07T00:00:00.000Z",
  tables: [{ table: "sessions", action: "delete", rows: 3 }],
  services: [{ name: "stripe", state: "confirmed" }],
  verified: true,
  version: "0.0.1",
};

describe("receipts", () => {
  const keys = generateSigningKeys();

  it("verifies a signed receipt", () => {
    expect(verifyReceipt(signReceipt(payload, keys.privateKey), keys.publicKey)).toBe(true);
  });

  it("fails when a receipt is changed", () => {
    const receipt = signReceipt(payload, keys.privateKey);
    expect(verifyReceipt({ ...receipt, tables: [{ table: "sessions", action: "delete", rows: 0 }] }, keys.publicKey)).toBe(false);
  });

  it("fails with another key", () => {
    expect(verifyReceipt(signReceipt(payload, keys.privateKey), generateSigningKeys().publicKey)).toBe(false);
  });

  it("never stores the raw user id", () => {
    const receipt = signReceipt(payload, keys.privateKey);
    expect(JSON.stringify(receipt)).not.toContain("user_1");
  });
});

describe("version", () => {
  it("matches package.json, so receipts show the real version", async () => {
    const { readFileSync } = await import("node:fs");
    const { VERSION } = await import("../src/index.js");
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
    expect(VERSION).toBe(pkg.version);
  });
});
