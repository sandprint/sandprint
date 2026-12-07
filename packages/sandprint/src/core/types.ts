export type Action = "delete" | "anonymize" | "keep" | "transferOrDelete";

export type Row = Record<string, unknown>;

export type TransferOutcome = "transferred" | "delete" | "needs_decision";

export interface DbTx<L> {
  count(link: L, userId: string): Promise<number>;
  select(link: L, userId: string): Promise<Row[]>;
  update(link: L, userId: string, values: Row, options?: { unlink?: boolean }): Promise<number>;
  delete(link: L, userId: string): Promise<number>;
}

export interface DbAdapter<L> extends DbTx<L> {
  transaction<T>(fn: (tx: DbTx<L>) => Promise<T>): Promise<T>;
}

export interface StorageTarget {
  name: string;
  erase(rows: Row[]): Promise<ServiceResult>;
  export?(rows: Row[]): Promise<unknown>;
}

interface BaseRule<L> {
  link: L;
  after?: string[];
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

export interface TransferOrDeleteRule<L> extends BaseRule<L> {
  action: "transferOrDelete";
  resolve(input: { userId: string; tx: DbTx<L> }): Promise<TransferOutcome>;
}

export type TableRule<L> = DeleteRule<L> | AnonymizeRule<L> | KeepRule<L> | TransferOrDeleteRule<L>;

export type ServiceState = "pending" | "requested" | "accepted" | "confirmed" | "failed" | "manual";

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
  user: { link: L };
  tables: Record<string, TableRule<L>>;
  services?: Connector[];
  receipts: {
    privateKey: string;
    salt: string;
  };
  retries?: number;
  fetch?: typeof fetch;
  check?: {
    ignore?: Record<string, string>;
  };
}

export interface PlanItem {
  table: string;
  action: Action;
  rows: number;
}

export interface Plan {
  tables: PlanItem[];
  services: { name: string; id: string | null }[];
  summary: string;
}

export interface ReceiptPayload {
  id: string;
  userHash: string;
  createdAt: string;
  reason?: string;
  tables: { table: string; action: Action | "transferred"; rows: number; reason?: string; stripped?: string[] }[];
  services: { name: string; state: ServiceState; ref?: string; note?: string }[];
  verified: boolean;
  version: string;
}

export interface Receipt extends ReceiptPayload {
  signature: string;
}

export interface EraseOptions {
  reason?: string;
}

export interface ExportResult {
  createdAt: string;
  tables: Record<string, Row[]>;
  services: Record<string, unknown>;
}
