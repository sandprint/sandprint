import { existsSync } from "node:fs";
import { join } from "node:path";
import { client, ready } from "@/db";
import { UPLOADS } from "@/sandprint";

export const dynamic = "force-dynamic";

const VIEWS: [string, string][] = [
  ["user", `select id, name, email from "user" order by created_at`],
  ["session", `select user_id, count(*)::int as sessions from session group by user_id`],
  ["account", `select user_id, provider_id from account`],
  ["notes", `select id, user_id, text from notes order by id`],
  ["wall_posts", `select id, author_id, author_name, text from wall_posts order by id`],
  ["files", `select id, owner_id, name, path from files order by id`],
  ["invoices", `select id, user_id, amount, address, phone from invoices order by id`],
  ["sandprint_receipts", `select id, user_hash, created_at from sandprint_receipts order by created_at`],
  ["sandprint_jobs", `select receipt_id, target, state, attempts from sandprint_jobs order by updated_at`],
  ["sandprint_erased", `select user_hash, erased_at from sandprint_erased order by erased_at`],
];

export default async function Database() {
  await ready;
  const results = await Promise.all(VIEWS.map(async ([name, sql]) => [name, (await client.query<Record<string, unknown>>(sql)).rows] as const));
  return (
    <>
      <h1>Database</h1>
      <p className="muted">Every table in the demo, so you can see exactly what an erase changes. Password hashes and tokens are left out.</p>
      {results.map(([name, rows]) => (
        <section key={name}>
          <h2>
            {name} <span className="muted">({rows.length})</span>
          </h2>
          {rows.length === 0 ? (
            <p className="muted">Empty</p>
          ) : (
            <table>
              <thead>
                <tr>
                  {Object.keys(rows[0]!).map((k) => (
                    <th key={k}>{k}</th>
                  ))}
                  {name === "files" && <th>on disk</th>}
                </tr>
              </thead>
              <tbody>
                {rows.map((row, i) => (
                  <tr key={i}>
                    {Object.values(row).map((v, j) => (
                      <td key={j}>{v === null ? <span className="muted">null</span> : String(v)}</td>
                    ))}
                    {name === "files" && <td>{existsSync(join(UPLOADS, String(row.path))) ? "yes" : "no"}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      ))}
    </>
  );
}
