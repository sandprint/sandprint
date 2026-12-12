import { headers } from "next/headers";
import { auth } from "./auth";
import { ready } from "./db";

export async function currentUser() {
  await ready;
  const session = await auth.api.getSession({ headers: await headers() });
  return session?.user ?? null;
}
