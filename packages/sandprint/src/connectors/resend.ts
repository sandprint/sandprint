import type { Connector, Row } from "../core/types.js";
import { failOnError, gone } from "./http.js";

export interface ResendOptions {
  apiKey: string;
  audienceId?: string;
  email?: (user: Row) => string | null | undefined;
}

export function resend(options: ResendOptions): Connector {
  const headers = { Authorization: `Bearer ${options.apiKey}` };
  const base = options.audienceId
    ? `https://api.resend.com/audiences/${options.audienceId}/contacts`
    : "https://api.resend.com/contacts";

  return {
    name: "resend",
    identify: options.email ?? ((user) => (typeof user.email === "string" ? user.email : null)),
    async erase(email, ctx) {
      const res = await ctx.fetch(`${base}/${encodeURIComponent(email)}`, { method: "DELETE", headers });
      if (res.status === 404) return gone("contact not found");
      await failOnError(res, "Resend");
      return { state: "confirmed", note: "contact deleted. Sent email logs are kept by Resend until their retention ends." };
    },
    async export(email, ctx) {
      const res = await ctx.fetch(`${base}/${encodeURIComponent(email)}`, { headers });
      if (res.status === 404) return null;
      await failOnError(res, "Resend");
      return res.json();
    },
  };
}
