import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthEndpoint, createAuthMiddleware, sessionMiddleware } from "better-auth/api";
import { NeedsDecisionError, ReceiptNotFoundError, type Sandprint, UserNotFoundError } from "../core/sandprint.js";
import type { Receipt } from "../core/types.js";

export interface SandprintPluginOptions {
  reason?: string;
  onReceipt?: (receipt: Receipt) => Promise<void> | void;
  export?: boolean;
  status?: boolean;
}

const DELETE_PATHS = ["/delete-user", "/delete-user/callback", "/admin/remove-user"];

function text(type: "string" | "number", fieldName: string, extra: Record<string, unknown> = {}) {
  return { type, fieldName, required: true, input: false, ...extra } as const;
}

export const sandprintSchema = {
  sandprintReceipt: {
    modelName: "sandprint_receipts",
    fields: {
      userHash: text("string", "user_hash", { index: true }),
      createdAt: text("string", "created_at"),
      receipt: text("string", "receipt"),
    },
  },
  sandprintJob: {
    modelName: "sandprint_jobs",
    fields: {
      receiptId: text("string", "receipt_id", { index: true }),
      target: text("string", "target"),
      kind: text("string", "kind"),
      state: text("string", "state"),
      attempts: text("number", "attempts"),
      lastError: text("string", "last_error", { required: false }),
      externalRef: text("string", "external_ref", { required: false }),
      data: text("string", "data", { required: false }),
      updatedAt: text("string", "updated_at"),
    },
  },
  sandprintErased: {
    modelName: "sandprint_erased",
    fields: {
      userHash: text("string", "user_hash"),
      erasedAt: text("string", "erased_at"),
    },
  },
} satisfies BetterAuthPlugin["schema"];

export function sandprint(instance: Sandprint, options: SandprintPluginOptions = {}) {
  const receipts = new Map<string, string>();

  return {
    id: "sandprint",
    schema: sandprintSchema,

    init() {
      return {
        options: {
          databaseHooks: {
            user: {
              delete: {
                before: async (user: { id: string }) => {
                  let receipt: Receipt;
                  try {
                    receipt = await instance.erase(user.id, { reason: options.reason ?? "user deleted account" });
                  } catch (error) {
                    if (error instanceof NeedsDecisionError) throw new APIError("CONFLICT", { message: error.message });
                    throw error;
                  }
                  receipts.set(String(user.id), receipt.id);
                  await options.onReceipt?.(receipt);
                },
              },
            },
          },
        },
      };
    },

    hooks: {
      after: [
        {
          matcher: (ctx) => DELETE_PATHS.includes(ctx.path ?? ""),
          handler: createAuthMiddleware(async (ctx) => {
            const userId = String((ctx.body as { userId?: unknown } | undefined)?.userId ?? ctx.context.session?.user.id ?? "");
            const receiptId = receipts.get(userId);
            if (!receiptId) return;
            receipts.delete(userId);
            const returned = ctx.context.returned;
            if (returned && typeof returned === "object" && !(returned instanceof Response) && !(returned instanceof Error)) {
              return ctx.json({ ...(returned as Record<string, unknown>), sandprint: { receiptId } });
            }
          }),
        },
      ],
    },

    endpoints: {
      sandprintExport: createAuthEndpoint(
        "/sandprint/export",
        { method: "POST", use: [sessionMiddleware] },
        async (ctx) => {
          if (options.export === false) throw new APIError("NOT_FOUND");
          try {
            const data = await instance.export(ctx.context.session.user.id);
            ctx.setHeader("Content-Disposition", 'attachment; filename="my-data.json"');
            return ctx.json(data);
          } catch (error) {
            if (error instanceof UserNotFoundError) throw new APIError("NOT_FOUND", { message: "No data found for this user" });
            throw error;
          }
        },
      ),
      sandprintStatus: createAuthEndpoint("/sandprint/status", { method: "GET" }, async (ctx) => {
        if (options.status === false) throw new APIError("NOT_FOUND");
        const id = (ctx.query as { id?: unknown } | undefined)?.id;
        if (typeof id !== "string" || id === "") throw new APIError("BAD_REQUEST", { message: "Pass the receipt id as ?id=" });
        try {
          const status = await instance.status(id);
          return ctx.json({
            id: status.receipt.id,
            done: status.done,
            services: status.services.map((s) => ({ name: s.name, state: s.state, updatedAt: s.updatedAt })),
          });
        } catch (error) {
          if (error instanceof ReceiptNotFoundError) throw new APIError("NOT_FOUND", { message: "No deletion with this id" });
          throw error;
        }
      }),
    },
  } satisfies BetterAuthPlugin;
}

export interface BeforeDeleteOptions {
  reason?: string;
  onReceipt?: (receipt: Receipt) => Promise<void> | void;
}

export function sandprintBeforeDelete(instance: Sandprint, options: BeforeDeleteOptions = {}) {
  return async (user: { id: string }) => {
    const receipt = await instance.erase(user.id, { reason: options.reason ?? "user deleted account" });
    await options.onReceipt?.(receipt);
  };
}
