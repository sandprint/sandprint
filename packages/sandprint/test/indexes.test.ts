import "reflect-metadata";
import { Column, DataSource, Entity, Index, PrimaryColumn } from "typeorm";
import { describe, expect, it } from "vitest";
import { warnings } from "../src/check/index.js";
import { analyzePrisma } from "../src/init/prisma.js";
import { analyzeTypeOrm } from "../src/init/typeorm.js";

describe("index detection", () => {
  it("reads @@index, @@unique and @unique in Prisma", () => {
    const analysis = analyzePrisma(`
model User {
  id      String   @id
  notes   Note[]
  tokens  Token[]
  profile Profile?
}
model Note {
  id     String @id
  userId String
  user   User   @relation(fields: [userId], references: [id])
  @@index([userId, id])
}
model Token {
  id     String @id
  userId String
  user   User   @relation(fields: [userId], references: [id])
}
model Profile {
  id     String @id
  userId String @unique
  user   User   @relation(fields: [userId], references: [id])
}
`);
    expect(warnings(analysis).map((w) => w.table)).toEqual(["Token"]);
  });

  it("reads @Index in TypeORM", async () => {
    @Entity("members")
    class Member {
      @PrimaryColumn("text") id!: string;
    }
    @Entity("cards")
    @Index(["memberId"])
    class Card {
      @PrimaryColumn("text") id!: string;
      @Column("text") memberId!: string;
    }
    @Entity("visits")
    class Visit {
      @PrimaryColumn("text") id!: string;
      @Column("text") memberId!: string;
    }
    const ds = new DataSource({ type: "sqljs", entities: [Member, Card, Visit], synchronize: false, logging: false });
    await ds.initialize();
    const analysis = analyzeTypeOrm([...ds.entityMetadatas], { usersTable: "members" });
    expect(warnings(analysis).map((w) => w.table)).toEqual(["visits"]);
    await ds.destroy();
  });
});
