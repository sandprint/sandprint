import type { Sandprint } from "../core/sandprint.js";
import type { Receipt } from "../core/types.js";

export interface BeforeDeleteOptions {
  reason?: string;
  onReceipt?: (receipt: Receipt) => Promise<void> | void;
}

export function sandprintBeforeDelete(sandprint: Sandprint, options: BeforeDeleteOptions = {}) {
  return async (user: { id: string }) => {
    const receipt = await sandprint.erase(user.id, { reason: options.reason ?? "user deleted account" });
    await options.onReceipt?.(receipt);
  };
}
