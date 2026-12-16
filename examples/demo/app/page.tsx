import { eq } from "drizzle-orm";
import { db } from "@/db";
import * as t from "@/schema";
import { currentUser } from "@/session";
import { addFile, addInvoice, addNote, addPost, deleteAccount, signIn, signOut, signUp } from "./actions";

export const dynamic = "force-dynamic";

export default async function Home({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const { error } = await searchParams;
  const user = await currentUser();

  if (!user) {
    return (
      <>
        <h1>Try Sandprint</h1>
        <p className="muted">
          Make two accounts, add some data to each, then delete one. Sandprint removes that person everywhere, keeps what the law needs, leaves the other person
          untouched, and gives you a signed receipt.
        </p>
        {error && <p className="error">{error}</p>}
        <div className="grid">
          <section>
            <h2>Create an account</h2>
            <form action={signUp}>
              <input name="name" placeholder="Name" required />
              <input name="email" type="email" placeholder="Email" required />
              <input name="password" type="password" placeholder="Password (8+ characters)" minLength={8} required />
              <button type="submit">Sign up</button>
            </form>
          </section>
          <section>
            <h2>Sign in</h2>
            <form action={signIn}>
              <input name="email" type="email" placeholder="Email" required />
              <input name="password" type="password" placeholder="Password" required />
              <button type="submit">Sign in</button>
            </form>
          </section>
        </div>
      </>
    );
  }

  const [notes, posts, files, invoices] = await Promise.all([
    db.select().from(t.notes).where(eq(t.notes.userId, user.id)),
    db.select().from(t.wallPosts).where(eq(t.wallPosts.authorId, user.id)),
    db.select().from(t.files).where(eq(t.files.ownerId, user.id)),
    db.select().from(t.invoices).where(eq(t.invoices.userId, user.id)),
  ]);

  return (
    <>
      <h1>{user.name}</h1>
      <p className="muted">
        Signed in as {user.email}.{" "}
        <form action={signOut} style={{ display: "inline" }}>
          <button type="submit">Sign out</button>
        </form>
      </p>
      {error && <p className="error">{error}</p>}

      <section>
        <h2>Private notes ({notes.length}): deleted on erase</h2>
        <ul>
          {notes.map((n) => (
            <li key={n.id}>{n.text}</li>
          ))}
        </ul>
        <form action={addNote}>
          <input name="text" placeholder="Write a note" />
          <button type="submit">Add note</button>
        </form>
      </section>

      <section>
        <h2>Wall posts ({posts.length}): kept as "Deleted user" on erase</h2>
        <ul>
          {posts.map((p) => (
            <li key={p.id}>{p.text}</li>
          ))}
        </ul>
        <form action={addPost}>
          <input name="text" placeholder="Say something on the public wall" />
          <button type="submit">Post</button>
        </form>
      </section>

      <section>
        <h2>Files ({files.length}): deleted from disk on erase</h2>
        <ul>
          {files.map((f) => (
            <li key={f.id}>
              {f.name} <span className="muted">({f.path})</span>
            </li>
          ))}
        </ul>
        <form action={addFile}>
          <input name="filename" placeholder="File name" />
          <input name="filetext" placeholder="File text" />
          <button type="submit">Upload</button>
        </form>
      </section>

      <section>
        <h2>Invoices ({invoices.length}): kept for tax, address and phone cleared</h2>
        <ul>
          {invoices.map((i) => (
            <li key={i.id}>
              Invoice of {i.amount}, {i.address}, {i.phone}
            </li>
          ))}
        </ul>
        <form action={addInvoice}>
          <button type="submit">Create an invoice</button>
        </form>
      </section>

      <section>
        <h2>Your rights</h2>
        <p>
          <a className="button" href="/export">
            Download my data
          </a>
        </p>
        <form action={deleteAccount}>
          <input name="password" type="password" placeholder="Your password" required />
          <button type="submit" className="danger">
            Delete my account
          </button>
        </form>
      </section>
    </>
  );
}
