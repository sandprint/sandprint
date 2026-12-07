import type { DataSource, EntityManager, EntityMetadata, EntityTarget, ObjectLiteral } from "typeorm";
import type { DbAdapter, DbTx, Row } from "../core/types.js";

export interface TypeOrmLink {
  entity: EntityTarget<ObjectLiteral>;
  column: string;
}

export function link(entity: EntityTarget<ObjectLiteral>, column: string): TypeOrmLink {
  return { entity, column };
}

function resolve(manager: EntityManager, l: TypeOrmLink): { meta: EntityMetadata; dbColumn: string } {
  const meta = manager.connection.getMetadata(l.entity);
  const columns = meta.findColumnsWithPropertyPath(l.column);
  const column = columns[0];
  if (!column || columns.length > 1) {
    throw new Error(`Sandprint: "${meta.name}.${l.column}" must be one column or a many-to-one relation with one join column`);
  }
  return { meta, dbColumn: column.databaseName };
}

function makeTx(manager: EntityManager): DbTx<TypeOrmLink> {
  function where(l: TypeOrmLink) {
    const { meta, dbColumn } = resolve(manager, l);
    const qb = manager.createQueryBuilder();
    return { meta, condition: `${qb.escape(dbColumn)} = :sandprintUserId` };
  }

  async function count(l: TypeOrmLink, userId: string): Promise<number> {
    const { meta, dbColumn } = resolve(manager, l);
    const qb = manager.createQueryBuilder(meta.target, "t");
    return qb.where(`${qb.escape("t")}.${qb.escape(dbColumn)} = :sandprintUserId`, { sandprintUserId: userId }).getCount();
  }

  return {
    count,
    async select(l, userId) {
      const { meta, dbColumn } = resolve(manager, l);
      const qb = manager.createQueryBuilder(meta.target, "t");
      const rows = await qb.where(`${qb.escape("t")}.${qb.escape(dbColumn)} = :sandprintUserId`, { sandprintUserId: userId }).getMany();
      return rows.map((r) => ({ ...r }) as Row);
    },
    async update(l, userId, values, options) {
      const rows = await count(l, userId);
      if (rows === 0) return 0;
      const { meta, condition } = where(l);
      const set: Row = { ...values };
      if (options?.unlink) set[l.column] = null;
      await manager.createQueryBuilder().update(meta.target).set(set).where(condition, { sandprintUserId: userId }).execute();
      return rows;
    },
    async delete(l, userId) {
      const rows = await count(l, userId);
      if (rows === 0) return 0;
      const { meta, condition } = where(l);
      await manager.createQueryBuilder().delete().from(meta.target).where(condition, { sandprintUserId: userId }).execute();
      return rows;
    },
  };
}

export function typeormAdapter(dataSource: DataSource): DbAdapter<TypeOrmLink> {
  return {
    ...makeTx(dataSource.manager),
    transaction: (fn) => dataSource.transaction((manager) => fn(makeTx(manager))),
  };
}
