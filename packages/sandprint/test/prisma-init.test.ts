import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { compare } from "../src/check/index.js";
import type { SandprintConfig } from "../src/core/types.js";
import { renderConfig, runInit } from "../src/init/index.js";
import { analyzePrisma, parsePrisma, prismaModel } from "../src/init/prisma.js";
import { link } from "../src/prisma/index.js";

const schema = `
datasource db {
  provider = "postgresql"
  url      = env("DATABASE_URL") // "not a model"
}

/// People who sign in
model Person {
  id        String    @id @default(cuid())
  email     String    @unique @map("email_address")
  name      String?
  isAdmin   Boolean   @default(false)
  wantsEmail Boolean  @default(true)
  photoId   String?   @unique
  photo     Photo?    @relation(fields: [photoId], references: [id])
  chats     Chat[]
  groups    Group[]

  @@map("people")
}

model Photo {
  id  String @id
  url String
}

model Chat {
  id       String    @id @default(cuid())
  personId String
  person   Person    @relation(fields: [personId], references: [id], onDelete: Cascade)
  messages Message[]
}

model Message {
  id     String @id
  chatId String
  chat   Chat   @relation(fields: [chatId], references: [id], onDelete: Cascade)
  body   String // "@relation(fields: [x])"
  votes  Vote[]
}

model Vote {
  messageId String
  voterRef  String
  message   Message @relation("votes", fields: [messageId], references: [id])

  @@id([messageId, voterRef])
}

model Group {
  id      String   @id
  members Person[]
}

model Bill {
  id            String  @id
  personId      String?
  person        Person? @relation(fields: [personId], references: [id], onDelete: SetNull)
  customerId    String?
  phone         String?
}
`;

describe("prisma schema reader", () => {
  const tables = prismaModel(parsePrisma(schema));
  const table = (ref: string) => tables.find((t) => t.ref === ref)!;

  it("reads models, mapped names, keys and true/false columns", () => {
    expect(tables.map((t) => t.ref)).toEqual(["Person", "Photo", "Chat", "Message", "Vote", "Group", "Bill"]);
    expect(table("Person").dbName).toBe("people");
    expect(table("Person").columns.find((c) => c.key === "email")).toMatchObject({ dbName: "email_address", primary: false });
    expect(table("Person").columns.find((c) => c.key === "id")?.primary).toBe(true);
    expect(table("Person").columns.find((c) => c.key === "isAdmin")?.boolean).toBe(true);
    expect(table("Person").columns.map((c) => c.key)).not.toContain("chats");
    expect(
      table("Vote")
        .columns.filter((c) => c.primary)
        .map((c) => c.key),
    ).toEqual(["messageId", "voterRef"]);
  });

  it("reads relations with their delete rule, name and uniqueness", () => {
    expect(table("Chat").foreignKeys[0]).toMatchObject({ columnKey: "personId", relation: "person", onDelete: "cascade", unique: false });
    expect(table("Bill").foreignKeys[0]).toMatchObject({ onDelete: "set null" });
    expect(table("Vote").foreignKeys[0]).toMatchObject({ columnKey: "messageId", relation: "message", target: table("Message") });
    expect(table("Person").foreignKeys[0]).toMatchObject({ columnKey: "photoId", unique: true });
    expect(table("Group").foreignKeys).toEqual([]);
  });

  it("analyzes and writes Prisma rules with dotted relation paths", () => {
    const analysis = analyzePrisma(schema, { usersTable: "Person" });
    const rule = (ref: string) => analysis.tables.find((t) => t.ref === ref);
    expect(rule("Chat")).toMatchObject({ action: "delete", linkColumn: "personId" });
    expect(rule("Vote")).toMatchObject({ action: "delete", linkKind: "path" });
    expect(rule("Bill")).toMatchObject({ action: "keep", strip: ["phone"] });
    expect(analysis.warnings.join("\n")).not.toMatch(/customerId|wantsEmail/);
    expect(rule("Photo")).toMatchObject({ linkKind: "owned", linkColumn: "id", from: "photoId" });

    const config = renderConfig(analysis, { orm: "prisma", dbImport: "./lib/db" });
    expect(config).toContain('import { prismaAdapter, link } from "sandprint/prisma";');
    expect(config).toContain('import { prisma } from "./lib/db";');
    expect(config).toContain("db: prismaAdapter(prisma),");
    expect(config).toContain('user: { link: link("Person", "id") },');
    expect(config).toContain('link: link("Vote", "message.chat.personId"),');
    expect(config).toContain('link: link("Message", "chat.personId"),');
  });

  it("lets check read Prisma links, including dotted paths", () => {
    const analysis = analyzePrisma(schema, { usersTable: "Person" });
    const config: SandprintConfig<unknown> = {
      db: {} as never,
      user: { link: link("Person", "id") },
      tables: {
        Chat: { link: link("Chat", "personId"), action: "delete" },
        Message: { link: link("Message", "chat.personId"), action: "delete" },
        Vote: { link: link("Vote", "message.chat.personId"), action: "delete" },
        Bill: { link: link("Bill", "personId"), action: "keep", reason: "Tax law", strip: ["phone"] },
        Photo: { link: link("Photo", "id"), from: "photoId", action: "delete" },
      } as never,
      receipts: { privateKey: "", salt: "" },
    };
    expect(compare(config, analysis)).toEqual([]);
  });
});

describe("prisma adapter ids", () => {
  it("passes number ids to Int fields, also through relations", async () => {
    const { prismaAdapter, link: plink } = await import("../src/prisma/index.js");
    const calls: unknown[] = [];
    const delegate = {
      count: async (args: unknown) => {
        calls.push(args);
        return 0;
      },
    };
    const client = {
      vote: delegate,
      session: delegate,
      _runtimeDataModel: {
        models: {
          Vote: { fields: [{ name: "message", kind: "object", type: "Message" }] },
          Message: { fields: [{ name: "authorId", kind: "scalar", type: "Int" }] },
          Session: { fields: [{ name: "userId", kind: "scalar", type: "String" }] },
        },
      },
      $transaction: async <T>(fn: (tx: unknown) => Promise<T>) => fn(client),
    };
    const db = prismaAdapter(client);
    await db.count(plink("Vote", "message.authorId"), "42");
    await db.count(plink("Session", "userId"), "42");
    expect(calls).toEqual([{ where: { message: { authorId: 42 } } }, { where: { userId: "42" } }]);
  });
});

describe("runInit with Prisma", () => {
  const dir = join(__dirname, ".tmp-prisma");
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("finds a schema folder from prisma.config.ts and reads every file in it", async () => {
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(join(dir, "db/models/auth"), { recursive: true });
    writeFileSync(join(dir, "prisma.config.ts"), `export default { schema: "db/models" };\n`);
    writeFileSync(join(dir, "db/models/base.prisma"), `datasource db {\n  provider = "sqlite"\n}\n`);
    writeFileSync(join(dir, "db/models/auth/user.prisma"), `model User {\n  id String @id\n  email String\n}\n`);
    writeFileSync(
      join(dir, "db/models/auth/session.prisma"),
      `model Session {\n  id String @id\n  userId String\n  user User @relation(fields: [userId], references: [id])\n}\n`,
    );

    const result = await runInit({ cwd: dir, print: true, db: "src/db.ts" });
    expect(result.orm).toBe("prisma");
    expect(result.analysis.tables.map((t) => t.ref)).toEqual(["Session"]);
    expect(result.config).toContain('import { prisma } from "./src/db";');
  });
});
