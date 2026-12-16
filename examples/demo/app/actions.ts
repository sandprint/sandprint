"use server";

import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { db } from "@/db";
import { UPLOADS } from "@/sandprint";
import * as t from "@/schema";
import { currentUser } from "@/session";

function field(form: FormData, name: string) {
  return String(form.get(name) ?? "").trim();
}

async function signedIn() {
  const user = await currentUser();
  if (!user) redirect("/");
  return user;
}

function fail(message: string, page = "/"): never {
  redirect(`${page}?error=${encodeURIComponent(message)}`);
}

export async function signUp(form: FormData) {
  try {
    await auth.api.signUpEmail({
      body: { name: field(form, "name"), email: field(form, "email"), password: field(form, "password") },
      headers: await headers(),
    });
  } catch (error) {
    fail(error instanceof Error ? error.message : "Could not sign up");
  }
  redirect("/");
}

export async function signIn(form: FormData) {
  try {
    await auth.api.signInEmail({ body: { email: field(form, "email"), password: field(form, "password") }, headers: await headers() });
  } catch (error) {
    fail(error instanceof Error ? error.message : "Could not sign in");
  }
  redirect("/");
}

export async function signOut() {
  await auth.api.signOut({ headers: await headers() });
  redirect("/");
}

export async function addNote(form: FormData) {
  const user = await signedIn();
  await db.insert(t.notes).values({ userId: user.id, text: field(form, "text") || "A private note" });
  redirect("/");
}

export async function addPost(form: FormData) {
  const user = await signedIn();
  await db.insert(t.wallPosts).values({ authorId: user.id, authorName: user.name, text: field(form, "text") || "Hello!" });
  redirect("/");
}

export async function addFile(form: FormData) {
  const user = await signedIn();
  const name = field(form, "filename") || "notes.txt";
  const path = `${randomUUID()}.txt`;
  mkdirSync(UPLOADS, { recursive: true });
  writeFileSync(join(UPLOADS, path), field(form, "filetext") || `A file uploaded by ${user.email}`);
  await db.insert(t.files).values({ ownerId: user.id, name, path });
  redirect("/");
}

export async function addInvoice() {
  const user = await signedIn();
  await db.insert(t.invoices).values({ userId: user.id, amount: 1200, address: "12 Example Street, Springfield", phone: "+1 555 0100" });
  redirect("/");
}

export async function deleteAccount(form: FormData) {
  await signedIn();
  let receiptId: string | undefined;
  try {
    const confirmed = new Headers(await headers());
    confirmed.set("x-sandprint-confirm", field(form, "token"));
    const result = (await auth.api.deleteUser({ body: { password: field(form, "password") }, headers: confirmed })) as {
      sandprint?: { receiptId: string };
    };
    receiptId = result.sandprint?.receiptId;
  } catch (error) {
    fail(error instanceof Error ? error.message : "Could not delete the account", "/delete");
  }
  redirect(receiptId ? `/receipt/${receiptId}` : "/");
}
