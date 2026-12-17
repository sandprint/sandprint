import { orderTables } from "../core/graph.js";

export type SuggestedAction = "delete" | "anonymize" | "keep" | "unlink" | "transferOrDelete" | "decide";

export interface ModelColumn {
  key: string;
  dbName: string;
  primary: boolean;
  boolean?: boolean;
  notNull?: boolean;
  indexed?: boolean;
}

export interface ModelTable {
  source: number;
  ref: string;
  dbName: string;
  junction?: boolean;
  columns: ModelColumn[];
  foreignKeys: ModelForeignKey[];
}

export type OnDelete = "cascade" | "set null" | "set default" | "restrict" | "no action";

export interface ModelForeignKey {
  columnKey: string;
  targetKey?: string;
  relation?: string;
  target: ModelTable;
  onDelete?: OnDelete;
  unique?: boolean;
}

export interface AnalyzedTable {
  source: number;
  key: string;
  ref: string;
  dbName: string;
  linkColumn: string;
  linkKind: "foreignKey" | "name" | "path" | "owned";
  from?: string;
  via?: { source: number; ref: string; dbName: string; column: string; relation?: string }[];
  relation?: string;
  linkOnDelete?: OnDelete;
  action: SuggestedAction;
  why: string;
  fields?: Record<string, string | null>;
  where?: Record<string, string>;
  guessed?: boolean;
  strip?: string[];
  keepLink?: boolean;
  after: string[];
}

export interface SchemaTable {
  ref: string;
  dbName: string;
  columns: string[];
  personal: string[];
  unindexed?: string[];
}

export interface Analysis {
  users: { source: number; ref: string; dbName: string; idColumn: string; clear?: string[] };
  tables: AnalyzedTable[];
  warnings: string[];
  schema: SchemaTable[];
}

export interface AnalyzeOptions {
  usersTable?: string;
  keyBy?: "ref" | "dbName";
}

const PERSONAL =
  /(^|_)(e?mail|email_?address|phone|phone_?number|mobile|tel|first_?name|last_?name|full_?name|given_?name|family_?name|middle_?name|(author|user|customer|sender|recipient|owner|contact|member|client|patient|employee)_?name|username|nickname|address|street|address_?line\d?|city|zip|postal_?code|postcode|ip|ip_?address|user_?agent|birth|birthday|birth_?date|dob|date_?of_?birth|national_?id|ssn|tax_?id|passport|avatar|avatar_?url|photo|profile_?(image|photo|picture)|latitude|longitude|lat|lng|gender)$/i;
const PERSON_ONLY = /(^|_)(name|display_?name|image|location|picture|bio)$/i;
const PERSON_TABLE =
  /(^|_)(users?|(user|member|customer)_?profiles?|profiles|contacts?|customers?|clients?|members?|persons?|people|employees?|staff|patients?|leads?|subscribers?|applicants?|candidates?|guests?|attendees?|authors?|accounts?)$/i;
const CONTENT = /(^|_)(body|content|text|message|comment|note|description)$/i;
const OWNER_LINK = /^(user|author|owner|creator|member|account)(_?id)?$/i;
const AUDIT_LINK = /^([a-z]+_)*[a-z]+(ed|en)_by(_[a-z]+)?(_id)?$|^([a-z]+_)+by(_[a-z]+)?_id$|^actor(_[a-z]+)?(_id)?$/i;
const AUDIT_TABLE = /audit|(^|_)logs?($|_)|trail|(^|_)histor(y|ies)($|_)|activity_?logs?|event_?logs?|changelogs?/i;
const AUDIT_ONLY = /audit|(^|_)logs?$|trail|(^|_)histor(y|ies)$/i;
const MAX_PATH = 3;
const BILLING_PARENT = /subscription|plan|license|seat/i;
const FINANCIAL = /(^|[_\s])bills?($|[_\s])|invoice|payment|order|purchase|sale|transaction|receipt|charge|refund|billing|ledger|tax|payout/i;
const AUTH_AND_PRIVATE =
  /session|account|token|verification|api_?key|passkey|authenticator|webauthn|credential|oauth|identit|two_?factor|mfa|recovery|challenge|otp|device|notification|preference|setting|config|profile|address|draft|bookmark|favorite|search|cart|basket|wishlist/i;
const REACTIONS = /like|reaction|vote|follow|subscription|membership|member|user_?role|block|mute/i;
const SHARED_CONTENT = /comment|message|reply|replies|review|answer|post|thread_?item|chat/i;
const SHARED_SPACE = /workspace|team|organization|org|project|group|channel|board|space|server|community|company/i;

function snake(name: string): string {
  return name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();
}

function tableWords(table: ModelTable): string[] {
  return [snake(table.dbName), snake(table.ref)];
}

function isPersonTable(table: ModelTable): boolean {
  return tableWords(table).some((w) => PERSON_TABLE.test(w));
}

function isPersonal(column: ModelColumn, table?: ModelTable): boolean {
  if (column.boolean) return false;
  if (PERSONAL.test(snake(column.key)) || PERSONAL.test(column.dbName)) return true;
  return Boolean(table && isPersonTable(table)) && (PERSON_ONLY.test(snake(column.key)) || PERSON_ONLY.test(column.dbName));
}

function isOwnerLink(column: ModelColumn): boolean {
  return OWNER_LINK.test(snake(column.key)) || OWNER_LINK.test(column.dbName);
}

function isAuditLink(column: ModelColumn): boolean {
  return AUDIT_LINK.test(snake(column.key)) || AUDIT_LINK.test(column.dbName);
}

function singular(word: string): string {
  return word.replace(/ies$/, "y").replace(/s$/, "");
}

function impliedTarget(column: ModelColumn): string {
  if (isAuditLink(column)) return "user";
  const word = snake(column.key).replace(/_?id$/, "");
  return /^(author|owner|creator)$/.test(word) ? "user" : word;
}

function pointsElsewhere(column: ModelColumn, users: ModelTable, tables: ModelTable[]): boolean {
  const target = impliedTarget(column);
  const usersNames = tableWords(users).map(singular);
  if (usersNames.some((n) => n === target || n.endsWith(`_${target}`))) return false;
  return tables.some(
    (t) =>
      t !== users &&
      tableWords(t)
        .map(singular)
        .some((n) => n === target || n.endsWith(`_${target}`)),
  );
}

function impliedTable(column: ModelColumn, users: ModelTable, tables: ModelTable[]): ModelTable | undefined {
  if (!/_?id$/i.test(column.key) && !/_id$/i.test(column.dbName)) return undefined;
  const target = impliedTarget(column);
  return tables.find(
    (t) =>
      t !== users &&
      tableWords(t)
        .map(singular)
        .some((n) => n === target || n.endsWith(`_${target}`)),
  );
}

function typedPairs(table: ModelTable): { type: ModelColumn; id: ModelColumn }[] {
  const pairs: { type: ModelColumn; id: ModelColumn }[] = [];
  for (const id of table.columns) {
    const stem = snake(id.key).match(/^(.+)_id$/)?.[1];
    if (!stem || id.primary || table.foreignKeys.some((fk) => fk.columnKey === id.key)) continue;
    const type = table.columns.find((c) => snake(c.key) === `${stem}_type`);
    if (type) pairs.push({ type, id });
  }
  return pairs;
}

function pickUsers(tables: ModelTable[], wanted?: string): ModelTable {
  if (wanted) {
    const match = tables.find((t) => t.ref === wanted || t.dbName === wanted);
    if (!match) throw new Error(`Sandprint: no table named "${wanted}" in your schema`);
    return match;
  }
  const patterns = [/^users?$/i, /^app_?users?$/i, /^members?$/i];
  for (const pattern of patterns) {
    const match = tables.find((t) => pattern.test(t.dbName) || pattern.test(t.ref));
    if (match) return match;
  }
  throw new Error("Sandprint: could not find your users table. Pass it with --users <name>");
}

interface SuggestContext {
  users: ModelTable;
  billingParent: boolean;
  onDelete?: OnDelete;
}

function suggest(table: ModelTable, linkKey: string, context: SuggestContext): Pick<AnalyzedTable, "action" | "why" | "fields" | "strip" | "keepLink"> {
  const name = tableWords(table).join(" ");
  const usersNames = tableWords(context.users).map(singular);
  const otherTargets = table.foreignKeys.filter((fk) => fk.target !== context.users && fk.target !== table);
  const others = table.columns.filter((c) => c.key !== linkKey && !c.primary);
  const personal = others.filter((c) => isPersonal(c, table));
  const clearable = personal.filter((c) => !c.notNull).map((c) => c.key);
  const required = personal.filter((c) => c.notNull).map((c) => c.key);
  const left =
    required.length > 0
      ? `. ${required.join(", ")} cannot be empty, so ${required.length === 1 ? "it stays" : "they stay"}. Replace ${required.length === 1 ? "it" : "them"} with anonymize if needed`
      : "";
  const link = table.columns.find((c) => c.key === linkKey);

  const requiredLink = Boolean(link?.notNull) && context.onDelete !== "set null";
  const auditKeep = (): Pick<AnalyzedTable, "action" | "why" | "strip"> =>
    requiredLink
      ? {
          action: "decide",
          why: `audit trail, but ${linkKey} cannot be empty, so it cannot be cleared. Choose delete, or keep with keepLink: true if you must keep who did what`,
        }
      : { action: "keep", why: `audit trail or history. Rows are kept and the user reference is cleared${left}. Confirm retention`, strip: clearable };

  if (table.junction) return { action: "delete", why: "link table between the user and other rows" };
  if (link && isAuditLink(link)) {
    if (AUDIT_TABLE.test(name)) return auditKeep();
    if (requiredLink) {
      return {
        action: "decide",
        why: `shared record the user only created, but ${linkKey} cannot be empty, so it cannot be cleared. Choose delete or transferOrDelete`,
      };
    }
    return { action: "keep", why: `shared record the user only created. Kept, and the user reference is removed${left}`, strip: clearable };
  }
  if (tableWords(table).some((w) => AUDIT_ONLY.test(w))) return auditKeep();
  if (FINANCIAL.test(name) || context.billingParent) {
    return { action: "keep", why: `looks financial. Confirm how long the law says to keep it${left}`, strip: clearable };
  }
  if (/owner|creator/i.test(linkKey) && SHARED_SPACE.test(name)) {
    return { action: "transferOrDelete", why: "shared space owned by the user. Decide who takes it over" };
  }
  const memberOf = tableWords(table).some((w) => usersNames.some((u) => w.endsWith(`_${u}s`) || w.endsWith(`_${u}`)) || /_members?$/.test(w));
  if (memberOf && otherTargets.length > 0) return { action: "delete", why: "the user's membership in other rows" };
  if (AUTH_AND_PRIVATE.test(name)) return { action: "delete", why: "private to the user" };
  if (REACTIONS.test(name)) return { action: "delete", why: "the user's own reactions, roles or memberships" };
  if (SHARED_CONTENT.test(name)) {
    const fields: Record<string, string | null> = {};
    for (const c of others) {
      if (CONTENT.test(snake(c.key)) || CONTENT.test(c.dbName)) fields[c.key] = "[deleted]";
      else if (isPersonal(c, table)) {
        if (/name/i.test(c.key)) fields[c.key] = "Deleted user";
        else if (!c.notNull) fields[c.key] = null;
      }
    }
    if (Object.keys(fields).length > 0) return { action: "anonymize", why: "content other people may see or reply to", fields };
  }
  if (tableWords(table).some((w) => usersNames.some((u) => w.startsWith(`${u}_`)))) {
    return { action: "delete", why: `the user's own data, named after ${context.users.dbName}` };
  }
  if (context.onDelete === "cascade") return { action: "delete", why: "your schema already deletes these rows with the user (ON DELETE CASCADE)" };
  return { action: "decide", why: "not sure. Choose delete, anonymize, keep or unlink" };
}

function group(map: Map<string, string[]>, key: string, value: string): void {
  const list = map.get(key) ?? [];
  if (!list.includes(value)) list.push(value);
  map.set(key, list);
}

export function analyzeModel(allTables: ModelTable[], options: AnalyzeOptions = {}): Analysis {
  const tables = allTables.filter((t) => !/^sandprint_(receipts|jobs|erased)$/.test(t.dbName));
  if (tables.length === 0) throw new Error("Sandprint: no tables found in your schema");

  const users = pickUsers(tables, options.usersTable);
  const idColumn = users.columns.find((c) => c.primary)?.key ?? users.columns.find((c) => c.key === "id")?.key;
  if (!idColumn) throw new Error(`Sandprint: table "${users.dbName}" has no primary key`);

  const warnings: string[] = [];
  const noForeignKey = new Map<string, string[]>();
  const unlinkedPersonal: { table: ModelTable; columns: string[] }[] = [];
  const linked: { table: ModelTable; linkKey: string; linkKind: AnalyzedTable["linkKind"]; onDelete?: OnDelete; relation?: string }[] = [];

  for (const table of tables) {
    if (table === users) continue;
    const toUsers = table.foreignKeys.filter((fk) => fk.target === users);
    if (toUsers.length > 0) {
      const isAudit = (key: string) => AUDIT_LINK.test(snake(key));
      const preferred = toUsers.find((fk) => /^user/i.test(fk.columnKey)) ?? toUsers.find((fk) => !isAudit(fk.columnKey)) ?? toUsers[0]!;
      linked.push({ table, linkKey: preferred.columnKey, linkKind: "foreignKey", onDelete: preferred.onDelete, relation: preferred.relation });
      continue;
    }
    const candidates = table.columns.filter((c) => !c.primary && !table.foreignKeys.some((fk) => fk.columnKey === c.key) && !pointsElsewhere(c, users, tables));
    const byName = candidates.find((c) => isOwnerLink(c) && /^user/i.test(c.key)) ?? candidates.find(isOwnerLink) ?? candidates.find(isAuditLink);
    if (byName) {
      linked.push({ table, linkKey: byName.key, linkKind: "name" });
      group(noForeignKey, byName.key, table.dbName);
      continue;
    }
    const personal = table.columns.filter((c) => isPersonal(c, table)).map((c) => c.key);
    if (personal.length > 0) unlinkedPersonal.push({ table, columns: personal });
  }

  const keyOf = (t: ModelTable) => (options.keyBy === "dbName" ? t.dbName : t.ref);
  const billingParents = new Set(tables.filter((t) => FINANCIAL.test(tableWords(t).join(" "))).flatMap((t) => t.foreignKeys.map((fk) => fk.target)));
  const result = new Map<ModelTable, AnalyzedTable>(
    linked.map(({ table, linkKey, linkKind, onDelete, relation }) => [
      table,
      {
        source: table.source,
        key: keyOf(table),
        ref: table.ref,
        dbName: table.dbName,
        linkColumn: linkKey,
        linkKind,
        linkOnDelete: onDelete,
        relation,
        after: [],
        ...suggest(table, linkKey, { users, onDelete, billingParent: billingParents.has(table) && BILLING_PARENT.test(tableWords(table).join(" ")) }),
      },
    ]),
  );
  for (const fk of users.foreignKeys) {
    if (!fk.unique || fk.target === users || result.has(fk.target)) continue;
    if (!fk.targetKey) {
      warnings.push(
        `${users.dbName}.${fk.columnKey} points to one ${fk.target.dbName} row per user, but Sandprint could not tell which column it points to. Add a rule with from: "${fk.columnKey}"`,
      );
      continue;
    }
    result.set(fk.target, {
      source: fk.target.source,
      key: keyOf(fk.target),
      ref: fk.target.ref,
      dbName: fk.target.dbName,
      linkColumn: fk.targetKey,
      linkKind: "owned",
      from: fk.columnKey,
      after: [],
      action: "delete",
      why: `the user's own row: ${users.dbName}.${fk.columnKey} points to one per user. Deleted after the user row`,
    });
  }

  const extras: AnalyzedTable[] = [];
  for (const table of tables) {
    const main = result.get(table);
    const columns = [
      ...table.foreignKeys
        .filter((fk) => fk.target === users && fk.onDelete !== "set null" && fk.onDelete !== "cascade")
        .map((fk) => ({ key: fk.columnKey, kind: "foreignKey" as const, onDelete: fk.onDelete, relation: fk.relation })),
      ...table.columns
        .filter(
          (c) =>
            !c.primary &&
            !table.foreignKeys.some((fk) => fk.columnKey === c.key) &&
            !pointsElsewhere(c, users, tables) &&
            (isOwnerLink(c) || isAuditLink(c)) &&
            !(table === users && isOwnerLink(c)),
        )
        .map((c) => ({ key: c.key, kind: "name" as const, onDelete: undefined, relation: undefined })),
    ].filter((c) => c.key !== main?.linkColumn && !(table === users && c.key === idColumn));
    for (const column of columns) {
      const required = table.columns.find((c) => c.key === column.key)?.notNull;
      if (column.kind === "name") group(noForeignKey, column.key, table.dbName);
      const whose = table === users ? "other users' rows" : "rows that are kept";
      extras.push({
        source: table.source,
        key: `${keyOf(table)}.${column.key}`,
        ref: table.ref,
        dbName: table.dbName,
        linkColumn: column.key,
        linkKind: column.kind,
        linkOnDelete: column.onDelete,
        relation: column.relation,
        after: [],
        ...(required
          ? {
              action: "decide" as const,
              why: `${column.key} can hold this user's id in ${whose}, and it cannot be empty. Choose delete, transferOrDelete, or keep with keepLink: true`,
            }
          : { action: "unlink" as const, why: `${column.key} can hold this user's id in ${whose}. The rows are kept and the reference is cleared` }),
      });
    }
  }
  for (const [column, names] of noForeignKey) {
    warnings.push(`${column} has no foreign key on ${names.join(", ")}. Sandprint guessed it holds a ${users.dbName} id. Confirm, or remove those rules`);
  }
  const userWord = singular(snake(users.dbName));
  for (const table of tables) {
    if (table === users) continue;
    for (const { type, id } of typedPairs(table)) {
      if (result.get(table)?.linkColumn === id.key || extras.some((e) => e.dbName === table.dbName && e.linkColumn === id.key)) continue;
      extras.push({
        source: table.source,
        key: result.has(table) || extras.some((e) => e.dbName === table.dbName) ? `${keyOf(table)}.${id.key}` : keyOf(table),
        ref: table.ref,
        dbName: table.dbName,
        linkColumn: id.key,
        linkKind: "name",
        where: { [type.key]: userWord },
        after: [],
        action: "decide",
        why: `${id.key} holds ids of different kinds of rows, depending on ${type.key}. Set where to the ${type.key} value your app uses for ${users.dbName} (Sandprint guessed "${userWord}"), then choose an action. If it also holds ids of other rows that belong to the user, like their sessions, add a path() rule with a where for each`,
      });
    }
  }

  const removesRows = (t: AnalyzedTable) => t.action === "delete" || t.action === "transferOrDelete" || t.action === "decide";
  const blockers = new Map<string, string[]>();
  const required = new Map<string, string[]>();
  const handledByDb = (fk: ModelForeignKey) => fk.onDelete === "cascade" || fk.onDelete === "set null";
  const followable = (t: AnalyzedTable) => t.action !== "transferOrDelete";

  const relationNames = tables.some((t) => t.foreignKeys.some((fk) => fk.relation));
  let frontier = new Set([...result.keys()].filter((t) => result.get(t)!.linkKind !== "owned"));
  for (let depth = 0; depth < MAX_PATH && frontier.size > 0; depth++) {
    const next = new Set<ModelTable>();
    for (const table of tables) {
      if (table === users || result.has(table)) continue;
      const implied: ModelForeignKey[] = relationNames
        ? []
        : table.columns
            .filter((c) => !c.primary && !table.foreignKeys.some((fk) => fk.columnKey === c.key) && !typedPairs(table).some((p) => p.id === c))
            .flatMap((c) => {
              const target = impliedTable(c, users, tables);
              const targetKey = target?.columns.find((t) => t.primary)?.key;
              return target && targetKey && target !== table
                ? [{ columnKey: c.key, target, targetKey, guessed: true } as ModelForeignKey & { guessed: true }]
                : [];
            });
      const options = [...table.foreignKeys, ...implied].filter(
        (fk) => fk.target !== table && fk.onDelete !== "set null" && frontier.has(fk.target) && followable(result.get(fk.target)!),
      );
      const rank = (f: ModelForeignKey) => ["delete", "decide"].indexOf(result.get(f.target)!.action) + 1 || 3;
      const fk = [...options].sort((a, b) => rank(a) - rank(b))[0];
      if (!fk) continue;
      const parent = result.get(fk.target)!;
      let suggestion: ReturnType<typeof suggest>;
      if (parent.action === "delete") {
        suggestion = { action: "delete", why: `belongs to ${parent.dbName} rows, which are deleted` };
      } else if (parent.action === "decide") {
        suggestion = { action: "decide", why: `belongs to ${parent.dbName} rows. If you delete those, delete these too` };
      } else {
        if (!table.columns.some((c) => isPersonal(c, table))) continue;
        suggestion = suggest(table, fk.columnKey, { users, billingParent: false });
        delete suggestion.keepLink;
      }
      result.set(table, {
        source: table.source,
        key: keyOf(table),
        ref: table.ref,
        dbName: table.dbName,
        linkColumn: fk.columnKey,
        linkKind: "path",
        linkOnDelete: fk.onDelete,
        relation: fk.relation,
        via: [{ source: parent.source, ref: parent.ref, dbName: parent.dbName, column: parent.linkColumn, relation: parent.relation }, ...(parent.via ?? [])],
        after: [],
        ...suggestion,
        ...((fk as { guessed?: boolean }).guessed
          ? { guessed: true, why: `${suggestion.why}. ${fk.columnKey} has no foreign key, so Sandprint guessed it points to ${parent.dbName}. Confirm` }
          : {}),
      });
      if (!parent.after.includes(keyOf(table))) parent.after.push(keyOf(table));
      next.add(table);
    }
    frontier = next;
  }

  const byKey = new Map([...result.values()].map((t) => [t.key, t]));
  const runsBefore = (first: AnalyzedTable, second: AnalyzedTable): boolean => {
    const seen = new Set<string>();
    const stack = [...second.after];
    while (stack.length > 0) {
      const key = stack.pop()!;
      if (key === first.key) return true;
      if (seen.has(key)) continue;
      seen.add(key);
      stack.push(...(byKey.get(key)?.after ?? []));
    }
    return false;
  };
  const loops = new Set<string>();

  for (const [child, childRule] of result) {
    for (const fk of child.foreignKeys) {
      const parent = result.get(fk.target);
      if (!parent || fk.target === child || !removesRows(parent)) continue;
      if (runsBefore(parent, childRule)) {
        if (!handledByDb(fk)) loops.add(`${child.dbName}.${fk.columnKey}`);
        continue;
      }
      if (!parent.after.includes(childRule.key)) parent.after.push(childRule.key);
      if ((childRule.action === "keep" || childRule.action === "anonymize") && fk.columnKey !== childRule.linkColumn) {
        if (child.columns.find((c) => c.key === fk.columnKey)?.notNull) {
          if (!handledByDb(fk)) group(required, fk.target.dbName, `${child.dbName}.${fk.columnKey}`);
          continue;
        }
        childRule.strip = [...new Set([...(childRule.strip ?? []), fk.columnKey])];
        if (childRule.action === "anonymize") childRule.fields = { ...childRule.fields, [fk.columnKey]: null };
      }
    }
  }
  const clear: string[] = [];
  for (const fk of users.foreignKeys) {
    const target = result.get(fk.target);
    if (!target || fk.target === users || target.linkKind === "owned" || !removesRows(target) || handledByDb(fk)) continue;
    if (users.columns.find((c) => c.key === fk.columnKey)?.notNull) {
      warnings.push(
        `${users.dbName}.${fk.columnKey} must point to a ${fk.target.dbName} row, and those rows are deleted before the user. Use ON DELETE CASCADE on that foreign key, or deletion can fail`,
      );
    } else if (!clear.includes(fk.columnKey)) {
      clear.push(fk.columnKey);
    }
  }
  for (const table of tables) {
    if (table === users || result.has(table)) continue;
    for (const fk of table.foreignKeys) {
      const parent = result.get(fk.target);
      if (parent && removesRows(parent) && !handledByDb(fk)) group(blockers, fk.target.dbName, `${table.dbName}.${fk.columnKey}`);
    }
  }
  for (const [parent, refs] of required) {
    warnings.push(
      `${parent} rows may be deleted, but ${refs.join(", ")} must point to them and cannot be cleared. Delete those rows too (a path rule through ${parent}), or use ON DELETE CASCADE on that foreign key, or deletion can fail`,
    );
  }
  for (const [parent, refs] of blockers) {
    warnings.push(
      `${parent} rows are deleted, but rows with no rule still point to them (${refs.join(", ")}). Add rules for them, or use ON DELETE CASCADE or SET NULL on those foreign keys, or deletion can fail`,
    );
  }

  if (loops.size > 0) {
    warnings.push(
      `Tables point to each other, so one side must be cleared first: ${[...loops].join(", ")}. Use ON DELETE SET NULL or CASCADE on those foreign keys, or deletion can fail`,
    );
  }

  const EMAIL = /^(e_?mail|email_?address)$/i;
  const userEmail = users.columns.find((c) => EMAIL.test(snake(c.key)) || EMAIL.test(c.dbName));
  const byEmail = userEmail
    ? tables.filter(
        (t) => t !== users && (!result.has(t) || result.get(t)!.linkKind === "path") && t.columns.some((c) => EMAIL.test(snake(c.key)) || EMAIL.test(c.dbName)),
      )
    : [];
  if (userEmail && byEmail.length > 0) {
    const labels = byEmail.map((t) => `${t.dbName}.${t.columns.find((c) => EMAIL.test(snake(c.key)) || EMAIL.test(c.dbName))!.key}`);
    warnings.push(
      `${labels.join(", ")} can hold the user's email, also in rows that belong to other people. To clear it there, add a rule with link on that column and from: "${userEmail.key}", for example with anonymize`,
    );
  }

  const noLink: string[] = [];
  const throughParent: string[] = [];
  for (const { table, columns: all } of unlinkedPersonal) {
    if (result.has(table)) continue;
    const columns = byEmail.includes(table) ? all.filter((key) => !EMAIL.test(snake(key))) : all;
    if (columns.length === 0) continue;
    const label = `${table.dbName} (${columns.join(", ")})`;
    const parents = table.foreignKeys.filter((fk) => result.has(fk.target));
    if (parents.length === 0) noLink.push(label);
    else if (!parents.some((fk) => removesRows(result.get(fk.target)!))) {
      throughParent.push(`${label} through ${[...new Set(parents.map((fk) => fk.target.dbName))].join(", ")}`);
    }
  }
  if (noLink.length > 0) {
    warnings.push(`Personal data with no link to ${users.dbName}, so Sandprint cannot erase it yet: ${noLink.join("; ")}`);
  }
  if (throughParent.length > 0) {
    warnings.push(
      `Personal data linked to ${users.dbName} only through another table, which init did not follow: ${throughParent.join("; ")}. Add a path() rule if you want them covered`,
    );
  }

  for (const rule of result.values()) {
    if (rule.action === "keep" && rule.strip?.length === 0) delete rule.strip;
  }

  const list = [...result.values(), ...extras];
  const order = orderTables(Object.fromEntries(list.map((t) => [t.key, { after: t.after }])));
  list.sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key));

  const schema = tables.map((t) => ({
    ref: t.ref,
    dbName: t.dbName,
    columns: t.columns.map((c) => c.key),
    personal: t.columns.filter((c) => isPersonal(c, t)).map((c) => c.key),
    unindexed: t.columns.filter((c) => c.indexed === false).map((c) => c.key),
  }));
  return {
    users: { source: users.source, ref: users.ref, dbName: users.dbName, idColumn, ...(clear.length > 0 ? { clear } : {}) },
    tables: list,
    warnings,
    schema,
  };
}
