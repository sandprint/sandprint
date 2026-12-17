import { ConfirmationError } from "./errors.js";
import { type ConfirmClaims, fingerprint, hashUserId, readConfirm } from "./receipt.js";
import type { SandprintConfig } from "./types.js";

export const CONFIRM_MINUTES = 15;

export function rulesOf<L>(config: SandprintConfig<L>): string {
  const describe = (link: L) => config.db.describe?.(link) ?? null;
  const tables = Object.fromEntries(
    Object.entries(config.tables).map(([name, rule]) => [
      name,
      {
        link: Array.isArray(rule.link) ? (rule.link as L[]).map(describe) : describe(rule.link as L),
        where: rule.where,
        action: rule.action,
        from: rule.from,
        after: rule.after,
        key: rule.action === "transferOrDelete" ? rule.key : undefined,
        reason: rule.action === "keep" || rule.action === "unlink" ? rule.reason : undefined,
        strip: rule.action === "keep" ? rule.strip : undefined,
        fields: rule.action === "anonymize" ? Object.keys(rule.fields) : undefined,
        keepLink: rule.action === "keep" || rule.action === "anonymize" ? rule.keepLink : undefined,
        storage: rule.action === "delete" ? rule.storage?.name : undefined,
      },
    ]),
  );
  const user = { link: describe(config.user.link), clear: config.user.clear };
  return fingerprint({ user, tables, services: (config.services ?? []).map((s) => s.name) });
}

export function checkConfirm<L>(config: SandprintConfig<L>, userId: string, token: string | null): ConfirmClaims {
  if (!token) throw new ConfirmationError("missing");
  const claims = readConfirm(token, config.receipts.privateKey);
  if (!claims) throw new ConfirmationError("invalid");
  if (claims.userHash !== hashUserId(userId, config.receipts.salt)) throw new ConfirmationError("user");
  if (Date.parse(claims.expiresAt) <= Date.now()) throw new ConfirmationError("expired");
  if (claims.rules !== rulesOf(config)) throw new ConfirmationError("rules");
  return claims;
}
