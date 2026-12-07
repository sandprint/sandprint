import type { Connector, Row } from "../core/types.js";
import { failOnError, gone } from "./http.js";

export interface PostHogOptions {
  apiKey: string;
  projectId: string;
  host?: string;
  distinctId: (user: Row) => string | null | undefined;
}

export function posthog(options: PostHogOptions): Connector {
  const host = (options.host ?? "https://us.posthog.com").replace(/\/$/, "");
  const base = `${host}/api/projects/${options.projectId}/persons`;
  const headers = { Authorization: `Bearer ${options.apiKey}` };

  async function findPerson(distinctId: string, f: typeof fetch): Promise<Row | null> {
    const res = await f(`${base}/?distinct_id=${encodeURIComponent(distinctId)}`, { headers });
    await failOnError(res, "PostHog");
    const body = (await res.json()) as { results?: Row[] };
    return body.results?.[0] ?? null;
  }

  return {
    name: "posthog",
    identify: options.distinctId,
    async erase(distinctId, ctx) {
      const person = await findPerson(distinctId, ctx.fetch);
      if (!person) return gone("person not found");
      const res = await ctx.fetch(`${base}/${person.id}/?delete_events=true`, { method: "DELETE", headers });
      if (res.status === 404) return gone("person already deleted");
      await failOnError(res, "PostHog");
      return { state: "accepted", ref: String(person.id), note: "person deleted, events are removed by PostHog in a later batch" };
    },
    async export(distinctId, ctx) {
      return findPerson(distinctId, ctx.fetch);
    },
  };
}
