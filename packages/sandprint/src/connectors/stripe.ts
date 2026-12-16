import type { Connector, Row } from "../core/types.js";
import { failOnError, gone } from "./http.js";

export interface StripeOptions {
  apiKey: string;
  customerId: (user: Row) => string | null | undefined;
}

export function stripe(options: StripeOptions): Connector {
  const headers = { Authorization: `Bearer ${options.apiKey}` };
  const base = "https://api.stripe.com/v1";

  return {
    name: "stripe",
    identify: options.customerId,
    async erase(id, ctx) {
      const res = await ctx.fetch(`${base}/customers/${encodeURIComponent(id)}`, { method: "DELETE", headers });
      if (res.status === 404) return gone("customer already deleted");
      await failOnError(res, "Stripe");
      return {
        state: "confirmed",
        ref: id,
        note: "customer deleted. Invoices and charges are kept by Stripe for legal reasons; use Stripe redaction jobs to redact them.",
      };
    },
    async export(id, ctx) {
      const res = await ctx.fetch(`${base}/customers/${encodeURIComponent(id)}`, { headers });
      await failOnError(res, "Stripe");
      return res.json();
    },
  };
}
