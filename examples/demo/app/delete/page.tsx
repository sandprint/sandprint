import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { currentUser } from "@/session";
import { deleteAccount } from "../actions";

export const dynamic = "force-dynamic";

type Item = Awaited<ReturnType<typeof auth.api.sandprintPreview>>["items"][number];

function outcome(item: Item) {
  if (item.action === "keep") return `Kept. ${item.reason}`;
  if (item.action === "anonymize") return 'Kept as "Deleted user", text removed';
  return item.files ? `Deleted, with ${item.files} ${item.files === 1 ? "file" : "files"}` : "Deleted";
}

export default async function DeletePage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const { error } = await searchParams;
  if (!(await currentUser())) redirect("/");
  const plan = await auth.api.sandprintPreview({ headers: await headers() });

  return (
    <>
      <h1>Delete your account</h1>
      <p className="muted">This is what happens to your data. Nothing is deleted until you confirm with your password.</p>
      {error && <p className="error">{error}</p>}
      <section>
        <table>
          <thead>
            <tr>
              <th>Your data</th>
              <th>Count</th>
              <th>What happens</th>
            </tr>
          </thead>
          <tbody>
            {plan.items.map((item) => (
              <tr key={`${item.label} ${item.action}`}>
                <td>{item.label}</td>
                <td>{item.rows}</td>
                <td>{outcome(item)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {plan.services.length > 0 && <p className="muted">Also removed from: {plan.services.join(", ")}.</p>}
      </section>
      {plan.token ? (
        <form action={deleteAccount}>
          <input type="hidden" name="token" value={plan.token} />
          <input name="password" type="password" placeholder="Your password" required />
          <button type="submit" className="danger">
            Delete my account and data
          </button>
        </form>
      ) : (
        <p className="error">Some of your data is shared with others and needs a decision first: {plan.blocked.map((b) => b.label).join(", ")}.</p>
      )}
      <p>
        <a href="/">Cancel</a>
      </p>
    </>
  );
}
