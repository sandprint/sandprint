import type { DbAdapter, DbTx, Row } from "../core/types.js";

export interface PrismaLink {
  model: string;
  field: string;
}

type Delegate = {
  count(args: { where: Row }): Promise<number>;
  findMany(args: { where: Row }): Promise<Row[]>;
  updateMany(args: { where: Row; data: Row }): Promise<{ count: number }>;
  deleteMany(args: { where: Row }): Promise<{ count: number }>;
};

export interface PrismaLike {
  $transaction<T>(fn: (tx: unknown) => Promise<T>): Promise<T>;
}

export function link(model: string, field: string): PrismaLink {
  return { model, field };
}

function makeTx(client: unknown): DbTx<PrismaLink> {
  function delegate(model: string): Delegate {
    const key = model.charAt(0).toLowerCase() + model.slice(1);
    const found = (client as Record<string, Delegate | undefined>)[key];
    if (!found) throw new Error(`Sandprint: Prisma model "${model}" not found on the client`);
    return found;
  }

  return {
    count: (l, userId) => delegate(l.model).count({ where: { [l.field]: userId } }),
    select: (l, userId) => delegate(l.model).findMany({ where: { [l.field]: userId } }),
    update: async (l, userId, values, options) =>
      (await delegate(l.model).updateMany({ where: { [l.field]: userId }, data: options?.unlink ? { ...values, [l.field]: null } : values })).count,
    delete: async (l, userId) => (await delegate(l.model).deleteMany({ where: { [l.field]: userId } })).count,
  };
}

export function prismaAdapter(client: PrismaLike): DbAdapter<PrismaLink> {
  return {
    ...makeTx(client),
    transaction: (fn) => client.$transaction((tx) => fn(makeTx(tx))),
  };
}
