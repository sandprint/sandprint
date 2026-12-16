import { orderTables } from "./graph.js";
import { type ConfirmClaims, fingerprint, hashUserId, newReceiptId, readConfirm, signConfirm, signReceipt } from "./receipt.js";
import { noStore, StoreMissingError } from "./store.js";
import type {
  Connector,
  ConnectorContext,
  DbTx,
  EraseOptions,
  ExportResult,
  JobState,
  Plan,
  PlanItem,
  Receipt,
  ReceiptPayload,
  ReceiptStatus,
  Row,
  SandprintConfig,
  ServiceResult,
  StorageTarget,
  Store,
  StoredJob,
  TableRule,
} from "./types.js";

export const VERSION = "0.0.10";

export class UserNotFoundError extends Error {
  constructor(userId: string) {
    super(`Sandprint: no user found with id "${userId}"`);
    this.name = "UserNotFoundError";
  }
}

export class NeedsDecisionError extends Error {
  constructor(
    public readonly table: string,
    public readonly row?: Row,
  ) {
    super(`Sandprint: a row in table "${table}" needs a decision. Other members exist but none can take over. Nothing was changed.`);
    this.name = "NeedsDecisionError";
  }
}

export class VerificationError extends Error {
  constructor(public readonly leftovers: { table: string; rows: number }[]) {
    super(`Sandprint: rows still linked to the user after erase: ${leftovers.map((l) => `${l.table} (${l.rows})`).join(", ")}. Nothing was changed.`);
    this.name = "VerificationError";
  }
}

export class ReceiptNotFoundError extends Error {
  constructor(id: string) {
    super(`Sandprint: no receipt with id "${id}"`);
    this.name = "ReceiptNotFoundError";
  }
}

const CONFIRM_MESSAGES = {
  missing: "erase needs the token from preview()",
  invalid: "the confirmation token is not valid",
  user: "the confirmation token is for another user",
  expired: "the confirmation token expired. Run preview again",
  rules: "the rules changed since the preview. Run preview again",
} as const;

export class ConfirmationError extends Error {
  constructor(public readonly code: keyof typeof CONFIRM_MESSAGES) {
    super(`Sandprint: ${CONFIRM_MESSAGES[code]}. Nothing was changed.`);
    this.name = "ConfirmationError";
  }
}

export interface ReplayResult {
  userHash: string;
  tables: ReceiptPayload["tables"];
}

export interface Sandprint {
  readonly config: SandprintConfig<unknown>;
  preview(userId: string | number): Promise<Plan>;
  erase(userId: string | number, options: EraseOptions): Promise<Receipt>;
  export(userId: string | number): Promise<ExportResult>;
  status(receiptId: string): Promise<ReceiptStatus>;
  resume(): Promise<ReceiptStatus[]>;
  erased(since?: string): Promise<{ userHash: string; erasedAt: string }[]>;
  replay(options?: { since?: string; from?: { userHash: string; erasedAt: string }[]; services?: boolean }): Promise<ReplayResult[]>;
}

const OPEN_STATES: JobState[] = ["pending", "failed"];

const CHUNK = 500;

function chunks<T>(items: T[]): T[][] {
  const parts: T[][] = [];
  for (let i = 0; i < items.length; i += CHUNK) parts.push(items.slice(i, i + CHUNK));
  return parts;
}

async function withRetries(attempts: number, run: () => Promise<ServiceResult>): Promise<{ result: ServiceResult; tries: number; error: string | null }> {
  let lastError: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return { result: await run(), tries: i + 1, error: null };
    } catch (error) {
      lastError = error;
      if (i < attempts - 1) await new Promise((r) => setTimeout(r, 2 ** i * 200));
    }
  }
  const message = lastError instanceof Error ? lastError.message : String(lastError);
  return { result: { state: "failed", note: message }, tries: attempts, error: message };
}

function details(t: PlanItem): string {
  const parts = [
    t.transfer !== undefined ? `${t.transfer} transfer, ${t.delete} delete` : "",
    t.files !== undefined ? `${t.files} files` : "",
    t.reason ?? "",
    t.cleared?.length ? `clears ${t.cleared.join(", ")}` : "",
  ].filter(Boolean);
  return parts.length > 0 ? `  ${parts.join(". ")}` : "";
}

function summarize(plan: Omit<Plan, "summary">): string {
  const width = Math.max(5, ...plan.tables.map((t) => t.table.length), ...plan.services.map((s) => s.name.length));
  const lines = [
    `User: ${Object.entries(plan.user)
      .map(([k, v]) => `${k} ${String(v)}`)
      .join(", ")}`,
  ];
  lines.push(...plan.tables.map((t) => `${t.table.padEnd(width)}  ${String(t.rows).padStart(6)} rows  ${t.action}${details(t)}`));
  for (const s of plan.services) {
    lines.push(`${s.name.padEnd(width)}  ${s.id ? "found".padStart(11) : "not linked".padStart(11)}  erase`);
  }
  for (const b of plan.blocked) lines.push(`Blocked: ${b.rows} ${b.table} ${b.rows === 1 ? "row needs" : "rows need"} a decision first`);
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
  if (config.user.clear !== undefined && (!Array.isArray(config.user.clear) || config.user.clear.some((c) => typeof c !== "string"))) {
    throw new ConfigError("user.clear must list column names of the user row");
  }
  if (config.concurrency !== undefined && !(Number.isInteger(config.concurrency) && config.concurrency >= 1)) {
    throw new ConfigError("concurrency must be a whole number, 1 or more");
  }
  for (const [name, rule] of Object.entries(config.tables) as [
    string,
    { action: string; reason?: string; fields?: object; resolve?: unknown; link?: unknown; from?: unknown },
  ][]) {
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
    if (rule.from !== undefined && (typeof rule.from !== "string" || rule.action === "transferOrDelete")) {
      throw new ConfigError(`table "${name}" has from, which must name a field of the user row and cannot be used with transferOrDelete`);
    }
  }
}

const CONFIRM_MINUTES = 15;

function rulesOf<L>(config: SandprintConfig<L>): string {
  const describe = (link: L) => config.db.describe?.(link) ?? null;
  const tables = Object.fromEntries(
    Object.entries(config.tables).map(([name, rule]) => [
      name,
      {
        link: describe(rule.link),
        action: rule.action,
        from: rule.from,
        after: rule.after,
        key: rule.action === "transferOrDelete" ? rule.key : undefined,
        reason: rule.action === "keep" ? rule.reason : undefined,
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

export const CHECK_MODE = Symbol.for("sandprint.check");

interface Job {
  stored: StoredJob;
  run: () => Promise<ServiceResult>;
}

export function defineSandprint<L>(config: SandprintConfig<L>): Sandprint {
  if (!(globalThis as Record<symbol, unknown>)[CHECK_MODE]) validate(config);
  const { db, tables, user } = config;
  const services: Connector[] = config.services ?? [];
  const order = orderTables(tables);
  const before = order.filter((t) => tables[t]!.from === undefined);
  const owned = order.filter((t) => tables[t]!.from !== undefined);
  const retries = config.retries ?? 3;
  const concurrency = config.concurrency ?? 4;
  const ctx: ConnectorContext = { fetch: config.fetch ?? globalThis.fetch };
  const useStore = config.receipts?.store !== false;
  const storeOf = (tx: DbTx<L>): Store => (useStore ? tx.store : noStore);
  const storages = new Map<string, StorageTarget>();
  for (const rule of Object.values(tables) as TableRule<L>[]) {
    if (rule.action === "delete" && rule.storage) storages.set(rule.storage.name, rule.storage);
  }

  async function loadUser(tx: DbTx<L>, userId: string): Promise<Row> {
    const [row] = await tx.select(user.link, userId);
    if (!row) throw new UserNotFoundError(userId);
    return row;
  }

  function target(table: string, userId: string, userRow: Row): string | null {
    const from = tables[table]!.from;
    if (from === undefined) return userId;
    const value = userRow[from];
    return value === null || value === undefined ? null : String(value);
  }

  async function preview(id: string | number): Promise<Plan> {
    const userId = String(id);
    const userRow = await loadUser(db, userId);
    const blocked: Plan["blocked"] = [];
    const planTables = await Promise.all(
      [...before, ...owned].map(async (table): Promise<PlanItem> => {
        const rule = tables[table]!;
        const value = target(table, userId, userRow);
        const item: PlanItem = { table, label: rule.label, action: rule.action, rows: 0 };
        if (rule.action === "keep") Object.assign(item, { reason: rule.reason, cleared: rule.strip });
        if (rule.action === "anonymize") item.cleared = Object.keys(rule.fields);
        if (value === null) return item;
        item.rows = await db.count(rule.link, value);
        if (item.rows === 0) return item;
        if (rule.action === "transferOrDelete") {
          const outcomes = [];
          for (const row of await db.select(rule.link, value)) outcomes.push(await rule.resolve({ row, userId, db: db.raw }));
          const stuck = outcomes.filter((o) => o === "needs_decision").length;
          Object.assign(item, {
            rows: outcomes.length,
            transfer: outcomes.filter((o) => typeof o === "object").length,
            delete: outcomes.filter((o) => o === "delete").length,
          });
          if (stuck > 0) blocked.push({ table, rows: stuck });
        } else if (rule.action === "delete" && rule.storage) {
          const rows = await db.select(rule.link, value);
          Object.assign(item, { rows: rows.length, files: rule.storage.keys(rows).length });
        }
        return item;
      }),
    );
    blocked.sort((a, b) => planTables.findIndex((t) => t.table === a.table) - planTables.findIndex((t) => t.table === b.table));
    planTables.push({ table: "user", action: "delete", rows: 1 });
    const now = Date.now();
    const expiresAt = blocked.length === 0 ? new Date(now + CONFIRM_MINUTES * 60_000).toISOString() : null;
    const claims = { userHash: hashUserId(userId, config.receipts.salt), rules: rulesOf(config), createdAt: new Date(now).toISOString() };
    const plan = {
      user: { id: userId, ...Object.fromEntries((user.show ?? []).map((c) => [c, userRow[c]])) },
      tables: planTables,
      services: services.map((s) => ({ name: s.name, id: s.identify(userRow) ?? null })),
      blocked,
      token: expiresAt && signConfirm({ ...claims, expiresAt }, config.receipts.privateKey),
      expiresAt,
    };
    return { ...plan, summary: summarize(plan) };
  }

  async function applyRule(
    tx: DbTx<L>,
    table: string,
    value: string | null,
    userId: string,
    results: ReceiptPayload["tables"],
    jobs: Job[],
    receiptId: string,
  ) {
    const rule = tables[table]!;
    const unlink = rule.from === undefined;
    if (value === null) {
      results.push({ table, action: rule.action, rows: 0 });
      return;
    }
    switch (rule.action) {
      case "delete": {
        if (rule.storage) {
          const storage = rule.storage;
          const keys = storage.keys(await tx.select(rule.link, value));
          if (keys.length > 0) jobs.push(storageJob(receiptId, storage, keys));
        }
        results.push({ table, action: "delete", rows: await tx.delete(rule.link, value) });
        break;
      }
      case "anonymize": {
        results.push({ table, action: "anonymize", rows: await tx.update(rule.link, value, rule.fields, { unlink: unlink && !rule.keepLink }) });
        break;
      }
      case "keep": {
        const strip = rule.strip ?? [];
        const rows =
          strip.length > 0 || !rule.keepLink
            ? await tx.update(rule.link, value, Object.fromEntries(strip.map((f) => [f, null])), { unlink: unlink && !rule.keepLink })
            : await tx.count(rule.link, value);
        results.push({ table, action: "keep", rows, reason: rule.reason, stripped: strip.length > 0 ? strip : undefined });
        break;
      }
      case "transferOrDelete": {
        const toDelete: Row[] = [];
        const toTransfer = new Map<string, { to: string | number; rows: Row[] }>();
        for (const row of await tx.select(rule.link, value)) {
          const outcome = await rule.resolve({ row, userId, db: tx.raw });
          if (outcome === "needs_decision") throw new NeedsDecisionError(table, row);
          if (outcome === "delete") {
            toDelete.push(row);
          } else {
            const group = toTransfer.get(String(outcome.transferTo)) ?? { to: outcome.transferTo, rows: [] };
            group.rows.push(row);
            toTransfer.set(String(outcome.transferTo), group);
          }
        }
        let transferred = 0;
        let deleted = 0;
        for (const { to, rows } of toTransfer.values()) {
          for (const part of chunks(rows)) transferred += await tx.update(tx.byKeys(rule.link, part, rule.key), value, {}, { relink: to });
        }
        for (const part of chunks(toDelete)) deleted += await tx.delete(tx.byKeys(rule.link, part, rule.key), value);
        if (transferred > 0) results.push({ table, action: "transferred", rows: transferred });
        results.push({ table, action: "delete", rows: deleted });
        break;
      }
    }
  }

  function storageJob(receiptId: string, storage: StorageTarget, keys: string[]): Job {
    return {
      stored: newJob(receiptId, storage.name, "storage", null, JSON.stringify(keys)),
      run: () => storage.erase(keys),
    };
  }

  function newJob(receiptId: string, targetName: string, kind: StoredJob["kind"], externalRef: string | null, data: string | null): StoredJob {
    return {
      id: `${receiptId}:${targetName}`,
      receiptId,
      target: targetName,
      kind,
      state: "pending",
      attempts: 0,
      lastError: null,
      externalRef,
      data,
      updatedAt: new Date().toISOString(),
    };
  }

  function jobRunner(stored: StoredJob): () => Promise<ServiceResult> {
    if (stored.kind === "storage") {
      const storage = storages.get(stored.target);
      if (!storage) return async () => ({ state: "manual", note: `no storage named "${stored.target}" in the config any more` });
      const keys = JSON.parse(stored.data ?? "[]") as string[];
      return () => storage.erase(keys);
    }
    const connector = services.find((s) => s.name === stored.target);
    if (!connector) return async () => ({ state: "manual", note: `no service named "${stored.target}" in the config any more` });
    const id = stored.externalRef;
    if (!id) return async () => ({ state: "manual", note: "the user's id in this service was not saved" });
    return async () => {
      const result = await connector.erase(id, ctx);
      if (connector.suppress && result.state !== "failed") await connector.suppress(id, ctx).catch(() => undefined);
      return result;
    };
  }

  async function runJobs(store: Store, jobs: Job[]): Promise<void> {
    let next = 0;
    const worker = async () => {
      while (next < jobs.length) await runJob(store, jobs[next++]!);
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, jobs.length) }, worker));
  }

  async function runJob(store: Store, job: Job): Promise<void> {
    const { result, tries, error } = await withRetries(retries, job.run);
    const done = result.state !== "failed";
    job.stored.state = result.state;
    job.stored.attempts += tries;
    job.stored.lastError = error;
    job.stored.externalRef = done ? (result.ref ?? null) : job.stored.externalRef;
    job.stored.data = done ? null : job.stored.data;
    job.stored.updatedAt = new Date().toISOString();
    await store.updateJob(job.stored.id, {
      state: job.stored.state,
      attempts: job.stored.attempts,
      lastError: job.stored.lastError,
      externalRef: job.stored.externalRef,
      data: job.stored.data,
      updatedAt: job.stored.updatedAt,
    });
    (job as Job & { note?: string }).note = result.note;
  }

  function finalPayload(payload: ReceiptPayload, jobs: (StoredJob & { note?: string })[]): ReceiptPayload {
    const fromJobs = jobs.map((j) => ({
      name: j.target,
      state: j.state,
      ref: j.state === "failed" ? undefined : (j.externalRef ?? undefined),
      note: j.note ?? j.lastError ?? undefined,
    }));
    const unchanged = payload.services.filter((s) => !jobs.some((j) => j.target === s.name));
    return { ...payload, services: [...unchanged, ...fromJobs] };
  }

  async function eraseDatabase(userId: string, receiptId: string, record: boolean, options: Pick<ReceiptPayload, "reason" | "previewedAt" | "skippedPreview">) {
    return db.transaction(async (tx) => {
      const store = storeOf(tx);
      const userRow = await loadUser(tx, userId);
      const results: ReceiptPayload["tables"] = [];
      const jobs: Job[] = [];
      if (user.clear?.length) await tx.update(user.link, userId, Object.fromEntries(user.clear.map((c) => [c, null])));

      for (const table of before) await applyRule(tx, table, userId, userId, results, jobs, receiptId);
      results.push({ table: "user", action: "delete", rows: await tx.delete(user.link, userId) });
      for (const table of owned) await applyRule(tx, table, target(table, userId, userRow), userId, results, jobs, receiptId);

      const leftovers: { table: string; rows: number }[] = [];
      for (const table of [...before, ...owned]) {
        const rule = tables[table]!;
        const value = target(table, userId, userRow);
        const unlinked = rule.from === undefined && (rule.action === "anonymize" || rule.action === "keep") && !rule.keepLink;
        if (value !== null && (rule.action === "delete" || rule.action === "transferOrDelete" || unlinked)) {
          const rows = await tx.count(rule.link, value);
          if (rows > 0) leftovers.push({ table, rows });
        }
      }
      const userLeft = await tx.count(user.link, userId);
      if (userLeft > 0) leftovers.push({ table: "user", rows: userLeft });
      if (leftovers.length > 0) throw new VerificationError(leftovers);

      const notLinked: ReceiptPayload["services"] = [];
      for (const connector of services) {
        const id = connector.identify(userRow) ?? null;
        if (!id) {
          notLinked.push({ name: connector.name, state: "confirmed", note: "user not linked to this service" });
          continue;
        }
        const stored = newJob(receiptId, connector.name, "service", String(id), null);
        jobs.push({ stored, run: jobRunner(stored) });
      }

      const userHash = hashUserId(userId, config.receipts.salt);
      const payload: ReceiptPayload = {
        id: receiptId,
        userHash,
        createdAt: new Date().toISOString(),
        previewedAt: options.previewedAt,
        skippedPreview: options.skippedPreview,
        reason: options.reason,
        tables: results,
        services: [...notLinked, ...jobs.map((j) => ({ name: j.stored.target, state: "pending" as const }))],
        verified: true,
        version: VERSION,
      };

      if (record) {
        await store.insertReceipt({
          id: receiptId,
          userHash,
          createdAt: payload.createdAt,
          receipt: JSON.stringify(signReceipt(payload, config.receipts.privateKey)),
        });
        await store.insertJobs(jobs.map((j) => j.stored));
        await store.markErased(userHash, payload.createdAt);
      }
      return { payload, jobs };
    });
  }

  async function erase(id: string | number, options: EraseOptions = { confirm: null }): Promise<Receipt> {
    const userId = String(id);
    const userHash = hashUserId(userId, config.receipts.salt);
    const store = storeOf(db);
    const existing = await store.findReceiptByUser(userHash);
    if (existing) return JSON.parse(existing.receipt) as Receipt;
    const skippedPreview = options.confirm === "skip" ? true : undefined;
    const previewedAt = skippedPreview ? undefined : checkConfirm(config, userId, options.confirm).createdAt;

    const { payload, jobs } = await eraseDatabase(userId, newReceiptId(), true, { reason: options.reason, previewedAt, skippedPreview });
    await runJobs(store, jobs);
    const receipt = signReceipt(
      finalPayload(
        payload,
        jobs.map((j) => ({ ...j.stored, note: (j as Job & { note?: string }).note })),
      ),
      config.receipts.privateKey,
    );
    await store.updateReceipt(receipt.id, JSON.stringify(receipt));
    return receipt;
  }

  async function status(receiptId: string): Promise<ReceiptStatus> {
    if (!useStore) throw new ConfigError("status() needs receipts.store. Turn it on and run `npx sandprint migrate`");
    const stored = await db.store.getReceipt(receiptId);
    if (!stored) throw new ReceiptNotFoundError(receiptId);
    const jobs = await db.store.listJobs({ receiptId });
    return {
      receipt: JSON.parse(stored.receipt) as Receipt,
      done: jobs.every((j) => !OPEN_STATES.includes(j.state)),
      services: jobs.map((j) => ({ name: j.target, state: j.state, attempts: j.attempts, lastError: j.lastError, updatedAt: j.updatedAt })),
    };
  }

  async function resume(): Promise<ReceiptStatus[]> {
    if (!useStore) throw new ConfigError("resume() needs receipts.store. Turn it on and run `npx sandprint migrate`");
    const open = await db.store.listJobs({ states: OPEN_STATES });
    const receiptIds = [...new Set(open.map((j) => j.receiptId))];
    const statuses: ReceiptStatus[] = [];
    for (const receiptId of receiptIds) {
      const jobs = open.filter((j) => j.receiptId === receiptId).map((stored) => ({ stored, run: jobRunner(stored) }));
      await runJobs(db.store, jobs);
      const stored = await db.store.getReceipt(receiptId);
      if (stored) {
        const all = await db.store.listJobs({ receiptId });
        const notes = new Map(jobs.map((j) => [j.stored.id, (j as Job & { note?: string }).note]));
        const { signature: _signature, ...payload } = JSON.parse(stored.receipt) as Receipt;
        const receipt = signReceipt(
          finalPayload(
            payload,
            all.map((j) => ({ ...j, note: notes.get(j.id) })),
          ),
          config.receipts.privateKey,
        );
        await db.store.updateReceipt(receiptId, JSON.stringify(receipt));
      }
      statuses.push(await status(receiptId));
    }
    return statuses;
  }

  async function erasedList(since?: string) {
    if (!useStore) throw new ConfigError("erased() needs receipts.store. Turn it on and run `npx sandprint migrate`");
    return db.store.listErased(since);
  }

  async function replay(options: { since?: string; from?: { userHash: string; erasedAt: string }[]; services?: boolean } = {}): Promise<ReplayResult[]> {
    const list = options.from ? options.from.filter((e) => !options.since || e.erasedAt >= options.since) : await erasedList(options.since);
    const erased = new Set(list.map((e) => e.userHash));
    const results: ReplayResult[] = [];
    if (erased.size === 0) return results;
    if (options.from && useStore) {
      try {
        for (const entry of list) await db.store.markErased(entry.userHash, entry.erasedAt);
      } catch (error) {
        if (!(error instanceof StoreMissingError)) throw error;
      }
    }
    for (const value of await db.values(user.link)) {
      if (value === null || value === undefined) continue;
      const userId = String(value);
      const userHash = hashUserId(userId, config.receipts.salt);
      if (!erased.has(userHash)) continue;
      const { payload, jobs } = await eraseDatabase(userId, newReceiptId(), false, { reason: "replay after restore" });
      if (options.services) await runJobs(noStore, jobs);
      results.push({ userHash, tables: payload.tables });
    }
    return results;
  }

  async function exportData(id: string | number): Promise<ExportResult> {
    const userId = String(id);
    const userRow = await loadUser(db, userId);
    const result: ExportResult = { createdAt: new Date().toISOString(), tables: { user: [userRow] }, services: {} };
    for (const table of [...before, ...owned]) {
      const rule = tables[table]!;
      const value = target(table, userId, userRow);
      const rows = value === null ? [] : await db.select(rule.link, value);
      result.tables[table] = rows;
      if (rule.action === "delete" && rule.storage) {
        result.services[rule.storage.name] = rule.storage.keys(rows);
      }
    }
    for (const connector of services) {
      const id = connector.identify(userRow);
      if (!id) continue;
      result.services[connector.name] = connector.export ? await connector.export(id, ctx) : { available: false, note: "this service has no export API" };
    }
    return result;
  }

  return { config: config as SandprintConfig<unknown>, preview, erase, export: exportData, status, resume, erased: erasedList, replay };
}

export function defineConnector(connector: Connector): Connector {
  return connector;
}
