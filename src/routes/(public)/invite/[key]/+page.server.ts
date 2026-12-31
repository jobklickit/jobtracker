import type { PageServerLoadEvent } from "./$types";
import { redirect } from "@sveltejs/kit";
import { getDb } from "#lib/server/db/client.ts";
import { INVITATION_GONE, inviterForKey } from "#lib/server/features/accounts/registration.ts";
import { addFlash } from "#lib/server/http/flash.ts";
import { writeGrants } from "#lib/server/http/grants.ts";

/** A user's invitation link: remembers the inviter in this browser, then on to the registration. */
export async function load({ locals, params, cookies }: PageServerLoadEvent) {
  if (locals.user) redirect(303, "/");
  const inviter = await inviterForKey(getDb(), params.key);
  if (!inviter) {
    writeGrants(cookies, {});
    addFlash(cookies, INVITATION_GONE, "error");
    redirect(303, "/login");
  }
  writeGrants(cookies, { inviter });
  redirect(303, "/register");
}
