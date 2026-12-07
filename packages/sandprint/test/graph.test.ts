import { describe, expect, it } from "vitest";
import { CycleError, orderTables } from "../src/core/graph.js";

describe("orderTables", () => {
  it("puts tables after the ones they depend on", () => {
    const order = orderTables({
      posts: {},
      comments: { after: ["likes"] },
      likes: {},
      workspaces: { after: ["members"] },
      members: {},
    });
    expect(order.indexOf("likes")).toBeLessThan(order.indexOf("comments"));
    expect(order.indexOf("members")).toBeLessThan(order.indexOf("workspaces"));
    expect(order).toHaveLength(5);
  });

  it("rejects cycles", () => {
    expect(() => orderTables({ a: { after: ["b"] }, b: { after: ["a"] } })).toThrow(CycleError);
  });

  it("rejects unknown tables", () => {
    expect(() => orderTables({ a: { after: ["missing"] } })).toThrow(/has no rule/);
  });
});
