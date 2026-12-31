import type { LayoutServerLoadEvent } from "./$types";
import { error } from "@sveltejs/kit";
import { isSuperuser } from "#lib/server/features/admin/staff.ts";
import { adminCtx } from "./staff.ts";

/**
 * Staff only. Anyone else gets 404, not 403; signed-out visitors are sent to the login by the app layout first.
 * `canManageAi`: the AI model settings (superusers) appear in the navigation.
 */
export async function load({ locals }: LayoutServerLoadEvent) {
  if (!locals.user?.isStaff) error(404, "Nicht gefunden");
  return { canManageAi: await isSuperuser(adminCtx(locals.user)) };
}
