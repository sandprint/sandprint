import type { DataSource, EntityManager, EntityMetadata, EntityTarget, ObjectLiteral } from "typeorm";
import type { ColumnMetadata } from "typeorm/metadata/ColumnMetadata.js";
import { didYouMean } from "../core/closest.js";
import { numbered, type RunSql, sqlStore } from "../core/store.js";
import type { DbAdapter, DbTx, Row, WhereValue } from "../core/types.js";

export interface TypeOrmLink {
  entity: EntityTarget<ObjectLiteral>;
  column: string;
}

export interface TypeOrmPath {
  readonly sandprintPath: readonly TypeOrmLink[];
}

export interface TypeOrmKeyed {
  readonly sandprintKeyed: { base: TypeOrmRuleLink; properties: string[]; rows: unknown[][] };
}

export interface TypeOrmFiltered {
  readonly sandprintFiltered: { base: TypeOrmLink | TypeOrmPath; where: Record<string, WhereValue> };
}

export type TypeOrmRuleLink = TypeOrmLink | TypeOrmPath | TypeOrmKeyed | TypeOrmFiltered;

function isFiltered(l: TypeOrmRuleLink): l is TypeOrmFiltered {
  return Boolean((l as TypeOrmFiltered).sandprintFiltered);
}

function unfiltered(l: TypeOrmRuleLink): TypeOrmRuleLink {
  return isFiltered(l) ? l.sandprintFiltered.base : l;
}

export function link(entity: EntityTarget<ObjectLiteral>, column: string): TypeOrmLink {
  return { entity, column };
}

export function path(...steps: TypeOrmLink[]): TypeOrmPath {
  if (steps.length < 2) throw new Error('Sandprint: path() needs at least two links, for example path(link("Message", "chat"), link("Chat", "user"))');
  return { sandprintPath: steps };
}

function entityName(entity: EntityTarget<ObjectLiteral>): string {
  if (typeof entity === "string") return entity;
  const named = entity as { name?: string; options?: { name?: string } };
  return named.options?.name ?? named.name ?? "entity";
}

function describeLink(l: TypeOrmRuleLink): string {
  if ("sandprintKeyed" in l) return describeLink(l.sandprintKeyed.base);
  if ("sandprintFiltered" in l) return `${describeLink(l.sandprintFiltered.base)} where ${JSON.stringify(l.sandprintFiltered.where)}`;
  const steps = "sandprintPath" in l ? l.sandprintPath : [l];
  return steps.map((s) => `${entityName(s.entity)}.${s.column}`).join(" > ");
}

function isPath(l: TypeOrmRuleLink): l is TypeOrmPath {
  return Array.isArray((l as TypeOrmPath).sandprintPath);
}

function isKeyed(l: TypeOrmRuleLink): l is TypeOrmKeyed {
  return Boolean((l as TypeOrmKeyed).sandprintKeyed);
}

function resolve(manager: EntityManager, l: TypeOrmLink): { meta: EntityMetadata; column: ColumnMetadata } {
  if (!manager.connection.hasMetadata(l.entity)) {
    const name = entityName(l.entity);
    const known = manager.connection.entityMetadatas.flatMap((m) => [m.name, m.tableName]);
    throw new Error(`Sandprint: entity "${name}" is not in this data source.${didYouMean(name, known)}`);
  }
  const meta = manager.connection.getMetadata(l.entity);
  const columns = meta.findColumnsWithPropertyPath(l.column);
  const column = columns[0];
  if (columns.length === 0) {
    throw new Error(
      `Sandprint: "${meta.name}" has no column "${l.column}".${didYouMean(
        l.column,
        meta.columns.map((c) => c.propertyPath),
      )}`,
    );
  }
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

function runner(manager: EntityManager): RunSql {
  const type = manager.connection.options.type;
  const postgres = type === "postgres" || type === "cockroachdb" || type === "aurora-postgres";
  return async (text, params) => {
    const result = await manager.query(postgres ? numbered(text) : text, params);
    return Array.isArray(result) ? (result as Row[]) : [];
  };
}

function makeTx(manager: EntityManager): DbTx<TypeOrmRuleLink> {
  const quote = (name: string) => manager.connection.driver.escape(name);
  const table = (meta: EntityMetadata) => meta.tablePath.split(".").map(quote).join(".");

  function first(l: TypeOrmRuleLink): TypeOrmLink {
    if (isKeyed(l)) return first(l.sandprintKeyed.base);
    if (isFiltered(l)) return first(l.sandprintFiltered.base);
    return isPath(l) ? l.sandprintPath[0]! : l;
  }

  function direct(l: TypeOrmRuleLink): TypeOrmLink | null {
    const base = unfiltered(isKeyed(l) ? l.sandprintKeyed.base : l);
    return isPath(base) || isKeyed(base) || isFiltered(base) ? null : base;
  }

  function condition(l: TypeOrmRuleLink, prefix: string, userId: string): { where: string; params: Row } {
    if (isFiltered(l)) {
      const { base, where } = l.sandprintFiltered;
      const inner = condition(base, prefix, userId);
      const { meta } = resolve(manager, first(base));
      const params: Row = { ...inner.params };
      const parts = Object.entries(where).map(([property, value], i) => {
        const column = meta.findColumnWithPropertyPath(property);
        if (!column) throw new Error(`Sandprint: where uses "${property}", which is not a column of "${meta.name}"`);
        const name = `${prefix}${quote(column.databaseName)}`;
        if (value === null) return `${name} IS NULL`;
        params[`sandprintWhere${i}`] = value;
        return `${name} = :sandprintWhere${i}`;
      });
      return { where: `(${inner.where}) AND ${parts.join(" AND ")}`, params };
    }
    if (isKeyed(l)) {
      const { meta } = resolve(manager, first(l));
      const params: Row = {};
      const { properties, rows } = l.sandprintKeyed;
      const names = properties.map((property) => {
        const column = meta.findColumnWithPropertyPath(property);
        if (!column) throw new Error(`Sandprint: "${meta.name}.${property}" is not a column`);
        return `${prefix}${quote(column.databaseName)}`;
      });
      if (rows.length === 0) return { where: "1 = 0", params };
      if (names.length === 1) {
        params.sandprintKeys = rows.map((r) => r[0]);
        return { where: `${names[0]} IN (:...sandprintKeys)`, params };
      }
      const parts = rows.map((r, i) => {
        const cells = names.map((name, j) => {
          params[`sandprintKey${i}_${j}`] = r[j];
          return `${name} = :sandprintKey${i}_${j}`;
        });
        return `(${cells.join(" AND ")})`;
      });
      return { where: `(${parts.join(" OR ")})`, params };
    }
    const steps = isPath(l) ? l.sandprintPath : [l];
    const resolved = steps.map((s) => resolve(manager, s));
    const last = resolved[resolved.length - 1]!;
    const params = { sandprintUserId: userId };
    if (resolved.length === 1) return { where: `${prefix}${quote(last.column.databaseName)} = :sandprintUserId`, params };
    let inner = `${quote(`sp${resolved.length - 1}`)}.${quote(last.column.databaseName)} = :sandprintUserId`;
    for (let i = resolved.length - 2; i >= 0; i--) {
      const next = resolved[i + 1]!;
      const alias = quote(`sp${i + 1}`);
      const target = referenced(resolved[i]!.column, resolved[i]!.meta, next.meta);
      const column = i === 0 ? `${prefix}${quote(resolved[0]!.column.databaseName)}` : `${quote(`sp${i}`)}.${quote(resolved[i]!.column.databaseName)}`;
      inner = `${column} IN (SELECT ${alias}.${quote(target)} FROM ${table(next.meta)} ${alias} WHERE ${inner})`;
    }
    return { where: inner, params };
  }

  async function count(l: TypeOrmRuleLink, userId: string): Promise<number> {
    const { meta } = resolve(manager, first(l));
    const { where, params } = condition(l, `${quote("t")}.`, userId);
    return manager.createQueryBuilder(meta.target, "t").withDeleted().where(where, params).getCount();
  }

  return {
    raw: manager,
    store: sqlStore(runner(manager)),
    get sql() {
      const type = manager.connection.options.type as string;
      const dialect: "postgres" | "mysql" | "sqlite" | undefined = ["postgres", "cockroachdb", "aurora-postgres"].includes(type)
        ? "postgres"
        : ["mysql", "mariadb", "aurora-mysql"].includes(type)
          ? "mysql"
          : ["sqlite", "better-sqlite3", "sqljs", "capacitor", "cordova", "expo", "nativescript", "react-native"].includes(type)
            ? "sqlite"
            : undefined;
      return dialect ? { dialect, run: runner(manager) } : undefined;
    },
    count,
    async lock(l, userId) {
      const type = manager.connection.options.type as string;
      if (!["postgres", "cockroachdb", "aurora-postgres", "mysql", "mariadb", "aurora-mysql"].includes(type)) return;
      const { meta } = resolve(manager, first(l));
      const { where, params } = condition(l, `${quote("t")}.`, userId);
      await manager.createQueryBuilder(meta.target, "t").withDeleted().select("1", "locked").where(where, params).setLock("pessimistic_write").getRawMany();
    },
    async select(l, userId) {
      const { meta } = resolve(manager, first(l));
      const { where, params } = condition(l, `${quote("t")}.`, userId);
      const rows = await manager.createQueryBuilder(meta.target, "t").withDeleted().where(where, params).loadAllRelationIds().getMany();
      return rows.map((r) => ({ ...r }) as Row);
    },
    async update(l, userId, values, options) {
      const rows = await count(l, userId);
      if (rows === 0) return 0;
      const { meta } = resolve(manager, first(l));
      const set: Row = { ...values };
      const column = direct(l);
      if (options?.relink !== undefined) {
        if (!column) throw new Error(`Sandprint: cannot transfer rows of "${meta.name}" through a path. Link it with a direct column`);
        const target = resolve(manager, column).column;
        set[column.column] = target.relationMetadata ? { [target.referencedColumn?.propertyName ?? "id"]: options.relink } : options.relink;
      } else if (options?.unlink && column) {
        set[column.column] = null;
      }
      if (Object.keys(set).length === 0) return rows;
      const { where, params } = condition(l, "", userId);
      await manager.createQueryBuilder().update(meta.target).set(set).where(where, params).execute();
      return rows;
    },
    async delete(l, userId) {
      const rows = await count(l, userId);
      if (rows === 0) return 0;
      const { meta } = resolve(manager, first(l));
      const { where, params } = condition(l, "", userId);
      await manager.createQueryBuilder().delete().from(meta.target).where(where, params).execute();
      return rows;
    },
    byKeys(l, rows, key) {
      const { meta } = resolve(manager, first(l));
      const properties = key?.length ? key : meta.primaryColumns.map((c) => c.propertyPath);
      if (properties.length === 0) throw new Error(`Sandprint: entity "${meta.name}" has no primary key. Pass key in its rule`);
      return { sandprintKeyed: { base: l, properties, rows: rows.map((row) => properties.map((p) => row[p])) } };
    },
    async values(l) {
      const column = direct(l);
      if (!column) throw new Error("Sandprint: the user link must be a column");
      const { meta, column: meta2 } = resolve(manager, column);
      const rows = (await manager
        .createQueryBuilder(meta.target, "t")
        .withDeleted()
        .select(`${quote("t")}.${quote(meta2.databaseName)}`, "value")
        .getRawMany()) as { value: unknown }[];
      return rows.map((r) => r.value);
    },
  };
}

export function typeormAdapter(dataSource: DataSource): DbAdapter<TypeOrmRuleLink> {
  return {
    ...makeTx(dataSource.manager),
    describe: describeLink,
    filter(l, where) {
      if (isKeyed(l) || isFiltered(l)) throw new Error("Sandprint: where can only be used on a link() or path()");
      return { sandprintFiltered: { base: l, where } };
    },
    route(l) {
      const base = unfiltered(isKeyed(l) ? l.sandprintKeyed.base : l);
      const steps = (isPath(base) ? base.sandprintPath : [base]) as TypeOrmLink[];
      const name = (s: TypeOrmLink) => (dataSource.hasMetadata(s.entity) ? dataSource.getMetadata(s.entity).tableName : entityName(s.entity));
      return { table: name(steps[0]!), through: steps.slice(1).map(name) };
    },
    transaction: (fn, options) => {
      const sqlite = ["sqlite", "better-sqlite3", "sqljs", "capacitor", "cordova", "expo", "nativescript", "react-native"].includes(dataSource.options.type);
      return options?.isolation && !sqlite
        ? dataSource.transaction("SERIALIZABLE", (manager) => fn(makeTx(manager)))
        : dataSource.transaction((manager) => fn(makeTx(manager)));
    },
    async connect() {
      if (!dataSource.isInitialized) await dataSource.initialize();
    },
    async close() {
      if (dataSource.isInitialized) await dataSource.destroy();
    },
  };
}
