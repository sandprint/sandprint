import { orderTables } from "./graph.js";
import { hashUserId, newReceiptId, signReceipt } from "./receipt.js";
import type {
  Connector,
  ConnectorContext,
  EraseOptions,
  ExportResult,
  Plan,
  Receipt,
  ReceiptPayload,
  Row,
  SandprintConfig,
  ServiceResult,
} from "./types.js";

export const VERSION = "0.0.4";

export class UserNotFoundError extends Error {
  constructor(userId: string) {
    super(`Sandprint: no user found with id "${userId}"`);
    this.name = "UserNotFoundError";
  }
}

export class NeedsDecisionError extends Error {
  constructor(public readonly table: string) {
    super(`Sandprint: table "${table}" needs a decision. Other members exist but none can take over. Nothing was changed.`);
    this.name = "NeedsDecisionError";
  }
}

export class VerificationError extends Error {
  constructor(public readonly leftovers: { table: string; rows: number }[]) {
    super(`Sandprint: rows still linked to the user after erase: ${leftovers.map((l) => `${l.table} (${l.rows})`).join(", ")}`);
    this.name = "VerificationError";
  }
}

export interface Sandprint {
  readonly config: SandprintConfig<unknown>;
  preview(userId: string): Promise<Plan>;
  erase(userId: string, options?: EraseOptions): Promise<Receipt>;
  export(userId: string): Promise<ExportResult>;
}

async function withRetries(attempts: number, run: () => Promise<ServiceResult>): Promise<ServiceResult> {
  let lastError: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await run();
    } catch (error) {
      lastError = error;
      if (i < attempts - 1) await new Promise((r) => setTimeout(r, 2 ** i * 200));
    }
  }
  return { state: "failed", note: lastError instanceof Error ? lastError.message : String(lastError) };
}

function summarize(plan: Omit<Plan, "summary">): string {
  const width = Math.max(5, ...plan.tables.map((t) => t.table.length), ...plan.services.map((s) => s.name.length));
  const lines = plan.tables.map((t) => `${t.table.padEnd(width)}  ${String(t.rows).padStart(6)} rows  ${t.action}`);
  for (const s of plan.services) {
    lines.push(`${s.name.padEnd(width)}  ${s.id ? "found".padStart(11) : "not linked".padStart(11)}  erase`);
  }
  return lines.join("\n");
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(`Sandprint config: ${message}`);
    this.name = "ConfigError";
  }
}

const ACTIONS = new Set(["delete", "anonymize", "keep", "transferOrDelete"]);

function validate<L>(config: SandprintConfig<L>): void {
  if (!config.receipts?.privateKey) throw new ConfigError("receipts.privateKey is missing. Create one with `npx sandprint keygen`");
  if (!config.receipts?.salt) throw new ConfigError("receipts.salt is missing");
  for (const [name, rule] of Object.entries(config.tables) as [string, { action: string; reason?: string; fields?: object; resolve?: unknown; link?: unknown }][]) {
    if (!ACTIONS.has(rule.action)) {
      throw new ConfigError(`table "${name}" has action "${rule.action}". Choose delete, anonymize, keep or transferOrDelete`);
    }
    if (rule.link === undefined || rule.link === null) throw new ConfigError(`table "${name}" has no link`);
    if (rule.action === "keep" && !rule.reason) throw new ConfigError(`table "${name}" is kept but has no reason`);
    if (rule.action === "anonymize" && (!rule.fields || Object.keys(rule.fields).length === 0)) {
      throw new ConfigError(`table "${name}" is anonymized but has no fields`);
    }
    if (rule.action === "transferOrDelete" && typeof rule.resolve !== "function") {
      throw new ConfigError(`table "${name}" needs a resolve() function`);
    }
  }
}

export const CHECK_MODE = Symbol.for("sandprint.check");

export function defineSandprint<L>(config: SandprintConfig<L>): Sandprint {
  if (!(globalThis as Record<symbol, unknown>)[CHECK_MODE]) validate(config);
  const { db, tables, user } = config;
  const services: Connector[] = config.services ?? [];
  const order = orderTables(tables);
  const retries = config.retries ?? 3;
  const ctx: ConnectorContext = { fetch: config.fetch ?? globalThis.fetch };

  async function loadUser(userId: string): Promise<Row> {
    const [row] = await db.select(user.link, userId);
    if (!row) throw new UserNotFoundError(userId);
    return row;
  }

  async function preview(userId: string): Promise<Plan> {
    const userRow = await loadUser(userId);
    const planTables = [];
    for (const table of order) {
      const rule = tables[table]!;
      planTables.push({ table, action: rule.action, rows: await db.count(rule.link, userId) });
    }
    planTables.push({ table: "user", action: "delete" as const, rows: 1 });
    const planServices = services.map((s) => ({ name: s.name, id: s.identify(userRow) ?? null }));
    const plan = { tables: planTables, services: planServices };
    return { ...plan, summary: summarize(plan) };
  }

  async function erase(userId: string, options: EraseOptions = {}): Promise<Receipt> {
    const userRow = await loadUser(userId);
    const serviceIds = services.map((s) => ({ connector: s, id: s.identify(userRow) ?? null }));
    const storageRows: { name: string; rows: Row[]; erase: (rows: Row[]) => Promise<ServiceResult> }[] = [];

    const tableResults = await db.transaction(async (tx) => {
      const results: ReceiptPayload["tables"] = [];
      for (const table of order) {
        const rule = tables[table]!;
        switch (rule.action) {
          case "delete": {
            if (rule.storage) {
              const rows = await tx.select(rule.link, userId);
              const storage = rule.storage;
              storageRows.push({ name: storage.name, rows, erase: (r) => storage.erase(r) });
            }
            results.push({ table, action: "delete", rows: await tx.delete(rule.link, userId) });
            break;
          }
          case "anonymize": {
            results.push({ table, action: "anonymize", rows: await tx.update(rule.link, userId, rule.fields, { unlink: !rule.keepLink }) });
            break;
          }
          case "keep": {
            const strip = rule.strip ?? [];
            const rows = strip.length > 0 || !rule.keepLink
              ? await tx.update(rule.link, userId, Object.fromEntries(strip.map((f) => [f, null])), { unlink: !rule.keepLink })
              : await tx.count(rule.link, userId);
            results.push({ table, action: "keep", rows, reason: rule.reason, stripped: strip.length > 0 ? strip : undefined });
            break;
          }
          case "transferOrDelete": {
            const outcome = await rule.resolve({ userId, tx });
            if (outcome === "needs_decision") throw new NeedsDecisionError(table);
            if (outcome === "transferred") {
              results.push({ table, action: "transferred", rows: 1 });
            } else {
              results.push({ table, action: "delete", rows: await tx.delete(rule.link, userId) });
            }
            break;
          }
        }
      }
      results.push({ table: "user", action: "delete", rows: await tx.delete(user.link, userId) });
      return results;
    });

    const leftovers: { table: string; rows: number }[] = [];
    for (const table of order) {
      const rule = tables[table]!;
      if (rule.action === "delete" || rule.action === "transferOrDelete") {
        const rows = await db.count(rule.link, userId);
        if (rows > 0) leftovers.push({ table, rows });
      }
    }
    const userLeft = await db.count(user.link, userId);
    if (userLeft > 0) leftovers.push({ table: "user", rows: userLeft });
    if (leftovers.length > 0) throw new VerificationError(leftovers);

    const serviceResults: ReceiptPayload["services"] = [];
    for (const target of storageRows) {
      const result = await withRetries(retries, () => target.erase(target.rows));
      serviceResults.push({ name: target.name, ...result });
    }
    for (const { connector, id } of serviceIds) {
      if (!id) {
        serviceResults.push({ name: connector.name, state: "confirmed", note: "user not linked to this service" });
        continue;
      }
      const result = await withRetries(retries, () => connector.erase(id, ctx));
      if (connector.suppress && result.state !== "failed") {
        await connector.suppress(id, ctx).catch(() => undefined);
      }
      serviceResults.push({ name: connector.name, ...result });
    }

    const payload: ReceiptPayload = {
      id: newReceiptId(),
      userHash: hashUserId(userId, config.receipts.salt),
      createdAt: new Date().toISOString(),
      reason: options.reason,
      tables: tableResults,
      services: serviceResults,
      verified: true,
      version: VERSION,
    };
    return signReceipt(payload, config.receipts.privateKey);
  }

  async function exportData(userId: string): Promise<ExportResult> {
    const userRow = await loadUser(userId);
    const result: ExportResult = { createdAt: new Date().toISOString(), tables: { user: [userRow] }, services: {} };
    for (const table of order) {
      const rule = tables[table]!;
      const rows = await db.select(rule.link, userId);
      result.tables[table] = rows;
      if (rule.action === "delete" && rule.storage?.export) {
        result.services[rule.storage.name] = await rule.storage.export(rows);
      }
    }
    for (const connector of services) {
      const id = connector.identify(userRow);
      if (!id) continue;
      result.services[connector.name] = connector.export
        ? await connector.export(id, ctx)
        : { available: false, note: "this service has no export API" };
    }
    return result;
  }

  return { config: config as SandprintConfig<unknown>, preview, erase, export: exportData };
}

export function defineConnector(connector: Connector): Connector {
  return connector;
}
