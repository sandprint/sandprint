import type { DataSource, EntityManager, EntityMetadata, EntityTarget, ObjectLiteral } from "typeorm";
import type { ColumnMetadata } from "typeorm/metadata/ColumnMetadata.js";
import type { DbAdapter, DbTx, Row } from "../core/types.js";

export interface TypeOrmLink {
  entity: EntityTarget<ObjectLiteral>;
  column: string;
}

export interface TypeOrmPath {
  readonly sandprintPath: readonly TypeOrmLink[];
}

export type TypeOrmRuleLink = TypeOrmLink | TypeOrmPath;

export function link(entity: EntityTarget<ObjectLiteral>, column: string): TypeOrmLink {
  return { entity, column };
}

export function path(...steps: TypeOrmLink[]): TypeOrmPath {
  if (steps.length < 2) throw new Error('Sandprint: path() needs at least two links, for example path(link("Message", "chat"), link("Chat", "user"))');
  return { sandprintPath: steps };
}

function isPath(l: TypeOrmRuleLink): l is TypeOrmPath {
  return Array.isArray((l as TypeOrmPath).sandprintPath);
}

function resolve(manager: EntityManager, l: TypeOrmLink): { meta: EntityMetadata; column: ColumnMetadata } {
  const meta = manager.connection.getMetadata(l.entity);
  const columns = meta.findColumnsWithPropertyPath(l.column);
  const column = columns[0];
  if (!column || columns.length > 1) {
    throw new Error(`Sandprint: "${meta.name}.${l.column}" must be one column or a many-to-one relation with one join column`);
  }
  return { meta, column };
}

function referenced(column: ColumnMetadata, from: EntityMetadata, to: EntityMetadata): string {
  if (column.referencedColumn && column.referencedColumn.entityMetadata.tablePath === to.tablePath) return column.referencedColumn.databaseName;
  const primary = to.primaryColumns;
  if (primary.length === 1) return primary[0]!.databaseName;
  throw new Error(`Sandprint: path step "${from.name}.${column.propertyPath}" must point to an entity with one primary key`);
}

function makeTx(manager: EntityManager): DbTx<TypeOrmRuleLink> {
  const escape = (name: string) => manager.connection.driver.escape(name);
  const table = (meta: EntityMetadata) => meta.tablePath.split(".").map(escape).join(".");

  function first(l: TypeOrmRuleLink): TypeOrmLink {
    return isPath(l) ? l.sandprintPath[0]! : l;
  }

  function condition(l: TypeOrmRuleLink, prefix: string): string {
    const steps = isPath(l) ? l.sandprintPath : [l];
    const resolved = steps.map((s) => resolve(manager, s));
    const last = resolved[resolved.length - 1]!;
    let inner = `${escape(`sp${resolved.length - 1}`)}.${escape(last.column.databaseName)} = :sandprintUserId`;
    for (let i = resolved.length - 2; i >= 0; i--) {
      const next = resolved[i + 1]!;
      const alias = escape(`sp${i + 1}`);
      const target = referenced(resolved[i]!.column, resolved[i]!.meta, next.meta);
      const column = i === 0 ? `${prefix}${escape(resolved[0]!.column.databaseName)}` : `${escape(`sp${i}`)}.${escape(resolved[i]!.column.databaseName)}`;
      inner = `${column} IN (SELECT ${alias}.${escape(target)} FROM ${table(next.meta)} ${alias} WHERE ${inner})`;
    }
    return resolved.length === 1 ? `${prefix}${escape(last.column.databaseName)} = :sandprintUserId` : inner;
  }

  async function count(l: TypeOrmRuleLink, userId: string): Promise<number> {
    const { meta } = resolve(manager, first(l));
    return manager.createQueryBuilder(meta.target, "t").where(condition(l, `${escape("t")}.`), { sandprintUserId: userId }).getCount();
  }

  return {
    count,
    async select(l, userId) {
      const { meta } = resolve(manager, first(l));
      const rows = await manager.createQueryBuilder(meta.target, "t").where(condition(l, `${escape("t")}.`), { sandprintUserId: userId }).getMany();
      return rows.map((r) => ({ ...r }) as Row);
    },
    async update(l, userId, values, options) {
      const rows = await count(l, userId);
      if (rows === 0) return 0;
      const { meta } = resolve(manager, first(l));
      const set: Row = { ...values };
      if (options?.unlink && !isPath(l)) set[l.column] = null;
      if (Object.keys(set).length === 0) return rows;
      await manager.createQueryBuilder().update(meta.target).set(set).where(condition(l, ""), { sandprintUserId: userId }).execute();
      return rows;
    },
    async delete(l, userId) {
      const rows = await count(l, userId);
      if (rows === 0) return 0;
      const { meta } = resolve(manager, first(l));
      await manager.createQueryBuilder().delete().from(meta.target).where(condition(l, ""), { sandprintUserId: userId }).execute();
      return rows;
    },
  };
}

export function typeormAdapter(dataSource: DataSource): DbAdapter<TypeOrmRuleLink> {
  return {
    ...makeTx(dataSource.manager),
    transaction: (fn) => dataSource.transaction((manager) => fn(makeTx(manager))),
  };
}
