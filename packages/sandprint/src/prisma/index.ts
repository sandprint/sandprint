import { didYouMean } from "../core/closest.js";
import { numbered, type RunSql, sqlStore } from "../core/store.js";
import type { DbAdapter, DbTx, Row } from "../core/types.js";

export interface PrismaLink {
  model: string;
  field: string;
  match?: Row;
  filter?: Row;
}

type Delegate = {
  count(args: { where: Row }): Promise<number>;
  findMany(args: { where: Row }): Promise<Row[]>;
  updateMany(args: { where: Row; data: Row }): Promise<{ count: number }>;
  deleteMany(args: { where: Row }): Promise<{ count: number }>;
};

export interface PrismaLike {
  $transaction<T>(fn: (tx: unknown) => Promise<T>, options?: { maxWait?: number; timeout?: number; isolationLevel?: "Serializable" }): Promise<T>;
}

export function link(model: string, field: string): PrismaLink {
  return { model, field };
}

type DataModel = {
  models: Record<
    string,
    {
      dbName?: string | null;
      fields: { name: string; kind: string; type: string; relationName?: string; dbName?: string | null; nativeType?: [string, unknown[]] | null }[];
    }
  >;
};

function fieldType(model: DataModel | undefined, start: string, path: string): string | undefined {
  let current = start;
  const parts = path.split(".");
  for (const [i, name] of parts.entries()) {
    const field = model?.models[current]?.fields.find((f) => f.name === name);
    if (!field) return undefined;
    if (i === parts.length - 1) return field.type;
    current = field.type;
  }
  return undefined;
}

function runner(client: unknown, provider: string | undefined): RunSql {
  const raw = client as {
    $queryRawUnsafe(query: string, ...values: unknown[]): Promise<Row[]>;
    $executeRawUnsafe(query: string, ...values: unknown[]): Promise<number>;
  };
  const postgres = provider === "postgresql" || provider === "postgres" || provider === "cockroachdb";
  return async (text, params) => {
    const query = postgres ? numbered(text) : text;
    if (/^\s*select/i.test(text)) return raw.$queryRawUnsafe(query, ...params);
    await raw.$executeRawUnsafe(query, ...params);
    return [];
  };
}

function makeTx(client: unknown, dataModel: DataModel | undefined, provider: string | undefined): DbTx<PrismaLink> {
  function delegate(model: string): Delegate {
    const key = model.charAt(0).toLowerCase() + model.slice(1);
    const found = (client as Record<string, Delegate | undefined>)[key];
    if (!found) throw new Error(`Sandprint: Prisma model "${model}" not found on the client`);
    return found;
  }

  const value = (l: PrismaLink, userId: string): unknown => {
    const type = fieldType(dataModel, l.model, l.field);
    if (type === "Int" && /^-?\d+$/.test(userId)) return Number(userId);
    if (type === "BigInt" && /^-?\d+$/.test(userId)) return BigInt(userId);
    return userId;
  };

  const where = (l: PrismaLink, userId: string): Row => ({
    ...(l.match ??
      (l.field
        .split(".")
        .reverse()
        .reduce<unknown>((inner, key) => ({ [key]: inner }), value(l, userId)) as Row)),
    ...l.filter,
  });

  const direct = (l: PrismaLink) => !l.field.includes(".");

  async function lock(l: PrismaLink, userId: string): Promise<void> {
    const postgres = provider === "postgresql" || provider === "postgres" || provider === "cockroachdb";
    if ((!postgres && provider !== "mysql") || !direct(l)) return;
    const model = dataModel?.models[l.model];
    const field = model?.fields.find((f) => f.name === l.field);
    if (!model || !field) return;
    const q = (name: string) => (postgres ? `"${name.replace(/"/g, '""')}"` : `\`${name.replace(/`/g, "``")}\``);
    const cast = postgres && field.nativeType?.[0] === "Uuid" ? "::uuid" : "";
    await runner(client, provider)(`select 1 from ${q(model.dbName ?? l.model)} where ${q(field.dbName ?? field.name)} = ?${cast} for update`, [
      value(l, userId),
    ]);
  }

  return {
    lock,
    raw: client,
    store: sqlStore(runner(client, provider)),
    sql: prismaDialect(provider) ? { dialect: prismaDialect(provider)!, run: runner(client, provider) } : undefined,
    count: (l, userId) => delegate(l.model).count({ where: where(l, userId) }),
    select: (l, userId) => delegate(l.model).findMany({ where: where(l, userId) }),
    async update(l, userId, values, options) {
      const data: Row = { ...values };
      if (options?.relink !== undefined) {
        if (!direct(l)) throw new Error(`Sandprint: cannot transfer rows of "${l.model}" through a relation path. Link it with a direct field`);
        data[l.field] = value(l, String(options.relink));
      } else if (options?.unlink && direct(l)) {
        data[l.field] = null;
      }
      if (Object.keys(data).length === 0) return delegate(l.model).count({ where: where(l, userId) });
      return (await delegate(l.model).updateMany({ where: where(l, userId), data })).count;
    },
    delete: async (l, userId) => (await delegate(l.model).deleteMany({ where: where(l, userId) })).count,
    byKeys(l, rows, key) {
      const fields = key?.length ? key : ["id"];
      const missing = fields.filter((f) => rows.some((row) => !(f in row)));
      if (missing.length > 0) throw new Error(`Sandprint: model "${l.model}" rows have no "${missing.join(", ")}". Pass key in its rule`);
      const match =
        fields.length === 1
          ? { [fields[0]!]: { in: rows.map((row) => row[fields[0]!]) } }
          : { OR: rows.map((row) => Object.fromEntries(fields.map((f) => [f, row[f]]))) };
      return { ...l, match };
    },
    async values(l) {
      if (!direct(l)) throw new Error("Sandprint: the user link must be a field");
      const rows = await (delegate(l.model) as unknown as { findMany(args: { select: Row }): Promise<Row[]> }).findMany({ select: { [l.field]: true } });
      return rows.map((r) => r[l.field]);
    },
  };
}

function prismaDialect(provider: string | undefined): "postgres" | "mysql" | "sqlite" | undefined {
  if (provider === "postgresql" || provider === "postgres" || provider === "cockroachdb") return "postgres";
  if (provider === "mysql") return "mysql";
  if (provider === "sqlite") return "sqlite";
  return undefined;
}

export function prismaAdapter(client: PrismaLike): DbAdapter<PrismaLink> {
  const internals = client as { _runtimeDataModel?: DataModel; _activeProvider?: string };
  const dataModel = internals._runtimeDataModel;
  const provider = internals._activeProvider;
  return {
    ...makeTx(client, dataModel, provider),
    describe: (l) => `${l.model}.${l.field}${l.filter ? ` where ${JSON.stringify(l.filter)}` : ""}`,
    checkLink(l) {
      if (!dataModel) return undefined;
      const model = dataModel.models[l.model];
      if (!model) return `Prisma model "${l.model}" not found.${didYouMean(l.model, Object.keys(dataModel.models))}`;
      const first = l.field.split(".")[0]!;
      if (!model.fields.some((f) => f.name === first))
        return `"${l.model}" has no field "${first}".${didYouMean(
          first,
          model.fields.map((f) => f.name),
        )}`;
      return undefined;
    },
    filter(l, where) {
      if (l.match || l.filter) throw new Error("Sandprint: where can only be used on a link()");
      const fields = dataModel?.models[l.model]?.fields;
      for (const key of Object.keys(where)) {
        if (fields && !fields.some((f) => f.name === key)) throw new Error(`Sandprint: where uses "${key}", which is not a field of "${l.model}"`);
      }
      return { ...l, filter: where };
    },
    route(l) {
      const through: string[] = [];
      let current = l.model;
      for (const name of l.field.split(".").slice(0, -1)) {
        const next = dataModel?.models[current]?.fields.find((f) => f.name === name && f.kind === "object")?.type;
        if (!next) break;
        through.push(next);
        current = next;
      }
      return { table: l.model, through };
    },
    transaction: (fn, options) =>
      client.$transaction((tx) => fn(makeTx(tx, dataModel, provider)), {
        maxWait: 10_000,
        timeout: 120_000,
        ...(options?.isolation ? { isolationLevel: "Serializable" } : {}),
      }),
    close: async () => {
      await (client as { $disconnect?: () => Promise<void> }).$disconnect?.();
    },
  };
}
