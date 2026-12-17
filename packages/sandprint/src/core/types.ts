export type Action = "delete" | "anonymize" | "keep" | "unlink" | "transferOrDelete";

export type Row = Record<string, unknown>;

export type TransferOutcome = { transferTo: string | number } | "delete" | "needs_decision";

export interface UpdateOptions {
  unlink?: boolean;
  relink?: string | number;
}

export interface DbTx<L> {
  readonly raw: unknown;
  readonly store: Store;
  count(link: L, userId: string): Promise<number>;
  select(link: L, userId: string): Promise<Row[]>;
  update(link: L, userId: string, values: Row, options?: UpdateOptions): Promise<number>;
  delete(link: L, userId: string): Promise<number>;
  byKeys(link: L, rows: Row[], key?: string[]): L;
  values(link: L): Promise<unknown[]>;
  lock?(link: L, userId: string): Promise<void>;
  sql?: { dialect: "postgres" | "mysql" | "sqlite"; run(text: string, params: unknown[]): Promise<Row[]> };
}

export interface DbAdapter<L> extends DbTx<L> {
  transaction<T>(fn: (tx: DbTx<L>) => Promise<T>, options?: { isolation?: "serializable" }): Promise<T>;
  describe?(link: L): string;
  route?(link: L): { table: string; through: string[] };
  filter?(link: L, where: Record<string, WhereValue>): L;
  checkLink?(link: L): string | undefined;
  connect?(): Promise<void>;
  close?(): Promise<void>;
}

export type JobState = "pending" | "requested" | "accepted" | "confirmed" | "failed" | "manual";

export interface StoredReceipt {
  id: string;
  userHash: string;
  createdAt: string;
  receipt: string;
}

export interface StoredJob {
  id: string;
  receiptId: string;
  target: string;
  kind: "service" | "storage";
  state: JobState;
  attempts: number;
  lastError: string | null;
  externalRef: string | null;
  data: string | null;
  updatedAt: string;
}

export interface Store {
  findReceiptByUser(userHash: string): Promise<StoredReceipt | null>;
  getReceipt(id: string): Promise<StoredReceipt | null>;
  insertReceipt(receipt: StoredReceipt): Promise<void>;
  updateReceipt(id: string, receipt: string): Promise<void>;
  insertJobs(jobs: StoredJob[]): Promise<void>;
  updateJob(id: string, fields: Partial<Pick<StoredJob, "state" | "attempts" | "lastError" | "externalRef" | "data" | "updatedAt">>): Promise<void>;
  listJobs(filter: { receiptId?: string; states?: JobState[] }): Promise<StoredJob[]>;
  markErased(userHash: string, erasedAt: string): Promise<void>;
  listErased(since?: string): Promise<{ userHash: string; erasedAt: string }[]>;
}

export interface StorageTarget {
  name: string;
  keys(rows: Row[]): string[];
  erase(keys: string[]): Promise<ServiceResult>;
}

export type WhereValue = string | number | boolean | null;

interface BaseRule<L> {
  link: L | L[];
  where?: Record<string, WhereValue>;
  after?: string[];
  from?: string;
  label?: string;
}

export interface DeleteRule<L> extends BaseRule<L> {
  action: "delete";
  storage?: StorageTarget;
}

export interface AnonymizeRule<L> extends BaseRule<L> {
  action: "anonymize";
  fields: Row;
  keepLink?: boolean;
}

export interface KeepRule<L> extends BaseRule<L> {
  action: "keep";
  reason: string;
  strip?: string[];
  keepLink?: boolean;
}

export interface UnlinkRule<L> extends BaseRule<L> {
  action: "unlink";
  reason?: string;
}

export interface TransferOrDeleteRule<L> extends BaseRule<L> {
  action: "transferOrDelete";
  key?: string[];
  resolve(input: { row: Row; userId: string; db: unknown }): Promise<TransferOutcome>;
}

export type TableRule<L> = DeleteRule<L> | AnonymizeRule<L> | KeepRule<L> | UnlinkRule<L> | TransferOrDeleteRule<L>;

export type ServiceState = JobState;

export interface ServiceResult {
  state: ServiceState;
  ref?: string;
  note?: string;
}

export interface ConnectorContext {
  fetch: typeof fetch;
}

export interface Connector {
  name: string;
  identify(user: Row): string | null | undefined;
  erase(id: string, ctx: ConnectorContext): Promise<ServiceResult>;
  export?(id: string, ctx: ConnectorContext): Promise<unknown>;
  suppress?(id: string, ctx: ConnectorContext): Promise<void>;
}

export interface SandprintConfig<L> {
  db: DbAdapter<L>;
  user: { link: L; clear?: string[]; show?: string[] };
  tables: Record<string, TableRule<L>>;
  services?: Connector[];
  beforeCommit?(input: { db: unknown; userId: string; receipt: ReceiptPayload; replay: boolean }): Promise<void> | void;
  receipts: {
    privateKey: string;
    salt: string;
    store?: boolean;
  };
  retries?: number;
  concurrency?: number;
  isolation?: "serializable";
  fetch?: typeof fetch;
  check?: {
    ignore?: Record<string, string>;
  };
}

export interface PlanItem {
  table: string;
  dbTable?: string;
  column?: string;
  label?: string;
  action: Action;
  rows: number;
  reason?: string;
  cleared?: string[];
  files?: number;
  transfer?: number;
  delete?: number;
}

export interface Plan {
  user: Row;
  tables: PlanItem[];
  services: { name: string; id: string | null }[];
  blocked: { table: string; rows: number }[];
  totals: { dbTable: string; rows: number; rules: number }[];
  token: string | null;
  expiresAt: string | null;
  summary: string;
}

export interface ReceiptPayload {
  id: string;
  userHash: string;
  createdAt: string;
  previewedAt?: string;
  skippedPreview?: true;
  reason?: string;
  tables: {
    table: string;
    rule?: string;
    dbTable?: string;
    column?: string;
    action: Action | "transferred";
    rows: number;
    reason?: string;
    stripped?: string[];
  }[];
  services: { name: string; state: ServiceState; ref?: string; note?: string }[];
  verified: boolean;
  verification?: { scope: "rules" | "database"; tables?: number; columns?: number };
  version: string;
}

export interface Receipt extends ReceiptPayload {
  signature: string;
}

export interface EraseOptions {
  reason?: string;
  confirm: string | null | "skip";
  strict?: boolean;
  scan?: boolean | { values?: string[] };
}

export interface ReceiptStatus {
  receipt: Receipt;
  done: boolean;
  services: { name: string; state: JobState; attempts: number; lastError: string | null; updatedAt: string }[];
}

export interface ScanHit {
  table: string;
  column: string;
  value: string;
  rows: number;
}

export interface ScanResult {
  createdAt: string;
  searched: { tables: number; columns: number };
  values: string[];
  skipped: string[];
  found: ScanHit[];
}

export interface ExportResult {
  createdAt: string;
  tables: Record<string, Row[]>;
  services: Record<string, unknown>;
}
