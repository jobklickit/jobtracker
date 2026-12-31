import type { PageServerLoadEvent } from "./$types";
import { listUsage } from "#lib/server/features/admin/ai.ts";
import { adminCtx } from "../staff.ts";

export async function load({ locals, url }: PageServerLoadEvent) {
  return { usage: await listUsage(adminCtx(locals.user), Object.fromEntries(url.searchParams)) };
}
