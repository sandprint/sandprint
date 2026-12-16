import { mkdirSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrationSql } from "sandprint";
import * as schema from "./schema";

const TABLES = `
create table if not exists "user" (id text primary key, name text not null, email text not null unique, email_verified boolean not null,
  image text, created_at timestamp not null, updated_at timestamp not null);
create table if not exists session (id text primary key, expires_at timestamp not null, token text not null unique, ip_address text,
  user_agent text, user_id text not null references "user"(id), created_at timestamp not null, updated_at timestamp not null);
create table if not exists account (id text primary key, account_id text not null, provider_id text not null,
  user_id text not null references "user"(id), access_token text, refresh_token text, id_token text, access_token_expires_at timestamp,
  refresh_token_expires_at timestamp, scope text, password text, created_at timestamp not null, updated_at timestamp not null);
create table if not exists verification (id text primary key, identifier text not null, value text not null,
  expires_at timestamp not null, created_at timestamp, updated_at timestamp);
create table if not exists notes (id serial primary key, user_id text not null references "user"(id), text text not null);
create table if not exists wall_posts (id serial primary key, author_id text references "user"(id), author_name text not null, text text not null);
create table if not exists files (id serial primary key, owner_id text not null references "user"(id), name text not null, path text not null);
create table if not exists invoices (id serial primary key, user_id text references "user"(id), amount integer not null, address text, phone text);
`;

function open() {
  mkdirSync(".data", { recursive: true });
  const client = new PGlite(".data/db");
  const ready = client.exec(TABLES + migrationSql("postgres"));
  return { client, ready, db: drizzle(client, { schema }) };
}

const store = globalThis as unknown as { demoDb?: ReturnType<typeof open> };
store.demoDb ??= open();
const opened = store.demoDb;

export const client = opened.client;
export const db = opened.db;
export const ready = opened.ready;
