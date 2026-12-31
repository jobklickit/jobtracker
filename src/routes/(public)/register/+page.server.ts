import type { Actions, PageServerLoadEvent } from "./$types";
import { redirect, type Cookies } from "@sveltejs/kit";
import { getDb } from "#lib/server/db/client.ts";
import { invitedBy, register } from "#lib/server/features/accounts/registration.ts";
import { signIn } from "#lib/server/features/accounts/signin.ts";
import { addFlash, takeFlash } from "#lib/server/http/flash.ts";
import { act, failed } from "#lib/server/http/forms.ts";
import { readGrants, writeGrants } from "#lib/server/http/grants.ts";

/** The inviter's id; without a working invitation the browser goes to /login, which says why. */
async function requireInvitation(cookies: Cookies): Promise<number> {
  const invitation = await invitedBy(getDb(), readGrants(cookies));
  if ("inviterId" in invitation) return invitation.inviterId;
  writeGrants(cookies, {});
  addFlash(cookies, invitation.refused, "error");
  redirect(303, "/login");
}

export async function load({ locals, cookies }: PageServerLoadEvent) {
  if (locals.user) redirect(303, "/");
  await requireInvitation(cookies);
  return { notices: takeFlash(cookies) };
}

export const actions = {
  async default({ locals, request, cookies, url }) {
    if (locals.user) redirect(303, "/");
    const inviterId = await requireInvitation(cookies);
    const db = getDb();
    const headers = request.headers;
    const result = await act(request, async (fields) => {
      await register(db, inviterId, fields);
      return signIn(db, { username: fields.email, password: fields.password1 }, { headers, origin: url.origin });
    });
    if (failed(result)) return result;
    writeGrants(cookies, {});
    redirect(303, "/onboarding");
  },
} satisfies Actions;
