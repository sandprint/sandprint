import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { type Analysis, type AnalyzeOptions, analyzeModel, type ModelTable, type OnDelete } from "./model.js";

interface PrismaField {
  name: string;
  type: string;
  list: boolean;
  optional: boolean;
  attributes: string;
}

interface PrismaModel {
  name: string;
  fields: PrismaField[];
  blockAttributes: string[];
}

const ON_DELETE: Record<string, OnDelete> = {
  Cascade: "cascade",
  SetNull: "set null",
  SetDefault: "set default",
  Restrict: "restrict",
  NoAction: "no action",
};

function stripComments(text: string): string {
  return text
    .split("\n")
    .map((line) => {
      let quoted = false;
      for (let i = 0; i < line.length - 1; i++) {
        if (line[i] === '"' && line[i - 1] !== "\\") quoted = !quoted;
        if (!quoted && line[i] === "/" && line[i + 1] === "/") return line.slice(0, i);
      }
      return line;
    })
    .join("\n");
}

export function parsePrisma(text: string): PrismaModel[] {
  const models: PrismaModel[] = [];
  const block = /^\s*model\s+(\w+)\s*\{([\s\S]*?)^\s*\}/gm;
  for (const match of stripComments(text).matchAll(block)) {
    const model: PrismaModel = { name: match[1]!, fields: [], blockAttributes: [] };
    for (const raw of match[2]!.split("\n")) {
      const line = raw.trim();
      if (!line) continue;
      if (line.startsWith("@@")) {
        model.blockAttributes.push(line);
        continue;
      }
      const field = /^(\w+)\s+(\w+)(\([^)]*\))?(\[\])?(\?)?\s*(.*)$/.exec(line);
      if (!field) continue;
      model.fields.push({ name: field[1]!, type: field[2]!, list: Boolean(field[4]), optional: Boolean(field[5]), attributes: field[6] ?? "" });
    }
    models.push(model);
  }
  return models;
}

function argument(attributes: string, name: string): string | undefined {
  const start = attributes.indexOf(`@${name}`);
  if (start < 0 || /\w/.test(attributes[start + name.length + 1] ?? "")) return undefined;
  const open = attributes.indexOf("(", start);
  if (open !== start + name.length + 1) return "";
  let depth = 0;
  for (let i = open; i < attributes.length; i++) {
    if (attributes[i] === "(") depth++;
    if (attributes[i] === ")" && --depth === 0) return attributes.slice(open + 1, i);
  }
  return attributes.slice(open + 1);
}

function list(args: string, key: string): string[] {
  const match = new RegExp(`${key}\\s*:\\s*\\[([^\\]]*)\\]`).exec(args);
  return match
    ? match[1]!
        .split(",")
        .map((s) => s.trim().replace(/\(.*$/, ""))
        .filter(Boolean)
    : [];
}

function mapped(args: string | undefined): string | undefined {
  return args ? /"([^"]+)"/.exec(args)?.[1] : undefined;
}

export function prismaModel(models: PrismaModel[]): ModelTable[] {
  const names = new Set(models.map((m) => m.name));
  const tables = new Map<string, ModelTable>();
  for (const model of models) {
    const blockMap = model.blockAttributes.map((a) => (a.startsWith("@@map") ? mapped(a.slice(5)) : undefined)).find(Boolean);
    const compositeId = model.blockAttributes.find((a) => a.startsWith("@@id"));
    const idFields = compositeId ? list(`fields: ${compositeId.slice(4).replace(/^\(\s*(\[)/, "$1")}`, "fields") : [];
    tables.set(model.name, {
      source: 0,
      ref: model.name,
      dbName: blockMap ?? model.name,
      columns: model.fields
        .filter((f) => !names.has(f.type))
        .map((f) => ({
          key: f.name,
          dbName: mapped(argument(f.attributes, "map")) ?? f.name,
          primary: argument(f.attributes, "id") !== undefined || idFields.includes(f.name),
          boolean: f.type === "Boolean" && !f.list,
          notNull: !f.optional && !f.list,
          indexed:
            argument(f.attributes, "id") !== undefined ||
            argument(f.attributes, "unique") !== undefined ||
            idFields[0] === f.name ||
            model.blockAttributes.some((a) => /^@@(index|unique|id)\(\s*(fields:\s*)?\[\s*(\w+)/.exec(a)?.[3] === f.name),
        })),
      foreignKeys: [],
    });
  }
  for (const model of models) {
    const table = tables.get(model.name)!;
    const uniques = model.blockAttributes
      .filter((a) => a.startsWith("@@unique"))
      .map((a) => list(`fields: ${a.slice(8).replace(/^\(\s*(\[)/, "$1")}`, "fields"));
    for (const field of model.fields) {
      if (!names.has(field.type) || field.list) continue;
      const args = argument(field.attributes, "relation");
      if (args === undefined) continue;
      const fields = list(args, "fields");
      if (fields.length === 0) continue;
      const onDelete = /onDelete\s*:\s*(\w+)/.exec(args)?.[1];
      const scalar = model.fields.find((f) => f.name === fields[0]);
      table.foreignKeys.push({
        columnKey: fields[0]!,
        targetKey: list(args, "references")[0],
        relation: field.name,
        target: tables.get(field.type)!,
        onDelete: onDelete ? ON_DELETE[onDelete] : undefined,
        unique:
          fields.length === 1 &&
          (Boolean(scalar && argument(scalar.attributes, "unique") !== undefined) || uniques.some((u) => u.length === 1 && u[0] === fields[0])),
      });
    }
  }
  return [...tables.values()];
}

export function analyzePrisma(text: string, options: AnalyzeOptions = {}): Analysis {
  const models = parsePrisma(text);
  if (models.length === 0) throw new Error("Sandprint: no Prisma models found in your schema");
  return analyzeModel(prismaModel(models), options);
}

function fromConfig(cwd: string): string | undefined {
  for (const file of ["prisma.config.ts", "prisma.config.mts", "prisma.config.js", "prisma.config.mjs"]) {
    const path = join(cwd, file);
    if (!existsSync(path)) continue;
    const schema = /schema\s*:\s*["'`]([^"'`]+)["'`]/.exec(readFileSync(path, "utf8"))?.[1];
    if (schema) return resolve(cwd, schema);
  }
  const pkg = join(cwd, "package.json");
  if (existsSync(pkg)) {
    const schema = (JSON.parse(readFileSync(pkg, "utf8")) as { prisma?: { schema?: string } }).prisma?.schema;
    if (schema) return resolve(cwd, schema);
  }
  return undefined;
}

export function findPrismaSchema(cwd: string, explicit?: string[]): string | null {
  const isPrisma = (p: string) =>
    existsSync(p) && (extname(p) === ".prisma" || (statSync(p).isDirectory() && readdirSync(p).some((f) => f.endsWith(".prisma"))));
  if (explicit?.length) {
    const path = resolve(cwd, explicit[0]!);
    return isPrisma(path) ? path : null;
  }
  const configured = fromConfig(cwd);
  if (configured && isPrisma(configured)) return configured;
  for (const candidate of ["prisma/schema.prisma", "prisma/schema", "schema.prisma"]) {
    const path = join(cwd, candidate);
    if (isPrisma(path)) return path;
  }
  return null;
}

export function readPrismaSchema(path: string): string {
  if (!statSync(path).isDirectory()) {
    const folder = dirname(path);
    const siblings = readdirSync(folder).filter((f) => f.endsWith(".prisma"));
    const text = readFileSync(path, "utf8");
    if (/previewFeatures[^\n]*prismaSchemaFolder/.test(text) || (siblings.length > 1 && !/^\s*model\s/m.test(text))) return readPrismaSchema(folder);
    return text;
  }
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir).sort()) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) {
        if (name !== "migrations" && name !== "node_modules") walk(full);
      } else if (name.endsWith(".prisma")) {
        files.push(full);
      }
    }
  };
  walk(path);
  return files.map((f) => readFileSync(f, "utf8")).join("\n");
}
