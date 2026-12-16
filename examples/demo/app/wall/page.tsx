import { desc } from "drizzle-orm";
import { db, ready } from "@/db";
import * as t from "@/schema";

export const dynamic = "force-dynamic";

export default async function Wall() {
  await ready;
  const posts = await db.select().from(t.wallPosts).orderBy(desc(t.wallPosts.id));
  return (
    <>
      <h1>Public wall</h1>
      <p className="muted">
        Everyone can see these posts. When an author deletes their account, their posts stay so the wall still makes sense, but their name and text are removed.
      </p>
      <section>
        {posts.length === 0 ? (
          <p className="muted">No posts yet.</p>
        ) : (
          <ul>
            {posts.map((p) => (
              <li key={p.id}>
                <strong>{p.authorName}:</strong> {p.text}
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
