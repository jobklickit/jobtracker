import type { PageServerLoadEvent } from "./$types";
import { listFeedback } from "#lib/server/features/admin/queries.ts";
import { adminCtx } from "../staff.ts";

export async function load({ locals, url }: PageServerLoadEvent) {
  return { feedback: await listFeedback(adminCtx(locals.user), Object.fromEntries(url.searchParams)) };
}
