import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthEndpoint, createAuthMiddleware, getSessionFromCtx, sessionMiddleware } from "better-auth/api";
import { checkConfirm, ConfirmationError, NeedsDecisionError, ReceiptNotFoundError, type Sandprint, UserNotFoundError } from "../core/sandprint.js";
import type { Action, Plan, Receipt } from "../core/types.js";

export interface SandprintPluginOptions {
  reason?: string;
  onReceipt?: (receipt: Receipt) => Promise<void> | void;
  export?: boolean;
  status?: boolean;
}

const DELETE_PATHS = ["/delete-user", "/delete-user/callback", "/admin/remove-user"];
const GATED_PATHS = ["/delete-user", "/admin/remove-user"];
const CONFIRM_HEADER = "x-sandprint-confirm";
const OTHER = "Other account data";

type DeleteContext = { path?: string; headers?: Headers; body?: unknown } | null;

function gated(context?: DeleteContext): boolean {
  const emailToken = context?.path === "/delete-user" && (context.body as { token?: unknown } | undefined)?.token;
  return GATED_PATHS.includes(context?.path ?? "") && !emailToken;
}

async function confirmToken(instance: Sandprint, userId: string, context?: DeleteContext): Promise<string | null> {
  if (gated(context)) return context?.headers?.get(CONFIRM_HEADER) ?? null;
  const plan = await instance.preview(userId);
  if (plan.blocked[0]) throw new NeedsDecisionError(plan.blocked[0].table);
  return plan.token;
}

function toAPIError(error: unknown): unknown {
  if (error instanceof NeedsDecisionError) return new APIError("CONFLICT", { message: error.message });
  if (error instanceof ConfirmationError) return new APIError("FORBIDDEN", { message: error.message });
  return error;
}

export interface EndUserItem {
  label: string;
  action: Action;
  rows: number;
  reason?: string;
  files?: number;
  transfer?: number;
  delete?: number;
}

function forEndUser(plan: Plan) {
  const items = new Map<string, EndUserItem>();
  for (const t of plan.tables) {
    if (t.rows === 0) continue;
    const label = t.label ?? OTHER;
    const key = JSON.stringify([label, t.action, t.reason]);
    const item = items.get(key) ?? { label, action: t.action, rows: 0, ...(t.reason && { reason: t.reason }) };
    item.rows += t.rows;
    for (const k of ["files", "transfer", "delete"] as const) if (t[k] !== undefined) item[k] = (item[k] ?? 0) + t[k];
    items.set(key, item);
  }
  return {
    items: [...items.values()],
    services: plan.services.filter((s) => s.id !== null).map((s) => s.name),
    blocked: plan.blocked.map((b) => ({ label: plan.tables.find((t) => t.table === b.table)?.label ?? OTHER, rows: b.rows })),
    token: plan.token,
    expiresAt: plan.expiresAt,
  };
}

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
                before: async (user: { id: string }, context?: DeleteContext) => {
                  let receipt: Receipt;
                  try {
                    receipt = await instance.erase(user.id, {
                      reason: options.reason ?? "user deleted account",
                      confirm: await confirmToken(instance, user.id, context),
                    });
                  } catch (error) {
                    throw toAPIError(error);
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
      before: [
        {
          matcher: (ctx) => gated(ctx),
          handler: createAuthMiddleware(async (ctx) => {
            const userId = ctx.path === "/admin/remove-user" ? (ctx.body as { userId?: unknown } | undefined)?.userId : (await getSessionFromCtx(ctx))?.user.id;
            if (userId === undefined || userId === null) return;
            try {
              checkConfirm(instance.config, String(userId), ctx.headers?.get(CONFIRM_HEADER) ?? null);
            } catch (error) {
              throw toAPIError(error);
            }
          }),
        },
      ],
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
      sandprintPreview: createAuthEndpoint("/sandprint/preview", { method: "GET", use: [sessionMiddleware] }, async (ctx) => {
        return ctx.json(forEndUser(await instance.preview(ctx.context.session.user.id)));
      }),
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
  return async (user: { id: string }, context?: DeleteContext) => {
    const receipt = await instance.erase(user.id, { reason: options.reason ?? "user deleted account", confirm: await confirmToken(instance, user.id, context) });
    await options.onReceipt?.(receipt);
  };
}
