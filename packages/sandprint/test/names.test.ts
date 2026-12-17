import "reflect-metadata";
import { pgTable, text } from "drizzle-orm/pg-core";
import { Column, DataSource, Entity, PrimaryColumn } from "typeorm";
import { describe, expect, it } from "vitest";
import { compare } from "../src/check/index.js";
import { closest } from "../src/core/closest.js";
import { generateSigningKeys } from "../src/core/receipt.js";
import type { SandprintConfig } from "../src/core/types.js";
import { ConfigError, defineSandprint } from "../src/index.js";
import { analyzeSchema } from "../src/init/index.js";
import { prismaAdapter, link as prismaLink } from "../src/prisma/index.js";
import { typeormAdapter, link as typeormLink } from "../src/typeorm/index.js";

const keys = generateSigningKeys();

describe("typos in names", () => {
  it("finds the closest name, ignoring case", () => {
    expect(closest("Sesions", ["sessions", "users"])).toBe("sessions");
    expect(closest("AdminUserEntiy", ["AdminUserEntity", "Admin"])).toBe("AdminUserEntity");
    expect(closest("zzz", ["sessions"])).toBeUndefined();
  });

  it("Prisma: refuses an unknown model or field when the config is defined", () => {
    const client = {
      $transaction: async (fn: (tx: unknown) => unknown) => fn({}),
      _runtimeDataModel: {
        models: {
          User: { fields: [{ name: "id", kind: "scalar", type: "String" }] },
          Session: { fields: [{ name: "userId", kind: "scalar", type: "String" }] },
        },
      },
    };
    const make = (tables: Record<string, unknown>, userLink = prismaLink("User", "id")) =>
      defineSandprint({
        db: prismaAdapter(client as never),
        user: { link: userLink },
        tables: tables as never,
        receipts: { privateKey: keys.privateKey, salt: "names" },
      });
    expect(() => make({ sessions: { link: prismaLink("Sesion", "userId"), action: "delete" } })).toThrow(/model "Sesion" not found. Did you mean "Session"\?/);
    expect(() => make({ sessions: { link: prismaLink("Session", "usrId"), action: "delete" } })).toThrow(/no field "usrId". Did you mean "userId"\?/);
    expect(() => make({}, prismaLink("Users", "id"))).toThrow(ConfigError);
    expect(() => make({ sessions: { link: prismaLink("Session", "userId"), action: "delete" } })).not.toThrow();
  });

  it("TypeORM: names the closest entity or column at first use", async () => {
    @Entity("members")
    class Member {
      @PrimaryColumn("text") id!: string;
    }
    @Entity("badges")
    class Badge {
      @PrimaryColumn("text") id!: string;
      @Column("text") memberId!: string;
    }
    const ds = new DataSource({ type: "sqljs", entities: [Member, Badge], synchronize: true, logging: false });
    await ds.initialize();
    await ds.getRepository(Member).save({ id: "m1" });
    const make = (link: unknown) =>
      defineSandprint({
        db: typeormAdapter(ds),
        user: { link: typeormLink(Member, "id") },
        tables: { badges: { link, action: "delete" } as never },
        receipts: { privateKey: keys.privateKey, salt: "names", store: false },
      });
    await expect(make(typeormLink("Bagde", "memberId")).preview("m1")).rejects.toThrow(/entity "Bagde" is not in this data source. Did you mean "Badge"\?/);
    await expect(make(typeormLink(Badge, "memberID")).preview("m1")).rejects.toThrow(/no column "memberID". Did you mean "memberId"\?/);
    await ds.destroy();
  });

  it("check suggests the closest table", () => {
    const users = pgTable("users", { id: text("id").primaryKey() });
    const analysis = analyzeSchema([{ importPath: "./schema", module: { users } }]);
    const config = {
      db: {} as never,
      user: { link: users.id },
      tables: { sessions: { link: typeormLink("user", "id"), action: "delete" } },
      receipts: { privateKey: "", salt: "" },
    } as unknown as SandprintConfig<unknown>;
    expect(compare(config, analysis).map((i) => i.message)).toContain('rule "sessions" points to "user", which is not in the schema. Did you mean "users"?');
  });
});
