import type { RequestEvent } from "./$types";
import { redirect } from "@sveltejs/kit";
import { resendVerification, VERIFICATION_UNAVAILABLE } from "#lib/server/features/accounts/verification.ts";
import { addFlash } from "#lib/server/http/flash.ts";
import { formFields } from "#lib/server/http/forms.ts";
import { localPath } from "#lib/server/http/paths.ts";
import { signedIn } from "#lib/server/http/signed-in.ts";

/** "E-Mail erneut senden" (VerifyNotice): queues the confirmation mail, then back to the page with a notice. POST only
 *  (the cross-site check and the strict per-IP limit apply); the link itself opens /verify-email/<token>. */
export async function POST(event: RequestEvent) {
  const notice = await resendVerification(signedIn(event));
  const fields = await formFields(event.request);
  addFlash(event.cookies, notice, notice === VERIFICATION_UNAVAILABLE ? "error" : "success");
  redirect(303, localPath(fields.next) || "/");
}

/** After signing in from a refused post (signedIn's `next`): nothing to show here. */
export function GET() {
  redirect(303, "/");
}
