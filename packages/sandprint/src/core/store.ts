import type { JobState, Row, Store, StoredJob, StoredReceipt } from "./types.js";

export type Dialect = "postgres" | "mysql" | "sqlite";

export const STORE_TABLES = {
  receipts: "sandprint_receipts",
  jobs: "sandprint_jobs",
  erased: "sandprint_erased",
} as const;

export class StoreMissingError extends Error {
  constructor(cause: unknown) {
    super(
      "Sandprint: its tables (sandprint_receipts, sandprint_jobs, sandprint_erased) are missing or out of date. Create them with `npx sandprint migrate`, or set receipts.store to false",
    );
    this.name = "StoreMissingError";
    this.cause = cause;
  }
}

export function migrationSql(dialect: Dialect): string {
  const id = "varchar(255)";
  const long = dialect === "mysql" ? "mediumtext" : "text";
  const exists = "if not exists";
  return `create table ${exists} ${STORE_TABLES.receipts} (
  id ${id} primary key,
  user_hash ${id} not null,
  created_at varchar(40) not null,
  receipt ${long} not null
);
create index ${exists} sandprint_receipts_user_hash on ${STORE_TABLES.receipts} (user_hash);

create table ${exists} ${STORE_TABLES.jobs} (
  id ${id} primary key,
  receipt_id ${id} not null,
  target ${id} not null,
  kind varchar(20) not null,
  state varchar(20) not null,
  attempts integer not null,
  last_error ${long},
  external_ref ${long},
  data ${long},
  updated_at varchar(40) not null
);
create index ${exists} sandprint_jobs_receipt on ${STORE_TABLES.jobs} (receipt_id);

create table ${exists} ${STORE_TABLES.erased} (
  id ${id} primary key,
  user_hash ${id} not null,
  erased_at varchar(40) not null
);
`.replace(/create index if not exists (\w+) on (\w+) \((\w+)\);/g, (line, name, table, column) =>
    dialect === "mysql" ? `create index ${name} on ${table} (${column});` : line,
  );
}

export type RunSql = (text: string, params: unknown[]) => Promise<Row[]>;

const JOB_COLUMNS = ["id", "receipt_id", "target", "kind", "state", "attempts", "last_error", "external_ref", "data", "updated_at"] as const;

function toJob(row: Row): StoredJob {
  return {
    id: String(row.id),
    receiptId: String(row.receipt_id),
    target: String(row.target),
    kind: row.kind as StoredJob["kind"],
    state: row.state as JobState,
    attempts: Number(row.attempts),
    lastError: (row.last_error as string | null) ?? null,
    externalRef: (row.external_ref as string | null) ?? null,
    data: (row.data as string | null) ?? null,
    updatedAt: String(row.updated_at),
  };
}

function toReceipt(row: Row | undefined): StoredReceipt | null {
  if (!row) return null;
  return { id: String(row.id), userHash: String(row.user_hash), createdAt: String(row.created_at), receipt: String(row.receipt) };
}

const SNAKE: Record<string, string> = { lastError: "last_error", externalRef: "external_ref", updatedAt: "updated_at" };

export function sqlStore(run: RunSql): Store {
  const guard = async <T>(work: () => Promise<T>): Promise<T> => {
    try {
      return await work();
    } catch (error) {
      const messages: string[] = [];
      for (let e: unknown = error; e && messages.length < 5; e = (e as { cause?: unknown }).cause) messages.push(String((e as Error).message ?? e));
      if (/no such table|does not exist|doesn't exist|unknown column|no such column|unknown table/i.test(messages.join(" "))) {
        throw new StoreMissingError(error);
      }
      throw error;
    }
  };

  return {
    findReceiptByUser: (userHash) =>
      guard(async () => toReceipt((await run(`select * from ${STORE_TABLES.receipts} where user_hash = ? order by created_at desc`, [userHash]))[0])),
    getReceipt: (id) => guard(async () => toReceipt((await run(`select * from ${STORE_TABLES.receipts} where id = ?`, [id]))[0])),
    insertReceipt: (r) =>
      guard(async () => {
        await run(`insert into ${STORE_TABLES.receipts} (id, user_hash, created_at, receipt) values (?, ?, ?, ?)`, [r.id, r.userHash, r.createdAt, r.receipt]);
      }),
    updateReceipt: (id, receipt) =>
      guard(async () => {
        await run(`update ${STORE_TABLES.receipts} set receipt = ? where id = ?`, [receipt, id]);
      }),
    insertJobs: (jobs) =>
      guard(async () => {
        for (const job of jobs) {
          await run(`insert into ${STORE_TABLES.jobs} (${JOB_COLUMNS.join(", ")}) values (${JOB_COLUMNS.map(() => "?").join(", ")})`, [
            job.id,
            job.receiptId,
            job.target,
            job.kind,
            job.state,
            job.attempts,
            job.lastError,
            job.externalRef,
            job.data,
            job.updatedAt,
          ]);
        }
      }),
    updateJob: (id, fields) =>
      guard(async () => {
        const entries = Object.entries(fields).filter(([, v]) => v !== undefined);
        if (entries.length === 0) return;
        await run(`update ${STORE_TABLES.jobs} set ${entries.map(([k]) => `${SNAKE[k] ?? k} = ?`).join(", ")} where id = ?`, [
          ...entries.map(([, v]) => v),
          id,
        ]);
      }),
    listJobs: (filter) =>
      guard(async () => {
        const where: string[] = [];
        const params: unknown[] = [];
        if (filter.receiptId) {
          where.push("receipt_id = ?");
          params.push(filter.receiptId);
        }
        if (filter.states?.length) {
          where.push(`state in (${filter.states.map(() => "?").join(", ")})`);
          params.push(...filter.states);
        }
        const rows = await run(`select * from ${STORE_TABLES.jobs}${where.length ? ` where ${where.join(" and ")}` : ""} order by id`, params);
        return rows.map(toJob);
      }),
    markErased: (userHash, erasedAt) =>
      guard(async () => {
        await run(`delete from ${STORE_TABLES.erased} where user_hash = ?`, [userHash]);
        await run(`insert into ${STORE_TABLES.erased} (id, user_hash, erased_at) values (?, ?, ?)`, [userHash, userHash, erasedAt]);
      }),
    listErased: (since) =>
      guard(async () => {
        const rows = since
          ? await run(`select * from ${STORE_TABLES.erased} where erased_at >= ? order by erased_at`, [since])
          : await run(`select * from ${STORE_TABLES.erased} order by erased_at`, []);
        return rows.map((r) => ({ userHash: String(r.user_hash), erasedAt: String(r.erased_at) }));
      }),
  };
}

export const noStore: Store = {
  findReceiptByUser: async () => null,
  getReceipt: async () => null,
  insertReceipt: async () => undefined,
  updateReceipt: async () => undefined,
  insertJobs: async () => undefined,
  updateJob: async () => undefined,
  listJobs: async () => [],
  markErased: async () => undefined,
  listErased: async () => [],
};

export function prismaModels(provider: "postgresql" | "mysql" | "sqlite"): string {
  const long = provider === "mysql" ? " @db.MediumText" : "";
  const id = provider === "sqlite" ? "" : " @db.VarChar(255)";
  const short = provider === "sqlite" ? "" : " @db.VarChar(40)";
  const kind = provider === "sqlite" ? "" : " @db.VarChar(20)";
  return `model SandprintReceipt {
  id        String @id${id}
  userHash  String @map("user_hash")${id}
  createdAt String @map("created_at")${short}
  receipt   String${long}

  @@index([userHash], map: "sandprint_receipts_user_hash")
  @@map("sandprint_receipts")
}

model SandprintJob {
  id          String  @id${id}
  receiptId   String  @map("receipt_id")${id}
  target      String${id}
  kind        String${kind}
  state       String${kind}
  attempts    Int
  lastError   String? @map("last_error")${long}
  externalRef String? @map("external_ref")${long}
  data        String?${long}
  updatedAt   String  @map("updated_at")${short}

  @@index([receiptId], map: "sandprint_jobs_receipt")
  @@map("sandprint_jobs")
}

model SandprintErased {
  id       String @id${id}
  userHash String @map("user_hash")${id}
  erasedAt String @map("erased_at")${short}

  @@map("sandprint_erased")
}
`;
}

export function numbered(text: string): string {
  let n = 0;
  return text.replace(/\?/g, () => `$${++n}`);
}
