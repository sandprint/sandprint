import "reflect-metadata";
import { Column, DataSource, Entity, JoinColumn, JoinTable, ManyToMany, ManyToOne, PrimaryColumn } from "typeorm";
import { describe, expect, it } from "vitest";
import { analyzeTypeOrm } from "../src/init/index.js";

@Entity("shoppers")
class Shopper {
  @PrimaryColumn("text") id!: string;
  @Column("text") email!: string;
}

@Entity("staff_user")
class StaffUser {
  @PrimaryColumn("text") id!: string;
  @Column("text") email!: string;
}

@Entity("segments")
class Segment {
  @PrimaryColumn("text") id!: string;
  @Column("text") name!: string;
  @ManyToMany(() => Shopper) @JoinTable({ name: "segment_shoppers" }) shoppers!: Shopper[];
}

@Entity("baskets")
class Basket {
  @PrimaryColumn("text") id!: string;
  @ManyToOne(() => Shopper) @JoinColumn({ name: "shopper_id" }) shopper!: Shopper;
}

@Entity("purchases")
class Purchase {
  @PrimaryColumn("text") id!: string;
  @ManyToOne(() => Shopper) @JoinColumn({ name: "shopper_id" }) shopper!: Shopper;
  @ManyToOne(() => Basket, { nullable: true }) @JoinColumn({ name: "basket_id" }) basket!: Basket | null;
  @Column("text", { nullable: true }) email!: string | null;
}

@Entity("payment_orders")
class PaymentOrder {
  @PrimaryColumn("text") id!: string;
  @ManyToOne(() => Shopper) @JoinColumn({ name: "shopper_id" }) shopper!: Shopper;
}

@Entity("price_lists")
class PriceList {
  @PrimaryColumn("text") id!: string;
  @Column("text") name!: string;
  @Column("text", { name: "created_by", nullable: true }) createdBy!: string | null;
}

@Entity("passkey_authenticators")
class Authenticator {
  @PrimaryColumn("text") id!: string;
  @ManyToOne(() => Shopper) @JoinColumn({ name: "shopper_id" }) shopper!: Shopper;
}

async function analyze(users: string) {
  const ds = new DataSource({ type: "sqljs", entities: [Shopper, StaffUser, Segment, Basket, Purchase, PaymentOrder, PriceList, Authenticator] });
  await (ds as unknown as { buildMetadatas(): Promise<void> }).buildMetadatas();
  return analyzeTypeOrm(ds.entityMetadatas, { usersTable: users });
}

describe("common schema patterns", async () => {
  const a = await analyze("shoppers");
  const by = (name: string) => a.tables.find((t) => t.dbName === name)!;

  it("deletes many-to-many link tables and links them by column", () => {
    expect(by("segment_shoppers")).toMatchObject({ action: "delete" });
    expect(by("segment_shoppers").linkColumn).toMatch(/shopper/i);
  });

  it("does not guess another person table's stamps as the user's", () => {
    expect(a.tables.find((t) => t.dbName === "price_lists")).toBeUndefined();
  });

  it("deletes baskets and passkeys", () => {
    expect(by("baskets").action).toBe("delete");
    expect(by("passkey_authenticators").action).toBe("delete");
  });

  it("clears a kept row's link to a row that gets deleted", () => {
    expect(by("purchases")).toMatchObject({ action: "keep" });
    expect(by("purchases").strip).toEqual(expect.arrayContaining(["email", "basket"]));
    expect(by("baskets").after).toContain("purchases");
  });

  it("does not treat a group's name as personal", () => {
    expect(a.warnings.some((w) => w.includes("segments ("))).toBe(false);
  });

  it("links creator stamps to the staff table when that is the users table", async () => {
    const staff = await analyze("staff_user");
    expect(staff.tables.find((t) => t.dbName === "price_lists")).toMatchObject({ action: "keep", linkColumn: "createdBy" });
  });
});
