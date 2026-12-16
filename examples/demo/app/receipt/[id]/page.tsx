import { ReceiptNotFoundError, verifyReceipt } from "sandprint";
import { ready } from "@/db";
import { keys, sandprint } from "@/sandprint";

export const dynamic = "force-dynamic";

export default async function ReceiptPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await ready;
  let status: Awaited<ReturnType<typeof sandprint.status>>;
  try {
    status = await sandprint.status(id);
  } catch (error) {
    if (error instanceof ReceiptNotFoundError) return <p className="error">No deletion with this id.</p>;
    throw error;
  }
  const { receipt } = status;
  const valid = verifyReceipt(receipt, keys.publicKey);

  return (
    <>
      <h1>Account deleted</h1>
      <p className={valid ? "ok" : "error"}>
        {valid ? "The receipt's signature is valid." : "The receipt's signature does not match."} It holds no personal data: the user id is stored only as a
        salted hash.
      </p>
      <section>
        <h2>What happened to each table</h2>
        <table>
          <thead>
            <tr>
              <th>Table</th>
              <th>Action</th>
              <th>Rows</th>
              <th>Note</th>
            </tr>
          </thead>
          <tbody>
            {receipt.tables.map((row) => (
              <tr key={row.table}>
                <td>{row.table}</td>
                <td>{row.action}</td>
                <td>{row.rows}</td>
                <td className="muted">{[row.reason, row.stripped?.length ? `cleared: ${row.stripped.join(", ")}` : ""].filter(Boolean).join(". ")}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <section>
        <h2>Outside services</h2>
        {status.services.length === 0 ? (
          <p className="muted">None.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Service</th>
                <th>State</th>
              </tr>
            </thead>
            <tbody>
              {status.services.map((s) => (
                <tr key={s.name}>
                  <td>{s.name}</td>
                  <td>{s.state}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      <section>
        <h2>The full receipt</h2>
        <pre>{JSON.stringify(receipt, null, 2)}</pre>
      </section>
      <p>
        <a href="/database">Check the database</a> · <a href="/wall">See the wall</a> · <a href="/">Back</a>
      </p>
    </>
  );
}
