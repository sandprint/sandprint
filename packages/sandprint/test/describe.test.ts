import { integer, pgTable, text } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import { drizzleAdapter, path } from "../src/drizzle/index.js";
import { prismaAdapter, link as prismaLink } from "../src/prisma/index.js";
import { typeormAdapter, link as typeormLink, path as typeormPath } from "../src/typeorm/index.js";

const chats = pgTable("chats", { id: integer("id").primaryKey(), userId: text("user_id") });
const messages = pgTable("messages", { id: integer("id").primaryKey(), chatId: integer("chat_id") });

describe("adapters describe links the same way every time", () => {
  it("drizzle names the table and column of each step", () => {
    const adapter = drizzleAdapter({} as never);
    expect(adapter.describe?.(chats.userId)).toBe("chats.user_id");
    expect(adapter.describe?.(path(messages.chatId, chats.userId))).toBe("messages.chat_id > chats.user_id");
  });

  it("prisma names the model and field", () => {
    const adapter = prismaAdapter({ $transaction: async (fn) => fn({}) });
    expect(adapter.describe?.(prismaLink("Message", "chat.userId"))).toBe("Message.chat.userId");
  });

  it("typeorm names the entity and column of each step", () => {
    class Chat {}
    const adapter = typeormAdapter({ manager: { connection: { options: { type: "postgres" } } } } as never);
    expect(adapter.describe?.(typeormLink(Chat, "user"))).toBe("Chat.user");
    expect(adapter.describe?.(typeormPath(typeormLink("Message", "chat"), typeormLink(Chat, "user")))).toBe("Message.chat > Chat.user");
  });
});
