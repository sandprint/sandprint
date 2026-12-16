import { execFileSync } from "node:child_process";

function psql(url, sql) {
  return execFileSync("psql", [url, "-X", "-A", "-t", "-v", "ON_ERROR_STOP=1", "-c", sql], { encoding: "utf8", maxBuffer: 1 << 28 }).trim();
}

const quote = (name) => `"${name.replaceAll('"', '""')}"`;
const literal = (value) => `'${String(value).replaceAll("'", "''")}'`;

export function tables(url) {
  return psql(
    url,
    "select table_schema || '.' || table_name from information_schema.tables where table_type = 'BASE TABLE' and table_schema not in ('pg_catalog', 'information_schema') order by 1",
  )
    .split("\n")
    .filter(Boolean)
    .filter((t) => !/(^|\.)(_prisma_migrations|__drizzle_migrations|migrations|typeorm_metadata)$/.test(t) && !t.startsWith("drizzle."));
}

export function snapshot(url, needles) {
  const result = {};
  for (const table of tables(url)) {
    const [schema, name] = table.split(".");
    const ref = `${quote(schema)}.${quote(name)}`;
    const count = Number(psql(url, `select count(*) from ${ref}`));
    const where = needles.map((n) => `t::text like ${literal(`%${n}%`)}`).join(" or ");
    const rows = where ? psql(url, `select t::text from ${ref} t where ${where} order by 1`).split("\n").filter(Boolean) : [];
    result[table] = { count, rows };
  }
  return result;
}

export function compare({ before, afterA, afterB, beforeB, kept = [] }) {
  const problems = [];
  for (const [table, rows] of Object.entries(afterA)) {
    if (rows.rows.length > 0 && !kept.includes(table)) problems.push(`${table}: ${rows.rows.length} rows still mention user A`);
  }
  for (const [table, rows] of Object.entries(beforeB)) {
    const now = afterB[table]?.rows ?? [];
    const lost = rows.rows.filter((r) => !now.includes(r));
    if (lost.length > 0) problems.push(`${table}: ${lost.length} rows of user B changed or vanished`);
  }
  const removed = Object.fromEntries(
    Object.entries(before)
      .map(([t, v]) => [t, v.count - (afterA[t]?.count ?? 0)])
      .filter(([, n]) => n !== 0),
  );
  return { problems, removed };
}
