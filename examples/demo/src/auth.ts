import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { nextCookies } from "better-auth/next-js";
import { sandprint as sandprintPlugin } from "sandprint/better-auth";
import { db } from "./db";
import { sandprint } from "./sandprint";
import * as schema from "./schema";

export const auth = betterAuth({
  secret: process.env.BETTER_AUTH_SECRET ?? "demo-secret-only-for-local-testing-1234567890",
  baseURL: process.env.BETTER_AUTH_URL ?? "http://localhost:3000",
  database: drizzleAdapter(db, { provider: "pg", schema }),
  emailAndPassword: { enabled: true },
  user: { deleteUser: { enabled: true } },
  plugins: [sandprintPlugin(sandprint), nextCookies()],
});
