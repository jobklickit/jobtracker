// Shared by the admin routes: the staff context (404 for anyone else) and the answer after an action.
import { error, redirect, type Cookies } from "@sveltejs/kit";
import type { SessionUser } from "#lib/server/context.ts";
import { getDb } from "#lib/server/db/client.ts";
import { staffContext } from "#lib/server/features/admin/staff.ts";
import { addFlash, type Flash } from "#lib/server/http/flash.ts";

/** The admin context; not staff → 404 (the area does not exist for them). */
export function adminCtx(user: SessionUser | null) {
  if (!user?.isStaff) error(404, "Nicht gefunden");
  return staffContext(getDb(), user);
}

/** Stores the notices and goes back to the list the action was sent from, with its search and page. */
export function done(cookies: Cookies, url: URL, notices: Flash[]): never {
  for (const notice of notices) addFlash(cookies, notice.text, notice.kind);
  const query = new URLSearchParams([...url.searchParams].filter(([name]) => !name.startsWith("/")));
  redirect(303, `${url.pathname}${query.size ? `?${query}` : ""}`);
}
