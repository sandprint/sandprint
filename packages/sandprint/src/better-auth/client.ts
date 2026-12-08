import type { BetterAuthClientPlugin } from "better-auth/client";
import type { sandprint } from "./index.js";

export function sandprintClient() {
  return {
    id: "sandprint",
    $InferServerPlugin: {} as ReturnType<typeof sandprint>,
  } satisfies BetterAuthClientPlugin;
}
