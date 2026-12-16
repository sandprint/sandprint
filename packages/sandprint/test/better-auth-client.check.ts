import { createAuthClient } from "better-auth/client";
import { sandprintClient } from "../src/better-auth/client.js";

const client = createAuthClient({ baseURL: "http://localhost:3000", plugins: [sandprintClient()] });
export const a = client.sandprint.export();
export const b = client.sandprint.status({ query: { id: "rcpt_1" } });
export const c = client.sandprint.preview();
