import { describe, expect, it, vi } from "vitest";
import { runTry } from "../src/try/index.js";

describe("sandprint try", () => {
  it("shows what a cascade delete leaves behind, then erases everything with Sandprint", async () => {
    const lines: string[] = [];
    const log = vi.spyOn(console, "log").mockImplementation((line = "") => {
      lines.push(String(line));
    });
    try {
      expect(await runTry()).toBe(0);
    } finally {
      log.mockRestore();
    }
    const text = lines.join("\n");
    expect(text).toContain("3 invoices deleted");
    expect(text).toContain('"Design team" workspace is gone');
    expect(text).toMatch(/Lily is still in 6 columns, 9 rows/);
    expect(text).toMatch(/audit_logs\.payload\s+email\s+1 row/);
    expect(text).toMatch(/support_tickets\.requester_email\s+email\s+1 row/);
    expect(text).toContain("signed (valid), checked: whole database");
    expect(text).toContain("scan     nothing left");
    expect(text).toContain("3 invoices kept for tax");
    expect(text).toContain('"Design team" now belongs to Omar');
  });
});
