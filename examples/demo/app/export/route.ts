import { headers } from "next/headers";
import { auth } from "@/auth";
import { ready } from "@/db";

export async function GET() {
  await ready;
  const data = await auth.api.sandprintExport({ headers: await headers() });
  return new Response(JSON.stringify(data, null, 2), {
    headers: { "content-type": "application/json", "content-disposition": 'attachment; filename="my-data.json"' },
  });
}
