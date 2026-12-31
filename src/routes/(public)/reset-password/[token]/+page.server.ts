import type { Actions, PageServerLoadEvent } from "./$types";
import { redirect } from "@sveltejs/kit";
import { getDb } from "#lib/server/db/client.ts";
import { RESET_DONE, RESET_LINK_INVALID, resetPassword, resetTarget } from "#lib/server/features/accounts/recovery.ts";
import { PASSWORD_RULES } from "#lib/server/features/accounts/passwords.ts";
import { clearSessionCookies } from "#lib/server/features/accounts/signin.ts";
import { addFlash } from "#lib/server/http/flash.ts";
import { act, failed } from "#lib/server/http/forms.ts";

// The token is in the address: a Referer carries only the origin on (not `no-referrer`, which would send `Origin:
// null` with the form and fail the cross-site check), no cache keeps the page.
const PRIVATE = { "referrer-policy": "strict-origin", "cache-control": "no-store" };

export async function load({ params, setHeaders }: PageServerLoadEvent) {
  setHeaders(PRIVATE);
  const valid = (await resetTarget(getDb(), params.token)) !== null;
  // The page's only message of its own: why there is no form.
  return { invalid: valid ? "" : RESET_LINK_INVALID, passwordRules: PASSWORD_RULES };
}

export const actions = {
  /** Sets the new password; every session of the user has ended, so this browser signs in afresh. */
  async default({ request, params, cookies }) {
    const result = await act(request, (fields) => resetPassword(getDb(), params.token, fields));
    if (failed(result)) return result;
    clearSessionCookies(cookies);
    addFlash(cookies, RESET_DONE);
    redirect(303, "/login");
  },
} satisfies Actions;
