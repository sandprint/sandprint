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

export function summarize(plan: Omit<Plan, "summary">): string {
  const width = Math.max(5, ...plan.tables.map((t) => t.table.length), ...plan.services.map((s) => s.name.length));
  const lines = [
    `User: ${Object.entries(plan.user)
      .map(([k, v]) => `${k} ${String(v)}`)
      .join(", ")}`,
  ];
  lines.push(...plan.tables.map((t) => `${t.table.padEnd(width)}  ${String(t.rows).padStart(6)} rows  ${t.action}${details(t)}`));
  for (const s of plan.services) {
    lines.push(`${s.name.padEnd(width)}  ${s.id ? "found".padStart(11) : "not linked".padStart(11)}  erase`);
  }
  for (const b of plan.blocked) lines.push(`Blocked: ${b.rows} ${b.table} ${b.rows === 1 ? "row needs" : "rows need"} a decision first`);
  return lines.join("\n");
}
