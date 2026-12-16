import type { ServiceResult } from "./types.js";

export async function withRetries(
  attempts: number,
  run: () => Promise<ServiceResult>,
): Promise<{ result: ServiceResult; tries: number; error: string | null }> {
  let lastError: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return { result: await run(), tries: i + 1, error: null };
    } catch (error) {
      lastError = error;
      if (i < attempts - 1) await new Promise((r) => setTimeout(r, 2 ** i * 200));
    }
  }
  const message = lastError instanceof Error ? lastError.message : String(lastError);
  return { result: { state: "failed", note: message }, tries: attempts, error: message };
}
