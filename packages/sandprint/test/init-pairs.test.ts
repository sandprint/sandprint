import { pgTable, text } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import { compare } from "../src/check/index.js";
import type { SandprintConfig } from "../src/core/types.js";
import { path } from "../src/drizzle/index.js";
import { analyzeSchema, renderConfig } from "../src/init/index.js";

const users = pgTable("users", { id: text("id").primaryKey() });
const sessions = pgTable("sessions", { id: text("id").primaryKey(), userId: text("user_id").references(() => users.id) });
const auditLogs = pgTable("audit_logs", {
  id: text("id").primaryKey(),
  actorId: text("actor_id"),
  entityType: text("entity_type"),
  entityId: text("entity_id"),
});
const sessionEvents = pgTable("session_events", { id: text("id").primaryKey(), sessionId: text("session_id"), ip: text("ip") });
const reactions = pgTable("reactions", { id: text("id").primaryKey(), reactableType: text("reactable_type"), reactableId: text("reactable_id") });

const analysis = analyzeSchema([{ importPath: "./schema", module: { users, sessions, auditLogs, sessionEvents, reactions } }]);
const rule = (key: string) => analysis.tables.find((t) => t.key === key);

describe("init and columns whose kind of id depends on another column", () => {
  it("writes a decide rule with a where to fill in, next to the table's main rule", () => {
    expect(rule("auditLogs")).toMatchObject({ linkColumn: "actorId" });
    expect(rule("auditLogs.entityId")).toMatchObject({ linkColumn: "entityId", action: "decide", where: { entityType: "user" } });
    expect(rule("auditLogs.entityId")!.why).toContain("path() rule with a where");
  });

  it("uses the table name when it is the table's only link", () => {
    expect(rule("reactions")).toMatchObject({ linkColumn: "reactableId", action: "decide", where: { reactableType: "user" } });
  });

  it("renders the where", () => {
    const text = renderConfig(analysis, { schemaImports: ["./schema"], dbImport: "./db" });
    expect(text).toContain('"auditLogs.entityId": {\n      link: schema.auditLogs.entityId,\n      where: { entityType: "user" },\n      action: "decide",');
  });

  it("makes check ask for a rule on that column", () => {
    const config = {
      db: {} as never,
      user: { link: users.id },
      tables: {
        sessions: { link: sessions.userId, action: "delete" },
        auditLogs: { link: auditLogs.actorId, action: "keep", reason: "Audit" },
        sessionEvents: { link: path(sessionEvents.sessionId, sessions.userId), action: "delete" },
        reactions: { link: reactions.reactableId, where: { reactableType: "user" }, action: "delete" },
      },
      receipts: { privateKey: "", salt: "" },
    } as unknown as SandprintConfig<unknown>;
    expect(compare(config, analysis).map((i) => `${i.table}.${i.column}`)).toEqual(["audit_logs.entityId"]);
  });
});

describe("init follows a column named after a linked table, even with no foreign key", () => {
  it("suggests a path rule and says it was guessed", () => {
    expect(rule("sessionEvents")).toMatchObject({ linkKind: "path", linkColumn: "sessionId", action: "delete", guessed: true });
    expect(rule("sessionEvents")!.via?.[0]).toMatchObject({ dbName: "sessions", column: "userId" });
    expect(rule("sessionEvents")!.why).toContain("guessed it points to sessions");
    expect(rule("sessions")!.after).toContain("sessionEvents");
  });
});
