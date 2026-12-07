import type { ServiceResult } from "../core/types.js";

export async function failOnError(res: Response, service: string): Promise<void> {
  if (res.ok) return;
  const body = await res.text().catch(() => "");
  throw new Error(`${service} responded ${res.status}: ${body.slice(0, 300)}`);
}

export function gone(note: string): ServiceResult {
  return { state: "confirmed", note };
}
