import { existsSync, readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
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
}

const CONFIG_FILES = ["sandprint.config.ts", "sandprint.config.mts", "sandprint.config.js", "sandprint.config.mjs"];
const ACTIONS = new Set(["delete", "anonymize", "keep", "transferOrDelete"]);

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
    if (typeof name === "string") return { name };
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

  const ruled = new Map<string, { key: string; rule: AnyRule }>();
  for (const [key, rule] of Object.entries(config.tables as Record<string, AnyRule>)) {
    const line = lineOf(text, key);
    const add = (message: string, table = key, column?: string) => issues.push({ table, column, rule: key, message, line });

    if (!rule.action || !ACTIONS.has(rule.action)) {
      add(
        rule.action === "decide"
          ? `rule "${key}" still says decide. Choose delete, anonymize or keep`
          : `rule "${key}" has action "${rule.action}". Choose delete, anonymize, keep or transferOrDelete`,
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
        add(`rule "${key}" points to "${step.name}", which is not in the schema`);
        broken = true;
      } else if (step.column !== undefined && !table.columns.includes(step.column)) {
        add(`rule "${key}" links through ${table.dbName}.${step.column}, which is not in the schema`, table.dbName, step.column);
        broken = true;
      }
    }
    if (broken) continue;

    const table = find((where[0] as Target).name)!;
    ruled.set(table.dbName, { key, rule });
    for (const [list, columns] of [
      ["fields", Object.keys(rule.action === "anonymize" ? (rule.fields ?? {}) : {})],
      ["strip", rule.action === "keep" ? (rule.strip ?? []) : []],
    ] as const) {
      for (const column of columns) {
        if (!table.columns.includes(column)) add(`rule "${key}" lists ${column} in ${list}, but ${table.dbName} has no such column`, table.dbName, column);
      }
    }
  }

  const deleting = (name: string) => {
    const action = ruled.get(name)?.rule.action;
    return action === "delete" || action === "transferOrDelete";
  };

  for (const t of analysis.tables) {
    if (ruled.has(t.dbName) || ignored(t.dbName)) continue;
    const add = (message: string) => issues.push({ table: t.dbName, message });
    if (t.linkKind === "path") {
      const parent = t.via![0]!.dbName;
      if (deleting(parent) && t.linkOnDelete !== "cascade") {
        add(
          `${t.dbName} rows belong to ${parent} rows, which are deleted, but ${t.dbName} has no rule. Add a path() rule, use ON DELETE CASCADE, or add "${t.dbName}" to check.ignore with a reason`,
        );
      }
      continue;
    }
    const how = t.linkKind === "name" ? ` (guessed from the column name ${t.linkColumn})` : ` through ${t.linkColumn}`;
    add(`${t.dbName} links to ${users}${how} but has no rule. Add a rule, or add "${t.dbName}" to check.ignore with a reason`);
  }

  for (const table of analysis.schema) {
    if (table.dbName === users || table.personal.length === 0) continue;
    const found = ruled.get(table.dbName);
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
      const { rule } = found;
      if (rule.action === "anonymize" && !(column in (rule.fields ?? {}))) {
        add(
          `${table.dbName}.${column} looks like personal data and stays after erase. Add it to fields, or add "${table.dbName}.${column}" to check.ignore with a reason`,
        );
      }
      if (rule.action === "keep" && !(rule.strip ?? []).includes(column)) {
        add(
          `${table.dbName}.${column} looks like personal data and stays after erase. Add it to strip, or add "${table.dbName}.${column}" to check.ignore with a reason`,
        );
      }
    }
  }

  return issues;
}

export async function runCheck(options: CheckOptions): Promise<CheckResult> {
  const configFile = findConfig(options.cwd, options.config);
  const config = await loadConfig(options.cwd, configFile);
  const usersTarget = target(firstStep(config.user?.link));
  const { analysis } = await analyzeProject({ ...options, users: options.users ?? usersTarget?.name });
  return { configFile, issues: compare(config, analysis, readFileSync(configFile, "utf8")) };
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
