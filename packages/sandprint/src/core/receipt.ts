import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomUUID, sign, verify } from "node:crypto";
import type { Receipt, ReceiptPayload } from "./types.js";

export function hashUserId(userId: string, salt: string): string {
  return createHash("sha256").update(`${salt}:${userId}`).digest("hex");
}

export function newReceiptId(): string {
  return `rcpt_${randomUUID()}`;
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export function signReceipt(payload: ReceiptPayload, privateKeyPem: string): Receipt {
  const signature = sign(null, Buffer.from(canonical(payload)), createPrivateKey(privateKeyPem)).toString("base64");
  return { ...payload, signature };
}

export function verifyReceipt(receipt: Receipt, publicKeyPem: string): boolean {
  const { signature, ...payload } = receipt;
  return verify(null, Buffer.from(canonical(payload)), createPublicKey(publicKeyPem), Buffer.from(signature, "base64"));
}

export function generateSigningKeys(): { privateKey: string; publicKey: string } {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  return {
    privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    publicKey: publicKey.export({ type: "spki", format: "pem" }).toString(),
  };
}
