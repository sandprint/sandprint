import type { Plan, PlanItem } from "./types.js";

function details(t: PlanItem): string {
  const parts = [
    t.transfer !== undefined ? `${t.transfer} transfer, ${t.delete} delete` : "",
    t.files !== undefined ? `${t.files} files` : "",
    t.reason ?? "",
    t.cleared?.length ? `clears ${t.cleared.join(", ")}` : "",
  ].filter(Boolean);
  return parts.length > 0 ? `  ${parts.join(". ")}` : "";
}

export function summarize(plan: Omit<Plan, "summary">, options: { all?: boolean } = {}): string {
  const shown = options.all ? plan.tables : plan.tables.filter((t) => t.rows > 0 || t.table === "user");
  const hidden = plan.tables.length - shown.length;
  const width = Math.max(5, ...shown.map((t) => t.table.length), ...plan.services.map((s) => s.name.length));
  const lines = [
    `User: ${Object.entries(plan.user)
      .map(([k, v]) => `${k} ${String(v)}`)
      .join(", ")}`,
  ];
  lines.push(...shown.map((t) => `${t.table.padEnd(width)}  ${String(t.rows).padStart(6)} ${t.rows === 1 ? "row " : "rows"}  ${t.action}${details(t)}`));
  if (hidden > 0) lines.push(`${hidden} other ${hidden === 1 ? "rule matches" : "rules match"} no rows`);
  for (const s of plan.services) {
    lines.push(`${s.name.padEnd(width)}  ${s.id ? "found".padStart(11) : "not linked".padStart(11)}  erase`);
  }
  const totals = (plan.totals ?? []).filter((t) => t.rows > 0);
  if (totals.length > 0) {
    lines.push(
      `Up to ${totals.map((t) => `${t.rows} rows in ${t.dbTable} (${t.rules} rules)`).join(", ")}. Rules on one table can match the same rows, so erase can report fewer`,
    );
  }
  for (const b of plan.blocked) lines.push(`Blocked: ${b.rows} ${b.table} ${b.rows === 1 ? "row needs" : "rows need"} a decision first`);
  return lines.join("\n");
}
