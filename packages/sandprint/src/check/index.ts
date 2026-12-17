import { existsSync, readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { didYouMean } from "../core/closest.js";
import { CHECK_MODE, type Sandprint } from "../core/sandprint.js";
import type { SandprintConfig } from "../core/types.js";
import { loadModule } from "../init/load.js";
import type { Analysis, SchemaTable } from "../init/model.js";
import { analyzeProject, type ProjectOptions } from "../init/run.js";

export interface CheckOptions extends Omit<ProjectOptions, "users"> {
  config?: string;
  users?: string;
}

export interface CheckIssue {
  table: string;
  column?: string;
  rule?: string;
  message: string;
  line?: number;
}

export interface CheckResult {
  configFile: string;
  issues: CheckIssue[];
  warnings?: CheckIssue[];
}

const CONFIG_FILES = ["sandprint.config.ts", "sandprint.config.mts", "sandprint.config.js", "sandprint.config.mjs"];
const ACTIONS = new Set(["delete", "anonymize", "keep", "unlink", "transferOrDelete"]);

type AnyRule = { link?: unknown; action?: string; reason?: string; fields?: Record<string, unknown>; strip?: string[] };

export function findConfig(cwd: string, explicit?: string): string {
  if (explicit) {
    const file = resolve(cwd, explicit);
    if (!existsSync(file)) throw new Error(`Sandprint: config not found at ${file}`);
    return file;
  }
  const file = CONFIG_FILES.map((f) => resolve(cwd, f)).find(existsSync);
  if (!file) throw new Error("Sandprint: no sandprint.config.ts found. Run `npx sandprint init` first, or pass --config");
  return file;
}

export async function loadSandprint(cwd: string, file: string, check = false): Promise<Sandprint> {
  const flags = globalThis as Record<symbol, unknown>;
  if (check) flags[CHECK_MODE] = true;
  try {
    const module = await loadModule(cwd, file);
    for (const value of [...Object.values(module), (module.default as Record<string, unknown> | undefined)?.default]) {
      const config = (value as { config?: SandprintConfig<unknown> } | undefined)?.config;
      if (config && typeof config === "object" && "tables" in config && "user" in config) return value as Sandprint;
    }
  } finally {
    if (check) delete flags[CHECK_MODE];
  }
  throw new Error(`Sandprint: ${relative(cwd, file)} does not export the result of defineSandprint()`);
}

async function loadConfig(cwd: string, file: string): Promise<SandprintConfig<unknown>> {
  return (await loadSandprint(cwd, file, true)).config;
}

function firstStep(link: unknown): unknown {
  const path = (link as { sandprintPath?: unknown[] } | null)?.sandprintPath;
  return Array.isArray(path) ? path[0] : link;
}

function steps(link: unknown): unknown[] {
  const path = (link as { sandprintPath?: unknown[] } | null)?.sandprintPath;
  return Array.isArray(path) ? path : [link];
}

interface Target {
  name: string;
  column?: string;
}

function target(step: unknown): Target | null {
  if (!step || typeof step !== "object") return null;
  const drizzleTable = (step as { table?: Record<symbol, unknown> }).table;
  if (drizzleTable && typeof drizzleTable === "object") {
    const name = drizzleTable[Symbol.for("drizzle:Name")];
    const columns = drizzleTable[Symbol.for("drizzle:Columns")] as Record<string, unknown> | undefined;
    const column = columns ? Object.keys(columns).find((key) => columns[key] === step) : undefined;
    if (typeof name === "string") return { name, column };
  }
  const { entity, column } = step as { entity?: unknown; column?: unknown };
  if (entity !== undefined && typeof column === "string") {
    if (typeof entity === "string") return { name: entity, column };
    if (typeof entity === "function") return { name: entity.name, column };
    const named = (entity as { options?: { name?: unknown } }).options?.name;
    if (typeof named === "string") return { name: named, column };
  }
  const { model, field } = step as { model?: unknown; field?: unknown };
  if (typeof model === "string" && typeof field === "string") return { name: model, column: field.includes(".") ? undefined : field };
  return null;
}

function lineOf(text: string, key: string): number | undefined {
  const lines = text.split("\n");
  const start = Math.max(
    0,
    lines.findIndex((l) => /^\s*tables\s*:/.test(l)),
  );
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`^\\s*(["'\`]?)${escaped}\\1\\s*:`);
  const index = lines.findIndex((l, i) => i >= start && pattern.test(l));
  return index >= 0 ? index + 1 : undefined;
}

function ignoreLine(text: string, key: string): number | undefined {
  const index = text.split("\n").findIndex((l) => l.includes(`"${key}"`) || l.includes(`'${key}'`));
  return index >= 0 ? index + 1 : undefined;
}

export function compare(config: SandprintConfig<unknown>, analysis: Analysis, text = ""): CheckIssue[] {
  const issues: CheckIssue[] = [];
  const users = analysis.users.dbName;
  const ignore = config.check?.ignore ?? {};
  const find = (name: string): SchemaTable | undefined => analysis.schema.find((t) => t.dbName === name) ?? analysis.schema.find((t) => t.ref === name);
  const ignored = (table: string, column?: string) => (column !== undefined && `${table}.${column}` in ignore) || table in ignore;

  for (const [key, reason] of Object.entries(ignore)) {
    if (typeof reason !== "string" || reason.trim() === "") {
      issues.push({ table: key, message: `check.ignore "${key}" needs a reason`, line: ignoreLine(text, key) });
    }
  }

  const usersTable = find(users);
  for (const column of config.user.clear ?? []) {
    if (usersTable && !usersTable.columns.includes(column)) {
      issues.push({ table: users, column, message: `user.clear lists ${column}, but ${users} has no such column` });
    }
  }

  const ruled = new Map<string, { key: string; rule: AnyRule }[]>();
  const covered = new Set<string>();
  const expanded = Object.entries(config.tables as Record<string, AnyRule>).flatMap(([key, rule]) =>
    Array.isArray(rule.link) ? rule.link.map((link) => [key, { ...rule, link }] as const) : [[key, rule] as const],
  );
  for (const [key, rule] of expanded) {
    const line = lineOf(text, key);
    const add = (message: string, table = key, column?: string) => issues.push({ table, column, rule: key, message, line });

    if (!rule.action || !ACTIONS.has(rule.action)) {
      add(
        rule.action === "decide"
          ? `rule "${key}" still says decide. Choose delete, anonymize, keep, unlink or transferOrDelete`
          : `rule "${key}" has action "${rule.action}". Choose delete, anonymize, keep, unlink or transferOrDelete`,
      );
    }
    if (rule.action === "keep" && !rule.reason) add(`rule "${key}" keeps rows but has no reason`);

    const where = steps(rule.link).map(target);
    if (where.some((w) => w === null)) {
      add(`rule "${key}" has a link Sandprint cannot read`);
      continue;
    }
    let broken = false;
    for (const step of where as Target[]) {
      const table = find(step.name);
      if (!table) {
        add(
          `rule "${key}" points to "${step.name}", which is not in the schema.${didYouMean(
            step.name,
            analysis.schema.flatMap((t) => [t.ref, t.dbName]),
          )}`,
        );
        broken = true;
      } else if (step.column !== undefined && !table.columns.includes(step.column)) {
        add(
          `rule "${key}" links through ${table.dbName}.${step.column}, which is not in the schema.${didYouMean(step.column, table.columns)}`,
          table.dbName,
          step.column,
        );
        broken = true;
      }
    }
    if (broken) continue;

    const table = find((where[0] as Target).name)!;
    ruled.set(table.dbName, [...(ruled.get(table.dbName) ?? []), { key, rule }]);
    covered.add(`${table.dbName}.${(where[0] as Target).column ?? ""}`);
    for (const [list, columns] of [
      ["fields", Object.keys(rule.action === "anonymize" ? (rule.fields ?? {}) : {})],
      ["strip", rule.action === "keep" ? (rule.strip ?? []) : []],
    ] as const) {
      for (const column of columns) {
        if (!table.columns.includes(column)) add(`rule "${key}" lists ${column} in ${list}, but ${table.dbName} has no such column`, table.dbName, column);
      }
    }
  }

  const deleting = (name: string) => (ruled.get(name) ?? []).some(({ rule }) => rule.action === "delete" || rule.action === "transferOrDelete");
  const extra = (t: Analysis["tables"][number]) => t.key !== t.ref && t.key !== t.dbName;

  for (const t of analysis.tables) {
    if (covered.has(`${t.dbName}.${t.linkColumn}`) || ignored(t.dbName, t.linkColumn)) continue;
    const add = (message: string, column?: string) => issues.push({ table: t.dbName, column, message });
    if (extra(t)) {
      add(
        `${t.dbName}.${t.linkColumn} can hold a ${users} id but no rule covers it. Add a rule on that column (keep clears it), or add "${t.dbName}.${t.linkColumn}" to check.ignore with a reason`,
        t.linkColumn,
      );
      continue;
    }
    if (t.linkKind === "path") {
      if (ruled.has(t.dbName)) continue;
      const parent = t.via![0]!.dbName;
      if (deleting(parent) && t.linkOnDelete !== "cascade") {
        add(
          `${t.dbName} rows belong to ${parent} rows, which are deleted, but ${t.dbName} has no rule. Add a path() rule, use ON DELETE CASCADE, or add "${t.dbName}" to check.ignore with a reason`,
        );
      }
      continue;
    }
    if (ruled.has(t.dbName)) {
      if (t.linkKind === "owned") continue;
      const how = t.linkKind === "name" ? " (guessed from the column name)" : "";
      add(
        `${t.dbName}.${t.linkColumn} links to ${users}${how}, but the rules for ${t.dbName} use another column. Add a rule on ${t.linkColumn}, or add "${t.dbName}.${t.linkColumn}" to check.ignore with a reason`,
        t.linkColumn,
      );
      continue;
    }
    const how = t.linkKind === "name" ? ` (guessed from the column name ${t.linkColumn})` : ` through ${t.linkColumn}`;
    add(`${t.dbName} links to ${users}${how} but has no rule. Add a rule, or add "${t.dbName}" to check.ignore with a reason`);
  }

  for (const table of analysis.schema) {
    if (table.dbName === users || table.personal.length === 0) continue;
    const rules = ruled.get(table.dbName) ?? [];
    const found = rules[0];
    const linked = analysis.tables.some((t) => t.dbName === table.dbName);
    for (const column of table.personal) {
      if (ignored(table.dbName, column)) continue;
      const add = (message: string) =>
        issues.push({ table: table.dbName, column, rule: found?.key, message, line: found ? lineOf(text, found.key) : undefined });
      if (!found) {
        if (!linked) {
          add(
            `${table.dbName}.${column} looks like personal data, but ${table.dbName} has no link to ${users}. Add a rule if it can hold a user's data, or add "${table.dbName}.${column}" to check.ignore with a reason`,
          );
        }
        continue;
      }
      const handled = rules.some(
        ({ rule }) =>
          rule.action === "delete" ||
          rule.action === "transferOrDelete" ||
          (rule.action === "anonymize" && column in (rule.fields ?? {})) ||
          (rule.action === "keep" && (rule.strip ?? []).includes(column)),
      );
      if (handled) continue;
      const main = rules.find(({ rule }) => rule.action === "anonymize") ?? rules.find(({ rule }) => rule.action === "keep");
      if (main) {
        add(
          `${table.dbName}.${column} looks like personal data and stays after erase. Add it to ${main.rule.action === "anonymize" ? "fields" : "strip"}, or add "${table.dbName}.${column}" to check.ignore with a reason`,
        );
      }
    }
  }

  return issues;
}

export function warnings(analysis: Analysis, config?: SandprintConfig<unknown>): CheckIssue[] {
  const issues: CheckIssue[] = [];
  const salt = (config?.receipts as { salt?: unknown } | undefined)?.salt;
  if (
    typeof salt === "string" &&
    salt !== "" &&
    (salt.length < 16 || /^(salt|secret|change.?me|changeme|test|todo|example|placeholder|x+|1234.*)$/i.test(salt))
  ) {
    issues.push({
      table: "receipts",
      message: `receipts.salt looks like a placeholder (${salt.length} characters). Use the long random salt from \`npx sandprint keygen\`, and never change it: a new salt stops erased and replay from matching earlier erasures`,
    });
  }

  const unindexed = new Map<string, string[]>();
  for (const t of analysis.tables) {
    if (t.linkKind === "owned" || t.linkKind === "path") continue;
    if (analysis.schema.find((s) => s.dbName === t.dbName)?.unindexed?.includes(t.linkColumn))
      unindexed.set(t.dbName, [...(unindexed.get(t.dbName) ?? []), t.linkColumn]);
  }
  for (const [table, columns] of unindexed) {
    issues.push({
      table,
      message: `${table}.${columns.join(`, ${table}.`)} ${columns.length === 1 ? "has" : "have"} no index. Each erase reads the whole table to find the user's rows, and holds locks while it does. Add an index, or set a statement timeout for erase jobs`,
    });
  }

  return issues;
}

export async function runCheck(options: CheckOptions): Promise<CheckResult> {
  const configFile = findConfig(options.cwd, options.config);
  const config = await loadConfig(options.cwd, configFile);
  const usersTarget = target(firstStep(config.user?.link));
  const { analysis } = await analyzeProject({ ...options, users: options.users ?? usersTarget?.name });
  return { configFile, issues: compare(config, analysis, readFileSync(configFile, "utf8")), warnings: warnings(analysis, config) };
}

export function formatIssues(result: CheckResult, cwd: string, github = false): string {
  const file = relative(cwd, result.configFile);
  return result.issues
    .map((issue) => {
      if (github) return `::error file=${file}${issue.line ? `,line=${issue.line}` : ""}::${issue.message.replace(/\r?\n/g, " ")}`;
      return `${file}${issue.line ? `:${issue.line}` : ""}  ${issue.message}`;
    })
    .join("\n");
}
