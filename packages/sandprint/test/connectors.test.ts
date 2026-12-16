import { describe, expect, it } from "vitest";
import { posthog, resend, stripe } from "../src/connectors/index.js";

function mockFetch(routes: Record<string, { status: number; body?: unknown }>, calls: string[] = []) {
  return (async (url: string | URL, init?: RequestInit) => {
    const key = `${init?.method ?? "GET"} ${url.toString()}`;
    calls.push(key);
    const route = routes[key];
    if (!route) return new Response("not mocked", { status: 500 });
    return new Response(route.body === undefined ? null : JSON.stringify(route.body), { status: route.status });
  }) as typeof fetch;
}

describe("connectors", () => {
  it("stripe deletes the customer", async () => {
    const calls: string[] = [];
    const c = stripe({ apiKey: "sk", customerId: (u) => u.stripeId as string });
    const result = await c.erase("cus_1", { fetch: mockFetch({ "DELETE https://api.stripe.com/v1/customers/cus_1": { status: 200, body: {} } }, calls) });
    expect(result.state).toBe("confirmed");
    expect(calls).toEqual(["DELETE https://api.stripe.com/v1/customers/cus_1"]);
  });

  it("stripe treats a missing customer as done", async () => {
    const c = stripe({ apiKey: "sk", customerId: () => "cus_1" });
    const result = await c.erase("cus_1", { fetch: mockFetch({ "DELETE https://api.stripe.com/v1/customers/cus_1": { status: 404 } }) });
    expect(result.state).toBe("confirmed");
  });

  it("stripe throws on server errors so the engine can retry", async () => {
    const c = stripe({ apiKey: "sk", customerId: () => "cus_1" });
    await expect(c.erase("cus_1", { fetch: mockFetch({}) })).rejects.toThrow(/Stripe responded 500/);
  });

  it("posthog finds the person then deletes with events", async () => {
    const base = "https://us.posthog.com/api/projects/42/persons";
    const calls: string[] = [];
    const c = posthog({ apiKey: "phx", projectId: "42", distinctId: (u) => u.id as string });
    const result = await c.erase("u1", {
      fetch: mockFetch(
        {
          [`GET ${base}/?distinct_id=u1`]: { status: 200, body: { results: [{ id: "uuid-1" }] } },
          [`DELETE ${base}/uuid-1/?delete_events=true`]: { status: 204 },
        },
        calls,
      ),
    });
    expect(result.state).toBe("accepted");
    expect(calls).toHaveLength(2);
  });

  it("resend deletes the contact by email", async () => {
    const c = resend({ apiKey: "re" });
    const result = await c.erase("a@b.com", { fetch: mockFetch({ "DELETE https://api.resend.com/contacts/a%40b.com": { status: 200, body: {} } }) });
    expect(result.state).toBe("confirmed");
  });
});
