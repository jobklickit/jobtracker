import { sql } from "drizzle-orm";
import { getDb } from "#lib/server/db/client.ts";

export async function GET() {
  await getDb().execute(sql`select 1`);
  return new Response("ok", { headers: { "cache-control": "no-store" } });
}
