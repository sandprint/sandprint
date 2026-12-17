import { CONFIRM_MINUTES, checkConfirm, rulesOf } from "./confirm.js";
import { ConfigError, ConfirmationError, NeedsDecisionError, ReceiptNotFoundError, UserNotFoundError, VerificationError } from "./errors.js";
import { orderTables } from "./graph.js";
import { hashUserId, newReceiptId, signConfirm, signReceipt } from "./receipt.js";
import { withRetries } from "./retry.js";
import { MIN_SCAN_LENGTH, scanDatabase } from "./scan.js";
import { noStore, StoreMissingError } from "./store.js";
import { summarize } from "./summary.js";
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
  ScanResult,
  ServiceResult,
  StorageTarget,
  Store,
  StoredJob,
  TableRule,
} from "./types.js";
import { validate } from "./validate.js";

export { checkConfirm } from "./confirm.js";
export { ConfigError, ConfirmationError, NeedsDecisionError, ReceiptNotFoundError, UserNotFoundError, VerificationError } from "./errors.js";

export const VERSION = "0.0.13";

export interface ReplayResult {
  userHash: string;
  tables: ReceiptPayload["tables"];
}

export interface Sandprint {
  readonly config: SandprintConfig<unknown>;
  preview(userId: string | number): Promise<Plan>;
  erase(userId: string | number, options: EraseOptions): Promise<Receipt>;
  export(userId: string | number): Promise<ExportResult>;
  scan(userId: string | number, options?: { values?: string[] }): Promise<ScanResult>;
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

export const CHECK_MODE = Symbol.for("sandprint.check");

interface Job {
  stored: StoredJob;
  run: () => Promise<ServiceResult>;
}

export function defineSandprint<L>(config: SandprintConfig<L>): Sandprint {
  if (!(globalThis as Record<symbol, unknown>)[CHECK_MODE]) validate(config);
  const { db, user } = config;
  const columnName = (link: L, i: number) => {
    const text = db.describe?.(link);
    return text ? text.slice(text.lastIndexOf(".") + 1).split(" ")[0]! : String(i + 1);
  };
  const parts = new Map(
    Object.entries(config.tables).map(([name, rule]) => [
      name,
      Array.isArray(rule.link) ? (rule.link as L[]).map((link, i) => ({ key: `${name}:${columnName(link, i)}`, link })) : [{ key: name, link: rule.link as L }],
    ]),
  );
  const tables = Object.fromEntries(
    Object.entries(config.tables).flatMap(([name, rule]) =>
      parts.get(name)!.map(({ key, link }) => [
        key,
        {
          ...rule,
          link: rule.where && db.filter ? db.filter(link, rule.where) : link,
          after: rule.after?.flatMap((other) => parts.get(other)?.map((p) => p.key) ?? [other]),
        },
      ]),
    ),
  ) as Record<string, TableRule<L> & { link: L }>;
  const services: Connector[] = config.services ?? [];
  const placeOf = (name: string): { dbTable?: string; column?: string } => {
    const link = name === "user" ? (user.link as L) : tables[name]?.link;
    if (link === undefined) return {};
    const text = db.describe?.(link)?.split(" where ")[0]?.split(" > ")[0];
    return { dbTable: db.route?.(link).table, column: text ? text.slice(text.lastIndexOf(".") + 1) : undefined };
  };
  const routes = db.route ? Object.fromEntries(Object.entries(tables).map(([name, rule]) => [name, db.route!(rule.link)])) : {};
  const changesLink = (rule: TableRule<L>) =>
    rule.action === "delete" ||
    rule.action === "transferOrDelete" ||
    rule.action === "unlink" ||
    (rule.from === undefined && (rule.action === "anonymize" || rule.action === "keep") && !rule.keepLink);
  const implied: [string, string][] = [];
  for (const [first, route] of Object.entries(routes)) {
    for (const [then, other] of Object.entries(routes)) {
      if (first !== then && route.through.includes(other.table) && changesLink(tables[then]!)) implied.push([first, then]);
    }
  }
  const order = orderTables(tables, implied);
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
    const counts: Record<string, number> = {};
    const planTables = await Promise.all(
      [...before, ...owned].map(async (table): Promise<PlanItem> => {
        const rule = tables[table]!;
        const value = target(table, userId, userRow);
        const item: PlanItem = { table, ...placeOf(table), label: rule.label, action: rule.action, rows: 0 };
        if (rule.action === "keep") Object.assign(item, { reason: rule.reason, cleared: rule.strip });
        if (rule.action === "unlink" && rule.reason) item.reason = rule.reason;
        if (rule.action === "anonymize") item.cleared = Object.keys(rule.fields);
        if (value === null) return item;
        item.rows = await db.count(rule.link, value);
        counts[table] = item.rows;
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
    planTables.push({ table: "user", ...placeOf("user"), action: "delete", rows: 1 });
    const byTable = new Map<string, { rows: number; rules: number }>();
    for (const item of planTables) {
      if (!item.dbTable || item.table === "user") continue;
      const total = byTable.get(item.dbTable) ?? { rows: 0, rules: 0 };
      byTable.set(item.dbTable, { rows: total.rows + item.rows, rules: total.rules + 1 });
    }
    const totals = [...byTable].filter(([, t]) => t.rules > 1).map(([dbTable, t]) => ({ dbTable, ...t }));
    const now = Date.now();
    const expiresAt = blocked.length === 0 ? new Date(now + CONFIRM_MINUTES * 60_000).toISOString() : null;
    const claims = { userHash: hashUserId(userId, config.receipts.salt), rules: rulesOf(config), createdAt: new Date(now).toISOString(), counts };
    const plan = {
      user: { id: userId, ...Object.fromEntries((user.show ?? []).map((c) => [c, userRow[c]])) },
      tables: planTables,
      services: services.map((s) => ({ name: s.name, id: s.identify(userRow) ?? null })),
      blocked,
      totals,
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
      case "unlink": {
        results.push({ table, action: "unlink", rows: await tx.update(rule.link, value, {}, { unlink: true }) });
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

  async function eraseDatabase(
    userId: string,
    receiptId: string,
    record: boolean,
    options: Pick<ReceiptPayload, "reason" | "previewedAt" | "skippedPreview"> & { expected?: Record<string, number>; scan?: { values?: string[] } },
  ) {
    return db.transaction(
      async (tx) => {
        const store = storeOf(tx);
        await tx.lock?.(user.link, userId);
        const userRow = await loadUser(tx, userId);
        if (options.expected) {
          for (const table of [...before, ...owned]) {
            const value = target(table, userId, userRow);
            const rows = value === null ? 0 : await tx.count(tables[table]!.link, value);
            if (rows !== (options.expected[table] ?? 0)) throw new ConfirmationError("changed");
          }
        }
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
          const unlinked = rule.action === "unlink" || (rule.from === undefined && (rule.action === "anonymize" || rule.action === "keep") && !rule.keepLink);
          if (value !== null && (rule.action === "delete" || rule.action === "transferOrDelete" || unlinked)) {
            const rows = await tx.count(rule.link, value);
            if (rows > 0) leftovers.push({ table, rows });
          }
        }
        const userLeft = await tx.count(user.link, userId);
        if (userLeft > 0) leftovers.push({ table: "user", rows: userLeft });
        if (leftovers.length > 0) throw new VerificationError(leftovers);

        let verification: ReceiptPayload["verification"] = { scope: "rules" };
        if (options.scan) {
          if (!tx.sql) throw new ConfigError("erase with scan needs an adapter that can run SQL on Postgres, MySQL or SQLite");
          const found = await scanDatabase(tx.sql, scanValues(userId, userRow, options.scan.values).used);
          const left = found.found.filter((hit) => !allowedLeftover(hit));
          if (left.length > 0) throw new VerificationError(left.map((hit) => ({ table: `${hit.table}.${hit.column} (${hit.value})`, rows: hit.rows })));
          verification = { scope: "database", tables: found.tables, columns: found.columns };
        }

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
          tables: results.map((line) => ({ ...line, rule: line.table, ...placeOf(line.table) })),
          services: [...notLinked, ...jobs.map((j) => ({ name: j.stored.target, state: "pending" as const }))],
          verified: true,
          verification,
          version: VERSION,
        };

        await config.beforeCommit?.({ db: tx.raw, userId, receipt: payload, replay: !record });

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
      },
      config.isolation ? { isolation: config.isolation } : undefined,
    );
  }

  async function erase(id: string | number, options: EraseOptions = { confirm: null }): Promise<Receipt> {
    const userId = String(id);
    const userHash = hashUserId(userId, config.receipts.salt);
    const store = storeOf(db);
    const existing = await store.findReceiptByUser(userHash);
    if (existing) return JSON.parse(existing.receipt) as Receipt;
    const skippedPreview = options.confirm === "skip" ? true : undefined;
    if (options.strict && skippedPreview) throw new ConfirmationError("missing");
    const claims = skippedPreview ? undefined : checkConfirm(config, userId, options.confirm);

    const { payload, jobs } = await eraseDatabase(userId, newReceiptId(), true, {
      reason: options.reason,
      previewedAt: claims?.createdAt,
      skippedPreview,
      expected: options.strict ? (claims?.counts ?? {}) : undefined,
      scan: options.scan ? (options.scan === true ? {} : options.scan) : undefined,
    });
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

  function scanValues(userId: string, row: Row | null, extra: string[] = []) {
    const candidates: { label: string; value: string }[] = [{ label: "id", value: userId }];
    for (const column of user.show ?? []) {
      const value = row?.[column];
      if (typeof value === "string" || typeof value === "number") candidates.push({ label: column, value: String(value) });
    }
    for (const [i, value] of extra.entries()) candidates.push({ label: `value ${i + 1}`, value });
    const used = candidates.filter((c) => c.value.trim().length >= MIN_SCAN_LENGTH);
    return { used, skipped: candidates.filter((c) => !used.includes(c)).map((c) => c.label) };
  }

  const keptLinks = new Set(
    Object.values(tables)
      .filter((rule) => (rule.action === "keep" || rule.action === "anonymize") && rule.keepLink)
      .map((rule) => db.route?.(rule.link).table)
      .filter((name): name is string => Boolean(name)),
  );
  const allowedLeftover = (hit: { table: string; column: string }) => {
    const ignore = config.check?.ignore ?? {};
    const name = hit.table.includes(".") ? hit.table.slice(hit.table.lastIndexOf(".") + 1) : hit.table;
    return [hit.table, name].some((t) => t in ignore || `${t}.${hit.column}` in ignore || keptLinks.has(t));
  };

  async function scan(id: string | number, options: { values?: string[] } = {}): Promise<ScanResult> {
    if (!db.sql) throw new ConfigError("scan() needs an adapter that can run SQL on Postgres, MySQL or SQLite");
    const userId = String(id);
    const row = await loadUser(db, userId).catch((error: unknown) => {
      if (error instanceof UserNotFoundError) return null;
      throw error;
    });
    const { used, skipped } = scanValues(userId, row, options.values);
    const result = await scanDatabase(db.sql, used);
    return {
      createdAt: new Date().toISOString(),
      searched: { tables: result.tables, columns: result.columns },
      values: used.map((c) => c.label),
      skipped,
      found: result.found,
    };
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

  return { config: config as SandprintConfig<unknown>, preview, erase, export: exportData, scan, status, resume, erased: erasedList, replay };
}

export function defineConnector(connector: Connector): Connector {
  return connector;
}
