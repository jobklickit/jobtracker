import type { PageServerLoadEvent } from "./$types";
import { redirect } from "@sveltejs/kit";
import { adminCtx } from "./staff.ts";

export function load({ locals }: PageServerLoadEvent) {
  adminCtx(locals.user);
  redirect(307, "/admin/users");
}
