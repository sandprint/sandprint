import { ConfigError } from "./errors.js";
import type { SandprintConfig } from "./types.js";

const ACTIONS = new Set(["delete", "anonymize", "keep", "unlink", "transferOrDelete"]);

export function validate<L>(config: SandprintConfig<L>): void {
  if (!config.receipts?.privateKey) throw new ConfigError("receipts.privateKey is missing. Create one with `npx sandprint keygen`");
  if (!config.receipts?.salt) throw new ConfigError("receipts.salt is missing");
  if (config.user.clear !== undefined && (!Array.isArray(config.user.clear) || config.user.clear.some((c) => typeof c !== "string"))) {
    throw new ConfigError("user.clear must list column names of the user row");
  }
  if (config.concurrency !== undefined && !(Number.isInteger(config.concurrency) && config.concurrency >= 1)) {
    throw new ConfigError("concurrency must be a whole number, 1 or more");
  }
  if (config.isolation !== undefined && config.isolation !== "serializable") {
    throw new ConfigError('isolation must be "serializable" or left out');
  }
  const userProblem = config.db.checkLink?.(config.user.link);
  if (userProblem) throw new ConfigError(`user.link: ${userProblem}`);
  for (const [name, rule] of Object.entries(config.tables) as [
    string,
    { action: string; reason?: string; fields?: object; resolve?: unknown; link?: unknown; from?: unknown; where?: unknown },
  ][]) {
    if (rule.where !== undefined) {
      const entries = rule.where && typeof rule.where === "object" && !Array.isArray(rule.where) ? Object.entries(rule.where) : null;
      if (!entries || entries.length === 0) throw new ConfigError(`table "${name}" has where, but it is not an object of column values`);
      const bad = entries.find(([, value]) => value !== null && !["string", "number", "boolean"].includes(typeof value));
      if (bad) throw new ConfigError(`table "${name}" has where.${bad[0]}, which must be a string, number, boolean or null`);
      if (!config.db.filter) throw new ConfigError(`table "${name}" has where, but this database adapter does not support it`);
    }
    if (!ACTIONS.has(rule.action)) {
      throw new ConfigError(`table "${name}" has action "${rule.action}". Choose delete, anonymize, keep, unlink or transferOrDelete`);
    }
    if (rule.link === undefined || rule.link === null || (Array.isArray(rule.link) && rule.link.length === 0))
      throw new ConfigError(`table "${name}" has no link`);
    for (const link of Array.isArray(rule.link) ? rule.link : [rule.link]) {
      const problem = config.db.checkLink?.(link as L);
      if (problem) throw new ConfigError(`table "${name}": ${problem}`);
    }
    if (Array.isArray(rule.link) && rule.from !== undefined) throw new ConfigError(`table "${name}" lists several links, which cannot be used with from`);
    if (rule.action === "keep" && !rule.reason) throw new ConfigError(`table "${name}" is kept but has no reason`);
    if (rule.action === "anonymize" && (!rule.fields || Object.keys(rule.fields).length === 0)) {
      throw new ConfigError(`table "${name}" is anonymized but has no fields`);
    }
    if (rule.action === "transferOrDelete" && typeof rule.resolve !== "function") {
      throw new ConfigError(`table "${name}" needs a resolve() function`);
    }
    const isPath = (link: unknown) => Boolean(link && typeof link === "object" && "sandprintPath" in link);
    if (rule.action === "unlink" && (rule.from !== undefined || (Array.isArray(rule.link) ? rule.link.some(isPath) : isPath(rule.link)))) {
      throw new ConfigError(`table "${name}" unlinks, which needs a link straight to the user's id column, not from or path()`);
    }
    if (rule.from !== undefined && (typeof rule.from !== "string" || rule.action === "transferOrDelete")) {
      throw new ConfigError(`table "${name}" has from, which must name a field of the user row and cannot be used with transferOrDelete`);
    }
  }
}
